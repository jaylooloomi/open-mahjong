import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { verifyPracticeBoardDisplay } from '../scripts/verify-phase3-board-display.mjs';
import { createOpponentWaitTracker } from '../src/phase2/phase2-opponent-waits.mjs';

const wall = 1770000000000;
const stamp = ms => new Date(wall + ms).toISOString();
const hash = (bytes, format) => createHash('sha256').update(bytes).digest(format);
const geometry = { width: 784, height: 784, left: 40, top: 30, processId: 12, version: 'window', foreground: true };
const board = [0, 0, 784, 784];
const window = { handle: 98, processId: 12, region: { x: 0, y: 0, width: 784, height: 784 }, geometryVersion: geometry.version };
const positions = ['bottom', 'left', 'top', 'right'];
const unknown = { groups: [], basis: 'unknown', status: 'unknown', evidenceCount: 0 };
const tileBounds = [149, 711, 28, 38];

function fixture({ rackFallback = false, retainedCaptions = false } = {}) {
  const tableRows = [];
  const nativeRows = [{ type: 'native.start', source: 'windows-physical-practice', at: stamp(0) }];
  const displayRows = [];
  const images = new Map();
  const rgb = Buffer.alloc(784 * 784 * 3, 32);
  const ppm = Buffer.concat([Buffer.from('P6\n784 784\n255\n'), rgb]);
  const cursorSamples = Array.from({ length: 10 }, (_, index) => ({ t: wall + index * 50, m: false }));
  const history = [];
  const identities = { runId: 'sample-run', matchId: 'sample-match' };
  function table(type, at, round = null, turn = null, details = {}) {
    tableRows.push({ type, at: stamp(at), round, turn, seq: tableRows.length + 1, session: 'practice', details });
  }
  function capture(index, observed, logged, family, roundId, turnId) {
    const frame = { index, source: geometry, board, image: 'frames/' + index + '.ppm', sha256: hash(ppm, 'hex'),
      observedAt: stamp(observed), observedAtMs: observed };
    images.set(frame.image, ppm);
    const message = { ...identities, type: 'table', roundId, turnId, source: { timeMs: observed, frameIndex: index },
      observedAtMs: observed, availableAtMs: observed + 1,
      turn: { selfSeat: 'bottom' },
      state: { observation: family === 'start' || family === 'menu' ? 'unknown' : family, issues: [],
        seats: positions.map(position => ({ position, hand: null, melds: null, discards: null })) } };
    return { type: 'frame', at: stamp(logged), frame, view: { family }, events: [message], decision: null };
  }
  function note(type, label, at, source, extra = {}) {
    history.push({ id: history.length + 1, type, label, timeMs: at, frameIndex: source.frame.index,
      roundId: source.events.at(-1).roundId, ...extra });
  }
  function display(source, at, options = {}) {
    const { frame, events } = source;
    const { roundId, turnId, state } = events.at(-1);
    const row = { type: 'display', model: { ...identities, roundId, turnId, status: state.observation,
      width: 784, height: 784, board, frameIndex: frame.index, frameTimeMs: frame.observedAtMs,
      sourceTimeMs: at, availableAt: stamp(at), geometryVersion: geometry.version, mode: 'attached', autoEnabled: true,
      seats: state.seats.map(seat => ({ position: seat.position, hand: seat.hand, melds: seat.melds,
        discardCount: seat.discards?.length ?? null, ...unknown })), publicView: unknown,
      decision: null, overlay: { visible: false, markers: 0 }, action: null,
      events: [...history].reverse().map(event => ({ ...event })), ...options } };
    displayRows.push(row);
    return row.model;
  }
  function press(source, { action, label, name, intentAt, clickAt, reported, tick, round, turn, bounds, tile }) {
    const { frame } = source;
    const id = 'input-' + frame.index;
    const point = { x: bounds[0] + Math.floor(bounds[2] / 2), y: bounds[1] + Math.floor(bounds[3] / 2) };
    const screenPoint = { x: point.x + geometry.left, y: point.y + geometry.top };
    const identity = { ...identities, intentId: id, stepId: 'step-' + frame.index,
      roundId: source.events.at(-1).roundId ?? 'opening', turnId: source.events.at(-1).turnId ?? 'control',
      frameIndex: frame.index, clickMode: 'window', ...(tile ? { tile } : { control: action }) };
    nativeRows.push({ type: 'action-intent', at: stamp(intentAt), intent: { ...identity, bounds,
      clientPoint: point, screenPoint, window, rgbSha256Base64: hash(rgb, 'base64'), untilTickMs: tick + 20 } }, source,
    { type: 'action-outcome', at: stamp(reported), frame,
      action: { ...identity, performed: true, inputStatus: 'sent', screenPoint, geometryVersion: geometry.version, tickMs: tick } });
    table('ui.click', clickAt, round, turn, { trusted: true, label, boardSize: [784, 784], boardPoint: [point.x, point.y],
      ...(tile && { slot: 0, face: 10, wait: 'your-discard', selectable: true }) });
    note('action-sent', 'Windows 已送出 · ' + name, reported + 1, source, { actionId: id });
    display(source, reported + 1, { action: { id, label: name, status: 'sent' } });
    return id;
  }
  function acknowledge(id, label, source, at, options, evidence) {
    note('action-confirmed', '畫面確認 · ' + label, source.frame.observedAtMs, source,
      { actionId: id, ...(evidence && { evidence }) });
    display(source, at, options);
  }

  table('session.start', 1, null, null, { requestedSeed: 11427 });
  const menu = capture(0, 100, 116, 'menu', null, null);
  const opened = press(menu, { action: 'open-table', label: '我要打麻將！', name: '開桌', intentAt: 105,
    clickAt: 110, reported: 119, tick: 100, round: null, turn: null, bounds: [100, 100, 1, 1] });
  table('round.start', 120, 1);
  const start = capture(1, 130, 142, 'start', 'round-1', null);
  acknowledge(opened, '開桌', start, 131);
  const started = press(start, { action: 'start', label: '開始', name: '開始', intentAt: 135,
    clickAt: 139, reported: 144, tick: 130, round: 1, turn: null, bounds: [150, 150, 1, 1] });
  table('turn.start', 145, 1, 1, { seat: 0 });
  table('discard.wait', 146, 1, 1, { seat: 0 });
  table('ui.state', 150, 1, 1, { wait: 'your-discard', activeSeat: '0', discardable: 2,
    discardSlots: [{ slot: 0, face: 10 }, { slot: 1, face: 16 }] });
  const turnId = 'round-1/turn-1';
  const priorPaint = retainedCaptions ? capture(2, 153, 155, 'table', 'round-1', null) : null;
  if (priorPaint) nativeRows.push(priorPaint);
  const dealIndex = retainedCaptions ? 3 : 2;
  const deal = capture(dealIndex, 160, 176, 'table', 'round-1', turnId);
  if (priorPaint) deal.frame.overlayVisible = true;
  const current = deal.events.at(-1);
  current.turn = { selfSeat: 'bottom', activeSeat: 'bottom', canDiscard: true, eligibleSinceMs: 160, deadlineAtMs: 5160,
    candidateSlots: [{ id: 'web-tile-1', tile: '2m', bounds: tileBounds }, { id: 'web-tile-2', tile: '8m', bounds: [178, 711, 28, 38] }] };
  if (rackFallback) Object.assign(current.state.seats[0], { hand: ['2m', '8m'], melds: [] });
  acknowledge(started, '開始', deal, 161);
  deal.decision = { ...identities, sourceFrameIndex: dealIndex, roundId: 'round-1', turnId, geometryVersion: 'window',
    sourceTimeMs: 160, basedOnAvailableAtMs: 161, computedAtMs: 162,
    candidates: current.turn.candidateSlots.map(slot => ({ slotId: slot.id, tile: slot.tile, legal: 'valid',
      offense: null, dealInRisk: null, nextSeatImpact: null, reasons: ['光學辨識的合法牌位'] })),
    recommendedSlotId: 'web-tile-1', recommendations: { balanced: null, attack: 'web-tile-1', defense: null } };
  const decision = { ...deal.decision, eligible: true,
    candidates: deal.decision.candidates.map((candidate, index) => ({ ...candidate, waits: null, bounds: current.turn.candidateSlots[index].bounds })) };
  const captions = [['left', 94, 180, 227, 34], ['top', 282, 110, 220, 34], ['right', 463, 180, 227, 34]];
  const bytes = captions.reduce((total, [, , , width, height]) => total + width * height * 3, 0);
  const markers = captions.map(([anchor, labelX, labelY, labelWidth, labelHeight], index) => ({
    index, role: 'seat', anchor, x: labelX + 2, y: labelY + 2, labelX, labelY, labelWidth, labelHeight,
  }));
  const overlay = { visible: true, markers: 3, frameIndex: priorPaint?.frame.index ?? dealIndex,
    confirmedAtMs: priorPaint ? 154 : 164, presentedTickMs: 190, reason: null,
    ...(priorPaint && { retainedInFrameIndex: dealIndex }),
    pixelGuardRgbSha256Base64: hash(Buffer.alloc(bytes, 32), 'base64'), presentation: markers };
  const presented = display(deal, 165, { decision, overlay });
  const discarded = press(deal, { name: '打出2萬', intentAt: 170, clickAt: 174, reported: 178, tick: 190,
    round: 1, turn: 1, bounds: tileBounds, tile: '2m' });
  table('discard', 180, 1, 1, { seat: 0, face: 10 });
  const discardedIndex = dealIndex + 1;
  const shownDiscard = capture(discardedIndex, 185, 186, 'table', 'round-1', turnId);
  nativeRows.push(shownDiscard);
  let settledIndex = discardedIndex + 1;
  if (rackFallback) {
    const again = capture(discardedIndex + 1, 189, 190, 'table', 'round-1', turnId);
    for (const row of [shownDiscard, again]) {
      Object.assign(row.events.at(-1).state.seats[0], { hand: ['8m'], melds: [] });
      row.events.at(-1).turn.canDiscard = false;
    }
    nativeRows.push(again);
    display(shownDiscard, 186);
    acknowledge(discarded, '打出2萬', again, 190, {}, { kind: 'own-rack-delta', tile: '2m', firstFrameIndex: discardedIndex });
    settledIndex++;
  } else {
    shownDiscard.events.unshift({ ...identities, type: 'discard', roundId: 'round-1', turnId,
      source: { frameIndex: discardedIndex, timeMs: 185 }, discard: { id: 'fixture-discard-1', position: 'bottom', tile: '2m' } });
    const waitTracker = createOpponentWaitTracker();
    const updates = nativeRows.flatMap(row => row.events ?? []).map(waitTracker.observe).filter(Boolean);
    const { evidenceCount, waitGroups } = updates.at(-1).selfRead;
    const publicView = { evidenceCount, basis: waitGroups.basis, status: waitGroups.basis,
      groups: waitGroups.groups.map(({ id, tiles, share }) => ({ id, tiles, probability: share })) };
    acknowledge(discarded, '打出2萬', shownDiscard, 186, { publicView });
  }
  table('round.draw', 197, 1, 1, { remaining: 0 });
  const settled = capture(settledIndex, 211, 212, 'settlement', 'round-1', turnId);
  settled.events.at(-1).state.settlement = { outcome: 'draw', winner: null };
  settled.events.unshift({ ...identities, type: 'settlement', roundId: 'round-1', turnId,
    source: { frameIndex: settledIndex, timeMs: 211 }, settlement: { id: 'fixture-draw', outcome: 'draw' } });
  nativeRows.push(settled, { type: 'native.end', at: stamp(220) });
  note('settlement', '流局結算', 211, settled);
  display(settled, 212);
  return { tableRows, nativeRows, displayRows, cursorSamples, images, presented };
}

test('binds full monitor advice, only three compositor captions, trusted clicks and later display effects', () => {
  const result = verifyPracticeBoardDisplay(fixture());
  assert.equal(result.passed, true, JSON.stringify(result));
  assert.deepEqual(result.confirmedActions.map(action => action.kind), ['open-table', 'start', 'discard']);
  assert.equal(result.worstPresentationMs, 15);
  assert.equal(result.displayPresentations[0].candidateCount, 2);
  assert.equal(result.displayPresentations[0].seatLabelCount, 3);
  assert.equal(result.displayPresentations[0].nativeTileMarkerCount, 0);
  assert.equal(result.displayPresentations[0].compositorTickMs, 190);
});

test('rejects a missing compositor receipt even when decision, click and settlement pass independently', () => {
  const evidence = fixture();
  evidence.presented.overlay.visible = false;
  const result = verifyPracticeBoardDisplay(evidence);
  assert.equal(result.native.passed, true);
  assert.equal(result.checks.compositorTiming, 'failed');
  assert.equal(result.passed, false);
});

test('accepts a native caption receipt retained across turns only with current capture evidence', () => {
  const evidence = fixture({ retainedCaptions: true });
  const result = verifyPracticeBoardDisplay(evidence);
  assert.equal(result.passed, true, JSON.stringify(result.errors));
  assert.deepEqual(result.displayPresentations.map(({ frameIndex, overlayFrameIndex }) => [frameIndex, overlayFrameIndex]), [[3, 2]]);
  evidence.nativeRows.find(row => row.type === 'frame' && row.frame.index === 3).frame.overlayVisible = false;
  assert.equal(verifyPracticeBoardDisplay(evidence).checks.compositorTiming, 'failed');
});

test('rejects mismatched pixel guards, future presentations and incorrect marker geometry', () => {
  for (const change of [
    overlay => { overlay.pixelGuardRgbSha256Base64 = 'wrong'; },
    overlay => { overlay.confirmedAtMs = 180; },
    overlay => { overlay.presentedTickMs = 191; },
    overlay => { overlay.presentation[2].x += 1; },
    overlay => { overlay.presentation[2].labelY = 705; },
    overlay => { overlay.presentation[2].anchor = 'bottom'; },
    overlay => { overlay.presentation.push({ index: 3, role: 'tile' }); overlay.markers = 4; },
  ]) {
    const evidence = fixture();
    change(evidence.presented.overlay);
    const result = verifyPracticeBoardDisplay(evidence);
    assert.equal(result.native.passed, true);
    assert.equal(result.checks.compositorTiming, 'failed');
  }
});

test('rejects mismatched advice, hidden opponent tiles and forged public groups', () => {
  for (const change of [
    model => { model.decision.candidates[1].tile = '2m'; },
    model => { model.seats[1] = { ...model.seats[1], hand: ['2m'] }; },
    model => { model.publicView = { ...model.publicView, groups: [{ id: 'fake', tiles: ['1p'], probability: 1 }] }; },
  ]) {
    const evidence = fixture();
    change(evidence.presented);
    assert.equal(verifyPracticeBoardDisplay(evidence).checks.captureBinding, 'failed');
  }
});

test('a trusted click cannot prove the displayed confirmation without later visual evidence', () => {
  const evidence = fixture();
  const followup = evidence.nativeRows.find(row => row.type === 'frame' && row.frame.index === 3);
  followup.events.shift();
  const result = verifyPracticeBoardDisplay(evidence);
  assert.equal(result.native.passed, true);
  assert.equal(result.checks.actionTimeline, 'failed');
  assert.equal(result.passed, false);
});

test('native input dispatch may be displayed before the browser handles the queued click', () => {
  const evidence = fixture();
  evidence.tableRows.find(row => row.type === 'ui.click' && row.details.selectable).at = stamp(180);
  evidence.tableRows.find(row => row.type === 'discard').at = stamp(181);
  assert.equal(verifyPracticeBoardDisplay(evidence).passed, true);
});

test('two later complete rack images can confirm only the same exact tile loss and closed own window', () => {
  const accepted = verifyPracticeBoardDisplay(fixture({ rackFallback: true }));
  assert.equal(accepted.passed, true, JSON.stringify(accepted.errors));
  assert.deepEqual(accepted.confirmedActions.at(-1).visualEvidence,
    { kind: 'own-rack-delta', tile: '2m', firstFrameIndex: 3 });
  for (const change of [
    ({first}) => { first.turn.canDiscard = true; },
    ({first}) => { first.state.seats[0].hand = ['1s']; },
    ({first}) => { first.state.seats[0].melds = [['1s', '1s', '1s']]; },
    ({first}) => { first.roundId = 'round-2'; },
    ({event}) => { event.evidence.firstFrameIndex = 4; },
  ]) {
    const evidence = fixture({ rackFallback: true });
    const first = evidence.nativeRows.find(row => row.type === 'frame' && row.frame.index === 3).events.at(-1);
    const event = evidence.displayRows.find(row => row.model.frameIndex === 4).model.events[0];
    change({first,event});
    assert.equal(verifyPracticeBoardDisplay(evidence).checks.actionTimeline, 'failed');
  }
});
