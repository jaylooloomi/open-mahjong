import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPresentedFrameQueue } from '../web/phase2/phase2-app.mjs';

test('decoding catches up to the newest presented frame without waiting for another callback', async () => {
  const started = [];
  let unblock;
  const held = new Promise(resolve => { unblock = resolve; });
  let busy = 0;
  const queue = createPresentedFrameQueue(async frame => {
    started.push(frame.mediaTimeMs);
    if (frame.mediaTimeMs === 0) await held;
  }, () => busy++);
  const first = queue.present({ mediaTimeMs: 0 });
  await queue.present({ mediaTimeMs: 32 });
  await queue.present({ mediaTimeMs: 48 });
  assert.deepEqual(started, [0]);
  assert.equal(busy, 2);
  unblock();
  await first;
  assert.deepEqual(started, [0, 48]);
  await queue.present({ mediaTimeMs: 64 });
  assert.deepEqual(started, [0, 48]);
});

test('pausing clears frames queued while decoding was busy', async () => {
  const started = [];
  let unblock;
  const held = new Promise(resolve => { unblock = resolve; });
  const queue = createPresentedFrameQueue(async frame => {
    started.push(frame.mediaTimeMs);
    if (frame.mediaTimeMs === 0) await held;
  }, () => {});
  const first = queue.present({ mediaTimeMs: 0 });
  await queue.present({ mediaTimeMs: 32 });
  queue.clear();
  unblock();
  await first;
  assert.deepEqual(started, [0]);
  await queue.present({ mediaTimeMs: 64 });
  assert.deepEqual(started, [0, 64]);
});
