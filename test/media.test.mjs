import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildVideoSeekIndex, decodeVideo, mediaToolPath, probeMedia, videoPresentationTimes } from '../src/shared/media.mjs';

async function collect(frames) {
  const result = [];
  for await (const frame of frames) result.push(frame);
  return result;
}

test('seeked variable-rate frames equal a linear decode byte for byte', async t => {
  for (const executable of ['ffmpeg', 'ffprobe']) {
    if (spawnSync(mediaToolPath(executable), ['-version'], { windowsHide: true }).status !== 0) {
      t.skip(executable + ' is unavailable');
      return;
    }
  }
  const directory = await mkdtemp(join(tmpdir(), 'open-mahjong-media-'));
  try {
    const video = join(directory, 'synthetic-vfr.mp4');
    const generated = spawnSync(mediaToolPath('ffmpeg'), [
      '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=48x32:rate=20:duration=1',
      '-vf', "select='not(eq(mod(n,3),1))'", '-fps_mode', 'vfr', '-c:v', 'libx264',
      '-bf', '2', '-g', '20', '-threads:v', '1', video,
    ], { windowsHide: true, encoding: 'utf8' });
    assert.equal(generated.status, 0, generated.error?.message ?? generated.stderr);
    const media = await probeMedia(video);
    const all = await collect(decodeVideo(video));
    assert.equal(all.length, media.frameCount);
    assert(all.length > 10);
    assert.notEqual(all[1].timeMs - all[0].timeMs, all[2].timeMs - all[1].timeMs);
    const seekIndex = await buildVideoSeekIndex(video);
    const times = videoPresentationTimes(seekIndex);
    assert.equal(times.length, all.length);
    assert.ok(times.every((timeMs, index) => Math.abs(all[index].timeMs - timeMs) < 0.001));
    const startMs = all[4].timeMs;
    const endMs = all[9].timeMs;
    const fast = await collect(decodeVideo(video, { startMs, endMs, seekIndex }));
    assert.deepEqual(fast, all.slice(4, 9));
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});
