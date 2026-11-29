import assert from 'node:assert/strict';
import test from 'node:test';
import { createPresentedFrameReader, parseVideoRange } from '../src/phase2/phase2-server.mjs';

test('the local player requests the correct byte ranges for playback and seeking', () => {
  assert.deepEqual(parseVideoRange(undefined, 100), { start: 0, end: 99, partial: false });
  assert.deepEqual(parseVideoRange('bytes=23-', 100), { start: 23, end: 99, partial: true });
  assert.deepEqual(parseVideoRange('bytes=23-40', 100), { start: 23, end: 40, partial: true });
  assert.deepEqual(parseVideoRange('bytes=90-120', 100), { start: 90, end: 99, partial: true });
  assert.deepEqual(parseVideoRange('bytes=-25', 100), { start: 75, end: 99, partial: true });
  for (const invalid of ['bytes=-0', 'bytes=23-4', 'bytes=100-', 'bytes=1-4,8-9', 'nonsense']) {
    assert.equal(parseVideoRange(invalid, 100), null, invalid);
  }
});

test('the frame reader decodes no later frame than the requested presentation and restarts on seeks', async () => {
  const read = [];
  const closed = [];
  const source = createPresentedFrameReader(async function* (start) {
    try {
      for (let frameIndex = start; frameIndex < 105; frameIndex++) {
        read.push(frameIndex);
        yield { frameIndex };
      }
    } finally { closed.push(start); }
  });
  assert.deepEqual(await Promise.all([source.read(5), source.read(8)]), [{ frameIndex: 5 }, { frameIndex: 8 }]);
  assert.deepEqual(read, [5, 6, 7, 8]);
  assert.deepEqual(await source.read(2), { frameIndex: 2 });
  assert.deepEqual(await source.read(104), { frameIndex: 104 });
  assert.deepEqual(read, [5, 6, 7, 8, 2, 104]);
  await assert.rejects(source.read(105), /呈現的影片影格/u);
  assert.deepEqual(await source.read(4), { frameIndex: 4 });
  await source.close();
  assert.deepEqual(closed, [5, 2, 104, 4]);
});
