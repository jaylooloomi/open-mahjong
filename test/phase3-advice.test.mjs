import assert from 'node:assert/strict';
import test from 'node:test';
import { replayAdviceFrames, verifyAdviceCase } from '../scripts/phase3-verify-advice.mjs';
import { readPracticeRack } from '../src/phase3/practice-board.mjs';

const boxes = [[10, 20, 20, 20], [35, 20, 20, 20]];
const slots = boxes.map((bounds, index) => ({ id: 'visible-' + index, tile: '1s', bounds }));
const reviewed = slots.map(({ id, tile }) => ({ slotId: id, tile, legal: 'valid', offense: { shanten: 1, ukeire: 12 },
  dealInRisk: null, nextSeatImpact: null, reasons: ['對手手牌未確認。'] }));
const recommendation = { candidates: reviewed, recommendedSlotId: 'visible-1', strategyReason: '依可見牌效排序。' };
const timing = { decode: 4, observation: 5, advice: 3, total: 12 };

function input({ secondAt = 175, firstDecision = null, secondDecision = recommendation, exposed = true } = {}) {
  const moments = [125, secondAt];
  const frames = moments.map((atMs, index) => ({ id: 'f' + index, atMs, path: 'frame-' + index + '.png',
    clip: { x: 180, y: 90 }, dpr: 1.25 }));
  const rack = boxes.map(([x, y, width, height], index) => ({
    slot: index, face: 0, selectable: true, exposed,
    rect: [180 + x / 1.25, 90 + y / 1.25, width / 1.25, height / 1.25],
  }));
  const witness = {
    seed: 42,
    evidence: frames.map(frame => ({ frameId: frame.id, atMs: frame.atMs, markerCount: 0, afterEvent: 2, activeSeat: 0, rack })),
    engine: [
      { seq: 1, atMs: 101, round: 1, turn: 7, type: 'turn.start', details: { seat: 0 } },
      { seq: 2, atMs: 102, round: 1, turn: 7, type: 'discard.wait', details: { seat: 0 } },
      { seq: 3, atMs: secondAt, round: 1, turn: 7, type: 'discard', details: { seat: 0, face: 0 } },
    ],
    decisions: [{ frameId: 'f1', expectedAcknowledgement: 3 }],
  };
  const replay = [firstDecision, secondDecision].map((decision, index) => ({
    id: frames[index].id, atMs: moments[index], family: 'table', decision,
    table: { turn: { canDiscard: decision !== null, candidateSlots: decision ? slots : null } },
    processingMs: timing,
  }));
  return [{ seed: 42, purpose: 'holdout', frames }, witness, replay];
}

test('uses witness event order for equal virtual timestamps, distinct copies and independent processing metrics', () => {
  const result = verifyAdviceCase(...input());
  assert.equal(result.passed, true);
  assert.equal(result.totals.windows, 1);
  assert.equal(result.totals.maxVirtualLatencyMs, 50);
  assert.equal(result.totals.maxProcessingMs, 12);
  assert.equal(result.totals.maxAdviceProcessingMs, 3);
  assert.equal(result.totals.actuations, 0);
  assert.equal(result.totals.missingAdviceFrames, 1);
  assert.equal(result.totals.unknownDealInRiskProbabilities, 2);
  assert.equal(result.totals.unknownNextSeatImpactProbabilities, 2);
  assert.deepEqual(result.windows[0], {
    id: 2, round: 1, turn: 7, independentEligibleFrame: 'f0', independentEligibleAtMs: 125,
    closedBy: { seq: 3, atMs: 175, type: 'discard' },
    firstCompleteAdviceFrame: 'f1', virtualLatencyMs: 50, status: 'complete',
  });
  assert.deepEqual(result.frames[1].comparison.missing, []);
});

test('a matching face does not rescue a recommendation from an illegal or repeated physical slot', () => {
  const variant = { ...recommendation, candidates: [reviewed[0], { ...reviewed[0], slotId: 'duplicate' }], recommendedSlotId: 'duplicate' };
  const [entry, witness, replay] = input({ secondDecision: variant });
  replay[1].table.turn.candidateSlots = [slots[0], { ...slots[0], id: 'duplicate' }];
  const verdict = verifyAdviceCase(entry, witness, replay);
  assert.equal(verdict.passed, false);
  assert.equal(verdict.totals.illegalCandidates, 1);
  assert.equal(verdict.totals.illegalRecommendations, 1);
  assert.equal(verdict.totals.missedWindows, 1);
  assert.deepEqual(verdict.frames[1].comparison.missing, [1]);
});

test('requires actual per-candidate explanation and all comparison fields, allowing explicit unknown risk', () => {
  const noComparison = { ...reviewed[1], reasons: [] };
  delete noComparison.dealInRisk;
  const result = verifyAdviceCase(...input({ secondDecision: { ...recommendation, candidates: [reviewed[0], noComparison] } }));
  assert.equal(result.passed, false);
  assert.equal(result.totals.incompleteComparisons, 1);
  assert.equal(result.totals.missedWindows, 1);
});

test('a recorded discard with no selectable frame evidence still counts as a missed window', () => {
  const result = verifyAdviceCase(...input({ secondDecision: null, exposed: false }));
  assert.equal(result.passed, false);
  assert.equal(result.totals.missedWindows, 1);
  assert.equal(result.windows[0].independentEligibleFrame, null);
});

test('any recommendation for a covered or unavailable rack is a failed audit', () => {
  const [entry, witness, replay] = input();
  witness.evidence[1].covered = true;
  const result = verifyAdviceCase(entry, witness, replay);
  assert.equal(result.passed, false);
  assert.equal(result.totals.unexpectedAdviceFrames, 1);
  assert.equal(result.totals.illegalRecommendations, 1);
});

test('virtual deadlines and local processing overruns fail independently', () => {
  const late = verifyAdviceCase(...input({ secondAt: 5225 }));
  assert.equal(late.totals.lateWindows, 1);
  assert.equal(late.totals.processingOverruns, 0);
  assert.equal(late.passed, false);
  const [entry, witness, replay] = input();
  replay[1].processingMs = { ...timing, total: 5267 };
  const slow = verifyAdviceCase(entry, witness, replay);
  assert.equal(slow.totals.lateWindows, 0);
  assert.equal(slow.totals.processingOverruns, 1);
  assert.equal(slow.passed, false);
});

test('runs production Phase Two advice on observations from only image pixels and virtual frame time', async () => {
  const hand = ['1s', '2s', '3s', '4s', '5s', '6s', '1m', '2m', '3m', '1p', '2p', '3p', 'E', 'E', 'E', 'C', 'N'];
  const path = hand.map((tile, index) => ({ id: 'rack-' + index, tile, bounds: [index * 40, 20, 30, 35] }));
  const image = { id: 'img-1', atMs: 700, width: 720, height: 90, rgb: Buffer.alloc(720 * 90 * 3), decodeMs: 3,
    engineData: 'must not reach observer', legalSlots: ['must not reach observer'] };
  let elapsed = 0;
  const actual = await replayAdviceFrames([image], { runId: 'test-sealed-advice', clock: () => ++elapsed, observe(pixels) {
    assert.deepEqual(Object.keys(pixels), ['width', 'height', 'rgb', 'observedAtMs']);
    assert.equal(pixels.rgb, image.rgb);
    assert.equal(pixels.observedAtMs, image.atMs);
    const seats = ['bottom', 'left', 'top', 'right'].map((position, index) => ({
      position, hand: index === 0 ? hand : null, discards: [], melds: [], flowers: [],
    }));
    return { view: { family: 'table' },
      observation: {
        state: { observation: 'table', activeSeat: 'bottom', seats, issues: [], turnDirection: 'counterclockwise',
          remainingTiles: 60, countdownSeconds: null, settlement: null },
        handSlots: path, signals: { observedLocalDiscardWindow: true, orderedVisibleDiscards: [] },
      } };
  } });
  assert.equal(actual[0].decision.computedAtMs, 700);
  assert.equal(actual[0].decision.candidates.length, hand.length);
  assert.ok(path.some(slot => slot.id === actual[0].decision.recommendedSlotId));
  assert.deepEqual(actual[0].processingMs, { decode: 3, observation: 1, advice: 1, total: 5 });
});

test('a scaled gray rack border can recover only a visibly highlighted and confidently matched drawn tile', () => {
  const size = 980;
  const board = { x: 0, y: 0, width: size, height: size };
  const rgb = Buffer.alloc(size * size * 3, 70);
  const frame = { width: size, height: size, rgb };
  function fill(x, y, width, height, color) {
    for (let yy = y; yy < y + height; yy++) {
      for (let xx = x; xx < x + width; xx++) rgb.set(color, (yy * size + xx) * 3);
    }
  }
  fill(48, 883, 39, 25, [20, 50, 180]);
  fill(330, 752, 320, 14, [48, 35, 43]);
  const left = 148;
  const spacing = 37;
  const knownFace = { tile: '1s', error: 5, margin: 4 };
  for (let tile = 0; tile < 16; tile++) {
    const x = left + tile * spacing;
    fill(x, 888, 34, 48, [246, 246, 246]);
    fill(x, 888, 1, 48, [18, 18, 18]);
    fill(x + 33, 888, 1, 48, [18, 18, 18]);
  }
  const draw = left + 16 * spacing;
  fill(draw, 887, 34, 50, [245, 245, 245]);
  fill(draw, 887, 1, 50, [120, 120, 120]);
  fill(draw + 33, 887, 1, 50, [14, 14, 14]);
  const matchTile = (_, bounds) => Math.abs(bounds.x - draw) <= 1 ? { tile: '3m', error: 8, margin: 5 } : knownFace;
  assert.equal(readPracticeRack(frame, board, { matchTile }).slots.length, 16);
  fill(draw - 3, 888, 3, 48, [12, 249, 10]);
  fill(draw + 34, 888, 2, 48, [12, 249, 10]);
  const recovered = readPracticeRack(frame, board, { matchTile });
  assert.equal(recovered.ready, true);
  assert.equal(recovered.slots.length, 17);
  assert.deepEqual(recovered.slots.at(-1), { id: 'web-tile-17', tile: '3m', bounds: [draw, 888, 34, 47] });
  assert.equal(readPracticeRack(frame, board, { matchTile: (pixels, bounds) =>
    Math.abs(bounds.x - draw) <= 1 ? null : matchTile(pixels, bounds) }).ready, false);
  fill(draw + 33, 888, 1, 48, [245, 245, 245]);
  assert.equal(readPracticeRack(frame, board, { matchTile }).ready, false);
});
