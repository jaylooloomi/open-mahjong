import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { verifyNativePractice } from '../scripts/phase3-verify-native.mjs';
import { practiceControlGuardRegions } from '../src/phase3/practice-pixel-guard.mjs';

const wallTime = 1765000000000;
const iso = milliseconds => new Date(milliseconds).toISOString();
const sha = (data, encoding) => createHash('sha256').update(data).digest(encoding);

function fixture({ draw = false, nextRound = true } = {}) {
  const tableRows = [];
  const nativeRows = [{ type: 'native.start', source: 'windows-physical-practice', at: iso(wallTime) }];
  const images = new Map();
  let frameIndex = 5;
  let timestamp = wallTime + 100;
  let round = null;
  let turn = null;
  function table(type, details = {}) {
    const row = { session: 'test-table', seq: tableRows.length + 1, at: iso(timestamp++), round, turn, type, details };
    tableRows.push(row);
    return row;
  }
  function picture() {
    const source = { width: 64, height: 64, version: 'fixture-client', foreground: true, processId: 12, left: -100, top: 100 };
    const rgb = Buffer.alloc(64 * 64 * 3, frameIndex);
    const image = `frames/${frameIndex}.ppm`;
    const ppm = Buffer.concat([Buffer.from('P6\n64 64\n255\n'), rgb]);
    images.set(image, ppm);
    return { rgb, frame: { index: frameIndex, source, board: [4, 8, 40, 40], image, sha256: sha(ppm, 'hex') } };
  }
  function visibleSettlement(outcome, winner) {
    frameIndex++;
    timestamp = Math.max(timestamp, Date.parse(nativeRows.at(-1).at) + 1);
    const { frame } = picture();
    const roundId = `round-${round}`;
    const source = { frameIndex };
    nativeRows.push({ type: 'frame', at: iso(timestamp++), frame, view: { family: 'settlement' }, events: [
      { type: 'settlement', roundId, source, settlement: { outcome } },
      { type: 'table', roundId, source, state: { observation: 'settlement', settlement: { outcome, winner } } },
    ] });
  }
  function input(control, label, details = {}, settlement = null) {
    if (!control) table('ui.state', { wait: 'your-discard', activeSeat: '0', discardable: 2,
      discardSlots: [{ slot: details.slot, face: Number(details.face) }, { slot: details.slot + 1, face: 16 }] });
    timestamp += 1000;
    frameIndex += 2;
    const bounds = [6, 12, 6, 8];
    const clientPoint = { x: 9, y: 16 };
    const screenPoint = { x: -91, y: 116 };
    const region = { x: 7, y: 9, width: 64, height: 64 };
    const { rgb, frame } = picture();
    const { source } = frame;
    const roundId = round === null ? 'opening' : `round-${round}`;
    const turnId = !control ? `${roundId}/turn-1` : 'control';
    const identity = { runId: 'fixture', matchId: 'test-match', roundId, turnId,
      stepId: `step-${frameIndex}`, intentId: `intent-${frameIndex}`, frameIndex, clickMode: 'window',
      ...(control ? { control } : { tile: '2m' }) };
    nativeRows.push({ type: 'action-intent', at: iso(timestamp - 3), intent: {
      ...identity, bounds, clientPoint, screenPoint, window: { handle: 83, processId: 12, region, geometryVersion: source.version },
      untilTickMs: 78500, rgbSha256Base64: sha(rgb, 'base64'),
    } });
    const click = table('ui.click', { label, trusted: true, boardPoint: [2.5, 4], boardSize: [20, 20], ...details });
    const events = [];
    let decision = null;
    if (settlement) events.push({ type: 'table', roundId, state: { observation: 'settlement', settlement: { outcome: settlement } } });
    if (!control) {
      const slot = `web-tile-${details.slot + 1}`;
      const alternate = `web-tile-${details.slot + 2}`;
      const timeMs = timestamp - wallTime;
      frame.observedAt = iso(timestamp);
      frame.observedAtMs = timeMs;
      events.push({ type: 'table', roundId, turnId, source: { frameIndex, timeMs }, availableAtMs: timeMs + 1,
        state: { observation: 'table' }, turn: { activeSeat: 'bottom', canDiscard: true, deadlineAtMs: timeMs + 5000,
          candidateSlots: [{ id: slot, tile: identity.tile, bounds }, { id: alternate, tile: '8m', bounds: [12, 12, 6, 8] }] } });
      decision = { roundId, turnId, runId: identity.runId, matchId: identity.matchId, sourceFrameIndex: frameIndex,
        sourceTimeMs: timeMs, basedOnAvailableAtMs: timeMs + 1, computedAtMs: timeMs + 2,
        geometryVersion: source.version, recommendedSlotId: slot, recommendations: { balanced: null, attack: slot, defense: alternate },
        candidates: [{ slotId: slot, tile: identity.tile, legal: 'valid', reasons: ['Scored tile'] },
          { slotId: alternate, tile: '8m', legal: 'valid', reasons: ['Scored tile'] }] };
    }
    nativeRows.push({ type: 'frame', at: iso(timestamp + 2), frame, events, decision });
    nativeRows.push({ type: 'action-outcome', at: iso(timestamp + 3), frame, action: { ...identity, performed: true, inputStatus: 'sent', tickMs: 78450,
      geometryVersion: source.version, screenPoint } });
    return click;
  }
  table('session.start', { version: 1, requestedSeed: 11427 });
  input('open-table', '我要打麻將！');
  round = 1;
  table('round.start', { dealerWind: 0 });
  input('start', '開始');
  turn = 1;
  table('turn.start', { seat: 0 });
  table('discard.wait', { seat: 0 });
  const ourDiscardClick = input(null, undefined, { face: '10', slot: 3, selectable: true, wait: 'your-discard' });
  table('discard', { seat: 0, face: 10 });
  turn = 2;
  table('turn.start', { seat: 1 });
  table('discard', { seat: 1, face: 5 });
  table('claim.wait', { from: 1, face: 5 });
  input('pass', '過', { wait: 'claim' });
  table('claim.responses', { actions: [{ seat: 0, claim: 0 }] });
  if (draw) table('round.draw', { remaining: 0 });
  else {
    table('round.win', { winner: 1, from: null, result: { winningTile: 5 } });
    table('round.score', { adjustments: [-100, 300, -100, -100] });
  }
  visibleSettlement(draw ? 'draw' : 'win', draw ? null : 'right');
  if (nextRound) {
    input('next-round', '打下一局', {}, draw ? 'draw' : 'win');
    round = 2;
    turn = null;
    table('round.start', { dealerWind: 1 });
    input('start', '開始');
    turn = 1;
    table('turn.start', { seat: 0 });
    table('discard.wait', { seat: 0 });
    input(null, undefined, { face: '10', slot: 3, selectable: true, wait: 'your-discard' });
    table('discard', { seat: 0, face: 10 });
    table('round.draw', { remaining: 0 });
    visibleSettlement('draw', null);
  }
  nativeRows.push({ type: 'native.end', at: iso(timestamp + 100) });
  const cursorSamples = Array.from({ length: Math.ceil((timestamp - wallTime) / 50) + 10 },
    (_, index) => ({ t: wallTime + index * 50, m: false }));
  return { tableRows, nativeRows, images, cursorSamples, minimumRounds: 1, requireNextRound: nextRound, ourDiscardClick };
}

for (const draw of [false, true]) test(`verifies native opening, play, cursor, ${draw ? 'draw' : 'win'}, and next-round click`, () => {
  const result = verifyNativePractice(fixture({ draw }));
  assert.equal(result.passed, true, JSON.stringify(result.errors));
  assert.equal(result.seed, 11427);
  assert.deepEqual(result.steps.map(row => row.kind), ['open-table', 'start', 'discard', 'pass', 'next-round', 'start', 'discard']);
  assert.deepEqual(result.rounds.map(row => row.kind), [draw ? 'draw' : 'win', 'draw']);
  assert.deepEqual(result.settlements.map(row => row.roundId), ['round-1', 'round-2']);
  assert.deepEqual(result.transitions.map(({ from, to, firstTurn }) => [from, to, firstTurn]),
    [['round-1', 'round-2', 'round-2/turn-1']]);
  assert.ok(result.cursor.every(row => row.status === 'stationary'));
});

test('verifies the interleaved capture and action records from the Windows practice runner', () => {
  const evidence = fixture();
  const result = verifyNativePractice(evidence);
  assert.equal(result.passed, true, JSON.stringify(result.errors));
  const capture = evidence.nativeRows.find(row => row.type === 'frame');
  capture.frame = { ...capture.frame, image: 'frames/000001.ppm' };
  assert.match(verifyNativePractice(evidence).errors.join('\n'), /unverified frame/u);
});

test('a fixed control exercise is accepted only as native button evidence', () => {
  const evidence = fixture();
  evidence.nativeRows[0].practiceMode = 'exercise';
  assert.match(verifyNativePractice(evidence).errors.join('\n'), /cannot prove an autonomous round/u);
  assert.equal(verifyNativePractice({ ...evidence, minimumRounds: 0, requireNextRound: false }).passed, true);
});

test('verifies the exact practice discard guard inside its unchanged whole screenshot', () => {
  const evidence = fixture();
  const request = evidence.nativeRows.find(row => row.type === 'action-intent' && row.intent.tile).intent;
  const outcome = evidence.nativeRows.find(row => row.type === 'action-outcome' && row.action.tile);
  const { frame, action } = outcome;
  const rgb = Buffer.alloc(784 * 784 * 3, 42);
  const ppm = Buffer.concat([Buffer.from('P6\n784 784\n255\n'), rgb]);
  evidence.images.set(frame.image, ppm);
  frame.sha256 = sha(ppm, 'hex');
  frame.board = [0, 0, 784, 784];
  Object.assign(frame.source, { width: 784, height: 784 });
  request.window.region.width = request.window.region.height = 784;
  request.bounds = [149, 711, 27, 38];
  evidence.nativeRows.find(row => row.type === 'frame' && row.frame.index === frame.index)
    .events[0].turn.candidateSlots[0].bounds = request.bounds;
  request.clientPoint = { x: 162, y: 730 };
  request.screenPoint = action.screenPoint = { x: 62, y: 830 };
  request.rgbSha256Base64 = sha(rgb, 'base64');
  request.pixelGuard = { kind: 'practice-discard-rectangles',
    regions: [[0, 0, 784, 667], [49, 718, 35, 18], [94, 723, 596, 16], [153, 714, 19, 6]] };
  const guardedBytes = request.pixelGuard.regions.reduce((total, [, , w, h]) => total + w * h * 3, 0);
  request.pixelGuard.rgbSha256Base64 = action.pixelGuardRgbSha256Base64 = sha(Buffer.alloc(guardedBytes, 42), 'base64');
  Object.assign(evidence.ourDiscardClick.details, { boardPoint: [162, 730], boardSize: [784, 784] });
  const result = verifyNativePractice(evidence);
  assert.equal(result.passed, true, JSON.stringify(result.errors));
  action.pixelGuardRgbSha256Base64 = request.rgbSha256Base64;
  assert.match(verifyNativePractice(evidence).errors.join('\n'), /unverified frame/u);
  action.pixelGuardRgbSha256Base64 = request.pixelGuard.rgbSha256Base64;
  request.pixelGuard.regions[2][0]++;
  assert.match(verifyNativePractice(evidence).errors.join('\n'), /unverified frame/u);
});

test('recomputes the native control guard from the visible active seat and central button', () => {
  const evidence = fixture();
  const request = evidence.nativeRows.find(row => row.type === 'action-intent' && row.intent.control === 'pass').intent;
  const outcome = evidence.nativeRows.find(row => row.type === 'action-outcome' && row.action.control === 'pass');
  const { frame, action } = outcome;
  const rgb = Buffer.alloc(784 * 784 * 3, 42);
  for (let y = 691; y < 749; y++) {
    for (let x = 699; x < 747; x++) rgb.set([20, 50, 180], (y * 784 + x) * 3);
  }
  const ppm = Buffer.concat([Buffer.from('P6\n784 784\n255\n'), rgb]);
  evidence.images.set(frame.image, ppm);
  frame.sha256 = sha(ppm, 'hex');
  frame.board = [0, 0, 784, 784];
  Object.assign(frame.source, { width: 784, height: 784 });
  request.window.region.width = request.window.region.height = 784;
  request.bounds = [487, 661, 1, 1];
  request.clientPoint = { x: 487, y: 661 };
  request.screenPoint = action.screenPoint = { x: 387, y: 761 };
  request.rgbSha256Base64 = sha(rgb, 'base64');
  const guardHash = createHash('sha256').update(Buffer.alloc(667 * 784 * 3, 42))
    .update(Buffer.alloc(20 * 25 * 3, Buffer.from([20, 50, 180]))).digest('base64');
  request.pixelGuard = { kind: 'practice-control-rectangles', regions: [[0, 0, 667, 784], [714, 710, 20, 25]], rgbSha256Base64: guardHash };
  action.pixelGuardRgbSha256Base64 = guardHash;
  evidence.tableRows.find(row => row.type === 'ui.click' && row.details.label === '過').details.boardPoint = [487, 661];
  evidence.tableRows.find(row => row.type === 'ui.click' && row.details.label === '過').details.boardSize = [784, 784];
  const result = verifyNativePractice(evidence);
  assert.equal(result.passed, true, JSON.stringify(result.errors));
  request.pixelGuard.regions[0][2]--;
  assert.match(verifyNativePractice(evidence).errors.join('\n'), /unverified frame/u);
});

test('protects all of the physical ready button above the bottom pulse', () => {
  const board = { x: 0, y: 0, width: 784, height: 784 };
  assert.deepEqual(practiceControlGuardRegions(board, [338, 640, 45, 30], 'bottom'),
    [[0, 0, 784, 674], [49, 718, 35, 18], [94, 723, 596, 16]]);
  assert.equal(practiceControlGuardRegions(board, [338, 650, 45, 30], 'bottom'), null);
});

test('verifies a real chow option label with the offered tile highlighted', () => {
  const evidence = fixture();
  const request = evidence.nativeRows.find(row => row.type === 'action-intent' && row.intent.control === 'pass').intent;
  const outcome = evidence.nativeRows.find(row => row.type === 'action-outcome' && row.action.control === 'pass').action;
  request.control = outcome.control = 'chi-option';
  const click = evidence.tableRows.find(row => row.type === 'ui.click' && row.details.label === '過');
  click.details.label = '4筒「5筒」6筒';
  evidence.tableRows.find(row => row.type === 'discard' && row.details.seat === 1).details.face = 22;
  evidence.tableRows.find(row => row.type === 'claim.wait').details.face = 22;
  evidence.tableRows.find(row => row.type === 'claim.responses').details.actions[0].claim = 5;
  assert.equal(verifyNativePractice(evidence).passed, true);
  click.details.label = '456筒';
  assert.equal(verifyNativePractice(evidence).passed, true);
  for (const incorrect of ['「4筒」5筒6筒', '456萬', '466筒']) {
    click.details.label = incorrect;
    assert.match(verifyNativePractice(evidence).errors.join('\n'), /expected table or engine effect/u);
  }
});

test('declines headless, observation-only, and unreconciled native evidence', () => {
  for (const source of ['headless-practice-screenshots', 'windows-physical-practice-observation']) {
    const evidence = fixture();
    evidence.nativeRows[0].source = source;
    assert.equal(verifyNativePractice(evidence).passed, false);
  }
  const evidence = fixture();
  delete evidence.nativeRows.find(row => row.type === 'action-outcome').action.intentId;
  const result = verifyNativePractice(evidence);
  assert.equal(result.passed, false);
  assert.match(result.errors.join('\n'), /outcome without a unique intent/u);
});

test('declines synthetic browser clicks, another physical slot, and ambiguous identical matches', () => {
  const synthetic = fixture();
  synthetic.ourDiscardClick.details.trusted = false;
  assert.match(verifyNativePractice(synthetic).errors.join('\n'), /trusted board click/u);
  const otherSlot = fixture();
  otherSlot.ourDiscardClick.details.boardPoint = [9.5, 4];
  assert.match(verifyNativePractice(otherSlot).errors.join('\n'), /trusted board click/u);
  const ambiguous = fixture();
  ambiguous.tableRows.splice(ambiguous.ourDiscardClick.seq, 0, structuredClone(ambiguous.ourDiscardClick));
  ambiguous.tableRows.forEach((row, index) => { row.seq = index + 1; });
  const result = verifyNativePractice(ambiguous);
  assert.equal(result.passed, false);
  assert.match(result.errors.join('\n'), /one distinct trusted board click/u);
});

test('declines altered pixels, cursor movement, missing cursor coverage, and unconfirmed transport', () => {
  const mismatchedFrame = fixture();
  mismatchedFrame.images.values().next().value[56] ^= 1;
  assert.match(verifyNativePractice(mismatchedFrame).errors.join('\n'), /unverified frame/u);
  const moved = fixture();
  const clickAt = Date.parse(moved.nativeRows[1].at);
  moved.cursorSamples.find(row => row.t > clickAt).m = true;
  assert.match(verifyNativePractice(moved).errors.join('\n'), /cursor proof movement-observed/u);
  const noCursor = fixture();
  noCursor.cursorSamples = [];
  assert.match(verifyNativePractice(noCursor).errors.join('\n'), /Independent cursor samples/u);
  const uncertain = fixture();
  uncertain.nativeRows.find(row => row.type === 'action-outcome').action = { intentId: uncertain.nativeRows[1].intent.intentId,
    performed: false, inputStatus: 'unconfirmed', reason: 'window-click-unconfirmed' };
  assert.match(verifyNativePractice(uncertain).errors.join('\n'), /input delivery is unconfirmed/u);
});

test('declines duplicate native steps and a trusted click with the wrong engine result', () => {
  const duplicate = fixture();
  duplicate.nativeRows.find(row => row.intent?.control === 'start').intent.stepId = duplicate.nativeRows[1].intent.stepId;
  duplicate.nativeRows.find(row => row.action?.control === 'start').action.stepId = duplicate.nativeRows[1].intent.stepId;
  assert.match(verifyNativePractice(duplicate).errors.join('\n'), /invalid, duplicate, expired/u);
  const badEngine = fixture();
  badEngine.tableRows.find(row => row.type === 'discard' && row.details.seat === 0).details.face = 12;
  const result = verifyNativePractice(badEngine);
  assert.equal(result.passed, false);
  assert.match(result.errors.join('\n'), /expected table or engine effect/u);
});

test('requires visible settlement and fresh first-turn native advice for a cross-round gate', () => {
  const captureForNewRound = evidence => evidence.nativeRows.find(row => row.decision?.roundId === 'round-2');
  const staleRound = fixture();
  captureForNewRound(staleRound).events[0].roundId = 'round-1';
  assert.match(verifyNativePractice(staleRound).errors.join('\n'), /fresh, eligible advice/u);
  assert.match(verifyNativePractice({ ...staleRound, requireNextRound: false }).errors.join('\n'), /fresh, eligible advice/u);

  const staleFrame = fixture();
  captureForNewRound(staleFrame).decision.sourceFrameIndex--;
  assert.match(verifyNativePractice(staleFrame).errors.join('\n'), /fresh, eligible advice/u);

  const wrongTile = fixture();
  captureForNewRound(wrongTile).decision.recommendedSlotId = 'web-tile-2';
  assert.match(verifyNativePractice(wrongTile).errors.join('\n'), /fresh, eligible advice/u);

  const blocked = fixture();
  captureForNewRound(blocked).events[0].turn.canDiscard = false;
  assert.match(verifyNativePractice(blocked).errors.join('\n'), /fresh, eligible advice/u);

  const hiddenSettlement = fixture();
  hiddenSettlement.nativeRows.find(row => row.events?.[0]?.state?.settlement).events = [];
  assert.match(verifyNativePractice(hiddenSettlement).errors.join('\n'), /matching visible settlement/u);
});

test('requires complete same-frame decisions and a hash-backed visible result without an advance', () => {
  const findDecision = evidence => evidence.nativeRows.find(row => row.decision);
  const findSettlement = evidence => evidence.nativeRows.find(row => row.view?.family === 'settlement');
  const scenario = () => fixture({ nextRound: false });
  const single = verifyNativePractice(scenario());
  assert.equal(single.passed, true, JSON.stringify(single.errors));
  assert.deepEqual(single.settlements.map(row => row.roundId), ['round-1']);
  assert.deepEqual(single.transitions, []);
  assert.equal(single.steps.find(step => step.kind === 'discard').adviceLatencyMs, 1004);

  const late = scenario();
  const lateDecision = findDecision(late);
  lateDecision.frame.observedAt = iso(Date.parse(lateDecision.frame.observedAt) + 5000);
  assert.match(verifyNativePractice(late).errors.join('\n'), /within five seconds/u);

  const omitted = scenario();
  findDecision(omitted).decision.candidates.pop();
  assert.match(verifyNativePractice(omitted).errors.join('\n'), /independent legal slots/u);
  const wrongTile = scenario();
  findDecision(wrongTile).decision.candidates[1].tile = '7m';
  assert.match(verifyNativePractice(wrongTile).errors.join('\n'), /independent legal slots/u);
  const wrongTiming = scenario();
  findDecision(wrongTiming).decision.computedAtMs = findDecision(wrongTiming).events[0].turn.deadlineAtMs;
  assert.match(verifyNativePractice(wrongTiming).errors.join('\n'), /independent legal slots/u);
  const missingImage = scenario();
  missingImage.images.delete(findSettlement(missingImage).frame.image);
  assert.match(verifyNativePractice(missingImage).errors.join('\n'), /no matching visible settlement capture/u);
  const wrongWinner = scenario();
  findSettlement(wrongWinner).events[1].state.settlement.winner = 'top';
  assert.match(verifyNativePractice(wrongWinner).errors.join('\n'), /no matching visible settlement capture/u);
});
