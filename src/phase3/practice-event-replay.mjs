import { practiceSuitLineSummaries, practiceTileMarks, publicTileCounts, showsSuspectedTenpai } from '../../web/phase3/board-display.mjs';
import { createReadStream } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { createHandAnalyzer } from '../phase2/phase2-hand-efficiency.mjs';
import { createStrategyRuntime } from '../phase2/phase2-strategy.mjs';
import { practiceClaimAdvice } from './practice-claim-advice.mjs';

const equal = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const counter = value => Number(/(?:round-|turn-)(\d+)$/u.exec(value ?? '')?.[1]) || null;
const analysisRulesVersion = 1;

function eventAnalysis(model) {
  const input = { ...model, publicTileCounts: [...publicTileCounts(model.visibleRiverFaces, model.seats)] };
  const marks = practiceTileMarks(input);
  const lines = practiceSuitLineSummaries(input);
  return {
    rulesVersion: analysisRulesVersion,
    table: Object.fromEntries(model.seats.map(seat => [seat.position, {
      activity: seat.activity ?? [],
      marks: Object.fromEntries(Object.entries(marks[seat.position] ?? {}).flatMap(([tile, mark]) =>
        mark.darkened || mark.crossed || mark.inferred || mark.highlighted
          ? [[tile, { ...(mark.darkened ? { black: true, count: mark.countMark } :
            mark.crossed ? { cross: 'red' } : mark.inferred ? { cross: 'gray' } : {}),
            ...(mark.highlighted && { eaten: true }) }]] : [])),
    }])),
    hands: lines.map(({ position, name, lines: suitLines }) => ({
      position, name, lines: suitLines, estimate: suitLines.length ? Math.round(100 / suitLines.length) : null,
      suspectedTenpai: showsSuspectedTenpai(suitLines),
    })),
  };
}

function snapshotEvents(model, before, events, id, at) {
  const confirmed = new Map((before?.seats ?? []).flatMap(seat => seat.activity ?? []).map(entry => [entry.id, entry]));
  const melds = new Map((before?.seats ?? []).map(seat => [seat.position, seat.melds?.slice() ?? []]));
  const currentActivity = model.seats.flatMap(seat => seat.activity ?? []);
  const river = [...(before?.state.visibleRiverFaces ?? [])];
  let priorAnalysis;
  return events.map((event, index) => {
    const activity = event.activityId && currentActivity
      .find(entry => entry.id === event.activityId || entry.id.endsWith('/' + event.activityId));
    if (activity) {
      const alreadyRead = confirmed.get(activity.id)?.tiles[0];
      if (activity.kind === 'discard' && activity.tiles[0] && !alreadyRead) river.push(activity.tiles[0]);
      if (event.type === 'meld-action' && !confirmed.has(activity.id)) {
        const groups = melds.get(activity.position) ?? [];
        if (activity.claimedTile) {
          const claimedIndex = river.lastIndexOf(activity.claimedTile);
          if (claimedIndex >= 0) {
            river.splice(claimedIndex, 1);
            groups.push(activity.tiles);
          }
        } else if (activity.kongKind === 'added') {
          const pong = groups.findIndex(group => group.length === 3 && group.every(tile => tile === activity.tiles[0]));
          if (pong >= 0) groups[pong] = activity.tiles;
        }
        melds.set(activity.position, groups);
      }
      confirmed.set(activity.id, activity);
    }
    const intermediate = index < events.length - 1;
    const seats = intermediate ? model.seats.map(seat => {
      return { ...seat, melds: melds.get(seat.position) ?? null, activity: [...confirmed.values()]
        .filter(entry => entry.position === seat.position || seat.activity?.some(item => item.id === entry.id)) };
    }) : model.seats;
    const analysis = eventAnalysis({ ...model, seats, visibleRiverFaces: intermediate ? river : model.visibleRiverFaces });
    const analysisPatch = Object.fromEntries(Object.entries(analysis).filter(([key, value]) => !equal(value, priorAnalysis?.[key])));
    priorAnalysis = analysis;
    return { type: 'replay-event', version: 1, at, sessionId: model.sessionId, snapshotId: id, event,
      ...(Object.keys(analysisPatch).length && { analysisPatch }) };
  });
}

function displayState(model) {
  const keys = ['status', 'blockedReason', 'activeSeat', 'adviceState', 'turnDirection', 'remainingTiles',
    'visibleRiverFaces', 'publicView', 'claimAdvice', 'roundScope'];
  return Object.fromEntries(keys.map(key => [key, model[key] ?? null]));
}

function seatChanges(previous, seats) {
  const changed = {};
  for (const seat of seats) {
    const { position, activity = [], ...fields } = seat;
    const old = previous?.find(entry => entry.position === position);
    if (equal(old, seat)) continue;
    const before = old?.activity ?? [];
    const append = old && before.length <= activity.length &&
      before.every((entry, index) => equal(entry, activity[index]));
    changed[position] = { fields, ...(append ? { append: activity.slice(before.length) } : { activity }) };
  }
  return changed;
}

function observationInput(observation, preference) {
  if (!observation?.table || !observation.view) return null;
  const { table, view, events = [], ownDraw, adviceComputedAt } = observation;
  const { state, turn, ...header } = table;
  return {
    header, state, turn, ownDraw: ownDraw ?? null, preference,
    computedAtMs: adviceComputedAt ?? table.availableAtMs,
    view: { family: view.family, controls: view.controls.map(({ action, label, state }) => ({ action, label, state })) },
    changes: events.filter(event => event.type !== 'table'),
  };
}

function inputChanges(incoming, previous) {
  if (!previous) return incoming;
  const { state, ...fields } = incoming;
  const changes = Object.fromEntries(Object.entries(fields).filter(([key, value]) =>
    key === 'changes' ? value.length > 0 : !['header', 'computedAtMs'].includes(key) && !equal(value, previous[key])));
  const statePatch = Object.fromEntries(Object.entries(state).filter(([key, value]) =>
    key !== 'discardHistory' && !equal(value, previous.state[key])));
  const removed = Object.keys(previous.state).filter(key => !Object.hasOwn(state, key));
  if (removed.length) changes.removedStateFields = removed;
  if (!equal(state.discardHistory, previous.state.discardHistory)) {
    const history = state.discardHistory;
    const before = previous.state.discardHistory;
    const append = Array.isArray(history) && Array.isArray(before) && before.length <= history.length &&
      before.every((entry, index) => equal(entry, history[index]));
    if (append) changes.appendDiscards = history.slice(before.length);
    else if (Object.hasOwn(state, 'discardHistory')) statePatch.discardHistory = history;
  }
  if (Object.keys(statePatch).length) changes.state = statePatch;
  return changes;
}

export function createPracticePublicTileProjection() {
  let state;
  let counts = [];
  return {
    push(row) {
      if (row.type !== 'replay-state') return;
      if (row.previousId === null) {
        state = { id: null, river: null, seats: {}, decision: null, historical: false, claimAdvice: null };
        counts = [];
      }
      if (!state || state.id !== row.previousId) {
        state = undefined;
        counts = [];
        return;
      }
      state.id = row.id;
      if (Object.hasOwn(row.state, 'visibleRiverFaces')) state.river = row.state.visibleRiverFaces;
      if (Object.hasOwn(row.state, 'claimAdvice')) state.claimAdvice = row.state.claimAdvice;
      if (Object.hasOwn(row, 'decision')) {
        state.decision = row.decision;
        state.historical = row.historical;
      }
      for (const [position, patch] of Object.entries(row.seats)) {
        const previous = state.seats[position];
        state.seats[position] = { position, ...previous, ...patch.fields,
          activity: patch.activity ?? [...(previous?.activity ?? []), ...(patch.append ?? [])] };
      }
      counts = [...publicTileCounts(state.river, Object.values(state.seats))];
    },
    snapshot: () => ({ publicTileCounts: counts, ...(state && {
      seats: Object.values(state.seats), claimAdvice: state.claimAdvice,
      decision: state.historical ? null : state.decision,
      lastPreviewDecision: state.historical ? state.decision : null,
    }) }),
  };
}

export function createPracticeReplayWriter() {
  let previous;
  let serial = 0;

  function reset() { previous = undefined; }

  function capture(model, events, observation, at) {
    if (!model.sessionId || !model.roundId || !Array.isArray(model.seats)) return { rows: [], snapshotId: null };
    const scope = [model.sessionId, model.runId, model.roundId];
    const full = !previous || !equal(previous.scope, scope);
    const state = displayState(model);
    const seats = seatChanges(full ? null : previous.seats, model.seats);
    const incoming = observationInput(observation, model.practiceControls?.strategyPreference ?? 'balanced');
    const input = incoming ? inputChanges(incoming, full ? null : previous.input) : null;
    const decision = model.decision ?? model.lastPreviewDecision ?? null;
    const historical = !model.decision && Boolean(model.lastPreviewDecision);
    const decisionKey = decision && [decision.recommendedSlotId, decision.recommendationGroups, decision.candidates,
      decision.eligible, historical];
    const decisionChanged = full || !equal(decisionKey, previous.decisionKey);
    const patchedState = full ? state : Object.fromEntries(Object.entries(state).filter(([key, value]) => !equal(value, previous.state[key])));
    const changed = full || Object.keys(seats).length || Object.keys(patchedState).length ||
      input && Object.keys(input).length || decisionChanged;
    if (!changed && !events.length) return { rows: [], snapshotId: previous.id };
    const id = ++serial;
    const snapshot = {
      type: 'replay-state', version: 1, at, id, sessionId: model.sessionId, runId: model.runId,
      roundId: model.roundId, turnId: model.turnId ?? null, frameIndex: model.frameIndex ?? null,
      sourceTimeMs: model.sourceTimeMs ?? null, previousId: full ? null : previous.id,
      state: patchedState, seats,
      ...(incoming ? { input: { ...input, header: incoming.header, computedAtMs: incoming.computedAtMs } } : {}),
      ...(decisionChanged ? { decision, historical } : {}),
    };
    const eventRows = snapshotEvents(model, full ? null : previous, events, id, at);
    previous = { id, scope, state, seats: structuredClone(model.seats),
      input: incoming ?? (full ? null : previous.input), decisionKey };
    return { snapshotId: id, rows: [snapshot, ...eventRows] };
  }
  return { capture, reset };
}

export function createPracticeReplayReader(sessionId, eventId) {
  let current;
  let input;
  let strategy;
  let analysis;
  const analyzer = createHandAnalyzer();

  return {
    push(row) {
      if (row.version !== 1 || row.sessionId !== sessionId) return null;
      if (row.type === 'replay-state') {
        analysis = undefined;
        const checkpoint = row.previousId === null;
        if (!checkpoint && current?.id !== row.previousId) {
          current = input = undefined;
          return null;
        }
        if (checkpoint) {
          if (!current || current.runId !== row.runId) strategy = createStrategyRuntime(undefined, undefined, { practiceBotStrategy: true });
          current = { state: {}, seats: {}, decision: null, historical: false };
          input = undefined;
        }
        const { state, seats, input: delta, ...meta } = row;
        Object.assign(current, meta);
        Object.assign(current.state, state);
        for (const [position, patch] of Object.entries(seats)) {
          const activity = patch.activity ?? [...(current.seats[position]?.activity ?? []), ...(patch.append ?? [])];
          current.seats[position] = { position, ...patch.fields, activity };
        }
        if (delta) {
          const { state: statePatch, appendDiscards, removedStateFields = [], changes = [], ...fields } = delta;
          const tableState = { ...input?.state, ...statePatch };
          for (const field of removedStateFields) delete tableState[field];
          if (appendDiscards) tableState.discardHistory = [...(tableState.discardHistory ?? []), ...appendDiscards];
          if (fields.preference && fields.preference !== input?.preference) strategy.setPreference(fields.preference);
          input = { ...input, ...fields, state: tableState };
          const table = { ...input.header, state: input.state, turn: input.turn };
          for (const change of changes) strategy.observe(change);
          strategy.observe(table);
          const recomputed = current.historical ? strategy.preview(table, input.computedAtMs)
            : strategy.recommend(table, input.computedAtMs);
          current.recomputed = {
            discard: recomputed ?? null,
            claim: practiceClaimAdvice(input.view, table.state, analyzer, input.ownDraw),
          };
          current.observedOptions = input.view.controls;
        } else current.recomputed = current.observedOptions = null;
        return null;
      }
      if (row.type !== 'replay-event' || current?.id !== row.snapshotId) return null;
      if (row.analysisPatch) analysis = { ...analysis, ...row.analysisPatch };
      if (row.event?.id !== eventId) return null;
      const seats = Object.values(current.seats).map(seat => analysis?.table[seat.position]
        ? { ...seat, activity: analysis.table[seat.position].activity } : seat);
      const own = input?.state.seats?.find(seat => seat.position === input.turn?.selfSeat) ??
        seats.find(seat => seat.position === 'bottom');
      const ownHand = own && { concealed: own.hand ?? null, melds: own.melds ?? null,
        concealedKongs: (seats.find(seat => seat.position === 'bottom')?.activity ?? [])
          .filter(entry => entry.kind === 'kong' && entry.kongKind === 'concealed').map(entry => entry.tiles) };
      return { ...current, event: row.event, seats, analysis, ownHand,
        monitorRound: counter(current.roundId), monitorTurn: counter(current.turnId) };
    },
  };
}

export async function readPracticeReplayEvent(logPath, sessionId, eventId) {
  if (!logPath || !/^[0-9a-f-]{36}$/iu.test(sessionId) || !Number.isSafeInteger(eventId) || eventId < 1) return null;
  const root = dirname(dirname(logPath));
  const directories = await readdir(root, { withFileTypes: true });
  const paths = [logPath, ...directories.filter(entry => entry.isDirectory() && /^\d{4}-\d{2}-\d{2}T[\w.-]+$/u.test(entry.name))
    .map(entry => join(root, entry.name, 'monitor.ndjson')).filter(path => path !== logPath).sort().reverse()];
  for (const path of paths) {
    const reader = createPracticeReplayReader(sessionId, eventId);
    const lines = createInterface({ input: createReadStream(path), crlfDelay: Infinity });
    try {
      for await (const line of lines) {
        if (!line.includes('"replay-') || !line.includes(sessionId)) continue;
        let row;
        try { row = JSON.parse(line); } catch { continue; }
        const result = reader.push(row);
        if (result) return result;
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    } finally { lines.close(); }
  }
  return null;
}
