import { isCliEntry } from '../src/shared/cli-entry.mjs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { postRoundWindows } from './post-round-replay.mjs';
import { readSnapshotDocument } from '../src/phase1/read-snapshots.mjs';
import { classifyVisibleGroup } from '../src/shared/rules-tw16.mjs';

const minimumStableMs = 150;
const tileFace = /^(?:[1-9][mps]|[ESWNCFP])$/u;
const positions = new Set(['bottom', 'left', 'top', 'right']);

function completeSeatField(snapshot, index, field) {
  const { state } = snapshot;
  if (state.observation !== 'table' || snapshot.signals?.gap) return null;
  const path = '/seats/' + index + '/' + field;
  const value = state.seats[index][field];
  if (!Array.isArray(value) || state.issues.some(issue => issue.path === path || issue.path.startsWith(path + '/'))) {
    return null;
  }
  if (field === 'discards') return value.every(tile => typeof tile === 'string' && tileFace.test(tile)) ? value : null;
  const groups = value.map(tiles => ({ tiles, shape: classifyVisibleGroup(tiles) }));
  return groups.every(group => group.shape !== null) ? groups : null;
}

function changeInterface(observation, emit) {
  const last = new Map();
  return (type, value, details = {}) => {
    const key = JSON.stringify(value);
    if ((!last.has(type) && value === null) || last.get(type) === key) return;
    last.set(type, key);
    emit(type, observation(), { value, ...details });
  };
}

function observeRows(rows, emit) {
  return (type, position, value, source, next) => {
    const tracker = rows.get(type + ':' + position);
    if (value === null) {
      tracker.candidate = null;
      tracker.continuous = false;
      return;
    }
    const key = JSON.stringify(value);
    if (tracker.candidate?.key !== key) tracker.candidate = { key, source };
    const until = next?.timeMs ?? source.timeMs;
    const heldMs = until - tracker.candidate.source.timeMs;
    if (heldMs < minimumStableMs) return;
    if (tracker.key !== key && (tracker.key !== null || value.length > 0)) {
      emit(type, tracker.candidate.source, {
        position,
        before: tracker.continuous ? tracker.value : null,
        after: value,
        heldMs,
      });
    }
    tracker.key = key;
    tracker.value = value;
    tracker.continuous = true;
  };
}

function settlementDetailScore(settlement) {
  if (!settlement) return 0;
  const displayed = Object.values(settlement.display?.fields ?? {}).filter(field => field.text != null).length;
  const roles = Object.values(settlement.roles ?? {}).filter(Boolean).length;
  const deltas = Object.values(settlement.currencyDeltas ?? {}).filter(Boolean).length;
  const lines = (settlement.visibleLineItems ?? []).reduce((count, row) =>
    count + Number(row.label != null) + Number(row.tai != null), 0);
  return Number(settlement.display != null) + displayed + roles + deltas + lines;
}

function addPostResult(document, round, last, locate, emit) {
  const window = postRoundWindows(document).find(entry => entry.roundId === round.id);
  if (!window) return;
  let best = null;
  function finishEpisode() {
    if (best) emit('post-result-settlement', best.source, { phase: 'post-result', settlement: best.settlement });
    best = null;
  }
  for (const snapshot of document.snapshots.slice(last + 1)) {
    if (snapshot.source.timeMs >= window.endMs || snapshot.roundId != null || snapshot.state.observation === 'table') break;
    if (snapshot.source.timeMs < window.startMs) continue;
    const { observation, settlement } = snapshot.state;
    if (settlement?.outcome && settlement.outcome !== round.outcome) break;
    const score = observation === 'settlement' && !snapshot.signals?.gap && settlement?.outcome === round.outcome
      ? settlementDetailScore(settlement) : 0;
    if (!score) finishEpisode();
    else if (!best || score > best.score) best = { source: locate(snapshot), settlement, score };
  }
  finishEpisode();
}

export function buildRoundEvents(input, { roundId, sourceOffsetMs = 0, sourceOffsetFrame = null } = {}) {
  if (!Number.isFinite(sourceOffsetMs) || sourceOffsetMs < 0) throw new Error('Source time offset must be nonnegative.');
  if (sourceOffsetFrame !== null && (!Number.isSafeInteger(sourceOffsetFrame) || sourceOffsetFrame < 0)) {
    throw new Error('Source frame offset must be a nonnegative safe integer.');
  }
  const document = readSnapshotDocument(input);
  if (document.source.kind !== 'video') throw new Error('Round events require a video snapshot document.');
  const round = roundId === undefined
    ? (document.rounds.length === 1 ? document.rounds[0] : null)
    : document.rounds.find(entry => entry.id === roundId || String(entry.id) === roundId);
  if (!round) throw new Error(roundId === undefined ? 'Supply --round when the document does not contain exactly one round.'
    : 'Round not found: ' + roundId);

  function locate(snapshot) {
    const { timeMs, frameIndex = null } = snapshot.source;
    const originalTimeMs = sourceOffsetMs + timeMs;
    const originalFrameIndex = frameIndex !== null && sourceOffsetFrame !== null ? sourceOffsetFrame + frameIndex : null;
    if (!Number.isFinite(originalTimeMs) || (originalFrameIndex !== null && !Number.isSafeInteger(originalFrameIndex))) {
      throw new Error('Original source locator is outside the supported range.');
    }
    return { timeMs, frameIndex, originalTimeMs, originalFrameIndex, snapshotSequence: snapshot.sequence };
  }

  const first = round.firstSnapshot - document.snapshots[0].sequence;
  const last = round.lastSnapshot - document.snapshots[0].sequence;
  const start = round.start ? locate(document.snapshots[first]) : null;
  const end = round.end ? locate(document.snapshots[last]) : null;
  const events = [];
  const emit = (type, source, details = {}) => {
    const event = { type, source, ...details };
    events.push(event);
    return event;
  };
  const rows = new Map();
  for (const position of positions) {
    for (const type of ['discard-row-change', 'visible-meld-change']) {
      rows.set(type + ':' + position, { key: null, value: null, candidate: null, continuous: false });
    }
  }
  const observeRow = observeRows(rows, emit);
  let source;
  const observeInterface = changeInterface(() => source, emit);
  let episode = null;
  let gap = false;
  let wallCandidate = null;
  let lastWall = null;

  if (start) emit('round-start', start);
  for (let index = first; index <= last; index++) {
    const snapshot = document.snapshots[index];
    source = locate(snapshot);
    const { state } = snapshot;
    const gapSeen = snapshot.signals?.gap === true || state.observation === 'unknown';
    if (gapSeen !== gap) {
      emit(gapSeen ? 'observation-gap-start' : 'observation-gap-end', source);
      gap = gapSeen;
    }
    const animation = gap ? null : state.discardAnimation;
    if (!animation) {
      episode = null;
    } else {
      const tile = typeof animation.tile === 'string' && tileFace.test(animation.tile) ? animation.tile : null;
      const bounds = animation.bounds ?? null;
      if (!episode || episode.position !== animation.position || (tile !== null && episode.identified?.tile && episode.identified.tile !== tile)) {
        episode = emit('discard-animation', source, {
          position: animation.position, tile, bounds, through: source,
          identified: tile === null ? null : { tile, source, bounds },
        });
      } else {
        episode.through = source;
        if (tile !== null && !episode.identified) episode.identified = { tile, source, bounds };
      }
    }

    const next = index < last ? document.snapshots[index + 1].source : null;
    for (const [seatIndex, { position }] of state.seats.entries()) {
      observeRow('discard-row-change', position, completeSeatField(snapshot, seatIndex, 'discards'), source, next);
      observeRow('visible-meld-change', position, completeSeatField(snapshot, seatIndex, 'melds'), source, next);
    }

    const desk = state.observation === 'table' && !gap;
    const wall = desk && Number.isSafeInteger(state.remainingTiles) && state.remainingTiles >= 0 &&
      state.remainingTiles <= 84 && !state.issues.some(issue => issue.path === '/remainingTiles')
      ? state.remainingTiles : null;
    if (wall === null) {
      wallCandidate = null;
      if (lastWall !== null) emit('wall-count-change', source, { before: lastWall, value: null });
      lastWall = null;
    } else {
      if (wallCandidate?.value !== wall) wallCandidate = { source, value: wall };
      const heldMs = (next?.timeMs ?? source.timeMs) - wallCandidate.source.timeMs;
      if (wall !== lastWall && heldMs >= minimumStableMs) {
        emit('wall-count-change', wallCandidate.source, { before: lastWall, value: wall, heldMs });
        lastWall = wall;
      }
    }
    const position = desk && positions.has(state.activeSeat) ? state.activeSeat : null;
    const prompts = desk ? state.actionPrompts : null;
    const seconds = desk && Number.isSafeInteger(state.countdownSeconds) && state.countdownSeconds >= 0
      ? state.countdownSeconds : null;
    observeInterface('active-seat-change', position);
    observeInterface('countdown-change', seconds === null ? null : { seconds, position });
    observeInterface('action-prompt-change', prompts == null ? null : {
      visible: prompts.visible, labels: prompts.labels ?? null,
      buttons: prompts.buttons?.map(({ kind, label, enabled }) => ({ kind, label, enabled })) ?? null,
    }, { bounds: prompts?.bounds ?? null });
  }
  if (end) {
    const { state } = document.snapshots[last];
    emit('round-end', end, { outcome: round.outcome, settlementKind: state.settlement?.kind ?? null });
    addPostResult(document, round, last, locate, emit);
  }
  events.sort((left, right) => left.source.snapshotSequence - right.source.snapshotSequence);
  return {
    schemaVersion: 1,
    source: document.source,
    offsets: { timeMs: sourceOffsetMs, frameIndex: sourceOffsetFrame },
    round: { id: round.id, status: round.status, outcome: round.outcome, start, end },
    eventScope: {
      stableRowMinimumMs: minimumStableMs,
      discardAnimationPosition: 'Observed screen position of the animation.',
      rowChanges: 'Changes to readable tile rows and group shapes shown on screen.',
      postResultSettlement: 'Most readable observed frame in each settlement display episode following the round.',
    },
    events: events.map((event, sequence) => ({ sequence, ...event })),
  };
}

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    round: { type: 'string' }, 'source-offset-ms': { type: 'string' }, 'source-offset-frame': { type: 'string' },
  } });
  if (positionals.length !== 2) {
    throw new Error('Usage: node scripts/export-round-events.mjs <video-snapshots.json> <new-output.json> [--round <round-id>] [--source-offset-ms <number>] [--source-offset-frame <integer>]');
  }
  const [input, output] = positionals;
  function offset(key, fallback) {
    return values[key] === undefined ? fallback : (values[key].trim() ? Number(values[key]) : NaN);
  }
  const result = buildRoundEvents(await readFile(input, 'utf8'), {
    roundId: values.round, sourceOffsetMs: offset('source-offset-ms', 0), sourceOffsetFrame: offset('source-offset-frame', null),
  });
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ round: result.round.id, status: result.round.status, outcome: result.round.outcome, events: result.events.length }));
}

export async function runCli() {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

if (isCliEntry(import.meta.url)) await runCli();
