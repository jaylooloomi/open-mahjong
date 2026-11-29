import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, rmdir, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { findCachedScan, requireVerifiedScan, writeScanReceipt } from '../src/phase1/scan-cache.mjs';
import { buildSnapshotDocument, emptyState } from '../src/phase1/snapshot.mjs';

const identity = {
  schemaVersion: 1,
  sources: { image: 'a'.repeat(64), video: 'b'.repeat(64) },
  engine: 'c'.repeat(64),
};

function document(kind, frames, sha = identity.sources[kind]) {
  const snapshots = frames.map((index, sequence) => ({
    sequence, source: { timeMs: index * 10, frameIndex: index }, state: emptyState(), roundId: null,
  }));
  return JSON.stringify(buildSnapshotDocument({
    source: { kind, name: kind + '.fixture', sha256: sha },
    snapshots,
  }));
}

async function writeScan(root, name, { sampleIntervalMs = 0, videoHash, frames = [0, 4] } = {}) {
  const study = join(root, name);
  const scan = join(study, 'scan');
  await mkdir(study);
  await mkdir(scan);
  const report = {
    checks: [{ name: 'Source-frame coverage', passed: true }],
    sources: { video: {
      coverage: { startMs: 0, endMs: null, sampleIntervalMs, framesAnalyzed: 5 },
      media: { frameCount: 5 }, first: { frameIndex: 0 }, last: { frameIndex: 4 },
    } },
  };
  await Promise.all([
    writeFile(join(scan, 'acceptance-report.json'), JSON.stringify(report)),
    writeFile(join(scan, 'image-snapshots.json'), document('image', [0])),
    writeFile(join(scan, 'video-snapshots.json'), document('video', frames, videoHash)),
  ]);
  return scan;
}

test('raw scans reuse the newest matching, complete, unmodified scan and reject linked or unrelated output', async t => {
  const root = await mkdtemp(join(tmpdir(), 'open-mahjong-scan-cache-'));
  const symlinkPath = join(root, 'study-link', 'scan');
  t.after(async () => {
    await rm(symlinkPath, { force: true });
    for (const studyName of await readdir(root)) {
      const study = join(root, studyName);
      if (studyName !== 'study-link') {
        const scan = join(study, 'scan');
        for (const name of await readdir(scan)) await rm(join(scan, name));
        await rmdir(scan);
      }
      await rmdir(study);
    }
    await rmdir(root);
  });
  const old = await writeScan(root, 'study-old');
  const recent = await writeScan(root, 'study-recent');
  const unrelated = await writeScan(root, 'misc');
  assert.equal(await findCachedScan(root, identity), null);
  await assert.rejects(requireVerifiedScan(old, identity), /no usable verification receipt/);
  const oldReceipt = await writeScanReceipt(old, identity);
  const recentReceipt = await writeScanReceipt(recent, identity);
  await writeScanReceipt(unrelated, identity);
  const latest = new Date(Date.now() + 1500);
  await utimes(recentReceipt, latest, latest);
  assert.equal(await findCachedScan(root, identity), recent);
  assert.equal(await requireVerifiedScan(recent, identity), recent);
  await assert.rejects(requireVerifiedScan(recent, { ...identity, engine: 'd'.repeat(64) }), /does not match/);
  await assert.rejects(writeScanReceipt(old, identity), /receipt already exists/);
  assert.equal(JSON.parse(await readFile(oldReceipt)).frames, 5);
  assert.equal(await findCachedScan(root, { ...identity, engine: 'd'.repeat(64) }), null);
  assert.equal(await findCachedScan(root, { ...identity, sources: { ...identity.sources, image: 'd'.repeat(64) } }), null);

  const videoFile = join(recent, 'video-snapshots.json');
  await writeFile(videoFile, (await readFile(videoFile, 'utf8')).replace('video.fixture', 'video.changed'));
  await assert.rejects(requireVerifiedScan(recent, identity), /does not match/);
  assert.equal(await findCachedScan(root, identity), old);
  await mkdir(join(root, 'study-link'));
  await symlink(unrelated, symlinkPath, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(requireVerifiedScan(symlinkPath, identity), /does not match/);
  await rm(oldReceipt);
  assert.equal(await findCachedScan(root, identity), null);

  const sampled = await writeScan(root, 'study-sampled', { sampleIntervalMs: 500 });
  await assert.rejects(writeScanReceipt(sampled, identity), /complete verified source-frame scan/);
  const wrongSource = await writeScan(root, 'study-wrongsource', { videoHash: 'e'.repeat(64) });
  await assert.rejects(writeScanReceipt(wrongSource, identity), /mismatched video source/);
  const missingEnd = await writeScan(root, 'study-missingend', { frames: [0, 3] });
  await assert.rejects(writeScanReceipt(missingEnd, identity), /does not include both source endpoints/);
});
