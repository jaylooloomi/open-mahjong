import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildSnapshotDocument, emptyState } from './snapshot.mjs';
import { buildPractice, buildTeachingReview } from './teach.mjs';

test('practice answers and video source evidence survive the Phase 2 handoff', () => {
  assert.deepEqual(buildPractice().exercises.map(exercise => exercise.answer.status),
    ['valid', 'valid', 'invalid', 'unknown', 'valid', 'invalid', 'valid', 'valid', 'valid', 'unknown']);
  const start = { timeMs: 1500, frameIndex: 10 };
  const end = { timeMs: 4000, frameIndex: 25 };
  const video = buildSnapshotDocument({
    source: { kind: 'video', name: 'synthetic.mp4', sha256: '0'.repeat(64) },
    rounds: [{ id: 'round-1', start, end, firstSnapshot: 0, lastSnapshot: 1, outcome: 'draw', status: 'complete' }],
    snapshots: [
      { sequence: 0, source: start, roundId: 'round-1',
        state: { ...emptyState(), discardAnimation: { position: 'top', tile: 'E' },
          actionPrompts: { visible: true, labels: ['碰'] } } },
      { sequence: 1, source: end, roundId: 'round-1',
        state: { ...emptyState(), settlement: { outcome: 'draw', kind: 'draw-overlay' } } },
    ],
  });
  const [round] = buildTeachingReview(JSON.stringify(video)).rounds;
  assert.deepEqual(round.opening.source, start);
  assert.equal(round.opening.tile, 'E');
  assert.deepEqual(round.visiblePromptExamples, [{ labels: ['碰'], source: start }]);
  assert.deepEqual(round.ending.source, end);
  assert.equal(round.ending.proof, 'draw-overlay');
  assert.equal(round.handShape.status, 'unknown');
});

test('the review associates only verified post-result face observations with a finished round', () => {
  const start = { timeMs: 100, frameIndex: 1 };
  const end = { timeMs: 3000, frameIndex: 30 };
  const observeFrom = { timeMs: 3500, frameIndex: 35 };
  const observeThrough = { timeMs: 4000, frameIndex: 40 };
  const bounds = [50, 50, 31, 43];
  const video = buildSnapshotDocument({
    source: { kind: 'video', name: 'synthetic.mp4', sha256: '1'.repeat(64) },
    rounds: [{ id: 'round-1', start, end, firstSnapshot: 0, lastSnapshot: 1, outcome: 'win', status: 'complete' }],
    snapshots: [
      { sequence: 0, source: start, roundId: 'round-1', state: emptyState() },
      { sequence: 1, source: end, roundId: 'round-1', state: emptyState() },
      { sequence: 2, source: { timeMs: 9000, frameIndex: 90 }, roundId: null, state: emptyState() },
    ],
  });
  const supplement = {
    schemaVersion: 1, source: video.source,
    rounds: [{ roundId: 'round-1', outcome: 'win', startMs: 3000.01, endMs: 9000.01, rows: [{
      source: observeFrom, through: observeThrough,
      reveal: { layout: 'settlement-table-v1', seats: [{ position: 'top', rows: [
        { bounds, faces: [{ tile: 'E', bounds }, { tile: null, bounds }] },
      ] }] },
    }] }],
  };
  const result = buildTeachingReview(video, { reveals: supplement }).rounds[0];
  assert.deepEqual(result.ending.source, end);
  assert.deepEqual(result.postResultReveal.source, observeFrom);
  assert.equal(result.postResultReveal.knownFaces, 1);
  assert.equal(result.handShape.status, 'unknown');
  supplement.rounds[0].rows[0].source = start;
  assert.throws(() => buildTeachingReview(video, { reveals: supplement }), /outside its post-result window/);
  const row = supplement.rounds[0].rows[0];
  row.source = { ...observeFrom, frameIndex: 29 };
  assert.throws(() => buildTeachingReview(video, { reveals: supplement }), /outside its post-result window/);
  row.source = observeFrom;
  supplement.rounds[0].outcome = 'draw';
  assert.throws(() => buildTeachingReview(video, { reveals: supplement }), /mismatched replay window/);
  supplement.rounds[0].outcome = 'win';
  row.reveal.seats[0].rows[0].faces[0].tile = 'unsupported';
  assert.throws(() => buildTeachingReview(video, { reveals: supplement }), /bounds or label/);
});