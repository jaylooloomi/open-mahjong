import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recognizeInOrder } from '../src/phase1/vision-pool.mjs';

test('parallel recognition preserves original order, timestamps and unknown state', async () => {
  async function* frames() {
    for (const [frameIndex, timeMs] of [[12, 10], [13, 17.5], [14, 33]]) {
      yield { width: 16, height: 16, frameIndex, timeMs, data: Buffer.alloc(16 * 16 * 3) };
    }
  }
  const output = [];
  for await (const { source, observation } of recognizeInOrder(frames(), 2)) {
    output.push([source.frameIndex, source.timeMs, observation.state.observation]);
  }
  assert.deepEqual(output, [[12, 10, 'unknown'], [13, 17.5, 'unknown'], [14, 33, 'unknown']]);
});
