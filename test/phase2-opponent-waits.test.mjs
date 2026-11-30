import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createOpponentWaitTracker } from '../src/phase2/phase2-opponent-waits.mjs';

const positions = ['bottom', 'left', 'top', 'right'];
const seat = position => ({ position, hand: null, discards: [], melds: [], visibleMeldGroups: 0, flowers: [] });
const seats = () => positions.map(seat);
const locator = frame => ({ mediaId: 'clip', timeMs: frame * 34, frameIndex: frame });
const base = (type, frame, roundId) => ({
  type, source: locator(frame), availableAtMs: frame * 34 + 12, runId: 'run', matchId: 'video', roundId,
});
const table = (frame, state = {}, roundId = 'round-1') => ({
  ...base('table', frame, roundId),
  turn: { selfSeat: 'bottom', activeSeat: 'top' },
  state: { observation: 'table', issues: [], seats: seats(), remainingTiles: 45, discardHistoryComplete: true, ...state },
});
const discard = (frame, id, position, tile) => ({
  ...base('discard', frame, 'round-1'), discard: { id, position, tile },
});
const row = (report, position, tile) => report.seats.find(opponent => opponent.position === position).tiles.find(entry => entry.tile === tile);

test('initial estimates stay unknown and known discard changes only the relevant history with provenance', () => {
  const tracker = createOpponentWaitTracker();
  const first = tracker.observe(table(0));
  assert.deepEqual(first.seats.map(entry => entry.position), ['left', 'top', 'right']);
  assert.ok(first.seats.every(entry => entry.tiles.length === 34 && entry.tiles.every(tile => tile.estimatedProbability === null)));
  const observed = seats();
  observed[1].discards = ['E'];
  observed[2].discards = ['N'];
  const baseline = tracker.observe(table(1, { seats: observed }));
  const knownFive = discard(2, 'first', 'left', '5m');
  assert.equal(tracker.observe(knownFive), null);
  const update = tracker.observe(table(2, { seats: observed }));
  assert.deepEqual(update.event, { type: 'discard', position: 'left', tile: '5m', timeMs: 68, source: locator(2) });
  assert.equal(update.availableAtMs, 80);
  assert.ok(row(update, 'left', '8m').estimatedProbability < row(baseline, 'left', '8m').estimatedProbability);
  assert.ok(row(update, 'left', '8m').estimatedProbability > 0);
  assert.match(row(update, 'left', '8m').evidence[0], /5萬/u);
  assert.deepEqual(row(update, 'top', '8m'), row(baseline, 'top', '8m'));
  tracker.observe(knownFive);
  assert.equal(tracker.observe(table(3, { seats: observed })), null);
  tracker.observe(discard(4, 'second', 'left', '7m'));
  const next = tracker.observe(table(4, { seats: observed }));
  assert.match(row(next, 'left', '9m').evidence[0], /7萬/u);
  assert.equal(row(next, 'left', '9p').evidence.some(item => item.includes('順搭')), false);
});

test('complete hands override hypotheses and impossible fifth copies are excluded in estimated mode', () => {
  const tracker = createOpponentWaitTracker();
  const known = seats();
  known[1].hand = ['N'];
  known[1].melds = [['1m', '2m', '3m'], ['4m', '5m', '6m'], ['E', 'E', 'E'], ['2p', '2p', '2p'], ['C', 'C', 'C']];
  known[1].visibleMeldGroups = 5;
  known[2].melds = [['9m', '9m', '9m', '9m']];
  known[2].visibleMeldGroups = 1;
  const report = tracker.observe(table(1, { seats: known }));
  assert.equal(row(report, 'left', 'N').estimatedProbability, 1);
  assert.equal(row(report, 'left', '1m').estimatedProbability, 0);
  assert.equal(row(report, 'left', 'N').probabilityKind, 'observed-shape');
  assert.equal(row(report, 'top', '9m').estimatedProbability, 0);
  assert.equal(row(report, 'top', '9m').probabilityKind, 'shape-model');
  assert.ok(row(report, 'top', '8m').estimatedProbability > 0);
});

test('public meld and gap change outputs without converting unknowns or carrying them into the next round', () => {
  const tracker = createOpponentWaitTracker();
  tracker.observe(table(0));
  tracker.observe(discard(1, 'known-before-gap', 'left', '3p'));
  const report = tracker.observe(table(1, { discardHistoryComplete: false }));
  assert.equal(report.historyComplete, false);
  assert.match(row(report, 'left', '2p').evidence[0], /3筒/u);
  const changed = seats();
  changed[3].visibleMeldGroups = 1;
  changed[3].melds = [['E', 'E', 'E']];
  const visible = tracker.observe(table(2, { seats: changed }));
  assert.equal(visible.event.type, 'meld');
  assert.equal(visible.event.position, 'right');
  assert.equal(visible.event.tile, null);
  tracker.observe({ ...base('gap', 3, 'round-1'), gap: { status: 'open' } });
  const gap = tracker.observe(table(3, { observation: 'unknown' }));
  assert.equal(gap.event.type, 'gap');
  assert.equal(row(gap, 'left', '2p').estimatedProbability, null);
  const reset = tracker.observe(table(4, {}, 'round-2'));
  assert.equal(row(reset, 'left', '2p').estimatedProbability, null);
  assert.equal(reset.event, null);
});
