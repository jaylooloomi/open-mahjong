import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { decodeVideo, mediaToolPath } from '../src/shared/media.mjs';
import { applyOpeningReview } from '../src/phase1/review-openings.mjs';
import { buildSnapshotDocument, emptyState } from '../src/phase1/snapshot.mjs';

test('source-reviewed openings can insert and amend frames while retaining the original round results', async t => {
  const root = await mkdtemp(join(tmpdir(), 'open-mahjong-review-opening-'));
  const video = join(root, 'fixture.mp4');
  t.after(async () => {
    await rm(video, { force: true });
    await rmdir(root);
  });
  const made = spawnSync(mediaToolPath('ffmpeg'), [
    '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=48x32:rate=10:duration=1',
    '-c:v', 'libx264', '-g', '5', '-threads:v', '1', video,
  ], { encoding: 'utf8', windowsHide: true });
  assert.equal(made.status, 0, made.error?.message ?? made.stderr);
  const frames = [];
  for await (const { frameIndex, timeMs } of decodeVideo(video)) frames.push({ frameIndex, timeMs });
  const sha256 = createHash('sha256').update(await readFile(video)).digest('hex');
  const snapshots = [0, 1, 3, 5, 6, 8, 9].map((frame, sequence) => ({
    sequence, source: frames[frame], state: emptyState(),
    roundId: frame === 3 || frame === 5 ? 'one' : frame >= 8 ? 'two' : null,
    signals: frame === 3 || frame === 8 ? { firstDiscard: true } : null,
  }));
  const input = buildSnapshotDocument({ source: { kind: 'video', name: 'fixture.mp4', sha256 }, snapshots,
    rounds: [
      { id: 'one', start: frames[3], end: frames[5], outcome: 'win', status: 'complete', firstSnapshot: 2, lastSnapshot: 3 },
      { id: 'two', start: frames[8], end: frames[9], outcome: 'draw', status: 'complete', firstSnapshot: 5, lastSnapshot: 6 },
    ] });
  const entry = (roundId, detected, earlier, tile) => ({ roundId, detectorFrameIndex: detected,
    previous: frames[earlier - 1], source: frames[earlier], discard: { position: 'bottom', tile, bounds: [5, 5, 9, 8] },
    note: 'Reviewed adjacent source frames.',
  });
  const review = { schemaVersion: 1, sourceSha256: sha256, openings: [entry('one', 3, 2, 'E'), entry('two', 8, 6, null)] };
  const original = JSON.stringify(input);
  const { document, report } = await applyOpeningReview(input, video, review);
  assert.equal(JSON.stringify(input), original);
  assert.deepEqual(document.rounds.map(round => [round.start.frameIndex, round.end.frameIndex, round.outcome]),
    [[2, 5, 'win'], [6, 9, 'draw']]);
  assert.deepEqual(document.snapshots.filter(snapshot => snapshot.signals?.firstDiscard).map(snapshot => snapshot.source.frameIndex), [2, 6]);
  assert.equal(document.snapshots.find(snapshot => snapshot.source.frameIndex === 6).state.issues
    .some(issue => issue.path === '/discardAnimation/tile'), true);
  assert.deepEqual(report.corrections.map(correction => correction.wasRetainedSnapshot), [false, true]);
  await assert.rejects(applyOpeningReview(input, video, { ...review, sourceSha256: '1'.repeat(64) }), /matching/);
  await assert.rejects(applyOpeningReview(input, video, { ...review, openings: [entry('two', 8, 4, null)] }), /unexpected starting state/);
});
