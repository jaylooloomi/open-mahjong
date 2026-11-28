import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildPractice } from './teach.mjs';

test('offline study uses a hash-matched local source, escapes text and preserves existing outputs', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'open-mahjong-render-'));
  try {
    const media = join(directory, '來源 #1.mp4');
    const bytes = 'Synthetic test bytes for the source identity check';
    const hash = createHash('sha256').update(bytes).digest('hex');
    const video = join(directory, 'review.json');
    const practice = join(directory, 'practice.json');
    const output = join(directory, 'pages', 'study.html');
    const wrongOutput = join(directory, 'pages', 'wrong.html');
    const problems = buildPractice();
    const document = {
      profile: problems.profile, source: { kind: 'video', name: '<img src=x>', sha256: hash },
      groupEvidence: '<img src=x>',
      lessons: problems.lessons,
      rounds: [{ id: 'round-1', status: 'partial', outcome: 'unknown', opening: null,
        ending: null, handShape: { status: 'unknown' }, visibleGroupExamples: [] }],
    };
    await writeFile(media, bytes);
    await writeFile(video, JSON.stringify(document));
    await writeFile(practice, JSON.stringify(problems));
    const script = fileURLToPath(new URL('./render-study.mjs', import.meta.url));
    const run = dest => spawnSync(process.execPath, [
      script, '--review', video, '--practice', practice, '--video', media, '--output', dest,
    ], { encoding: 'utf8' });
    assert.equal(run(output).status, 0);
    const html = await readFile(output, 'utf8');
    assert.match(html, /%20%231\.mp4/);
    assert(html.includes('&lt;img src=x&gt;'));
    assert.match(html, /default-src 'none'/);
    assert.equal(run(output).status, 1);
    assert.equal(await readFile(output, 'utf8'), html);
    await writeFile(media, bytes + ' changed');
    const mismatch = run(wrongOutput);
    assert.equal(mismatch.status, 1);
    assert.match(mismatch.stderr, /SHA-256/);
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});
