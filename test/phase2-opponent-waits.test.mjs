import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FACE_ORDER } from '../src/phase2/phase2-hand-efficiency.mjs';
import { createOpponentWaitTracker, groupWaitCandidates } from '../src/phase2/phase2-opponent-waits.mjs';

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
const selfTile = (report, tile) => report.selfRead.tiles.find(entry => entry.tile === tile);

test('three feasible wait groups receive equal shares regardless of member count or tile scores', () => {
  const support = { '2m': .19, '5m': .34, '8m': .09, '1s': .3, '4s': .16, '3p': .25, '6p': .08 };
  const rows = FACE_ORDER.map(tile => ({ tile, estimatedProbability: support[tile] ?? 0, probabilityKind: 'shape-model' }));
  const report = groupWaitCandidates(rows);
  assert.deepEqual(report, { basis: 'equal-candidates', groups: [
    { id: 'm-258', tiles: ['2m', '5m', '8m'], share: 1 / 3 },
    { id: 's-147', tiles: ['1s', '4s'], share: 1 / 3 },
    { id: 'p-369', tiles: ['3p', '6p'], share: 1 / 3 },
  ] });
  assert.equal(report.groups.reduce((sum, group) => sum + group.share, 0), 1);
});

test('honors stand alone, exact groups stay confirmed and missing evidence does not imply equal shares', () => {
  const rows = FACE_ORDER.map(tile => ({ tile, estimatedProbability: Number(['1s', '4s', 'E', 'W'].includes(tile)),
    probabilityKind: 'observed-shape' }));
  assert.deepEqual(groupWaitCandidates(rows), { basis: 'observed-waits', groups: [
    { id: 's-147', tiles: ['1s', '4s'], share: null },
    { id: 'E', tiles: ['E'], share: null },
    { id: 'W', tiles: ['W'], share: null },
  ] });
  assert.deepEqual(groupWaitCandidates(rows.map(entry => ({ ...entry, estimatedProbability: 0 }))),
    { basis: 'observed-waits', groups: [] });
  rows[3].estimatedProbability = null;
  assert.deepEqual(groupWaitCandidates(rows), { basis: 'unknown', groups: [] });
});

test('initial estimates stay unknown and known discard changes only the relevant history with provenance', () => {
  const tracker = createOpponentWaitTracker();
  const first = tracker.observe(table(0));
  assert.deepEqual(first.seats.map(entry => entry.position), ['left', 'top', 'right']);
  assert.ok(first.seats.every(entry => entry.tiles.length === 34 && entry.tiles.every(tile => tile.estimatedProbability === null)));
  assert.ok(first.seats.every(entry => entry.waitGroups.basis === 'unknown' && entry.waitGroups.groups.length === 0));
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
  const leftGroups = update.seats.find(entry => entry.position === 'left').waitGroups;
  assert.ok(leftGroups.groups.length > 3 && leftGroups.groups.every(group => group.share === 1 / leftGroups.groups.length));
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
  assert.deepEqual(report.seats[0].waitGroups, { basis: 'observed-waits', groups: [{ id: 'N', tiles: ['N'], share: null }] });
  assert.equal(row(report, 'top', '9m').estimatedProbability, 0);
  assert.equal(row(report, 'top', '9m').probabilityKind, 'shape-model');
  assert.ok(row(report, 'top', '8m').estimatedProbability > 0);
});

test('confirmed faces in a partial live river update waits without inventing ordered discards', () => {
  const tracker = createOpponentWaitTracker();
  const observed = seats();
  observed[0].discards = ['3p', null];
  observed[0].visibleDiscards = ['3p'];
  observed[1].discards = [null, '5m'];
  observed[1].visibleDiscards = ['5m'];
  observed[2].discards = ['7m', null];
  const issues = [0, 1, 2].map(index => ({ path: `/seats/${index}/discards`, reason: 'unknown' }));
  const report = tracker.observe(table(1, { seats: observed, issues, discardHistoryComplete: false }));
  assert.match(row(report, 'left', '8m').evidence[0], /5萬/u);
  assert.equal(row(report, 'top', '9m').estimatedProbability, null);
  assert.match(selfTile(report, '2p').evidence[0], /3筒/u);
  assert.equal(report.historyComplete, false);
  assert.deepEqual(report.events, []);
  assert.equal(tracker.observe(table(2, { seats: observed, issues, discardHistoryComplete: false })), null);
  observed[1].discards.push('7s');
  observed[1].visibleDiscards.push('7s');
  const updated = tracker.observe(table(3, { seats: observed, issues, discardHistoryComplete: false }));
  assert.match(row(updated, 'left', '9s').evidence[0], /7索/u);
  assert.deepEqual(updated.events, []);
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

test('the reverse perspective uses one common public view and our own discard updates it', () => {
  const tracker = createOpponentWaitTracker();
  const exposed = seats();
  exposed[0].discards = ['E'];
  const first = tracker.observe(table(1, { seats: exposed }));
  assert.deepEqual(first.selfRead.observers, ['left', 'top', 'right']);
  assert.equal(first.selfRead.target, 'bottom');
  assert.equal(first.selfRead.visibility, 'public-only');
  assert.equal(first.selfRead.tiles.length, 34);
  tracker.observe(discard(2, 'own-five', 'bottom', '5m'));
  const after = tracker.observe(table(2, { seats: exposed }));
  assert.equal(after.selfRead.event.tile, '5m');
  assert.equal(after.selfRead.event.position, 'bottom');
  assert.equal(after.selfRead.availableAtMs, 80);
  assert.ok(selfTile(after, '8m').estimatedProbability < selfTile(first, '8m').estimatedProbability);
  assert.ok(selfTile(after, '8m').estimatedProbability > 0);
  assert.match(selfTile(after, '8m').evidence[0], /5萬/u);
  assert.equal(after.selfRead.tiles.every(entry => entry.probabilityKind === 'shape-model'), true);
  assert.equal(after.selfRead.waitGroups.basis, 'equal-candidates');
});

test('private hands, actual waits, and unrevealed kong faces cannot change the reverse perspective', () => {
  const tracker = createOpponentWaitTracker();
  const sample = seats();
  sample[0].discards = ['3m'];
  sample[0].hand = ['3s'];
  sample[0].melds = [['4m', '5m', '6m'], ['E', 'E', 'E'], ['P', 'P', 'P'], ['2p', '2p', '2p'], ['F', 'F', 'F', 'F']];
  sample[0].visibleMeldGroups = 5;
  const report = tracker.observe(table(0, { seats: sample }));
  const changed = structuredClone(sample);
  changed[0].hand = ['8p'];
  changed[0].melds[4] = ['9s', '9s', '9s', '9s'];
  changed[1].hand = ['S', 'S', 'S'];
  // The normal opponent calculation can change since we know our own hand.
  const samePublic = tracker.observe(table(1, { seats: changed }));
  assert.ok(samePublic);
  assert.equal(samePublic.selfRead, report.selfRead);
  assert.ok(report.selfRead.tiles.every(entry => entry.probabilityKind === 'shape-model'));
  const revised = createOpponentWaitTracker().observe(table(0, { seats: changed }));
  assert.deepEqual(revised.selfRead, report.selfRead);
});

test('public melds and gaps update or clear the reverse perspective without carrying it across rounds', () => {
  const tracker = createOpponentWaitTracker();
  const first = tracker.observe(table(0));
  assert.ok(first.selfRead.tiles.every(entry => entry.estimatedProbability === null));
  const own = seats();
  own[0].melds = [['4m', '5m', '6m']];
  own[0].visibleMeldGroups = 1;
  const meld = tracker.observe(table(1, { seats: own }));
  assert.equal(meld.selfRead.event.type, 'meld');
  assert.equal(meld.selfRead.event.position, 'bottom');
  assert.equal(meld.selfRead.evidenceCount, 1);
  assert.ok(selfTile(meld, '5m').evidence.includes('畫面至少確認 1 張同牌'));
  tracker.observe({ ...base('gap', 2, 'round-1'), gap: { status: 'open' } });
  const gap = tracker.observe(table(2, { observation: 'unknown' }));
  assert.equal(gap.selfRead.event.type, 'gap');
  assert.ok(gap.selfRead.tiles.every(entry => entry.estimatedProbability === null));
  const next = tracker.observe(table(3, {}, 'round-2'));
  assert.equal(next.selfRead.event, null);
  assert.equal(next.selfRead.evidenceCount, 0);
});
