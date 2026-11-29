import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { selectLocalMedia } from '../src/shared/local-media.mjs';

test('one-command delivery selects unambiguous local media and keeps explicit arguments', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'open-mahjong-sources-'));
  try {
    const image = join(directory, '截圖 #1.PNG');
    const video = join(directory, '影片.mp4');
    await Promise.all([writeFile(image, ''), writeFile(video, ''), writeFile(join(directory, '規則.pdf'), '')]);
    assert.deepEqual(await selectLocalMedia({}, directory), { image, video });
    await writeFile(join(directory, '第二支影片.mkv'), '');
    await assert.rejects(selectLocalMedia({}, directory), /Provide --video/);
    assert.deepEqual(await selectLocalMedia({ video }, directory), { image, video });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
