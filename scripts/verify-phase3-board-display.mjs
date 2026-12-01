import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { createOpponentWaitTracker } from '../src/phase2/phase2-opponent-waits.mjs';
import { verifyNativePractice } from './phase3-verify-native.mjs';
import { parseNdjson } from './verify-local-table-log.mjs';

const faces = [...'smp'].flatMap(suit => Array.from({ length: 9 }, (_, index) => (index + 1) + suit))
  .concat([...'ESWNFCP']);
const winds = { E: '東', S: '南', W: '西', N: '北', C: '中', F: '發', P: '白板' };
const suits = { s: '條', m: '萬', p: '筒' };
const controlLabels = { 'open-table': '開桌', start: '開始', pass: '過', chi: '吃', peng: '碰', kong: '槓',
  hu: '胡', ting: '聽牌', 'cancel-ting': '取消聽牌', 'chi-option': '選擇吃牌組合', back: '返回', 'next-round': '打下一局' };
const limits = 5000;
const seats = ['bottom', 'left', 'top', 'right'];
const captionBoxes = { left: [0.12, 0.23, 0.29, 0.043], top: [0.36, 0.14, 0.28, 0.043], right: [0.59, 0.23, 0.29, 0.043] };
const integer = Number.isSafeInteger;
const id = value => typeof value === 'string' && value.length > 0;
const time = value => integer(value) ? value : typeof value === 'string' ? Date.parse(value) : NaN;
const same = isDeepStrictEqual;
const imagePath = /^frames\/\d+\.ppm$/u;
const rectangle = value => Array.isArray(value) && value.length === 4 && value.every(integer) &&
  value[0] >= 0 && value[1] >= 0 && value[2] > 0 && value[3] > 0;
const inside = (outer, inner) => rectangle(outer) && rectangle(inner) &&
  inner[0] >= outer[0] && inner[1] >= outer[1] &&
  inner[0] + inner[2] <= outer[0] + outer[2] && inner[1] + inner[3] <= outer[1] + outer[3];

function framesIn(nativeRows, errors) {
  const frames = new Map();
  const tracker = createOpponentWaitTracker();
  let forecast = null;
  for (const row of nativeRows) {
    if (row?.type !== 'frame' || !integer(row.frame?.index) || !Array.isArray(row.events)) continue;
    const table = row.events.findLast(event => event?.type === 'table');
    if (!table || frames.has(row.frame.index)) {
      errors.push('Missing or duplicate native table frame ' + row.frame.index + '.');
      continue;
    }
    try {
      for (const event of row.events) {
        const next = tracker.observe(event);
        if (next) forecast = next;
      }
    } catch (error) {
      errors.push('Cannot replay public evidence at native frame ' + row.frame.index + ': ' + error.message);
      forecast = null;
    }
    const useForecast = table.state?.observation === 'table' && forecast?.roundId === table.roundId;
    frames.set(row.frame.index, { row, table, forecast: useForecast ? forecast : null });
  }
  return frames;
}

function matchesGroups(display, expected) {
  const basis = expected?.waitGroups?.basis ?? 'unknown';
  const groups = (expected?.waitGroups?.groups ?? []).map(({ id, tiles, share }) => ({ id, tiles, probability: share }));
  return display?.basis === basis && display.status === basis && display.evidenceCount === (expected?.evidenceCount ?? 0) &&
    same(display.groups, groups);
}

function matchesDecision(model, row, table) {
  const native = row.decision;
  if (!native || table.turn?.canDiscard !== true || !Array.isArray(table.turn.candidateSlots) ||
      !Array.isArray(native.candidates)) return false;
  const slots = new Map(table.turn.candidateSlots.map(slot => [slot.id, slot]));
  const expected = { ...native, eligible: true, candidates: native.candidates.map(candidate => {
    const visual = slots.get(candidate.slotId);
    const improvements = candidate.offense?.improvements;
    const waits = candidate.offense?.shanten === 0 && Array.isArray(improvements)
      ? improvements.filter(item => item.shanten === -1).map(({ tile, remaining }) => ({ tile, remaining }))
      : candidate.offense?.shanten == null ? null : [];
    return { ...candidate, tile: visual?.tile, bounds: visual?.bounds, waits };
  }) };
  const at = time(row.frame.observedAt) + native.computedAtMs - row.frame.observedAtMs;
  return slots.size === expected.candidates.length && Number.isFinite(at) && at <= time(model.availableAt) + 1 &&
    expected.candidates.every(candidate => candidate.tile && inside(model.board, candidate.bounds)) &&
    same(model.decision, expected);
}

function bindsFrame(model, source) {
  const { row, table, forecast } = source;
  const frame = row.frame;
  const state = table.state;
  if (frame.source?.foreground !== true || frame.source.width !== model.width || frame.source.height !== model.height ||
      frame.source.version !== model.geometryVersion || !same(frame.board, model.board) ||
      table.source?.frameIndex !== model.frameIndex || table.source.timeMs !== model.frameTimeMs ||
      table.runId !== model.runId || table.matchId !== model.matchId || table.roundId !== model.roundId ||
      table.turnId !== model.turnId || model.status !== state?.observation || !Array.isArray(state?.seats) ||
      !Array.isArray(model.seats) || model.seats.length !== seats.length || !Number.isFinite(frame.observedAtMs) ||
      !Number.isFinite(model.frameTimeMs) || model.sourceTimeMs < model.frameTimeMs ||
      time(model.availableAt) < time(frame.observedAt) ||
      Math.abs(time(model.availableAt) - time(frame.observedAt) - (model.sourceTimeMs - model.frameTimeMs)) > 2) return false;
  return seats.every(position => {
    const observed = state.seats.find(seat => seat.position === position);
    const shown = model.seats.find(seat => seat?.position === position);
    return shown && same(shown.hand, observed?.hand ?? null) &&
      (position === 'bottom' || state.observation === 'settlement' || shown.hand === null) &&
      same(shown.melds, observed?.melds ?? null) && shown.discardCount === (observed?.discards?.length ?? null) &&
      matchesGroups(shown, forecast?.seats.find(seat => seat.position === position));
  }) && matchesGroups(model.publicView, forecast?.selfRead) && (model.decision == null || matchesDecision(model, row, table));
}

function hasOnlyUnknownBoard(model) {
  return model.board === null && model.frameTimeMs === null && model.width === null && model.height === null &&
    model.decision == null && matchesGroups(model.publicView) &&
    Array.isArray(model.seats) && model.seats.length === seats.length && seats.every(position =>
      model.seats.some(seat => seat?.position === position && seat.hand === null && seat.melds === null &&
        seat.discardCount === null && matchesGroups(seat)));
}

function seatOverlaySource(model, frames) {
  const { overlay } = model;
  const paintIndex = overlay.frameIndex;
  const captureIndex = model.frameIndex ?? overlay.retainedInFrameIndex;
  const painted = frames.get(paintIndex);
  const current = frames.get(captureIndex);
  if (model.mode !== 'attached' || overlay.reason !== null || !integer(paintIndex) || !integer(captureIndex) ||
      paintIndex > captureIndex || !painted || !current || painted.row.frame.source.foreground !== true ||
      ![painted, current].every(({ table }) => table.runId === model.runId && table.matchId === model.matchId &&
        table.state?.observation === 'table') ||
      painted.row.frame.source.version !== current.row.frame.source.version ||
      !same(painted.row.frame.board, current.row.frame.board) ||
      (model.frameIndex === null && (model.blockedReason !== 'window-not-foreground' ||
        current.row.frame.source.foreground !== false || overlay.captureExcluded !== true)) ||
      (model.frameIndex !== null && model.status !== 'table') ||
      (captureIndex > paintIndex && (overlay.retainedInFrameIndex !== captureIndex ||
        current.row.frame.overlayVisible !== true))) return null;
  const regions = captionRegions(overlay, painted.row.frame.board);
  return regions && { painted, current, regions };
}

function inspectDisplay(rows, frames, errors) {
  const bound = [];
  const eventHistory = new Map();
  let lastAt = -Infinity;
  let lastSource = -Infinity;
  let lastFrame = -1;
  for (const [index, record] of rows.entries()) {
    const model = record?.model;
    const availableAt = time(model?.availableAt);
    if (record?.type !== 'display' || !model || !Number.isFinite(availableAt) || availableAt < lastAt ||
        !Number.isFinite(model.sourceTimeMs) || model.sourceTimeMs < 0 || model.sourceTimeMs < lastSource ||
        !['side', 'attached'].includes(model.mode) || typeof model.autoEnabled !== 'boolean' ||
        !Array.isArray(model.events) || model.frameIndex !== null && (!integer(model.frameIndex) || model.frameIndex < lastFrame)) {
      errors.push('Display row ' + (index + 1) + ' has inconsistent time, order, or shape.');
      continue;
    }
    lastAt = availableAt;
    lastSource = model.sourceTimeMs;
    const source = frames.get(model.frameIndex);
    const nativeOverlay = model.overlay?.visible === true ? seatOverlaySource(model, frames) : null;
    if (model.frameIndex === null ? !hasOnlyUnknownBoard(model)
      : !source || !bindsFrame(model, source)) {
      errors.push('Display row ' + (index + 1) + ' does not bind to its own capture, advice or public evidence.');
      continue;
    }
    lastFrame = model.frameIndex ?? nativeOverlay?.current.row.frame.index ?? lastFrame;
    if (model.overlay?.visible === true && !nativeOverlay)
      errors.push('Display row ' + (index + 1) + ' does not show exactly three in-scope native seat captions.');
    const previousEventCount = eventHistory.size;
    if (model.events.length < previousEventCount) {
      errors.push('Display row ' + (index + 1) + ' removed prior timeline evidence.');
    } else for (const [offset, event] of model.events.entries()) {
      const expected = model.events.length - offset;
      const prior = eventHistory.get(expected);
      const eventFrame = frames.get(event?.frameIndex);
      if (event?.id !== expected || !id(event.type) || !id(event.label) || !Number.isFinite(event.timeMs) ||
          event.timeMs < 0 || event.timeMs > model.sourceTimeMs + 1 ||
          event.frameIndex !== null && (!integer(event.frameIndex) || event.frameIndex > lastFrame || !eventFrame ||
            event.timeMs + 1 < eventFrame.table.source.timeMs) ||
          prior && !same(event, prior.event) || !prior && expected <= previousEventCount) {
        errors.push('Display row ' + (index + 1) + ' has altered, reordered, or future timeline evidence at event ' + expected + '.');
        break;
      }
      if (!prior) eventHistory.set(expected, { event, model });
    }
    if (source) bound.push({ model, ...source, nativeOverlay });
  }
  if (!bound.length) errors.push('No recorded model is bound to a Windows capture.');
  return { bound, events: [...eventHistory.values()].sort((a, b) => a.event.id - b.event.id) };
}

function browserSlots(row) {
  const details = row.details;
  if (details?.wait !== 'your-discard' || String(details.activeSeat) !== '0' ||
      !Array.isArray(details.discardSlots) || details.discardSlots.length !== details.discardable ||
      details.discardSlots.length === 0 || details.discardSlots.length > 17) return null;
  const slots = new Map();
  for (const spot of details.discardSlots) {
    if (!integer(spot.slot) || spot.slot < 0 || spot.slot > 16 || !integer(spot.face) || !faces[spot.face]) return null;
    slots.set('web-tile-' + (spot.slot + 1), faces[spot.face]);
  }
  return slots.size === details.discardSlots.length ? slots : null;
}

function legalWindow(tableRows, step) {
  let slots = null;
  let opening = null;
  for (const row of tableRows.slice(0, step.clickSeq - 1)) {
    if (row.round !== step.round || row.turn !== step.turn || row.type !== 'ui.state') continue;
    const updated = browserSlots(row);
    if (!same(slots, updated)) opening = updated ? row : null;
    slots = updated;
  }
  return opening && { slots, opening };
}

function boundGuard(frame, regions, images) {
  if (!imagePath.test(frame.image)) return null;
  const rgbFile = images.get(frame.image);
  const { width, height } = frame.source;
  const header = Buffer.from('P6\n' + width + ' ' + height + '\n255\n');
  if (!regions || !Buffer.isBuffer(rgbFile) || rgbFile.length !== header.length + width * height * 3 ||
      !rgbFile.subarray(0, header.length).equals(header) ||
      createHash('sha256').update(rgbFile).digest('hex') !== frame.sha256) return null;
  const hash = createHash('sha256');
  for (const [x, y, widthPx, heightPx] of regions) {
    for (let line = y; line < y + heightPx; line++) {
      const at = header.length + (line * width + x) * 3;
      hash.update(rgbFile.subarray(at, at + widthPx * 3));
    }
  }
  return hash.digest('base64');
}

function captionRegions(overlay, board) {
  const markers = overlay.presentation;
  if (!rectangle(board) || !Array.isArray(markers) || markers.length !== 3 || overlay.markers !== markers.length ||
      new Set(markers.map(mark => mark?.anchor)).size !== markers.length) return null;
  const [x, y, width, height] = board;
  const regions = [];
  for (const [index, mark] of markers.entries()) {
    if (mark?.index !== index || mark.role !== 'seat' || !Object.hasOwn(captionBoxes, mark.anchor)) return null;
    const [left, top, w, h] = captionBoxes[mark.anchor];
    const region = [x + Math.round(left * width), y + Math.round(top * height),
      Math.round(w * width), Math.round(h * height)];
    if (!inside(board, region) || !same(region, [mark.labelX, mark.labelY, mark.labelWidth, mark.labelHeight]) ||
        mark.x !== region[0] + 2 || mark.y !== region[1] + 2) return null;
    regions.push(region);
  }
  return regions;
}

function presentationFor(entry, expected, request, outcome, images) {
  const { model, row, table, nativeOverlay } = entry;
  const { decision, overlay } = model;
  if (!decision || !nativeOverlay ||
      model.roundId !== request.intent.roundId || model.turnId !== request.intent.turnId ||
      model.runId !== request.intent.runId || model.frameIndex > request.intent.frameIndex ||
      !integer(overlay.presentedTickMs) || overlay.presentedTickMs < 0 || overlay.presentedTickMs > outcome.action.tickMs ||
      model.events.some(event => event.type === 'action-sent' && event.actionId === request.intent.intentId)) return null;
  const selected = decision.candidates.find(item => item.slotId === decision.recommendedSlotId);
  if (!selected || expected.slots.size !== decision.candidates.length ||
      new Set(decision.candidates.map(candidate => candidate.slotId)).size !== expected.slots.size ||
      decision.candidates.some(candidate => candidate.legal !== 'valid' || expected.slots.get(candidate.slotId) !== candidate.tile) ||
      selected.tile !== request.intent.tile || !same(selected.bounds, request.intent.bounds)) return null;
  const openedAt = time(expected.opening.at);
  const availableAt = time(model.availableAt);
  const adviceDeadline = Math.min(table.turn.eligibleSinceMs + limits, table.turn.deadlineAtMs ?? Infinity);
  const paintFrame = nativeOverlay.painted.row.frame;
  const paintAgeMs = overlay.confirmedAtMs - paintFrame.observedAtMs;
  if (!Number.isFinite(paintAgeMs) || paintAgeMs < 0 || paintAgeMs >= 850 ||
      time(paintFrame.observedAt) + paintAgeMs > availableAt + 1 ||
      time(row.frame.observedAt) < openedAt || availableAt < openedAt || availableAt > openedAt + limits ||
      availableAt > time(request.at) + 1 ||
      row.frame.observedAtMs + availableAt - time(row.frame.observedAt) >= adviceDeadline) return null;
  const digest = boundGuard(paintFrame, nativeOverlay.regions, images);
  if (!digest || overlay.pixelGuardRgbSha256Base64 !== digest) return null;
  return { frameIndex: model.frameIndex, overlayFrameIndex: paintFrame.index, compositorTickMs: overlay.presentedTickMs,
    availableAt: model.availableAt, frameSha256: row.frame.sha256, overlayFrameSha256: paintFrame.sha256, guardSha256Base64: digest,
    latencyMs: Math.ceil(availableAt - openedAt), seatLabelCount: nativeOverlay.regions.length, nativeTileMarkerCount: 0,
    candidateCount: decision.candidates.length };
}

function visualRackDiscard(frames, step, evidence, before, current, outcome) {
  const first = frames.get(evidence.firstFrameIndex);
  const own = source => source?.table.state?.seats?.find(seat => seat.position === 'bottom');
  const start = own(before);
  const next = own(first);
  const later = own(current);
  const handKnown = seat => Array.isArray(seat?.hand) && seat.hand.every(tile => faces.includes(tile));
  const startedAt = time(outcome.at);
  const end = time(current.row.frame.observedAt);
  const begin = time(first?.row.frame.observedAt);
  if (evidence.tile !== step.tile || !before.table.roundId || !first || first.row.frame.index <= step.frameIndex ||
      current.row.frame.index !== first.row.frame.index + 1 || ![startedAt, begin, end].every(Number.isFinite) ||
      begin < startedAt || end < begin || end > startedAt + limits ||
      before.table.turn?.canDiscard !== true || ![first, current].every(source => source.table.roundId === before.table.roundId &&
        source.table.state?.observation === 'table' && source.table.turn?.canDiscard !== true) ||
      ![start, next, later].every(handKnown) || !Array.isArray(start.melds) ||
      !same(next.melds, start.melds) || !same(later.melds, start.melds) ||
      start.hand.length !== before.table.turn.candidateSlots?.length) return false;
  const remaining = start.hand.slice();
  const tile = remaining.indexOf(step.tile);
  if (tile < 0) return false;
  remaining.splice(tile, 1);
  remaining.sort();
  return same(remaining, [...next.hand].sort()) && same(remaining, [...later.hand].sort());
}

function visualEffect(frames, step, entry, before, outcome) {
  const current = frames.get(entry.event.frameIndex);
  if (!current || !before || current.row.frame.index <= step.frameIndex) return false;
  const { row, table } = current;
  const priorFamily = before.row.view?.family;
  const family = row.view?.family;
  const pressed = row.view?.controls?.some(control => control.action === 'cancel-ting' && control.state === 'enabled');
  const groups = data => data.table.state?.seats?.find(seat => seat.position === 'bottom')?.melds?.length;
  const grew = integer(groups(before)) && integer(groups(current)) && groups(current) > groups(before);
  switch (step.kind) {
    case 'discard': return entry.event.evidence?.kind === 'own-rack-delta'
      ? visualRackDiscard(frames, step, entry.event.evidence, before, current, outcome)
      : row.events.some(event => event.type === 'discard' && event.roundId === before.table.roundId &&
      event.source?.frameIndex === row.frame.index && event.discard?.position === 'bottom' && event.discard.tile === step.tile);
    case 'open-table': case 'next-round': return family === 'start' && family !== priorFamily;
    case 'start': return family === 'table' && family !== priorFamily;
    case 'back': return priorFamily === 'variants' && family === 'claim';
    case 'pass': return ['claim', 'win-choice', 'variants'].includes(priorFamily) && family === 'table';
    case 'chi': return family === 'variants' || grew;
    case 'peng': case 'kong': case 'chi-option': return grew;
    case 'hu': return table.state?.settlement?.outcome === 'win' && table.state.settlement.winner === 'bottom';
    case 'ting': return pressed === true;
    case 'cancel-ting': return family === 'table' && pressed === false;
    default: return false;
  }
}

export function verifyPracticeBoardDisplay({ tableRows, nativeRows, displayRows, cursorSamples, images }) {
  const native = verifyNativePractice({ tableRows, nativeRows, cursorSamples, images });
  const errors = [];
  const frames = framesIn(nativeRows, errors);
  const display = inspectDisplay(displayRows, frames, errors);
  const presentationErrors = [];
  const timelineErrors = [];
  const requests = new Map(nativeRows.filter(row => row?.type === 'action-intent').map(row => [row.intent?.intentId, row]));
  const outcomes = new Map(nativeRows.filter(row => row?.type === 'action-outcome').map(row => [row.action?.intentId, row]));
  const rowsByTurn = new Map();
  for (const entry of display.bound) {
    const turn = entry.model.turnId;
    if (!rowsByTurn.has(turn)) rowsByTurn.set(turn, []);
    rowsByTurn.get(turn).push(entry);
  }

  const presentations = [];
  const acknowledged = [];
  const actedDiscards = native.steps.filter(step => step.kind === 'discard');
  for (const step of native.steps) {
    const request = requests.get(step.intentId);
    const outcome = outcomes.get(step.intentId);
    if (!request || !outcome) {
      timelineErrors.push('Native step ' + step.stepId + ' has no paired intent and outcome.');
      continue;
    }
    const effect = tableRows[step.effectSeq - 1];
    const relevant = display.events.filter(({ event }) => event.actionId === step.intentId);
    const sent = relevant.filter(({ event }) => event.type === 'action-sent');
    const confirmed = relevant.filter(({ event }) => event.type === 'action-confirmed');
    const sentRecord = sent[0];
    const ack = confirmed[0];
    const label = step.kind === 'discard' ? '打出' + (winds[step.tile] ?? step.tile[0] + suits[step.tile[1]])
      : controlLabels[step.kind];
    if (sent.length !== 1 || sentRecord.event.frameIndex !== step.frameIndex || sentRecord.model.frameIndex !== step.frameIndex ||
        sentRecord.model.action?.id !== step.intentId || sentRecord.model.action?.status !== 'sent' ||
        sentRecord.model.action.label !== label || sentRecord.event.label !== 'Windows 已送出 · ' + label ||
        sentRecord.model.autoEnabled !== true || sentRecord.model.decision != null || sentRecord.model.overlay?.visible !== false ||
        time(sentRecord.model.availableAt) < time(outcome.at)) {
      timelineErrors.push('Native step ' + step.stepId + ' lacks a causal display entry for sent input.');
    } else if (confirmed.length !== 1 || ack.event.id <= sentRecord.event.id || ack.model.frameIndex !== ack.event.frameIndex ||
        ack.event.label !== '畫面確認 · ' + label ||
        time(ack.model.availableAt) < time(effect?.at) || !visualEffect(frames, step, ack, frames.get(step.frameIndex), outcome)) {
      timelineErrors.push('Native step ' + step.stepId + ' lacks a later visual effect matching its independent table result.');
    } else {
      acknowledged.push({ stepId: step.stepId, kind: step.kind, sentFrame: step.frameIndex, confirmedFrame: ack.event.frameIndex,
        sentEvent: sentRecord.event.id, confirmedEvent: ack.event.id, clickSeq: step.clickSeq, effectSeq: step.effectSeq,
        ...(ack.event.evidence?.kind === 'own-rack-delta' && { visualEvidence: ack.event.evidence }) });
    }
    if (step.kind !== 'discard') continue;
    const expected = legalWindow(tableRows, step);
    const presented = expected ? (rowsByTurn.get(request.intent.turnId) ?? [])
      .map(entry => presentationFor(entry, expected, request, outcome, images)).find(Boolean) : null;
    if (!presented) presentationErrors.push('Native discard ' + step.stepId +
      ' lacks on-time monitor advice for its exact click and independently legal slots, or guarded native seat captions.');
    else presentations.push({ stepId: step.stepId, tile: step.tile, clickFrame: step.frameIndex,
      openingSeq: expected.opening.seq, ...presented });
  }

  for (const { event } of display.events) {
    if (['action-sent', 'action-confirmed'].includes(event.type) && !native.steps.some(step => step.intentId === event.actionId)) {
      timelineErrors.push('Display event ' + event.id + ' reports an operation without verified native input.');
    }
    if (event.type === 'action-held') {
      const held = outcomes.get(event.actionId);
      if (held?.action?.performed !== false || !['refused', 'unconfirmed'].includes(held.action.inputStatus) ||
          held.frame?.index !== event.frameIndex) {
        timelineErrors.push('Display event ' + event.id + ' reports an unmatched refused action.');
      }
    }
  }
  for (const settlement of native.settlements ?? []) {
    if (!display.events.some(({ event }) => event.type === 'settlement' && event.roundId === settlement.roundId &&
        event.frameIndex === settlement.frameIndex))
      timelineErrors.push('Visible settlement for ' + settlement.roundId + ' is missing from the display timeline.');
  }

  const modeSamples = {};
  for (const { model } of display.bound) modeSamples[model.mode] = (modeSamples[model.mode] ?? 0) + 1;
  const status = (count, problems) => !count ? 'missing' : problems.length ? 'failed' : 'passed';
  const checks = {
    captureBinding: status(display.bound.length, errors),
    verifiedNativeRound: native.passed ? 'passed' : 'failed',
    compositorTiming: status(actedDiscards.length, presentationErrors),
    actionTimeline: status(native.steps.length, timelineErrors),
  };
  return {
    version: 1, source: 'windows-physical-board-display', passed: Object.values(checks).every(value => value === 'passed'),
    checks, models: displayRows.length, boundModels: display.bound.length, timelineEvents: display.events.length,
    modeSamples, confirmedActions: acknowledged, displayPresentations: presentations,
    worstPresentationMs: presentations.length ? Math.max(...presentations.map(item => item.latencyMs)) : null,
    native, errors: [...errors, ...presentationErrors, ...timelineErrors],
  };
}

async function main() {
  const { values } = parseArgs({ options: { run: { type: 'string' }, table: { type: 'string' },
    cursor: { type: 'string' }, report: { type: 'string' }, help: { type: 'boolean' } } });
  const usage = 'Usage: node scripts/verify-phase3-board-display.mjs --run <recording-dir> --table <engine.ndjson> --cursor <cursor.ndjson> [--report <file.json>]';
  if (values.help) return console.log(usage);
  if (![values.run, values.table, values.cursor].every(id)) throw new Error(usage);
  const directory = resolve(values.run);
  const files = await Promise.all([values.table, join(directory, 'frames.ndjson'), join(directory, 'display.ndjson'), values.cursor]
    .map(async path => {
      try { return { rows: parseNdjson(await readFile(path, 'utf8'), path) }; }
      catch (error) { return { problem: error.message, missing: error.code === 'ENOENT', path }; }
    }));
  const images = { get(path) {
    if (!imagePath.test(path)) return null;
    try { return readFileSync(join(directory, path)); }
    catch (error) { if (error.code !== 'ENOENT') throw error; return null; }
  } };
  const problems = files.filter(file => file.problem);
  const unavailable = problems.some(file => file.missing) ? 'missing' : 'failed';
  const [tableRows, nativeRows, displayRows, cursorSamples] = files.map(file => file.rows);
  const report = problems.length ? { version: 1, source: 'windows-physical-board-display', passed: false,
    checks: { captureBinding: unavailable, verifiedNativeRound: unavailable, compositorTiming: unavailable, actionTimeline: unavailable },
    missingEvidence: problems.filter(file => file.missing).map(file => file.path), errors: problems.map(file => file.problem) }
    : verifyPracticeBoardDisplay({ tableRows, nativeRows, displayRows, cursorSamples, images });
  const summary = JSON.stringify({ ...report, run: directory, table: resolve(values.table), cursor: resolve(values.cursor) }, null, 2);
  if (values.report) await writeFile(values.report, summary + '\n', { flag: 'wx' });
  console.log(summary);
  if (!report.passed) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main().catch(error => { console.error(error.message); process.exitCode = 1; });
