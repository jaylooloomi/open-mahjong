import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { buildVideoSeekIndex, decodeVideo, mediaToolPath } from './media.mjs';
import { readSnapshotDocument } from './read-snapshots.mjs';

const { values } = parseArgs({ options: {
  input: { type: 'string' }, video: { type: 'string' }, output: { type: 'string' },
  round: { type: 'string', multiple: true },
} });

function png(frame) {
  const encoded = spawnSync(mediaToolPath('ffmpeg'), [
    '-hide_banner', '-loglevel', 'error', '-f', 'rawvideo', '-pixel_format', 'rgb24',
    '-video_size', frame.width + 'x' + frame.height, '-i', 'pipe:0',
    '-frames:v', '1', '-c:v', 'png', '-threads:v', '1', '-f', 'image2pipe', 'pipe:1',
  ], { input: frame.data, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
  assert.equal(encoded.status, 0, encoded.error?.message ?? encoded.stderr.toString('utf8'));
  assert.equal(encoded.stdout.subarray(1, 4).toString('ascii'), 'PNG', 'Expected an encoded PNG.');
  return encoded.stdout;
}

async function sourceHash(path) {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path)) hash.update(bytes);
  return hash.digest('hex');
}

async function main() {
  if (!values.input || !values.video || !values.output) {
    throw new Error('Usage: node export-round-evidence.mjs --input <snapshots.json> --video <source> --output <directory> [--round <id>]');
  }
  const video = readSnapshotDocument(await readFile(values.input, 'utf8'));
  if (video.source.kind !== 'video' || video.source.sha256 !== await sourceHash(values.video)) {
    throw new Error('The video file does not match the snapshot source.');
  }
  const selected = video.rounds.filter(round => !values.round || values.round.includes(round.id));
  if (!selected.length || (values.round && values.round.some(id => !selected.some(round => round.id === id)))) {
    throw new Error('One or more requested round IDs were not found.');
  }
  await mkdir(values.output, { recursive: true });
  const seekIndex = await buildVideoSeekIndex(values.video);
  const manifest = { schemaVersion: 1, source: video.source, rounds: [] };

  for (const round of selected) {
    const ordinal = video.rounds.indexOf(round) + 1;
    const record = { id: round.id, outcome: round.outcome, start: null, end: null };
    for (const kind of ['start', 'end']) {
      const origin = round[kind];
      if (!origin || origin.frameIndex == null) continue;
      const frames = decodeVideo(values.video, { seekIndex, startMs: origin.timeMs, endMs: origin.timeMs + 5, maxFrames: 1 });
      for await (const frame of frames) {
        assert.equal(frame.frameIndex, origin.frameIndex, 'Exact source frame could not be verified.');
        assert(Math.abs(frame.timeMs - origin.timeMs) < 0.01, 'Source timestamp differs.');
        const image = png(frame);
        const file = 'round-' + String(ordinal).padStart(2, '0') + '-' + kind + '.png';
        await writeFile(join(values.output, file), image, { flag: 'wx' });
        record[kind] = {
          file, origin, sha256: createHash('sha256').update(image).digest('hex'),
        };
      }
      if (!record[kind]) throw new Error('Source decoder did not return the requested frame.');
    }
    manifest.rounds.push(record);
  }

  await writeFile(join(values.output, 'evidence.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({
    rounds: selected.length, images: manifest.rounds.reduce((sum, round) => sum + Number(Boolean(round.start)) + Number(Boolean(round.end)), 0),
  }));
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
