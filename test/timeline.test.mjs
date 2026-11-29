import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyState, buildSnapshotDocument } from '../src/phase1/snapshot.mjs';
import { createTimeline, resegmentVideoDocument } from '../src/phase1/timeline.mjs';
import { readSnapshotDocument } from '../src/phase1/read-snapshots.mjs';
import { auditRounds } from '../scripts/audit-rounds.mjs';

const state = (count, countdownSeconds = null) => {
  const value = emptyState();
  value.seats.forEach(seat => { seat.discards = []; });
  value.issues = value.issues.filter(issue => !issue.path.endsWith('/discards'));
  value.observation = 'table';
  value.seats[0].discards = Array(count).fill('E');
  value.countdownSeconds = countdownSeconds;
  return value;
};

test('two rounds preserve countdown, gap, boundaries, and end-to-end export', () => {
  const timeline = createTimeline();
  const input = [
    [state(0), {}], [state(1, 4), {}], [state(1, 3), {}],
    [emptyState(), { gap: true }], [state(1), { roundResult: 'win' }],
    [state(0), {}], [state(1), {}], [state(2), { roundResult: 'draw' }],
  ];
  input.forEach(([state, signals], frameIndex) => timeline.push({
    state, signals, source: { frameIndex, timeMs: frameIndex * 1000 },
  }));
  const document = buildSnapshotDocument({
    source: { kind: 'video', name: 'fixture.mp4', sha256: '0'.repeat(64) },
    ...timeline.finish(),
  });
  const reopened = readSnapshotDocument(JSON.stringify(document));
  assert.deepEqual(reopened.rounds.map(({ outcome, status, start, end }) =>
    [outcome, status, start.frameIndex, end.frameIndex]), [
    ['win', 'complete', 1, 4], ['draw', 'complete', 6, 7],
  ]);
  assert.equal(reopened.snapshots[2].state.countdownSeconds, 3);
  assert.equal(reopened.snapshots[3].signals.gap, true);
  const missingMembership = structuredClone(reopened);
  missingMembership.snapshots[3].roundId = null;
  assert.throws(() => readSnapshotDocument(missingMembership), /Round snapshot reference mismatch/);
});

test('recording starting mid-round and ending before result is retained as partial', () => {
  const timeline = createTimeline();
  timeline.push({ source: { frameIndex: 0, timeMs: 0 }, state: state(4) });
  timeline.push({ source: { frameIndex: 1, timeMs: 30 }, state: state(4) });
  const { rounds, snapshots } = timeline.finish();
  assert.deepEqual([rounds[0].start, rounds[0].end, rounds[0].status, rounds[0].outcome],
    [null, null, 'partial', 'unknown']);
  assert.equal(snapshots.at(-1).source.frameIndex, 1);
});

test('a sustained table reset separates an unresolved round without inventing its outcome', () => {
  const timeline = createTimeline();
  const values = [[0, 70], [1, 69], [8, 28], [0, 62], [0, 62], [1, 61], [3, 58]];
  for (const [frameIndex, [discards, wall]] of values.entries()) {
    timeline.push({
      source: { frameIndex, timeMs: frameIndex * 200 },
      state: { ...state(discards), remainingTiles: wall },
      retain: true,
    });
  }
  const document = buildSnapshotDocument({
    source: { kind: 'video', name: 'fixture.mp4', sha256: '0'.repeat(64) },
    ...timeline.finish(),
  });
  assert.deepEqual(readSnapshotDocument(resegmentVideoDocument(document)).rounds.map(round =>
    [round.start.frameIndex, round.end, round.outcome, round.lastSnapshot]), [
    [1, null, 'unknown', 2], [5, null, 'unknown', 6],
  ]);
  assert.equal(document.snapshots[3].roundId, null);
  const audit = auditRounds(document);
  assert.deepEqual(audit.setupCandidates.map(candidate => candidate.roundId), ['round-2']);
  assert.deepEqual(audit.needsReview.rounds, ['round-1', 'round-2']);
});
test('a confirmed first discard animation opens a round before a claimed tile can land', () => {
  const timeline = createTimeline();
  const empty = state(0);
  const animation = { position: 'top', tile: 'E', bounds: [100, 100, 20, 30] };
  timeline.push({ source: { frameIndex: 2, timeMs: 100 }, state: empty });
  timeline.push({ source: { frameIndex: 3, timeMs: 116 }, state: { ...empty, discardAnimation: animation } });
  timeline.push({ source: { frameIndex: 4, timeMs: 140 }, state: empty });
  const { rounds, snapshots } = timeline.finish();
  assert.equal(rounds[0].start.frameIndex, 3);
  assert.equal(snapshots.find(item => item.source.frameIndex === 3).state.seats[2].discards.length, 0);
});
test('a confirmed opening animation bridges a brief obscured setup', () => {
  const timeline = createTimeline();
  const origins = [
    [0, state(0), {}], [300, emptyState(), { gap: true }],
    [1500, { ...state(0), discardAnimation: { position: 'top', tile: '1s' } }, {}],
    [3000, state(1), { firstDiscard: true, retainedBoundary: true }],
    [4000, state(1), { roundResult: 'win' }],
  ];
  origins.forEach(([timeMs, state, signals], frameIndex) => timeline.push({ source: { timeMs, frameIndex }, state, signals }));
  const { rounds } = timeline.finish();
  assert.equal(rounds.length, 1);
  assert.equal(rounds[0].start.timeMs, 1500);
  assert.equal(rounds[0].outcome, 'win');
});