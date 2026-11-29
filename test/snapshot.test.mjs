import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyCorrection, buildSnapshotDocument, emptyState } from '../src/phase1/snapshot.mjs';
import { readSnapshotDocument } from '../src/phase1/read-snapshots.mjs';
import { checkCorrectionRoundTrip } from '../src/phase1/correction-check.mjs';

function still() {
  return buildSnapshotDocument({
    source: { kind: 'image', name: 'fixture.png', sha256: '0'.repeat(64) },
    snapshots: [{ sequence: 0, source: { timeMs: 0, frameIndex: null }, state: emptyState(), roundId: null }],
  });
}

test('a still and its correction round-trip through the independent reader', () => {
  const original = still();
  const result = applyCorrection(original, {
    sequence: 0, path: '/seats/0/hand', value: ['E'], reason: 'Checked source crop.',
  });
  assert.deepEqual(readSnapshotDocument(JSON.stringify(result)), result);
  assert.equal(original.snapshots[0].state.seats[0].hand, null);
  assert.equal(result.revisions[0].before, null);
  assert.deepEqual(result.revisions[0].after, ['E']);
  assert.equal(result.snapshots[0].state.issues.some(issue => issue.path === '/seats/0/hand'), false);
});

test('the independent reader rejects unordered video snapshots and unrecognized versions', () => {
  const value = still();
  value.source.kind = 'video';
  value.snapshots[0].source.timeMs = 10;
  value.snapshots.push({ ...value.snapshots[0], sequence: 1, source: { timeMs: 0 } });
  assert.throws(() => readSnapshotDocument(value), /order/);
  value.schemaVersion = 2;
  assert.throws(() => readSnapshotDocument(value), /schema version/);
});

test('the reader accepts visible side observations and rejects malformed image evidence', () => {
  const video = still();
  const state = video.snapshots[0].state;
  Object.assign(state.seats[1], { visibleMeldGroups: 2, flowerDisplay: true, panelBounds: [4, 5, 6, 7] });
  state.discardAnimation = { position: 'top', tile: 'E', bounds: [10, 25, 20, 30] };
  assert.equal(readSnapshotDocument(video), video);
  state.seats[1].flowerDisplay = 'true';
  assert.throws(() => readSnapshotDocument(video), /Invalid seat/);
});

test('displayed settlement values retain visible text and distinguish unread fields', () => {
  const input = still();
  const field = (label, text, value) => ({ label, text, value, bounds: [4, 41, 27, 10], labelBounds: [3, 2, 12, 15] });
  const fields = {
    handWinnings: field('當手贏得', '1,025', 1025),
    totalReceived: field('共得神幣', null, null),
    totalTai: field('總台數', '0', 0),
  };
  input.snapshots[0].state.settlement = { display: { kind: 'winner-score-display-v1', bounds: [0, 0, 100, 95], fields } };
  assert.equal(readSnapshotDocument(input), input);
  fields.totalReceived.value = 0;
  assert.throws(() => readSnapshotDocument(input), /Invalid displayed settlement/);
  fields.totalReceived.value = null;
  fields.handWinnings.value = 125;
  assert.throws(() => readSnapshotDocument(input), /Invalid displayed settlement/);
});

test('signed settlement amounts and printed item fields retain independent unknowns', () => {
  const input = still();
  const bounds = [12, 50, 18, 20];
  const currencyDeltas = { bottom: { position: 'bottom', text: '-1,350', value: -1350, bounds }, left: null, top: null, right: null };
  const visibleLineItems = [{ slot: 2, label: null, tai: 1, labelBounds: null, taiBounds: bounds }];
  input.snapshots[0].state.settlement = { currencyDeltas, visibleLineItems };
  assert.equal(readSnapshotDocument(input), input);
  currencyDeltas.bottom.value = 1350;
  assert.throws(() => readSnapshotDocument(input), /signed currency/);
  currencyDeltas.bottom.value = -1350;
  visibleLineItems.push({ ...visibleLineItems[0] });
  assert.throws(() => readSnapshotDocument(input), /settlement line item/);
});

test('correcting a raised meld can replace its geometry while preserving the original seat', () => {
  const input = still();
  const { state } = input.snapshots[0];
  const seat = state.seats[0];
  seat.melds = [['9s', null, '9s', '9s']];
  const geometry = { groupIndex: 0, raisedBounds: [70, 556, 57, 86], lowerFootBounds: [70, 642, 57, 26] };
  seat.raisedMeldTiles = [geometry];
  state.issues.push({ path: '/seats/0/melds/0/1', reason: 'occluded' });
  assert.equal(readSnapshotDocument(input), input);
  const invalid = applyCorrection(input, { sequence: 0, path: '/seats/0/melds/0', value: ['9s', '9s', '9s'], reason: 'Rechecked frame' });
  assert.throws(() => readSnapshotDocument(invalid), /Invalid seat state/);
  const { raisedMeldTiles, ...correctedSeat } = seat;
  assert.equal(raisedMeldTiles.length, 1);
  correctedSeat.melds = [['9s', '9s', '9s']];
  const corrected = readSnapshotDocument(applyCorrection(input, {
    sequence: 0, path: '/seats/0', value: correctedSeat, reason: 'Rechecked shape and source geometry',
  }));
  assert.deepEqual(corrected.revisions[0].before.raisedMeldTiles, [geometry]);
  assert.deepEqual(input.snapshots[0].state.seats[0].raisedMeldTiles, [geometry]);
  assert.equal(corrected.snapshots[0].state.issues.some(issue => issue.path.startsWith('/seats/0/melds')), false);
  assert.equal(corrected.snapshots[0].state.issues.some(issue => issue.path === '/seats/0/hand'), true);
  assert.equal(corrected.snapshots[0].state.issues.some(issue => issue.path.startsWith('/seats/1/')), true);
});

test('clearing a value retains its unknown marker and arrays require a real element path', () => {
  const known = applyCorrection(still(), { sequence: 0, path: '/seats/0/hand', value: ['E'], reason: 'Read crop' });
  assert.throws(() => applyCorrection(known, {
    sequence: 0, path: '/seats/0/hand/length', value: 0, reason: 'Invalid array property',
  }), /path does not exist/);
  const hidden = readSnapshotDocument(applyCorrection(known, {
    sequence: 0, path: '/seats/0/hand/0', value: null, reason: 'The tile cannot be confirmed',
  }));
  assert.deepEqual(hidden.snapshots[0].state.seats[0].hand, [null]);
  assert(hidden.snapshots[0].state.issues.some(issue => issue.path === '/seats/0/hand/0' && issue.reason === 'unknown'));
  assert.deepEqual(known.snapshots[0].state.seats[0].hand, ['E']);
});

test('synthetic correction still verifies when all concealed counts are visible', () => {
  const input = still();
  const { seats } = input.snapshots[0].state;
  seats.forEach(seat => { seat.concealedCount = 13; });
  seats[0].hand = ['1m', null, '3m'];
  assert.deepEqual(checkCorrectionRoundTrip(input).proof, {
    synthetic: true, path: '/seats/0/hand/1', before: null, after: 'E',
  });
  assert.deepEqual(seats[0].hand, ['1m', null, '3m']);
});
