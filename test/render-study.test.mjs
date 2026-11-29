import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildPractice, buildStudyPractice } from '../scripts/teach.mjs';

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
    const script = fileURLToPath(new URL('../scripts/render-study.mjs', import.meta.url));
    const run = dest => spawnSync(process.execPath, [
      script, '--review', video, '--practice', practice, '--video', media, '--output', dest,
    ], { encoding: 'utf8' });
    assert.equal(run(output).status, 0);
    const html = await readFile(output, 'utf8');
    assert.match(html, /%20%231\.mp4/);
    assert(html.includes('&lt;img src=x&gt;'));
    assert.match(html, /default-src 'none'/);
    assert.doesNotMatch(html, /<details[^>]+data-snapshot-timeline/);
    assert.doesNotMatch(html, /<article[^>]+data-source-exercise/);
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

test('renders paged round changes with exact locators and links only the matching full export', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'open-mahjong-timeline-'));
  try {
    const media = join(directory, 'source.mp4');
    const bytes = 'Local synthetic media identity';
    const hash = createHash('sha256').update(bytes).digest('hex');
    const source = { kind: 'video', name: 'source.mp4', sha256: hash };
    const review = join(directory, 'review.json');
    const practice = join(directory, 'practice.json');
    const snapshots = join(directory, 'video-snapshots.json');
    const output = join(directory, 'pages', 'study.html');
    const problems = buildPractice();
    const suspicious = '</script><img src=x onerror=alert(1)>';
    const entries = Array.from({ length: 25 }, (_, index) => ({ sequence: index + 1,
      source: { timeMs: (index + 1) * 130.0381, frameIndex: (index + 1) * 8 },
      changes: [index === 0 ? suspicious : '倒數：' + index + ' 秒'],
    }));
    const snapshotTimeline = { snapshotCount: 30, firstSequence: 1, lastSequence: 25, entries };
    const reviewContent = {
      profile: problems.profile, source, lessons: problems.lessons,
      rounds: [{ id: 'round-1', status: 'partial', outcome: 'unknown', opening: null,
        ending: null, visibleGroupExamples: [{ type: 'chi', position: 'top', tiles: ['1m', '2m', '3m'],
          firstObserved: entries[1].source, lastObserved: entries[8].source, observations: 7 }], snapshotTimeline }],
    };
    const studyPractice = buildStudyPractice(reviewContent);
    await Promise.all([
      writeFile(media, bytes), writeFile(review, JSON.stringify(reviewContent)),
      writeFile(practice, JSON.stringify(studyPractice)),
      writeFile(snapshots, JSON.stringify({ schemaVersion: 1, source, snapshots: [] })),
    ]);
    const script = fileURLToPath(new URL('../scripts/render-study.mjs', import.meta.url));
    const run = (dest, extra = []) => spawnSync(process.execPath, [
      script, '--review', review, '--practice', practice, '--video', media, '--output', dest, ...extra,
    ], { encoding: 'utf8' });
    const result = run(output);
    assert.equal(result.status, 0, result.stderr);
    const html = await readFile(output, 'utf8');
    const embedded = /<script type="application\/json" data-timeline-data>([\s\S]*?)<\/script>/u.exec(html);
    assert(embedded);
    assert.deepEqual(JSON.parse(embedded[1]), snapshotTimeline);
    assert(!html.includes(suspicious));
    assert.match(html, /data-timeline-page aria-label="快照時間軸頁碼"/u);
    assert.match(html, /data-timeline-current/);
    assert.match(html, /data-raw-snapshots href="\.\.\/video-snapshots\.json"/);
    assert.match(html, /class="source-practice"/);
    assert.match(html, /data-source-exercise="source-round-1" data-source-round="round-1"/);
    assert(html.includes('data-ms="' + entries[1].source.timeMs + '"'));
    assert(html.includes('data-frame="' + entries[1].source.frameIndex + '"'));
    assert.match(html, /data-answer="chi"[^]*?class="practice-feedback small"/u);
    assert(html.includes(studyPractice.sourceExercises[0].answer.explanation));

    await writeFile(snapshots, JSON.stringify({ snapshots: [], schemaVersion: 1, source }));
    const reordered = join(directory, 'reordered.html');
    assert.equal(run(reordered, ['--snapshots', snapshots]).status, 0);
    assert.match(await readFile(reordered, 'utf8'), /<a data-raw-snapshots/);

    await writeFile(snapshots, JSON.stringify({ schemaVersion: 1, source: { ...source, sha256: '0'.repeat(64) }, snapshots: [] }));
    const rejected = run(join(directory, 'wrong.html'), ['--snapshots', snapshots]);
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /does not match the review source/u);
    const fallback = join(directory, 'unlinked.html');
    assert.equal(run(fallback).status, 0);
    assert.doesNotMatch(await readFile(fallback, 'utf8'), /<a data-raw-snapshots/);

    studyPractice.sourceExercises[0].sourceSha256 = '9'.repeat(64);
    await writeFile(practice, JSON.stringify(studyPractice));
    const stalePractice = run(join(directory, 'invalid-practice.html'));
    assert.equal(stalePractice.status, 1);
    assert.match(stalePractice.stderr, /Invalid practice exercise or source locator/u);
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});
