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
