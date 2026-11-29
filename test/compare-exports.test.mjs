import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareVideoExports } from '../scripts/compare-exports.mjs';
import { buildSnapshotDocument, emptyState } from '../src/phase1/snapshot.mjs';

function video(kind, time, outcome = 'win') {
  const start = { timeMs: 1000, frameIndex: 24 };
  const end = { timeMs: time, frameIndex: 100 };
  return buildSnapshotDocument({
    source: { kind: 'video', name: 'synthetic.mp4', sha256: '0'.repeat(64) },
    snapshots: [
      { sequence: 0, source: start, state: emptyState(), roundId: 'round-1' },
      { sequence: 1, source: end, state: { ...emptyState(), settlement: { kind, outcome } }, roundId: 'round-1' },
    ],
    rounds: [{ id: 'round-1', start, end, firstSnapshot: 0, lastSnapshot: 1, status: 'complete', outcome }],
  });
}

test('a timing improvement is distinct from changing a known outcome', () => {
  const baseline = video('winner-badge', 9000);
  const improves = compareVideoExports(baseline, video('discard-win-overlay', 5000));
  assert.equal(improves.improvedOutcomeTiming, 1);
  assert.equal(improves.rounds[0].endingShiftMs, -4000);
  assert.equal(improves.noRoundRegressions, true);
  const regression = compareVideoExports(baseline, video('draw-overlay', 5000, 'draw'));
  assert.equal(regression.regressionCount, 1);
  assert.equal(regression.noRoundRegressions, false);
});
