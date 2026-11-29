import assert from 'node:assert/strict';
import { test } from 'node:test';
import { postRoundWindows } from '../scripts/post-round-replay.mjs';

test('post-result replay starts strictly after a known result and stops before the next opening', () => {
  const document = {
    source: { kind: 'video' },
    snapshots: [{ source: { timeMs: 21000 } }],
    rounds: [
      { id: 'one', outcome: 'win', start: { timeMs: 100 }, end: { timeMs: 3000 } },
      { id: 'two', outcome: 'draw', start: { timeMs: 6000 }, end: { timeMs: 20000 } },
      { id: 'three', outcome: 'unknown', start: null, end: null },
    ],
  };
  assert.deepEqual(postRoundWindows(document), [
    { roundId: 'one', outcome: 'win', startMs: 3000.01, endMs: 6000 },
    { roundId: 'two', outcome: 'draw', startMs: 20000.01, endMs: 21000.01 },
  ]);
});
