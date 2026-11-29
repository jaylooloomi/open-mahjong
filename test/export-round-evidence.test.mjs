import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdtemp, readFile, readdir, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { decodeVideo, mediaToolPath, readImage } from '../src/shared/media.mjs';
import { postRoundWindows } from '../scripts/post-round-replay.mjs';
import { buildSnapshotDocument, emptyState } from '../src/phase1/snapshot.mjs';

const exporter = fileURLToPath(new URL('../scripts/export-round-evidence.mjs', import.meta.url));
const realHash = bytes => createHash('sha256').update(bytes).digest('hex');

test('exports the first validated post-result frame and leaves start/end-only output compatible', async t => {
  for (const name of ['ffmpeg', 'ffprobe']) {
    if (spawnSync(mediaToolPath(name), ['-version'], { windowsHide: true }).status !== 0) {
      t.skip(name + ' is unavailable');
      return;
    }
  }
  const directory = await mkdtemp(join(tmpdir(), 'open-mahjong-export-evidence-'));
  t.after(async () => {
    for (const child of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, child.name);
      if (!child.isDirectory()) {
        await rm(path);
        continue;
      }
      for (const name of await readdir(path)) await rm(join(path, name));
      await rmdir(path);
    }
    await rmdir(directory);
  });
  const video = join(directory, 'synthetic.mp4');
  const generated = spawnSync(mediaToolPath('ffmpeg'), [
    '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=48x32:rate=10:duration=1',
    '-c:v', 'libx264', '-g', '5', '-threads:v', '1', video,
  ], { windowsHide: true, encoding: 'utf8' });
  assert.equal(generated.status, 0, generated.error?.message ?? generated.stderr);
  const frames = [];
  for await (const frame of decodeVideo(video)) frames.push(frame);
  const locator = index => ({ timeMs: frames[index].timeMs, frameIndex: frames[index].frameIndex });
  const adjustedLocator = index => ({ ...locator(index), timeMs: locator(index).timeMs + 0.000005 });
  const source = { kind: 'video', name: 'synthetic.mp4', sha256: realHash(await readFile(video)) };
  const id = 'test-round';
  const input = buildSnapshotDocument({
    source,
    snapshots: [1, 4, 9].map((index, sequence) => ({
      sequence, source: locator(index), state: emptyState(), roundId: sequence < 2 ? id : null,
    })),
    rounds: [{ id, start: locator(1), end: locator(4), outcome: 'win', status: 'complete', firstSnapshot: 0, lastSnapshot: 1 }],
  });
  const supplement = {
    schemaVersion: 1, source,
    rounds: [{
      ...postRoundWindows(input)[0],
      rows: [6, 7].map(index => ({
        source: adjustedLocator(index), through: adjustedLocator(index),
        reveal: {
          layout: 'settlement-table-v1', seats: [{
            position: 'bottom',
            rows: [{ bounds: [0, 0, 10, 12], faces: [{ bounds: [0, 0, 10, 12], tile: index === 6 ? null : 'C' }] }],
          }],
        },
      })),
    }],
  };
  const snapshots = join(directory, 'snapshots.json');
  const reveals = join(directory, 'reveals.json');
  const openingReview = join(directory, 'opening-review.json');
  await writeFile(snapshots, JSON.stringify(input));
  await writeFile(reveals, JSON.stringify(supplement));
  await writeFile(openingReview, JSON.stringify({ passed: true, source,
    corrections: [{ roundId: id, reviewedStart: locator(1), previousFrame: locator(0) }],
  }));
  const run = (output, flags = []) => spawnSync(process.execPath, [
    exporter, '--input', snapshots, '--video', video, '--output', output, '--round', id, ...flags,
  ], { windowsHide: true, encoding: 'utf8' });
  const readManifest = async path => JSON.parse(await readFile(join(path, 'evidence.json'), 'utf8'));

  const withReveal = join(directory, 'with-reveal');
  const included = run(withReveal, ['--reveals', reveals, '--opening-review', openingReview]);
  assert.equal(included.status, 0, included.error?.message ?? included.stderr);
  assert.deepEqual(JSON.parse(included.stdout), { rounds: 1, images: 4 });
  const { reveal, beforeOpening } = (await readManifest(withReveal)).rounds[0];
  assert.deepEqual(reveal.origin, adjustedLocator(6));
  assert.equal(reveal.file, 'round-01-reveal.png');
  const evidence = join(withReveal, reveal.file);
  assert.equal(realHash(await readFile(evidence)), reveal.sha256);
  assert.deepEqual((await readImage(evidence)).data, frames[6].data);
  assert.deepEqual(beforeOpening.origin, locator(0));
  assert.deepEqual((await readImage(join(withReveal, beforeOpening.file))).data, frames[0].data);

  const original = join(directory, 'original');
  const bare = run(original);
  assert.equal(bare.status, 0, bare.error?.message ?? bare.stderr);
  assert.deepEqual(JSON.parse(bare.stdout), { rounds: 1, images: 2 });
  assert(!Object.hasOwn((await readManifest(original)).rounds[0], 'reveal'));
  assert(!Object.hasOwn((await readManifest(original)).rounds[0], 'beforeOpening'));

  supplement.rounds[0].rows[0].source = locator(4);
  await writeFile(reveals, JSON.stringify(supplement));
  const invalid = join(directory, 'invalid');
  const rejected = run(invalid, ['--reveals', reveals]);
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /outside its post-result window/);
  await assert.rejects(access(invalid), { code: 'ENOENT' });
});
