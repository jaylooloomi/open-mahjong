import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { verifyWindowsPracticeAdvice } from '../scripts/phase3-verify-windows-advice.mjs';

const base = 1765000000000;
const at = offset => new Date(base + offset).toISOString();
const session = 'test-table';
const seats = ['bottom', 'left', 'top', 'right'].map(position =>
  ({ position, hand: null, discards: null, melds: null, flowers: null }));
const slots = [
  { id: 'web-tile-1', tile: '2m', bounds: [0, 0, 1, 1] },
  { id: 'web-tile-4', tile: '2m', bounds: [3, 0, 1, 1] },
];

function fixture() {
  const tableRows = [];
  const row = (offset, round, turn, type, details) => {
    const item = { seq: tableRows.length + 1, at: at(offset), round, turn, session, type, details };
    tableRows.push(item);
    return item;
  };
  row(0, null, null, 'session.start', {});
  row(20, 1, null, 'round.start', {});
  row(50, 1, 1, 'turn.start', { seat: 0 });
  row(60, 1, 1, 'discard.wait', { seat: 0 });
  const legalState = { wait: 'your-discard', activeSeat: '0', discardable: 2,
    discardSlots: [{ slot: 0, face: 10 }, { slot: 3, face: 10 }] };
  row(100, 1, 1, 'ui.state', legalState);
  row(1300, 1, 1, 'discard', { seat: 0, face: 10 });
  row(1330, 1, 1, 'ui.state', { wait: 'turn-processing', activeSeat: '0' });
  row(2000, 1, 2, 'turn.start', { seat: 0 });
  row(2020, 1, 2, 'discard.wait', { seat: 0 });
  row(2100, 1, 2, 'ui.state', legalState);
  row(3400, 1, 2, 'discard', { seat: 0, face: 10 });
  const windowsRows = [{ type: 'native.start', source: 'windows-physical-practice-observation', at: at(10) }];
  const images = new Map();
  const geometry = { width: 4, height: 4, version: 'g1', processId: 12, foreground: true };

  function frame(index, roundId, turnId, observed, available, hasAdvice = true) {
    const image = `frames/${index}.ppm`;
    const bytes = Buffer.concat([Buffer.from('P6\n4 4\n255\n'), Buffer.alloc(4 * 4 * 3, index)]);
    images.set(image, bytes);
    const table = { type: 'table', schemaVersion: 1, runId: 'windows-run', matchId: 'match', roundId, turnId,
      source: { frameIndex: index, mediaId: 'window-source', timeMs: observed, originalTimeMs: null,
        originalFrameIndex: null, snapshotSequence: null },
      geometry, observedAtMs: observed, availableAtMs: available - 1,
      state: { seats: structuredClone(seats), issues: [] },
      turn: { canDiscard: true, selfSeat: 'bottom', activeSeat: 'bottom', eligibleSinceMs: observed, deadlineAtMs: null,
        countdownSeconds: null, candidateSlots: structuredClone(slots) },
    };
    const decision = hasAdvice ? { schemaVersion: 1, runId: table.runId, matchId: table.matchId, roundId, turnId,
      geometryVersion: geometry.version, sourceFrameIndex: index, sourceTimeMs: observed, mediaId: table.source.mediaId,
      basedOnAvailableAtMs: table.availableAtMs, computedAtMs: available, strategyVersion: 'v1', strategyReason: '攻守原因',
      recommendedSlotId: 'web-tile-4', recommendations: { attack: 'web-tile-4', balanced: 'web-tile-1', defense: null },
      candidates: slots.map(slot => ({ slotId: slot.id, tile: slot.tile, legal: 'valid', offense: { ukeire: 1 },
        dealInRisk: null, nextSeatImpact: null, reasons: ['無法確認風險'] })),
    } : null;
    const record = { type: 'frame', at: at(available), frame: { index, observedAt: at(observed), source: geometry, image,
      sha256: createHash('sha256').update(bytes).digest('hex') }, decision, events: [table],
      intent: hasAdvice ? { action: 'discard', tile: '2m' } : null };
    windowsRows.push(record);
    return record;
  }
  const first = frame(1, 'round-1', 'turn-1', 120, 300);
  const second = frame(2, 'round-1', 'turn-2', 2200, 2300);
  windowsRows.push({ type: 'native.end', at: at(3800), failure: null });
  return { tableRows, windowsRows, readImage: async name => images.get(name), first, second, images };
}

test('verifies every live read-only discard window, including same-face choices at distinct positions', async () => {
  const result = await verifyWindowsPracticeAdvice({ ...fixture(), minimumWindows: 2 });
  assert.equal(result.passed, true, JSON.stringify(result.errors));
  assert.deepEqual(result.windows.map(window => [window.adviceFrameIndex, window.latencyMs]), [[1, 200], [2, 200]]);
  assert.deepEqual(result.windows[0].slots, [{ slotId: 'web-tile-1', tile: '2m' }, { slotId: 'web-tile-4', tile: '2m' }]);
});

test('rejects advice arriving after the browser stops offering that hand', async () => {
  const input = fixture();
  input.first.at = at(1300);
  const result = await verifyWindowsPracticeAdvice(input);
  assert.equal(result.passed, false);
  assert.match(result.errors.join('\n'), /outside its independent legal time window/u);
  assert.match(result.errors.join('\n'), /No timely complete advice/u);
});

test('rejects advice after five seconds even while the table is still waiting', async () => {
  const input = fixture();
  input.tableRows.splice(5);
  input.tableRows.push({ seq: 6, at: at(7500), round: 1, turn: 1, session,
    type: 'discard', details: { seat: 0, face: 10 } });
  input.first.at = at(5101);
  input.windowsRows.splice(2, 1);
  input.windowsRows.at(-1).at = at(8000);
  const result = await verifyWindowsPracticeAdvice(input);
  assert.equal(result.passed, false);
  assert.match(result.errors.join('\n'), /outside its independent legal time window/u);
});

test('rejects omitted, swapped, or nonlegal physical candidates and missing advice coverage', async () => {
  const wrongSlot = fixture();
  wrongSlot.first.decision.candidates[1].slotId = 'web-tile-2';
  wrongSlot.first.events[0].turn.candidateSlots[1].id = 'web-tile-2';
  wrongSlot.first.decision.recommendedSlotId = 'web-tile-2';
  wrongSlot.first.decision.recommendations.attack = 'web-tile-2';
  assert.match((await verifyWindowsPracticeAdvice(wrongSlot)).errors.join('\n'), /exact legal physical slots/u);
  const missing = fixture();
  missing.second.decision = null;
  assert.match((await verifyWindowsPracticeAdvice(missing)).errors.join('\n'), /No timely complete advice/u);
  const incomplete = fixture();
  incomplete.windowsRows[0].at = at(110);
  assert.match((await verifyWindowsPracticeAdvice(incomplete)).errors.join('\n'), /only partly covered/u);
});

test('requires real read-only provenance and matching source bytes', async () => {
  const wrongSource = fixture();
  wrongSource.windowsRows[0].source = 'headless-practice-screenshots';
  assert.match((await verifyWindowsPracticeAdvice(wrongSource)).errors.join('\n'), /read-only Windows/u);
  const actualClick = fixture();
  actualClick.first.action = { performed: true };
  assert.match((await verifyWindowsPracticeAdvice(actualClick)).errors.join('\n'), /contains an action/u);
  const changed = fixture();
  changed.images.get(changed.first.frame.image)[20] ^= 1;
  assert.match((await verifyWindowsPracticeAdvice(changed)).errors.join('\n'), /matching lossless PPM/u);
  const premature = fixture();
  premature.first.at = at(250);
  assert.match((await verifyWindowsPracticeAdvice(premature)).errors.join('\n'), /exact legal physical slots/u);
});

const gap = (begin, end) => ({ type: 'capture-gap', at: at(end), from: at(begin), until: at(end),
  reasons: ['capture-region-occluded', 'window-not-foreground'] });

test('recovers from a correctly bounded Windows gap wholly before the first discard window', async () => {
  const input = fixture();
  const recovered = structuredClone(input.first);
  const image = 'frames/0.ppm';
  input.images.set(image, input.images.get(recovered.frame.image));
  recovered.frame = { ...recovered.frame, index: 0, observedAt: at(80), image };
  recovered.at = at(80);
  recovered.decision = null;
  recovered.events = [];
  recovered.intent = null;
  input.windowsRows.splice(1, 0, gap(10, 80), recovered);

  const result = await verifyWindowsPracticeAdvice(input);
  assert.equal(result.passed, true, JSON.stringify(result.errors));
  assert.equal(result.captureGaps.length, 1);
  assert.deepEqual(result.windows.map(window => window.interrupted), [false, false]);
});

test('rejects a timely decision when its independent discard window intersects a Windows gap', async () => {
  const input = fixture();
  input.windowsRows.splice(1, 0, gap(10, 120));
  const result = await verifyWindowsPracticeAdvice(input);
  assert.equal(result.passed, false);
  assert.equal(result.windows[0].interrupted, true);
  assert.equal(result.windows[0].adviceFrameIndex, null);
  assert.equal(result.windows[1].adviceFrameIndex, 2);
  assert.match(result.errors.join('\n'), /overlaps a Windows capture gap/u);
});

test('an unfinished capture gap is bounded by session end and cannot certify later play', async () => {
  const input = fixture();
  input.windowsRows.splice(3, 0, gap(2200, 3800));
  const result = await verifyWindowsPracticeAdvice(input);
  assert.equal(result.passed, false);
  assert.equal(result.windows[0].adviceFrameIndex, 1);
  assert.equal(result.windows[1].adviceFrameIndex, null);
  assert.match(result.errors.join('\n'), /overlaps a Windows capture gap/u);
});

test('rejects an unstated foreground loss and prevents an invalid gap from bypassing the window', async () => {
  const hidden = fixture();
  hidden.first.frame.source = { ...hidden.first.frame.source, foreground: false };
  hidden.first.decision = null;
  assert.match((await verifyWindowsPracticeAdvice(hidden)).errors.join('\n'), /invalid time, geometry, or provenance/u);
  const wrongBound = fixture();
  wrongBound.windowsRows.splice(1, 0, gap(11, 90));
  assert.match((await verifyWindowsPracticeAdvice(wrongBound)).errors.join('\n'), /invalid recovery gap/u);
  const unclosed = fixture();
  unclosed.windowsRows.splice(1, 0, gap(10, 90));
  assert.match((await verifyWindowsPracticeAdvice(unclosed)).errors.join('\n'), /not closed by recovered frame/u);
});
