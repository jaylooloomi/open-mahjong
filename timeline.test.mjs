import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyState, buildSnapshotDocument } from './snapshot.mjs';
import { createTimeline } from './timeline.mjs';
import { readSnapshotDocument } from './read-snapshots.mjs';

const state = (count, countdownSeconds = null) => {
  const value = emptyState();
  value.seats.forEach(seat => { seat.discards = []; });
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
