import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { buildVideoSeekIndex, decodeVideo, mediaToolPath } from '../src/shared/media.mjs';
import { readSnapshotDocument } from '../src/phase1/read-snapshots.mjs';
import { reviewRevealExamples } from '../src/phase1/review-reveals.mjs';

const { values } = parseArgs({ options: {
  input: { type: 'string' }, video: { type: 'string' }, output: { type: 'string' },
  round: { type: 'string', multiple: true }, reveals: { type: 'string' }, 'opening-review': { type: 'string' },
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

function precedingReviewedFrames(video, review) {
  if (review?.passed !== true || review.source?.sha256 !== video.source.sha256 || !Array.isArray(review.corrections)) {
    throw new Error('The opening review does not match this source.');
  }
  const rounds = new Map(video.rounds.map(round => [round.id, round]));
  const preceding = new Map();
  for (const { roundId, reviewedStart, previousFrame } of review.corrections) {
    const start = rounds.get(roundId)?.start;
    if (!start || !reviewedStart || preceding.has(roundId) || reviewedStart.frameIndex !== start.frameIndex || reviewedStart.timeMs !== start.timeMs ||
      !Number.isSafeInteger(previousFrame?.frameIndex) || previousFrame.frameIndex < 0 || previousFrame.frameIndex + 1 !== start.frameIndex ||
      !Number.isFinite(previousFrame.timeMs) || previousFrame.timeMs < 0 || previousFrame.timeMs >= start.timeMs) {
      throw new Error('Invalid reviewed opening predecessor: ' + roundId);
    }
    preceding.set(roundId, previousFrame);
  }
  return preceding;
}

async function main() {
  if (!values.input || !values.video || !values.output) {
    throw new Error('Usage: node scripts/export-round-evidence.mjs --input <snapshots.json> --video <source> --output <directory> [--round <id>] [--reveals <post-round-reveals.json>] [--opening-review <opening-review-report.json>]');
  }
  const video = readSnapshotDocument(await readFile(values.input, 'utf8'));
  if (video.source.kind !== 'video' || video.source.sha256 !== await sourceHash(values.video)) {
    throw new Error('The video file does not match the snapshot source.');
  }
  const selected = video.rounds.filter(round => !values.round || values.round.includes(round.id));
  if (!selected.length || (values.round && values.round.some(id => !selected.some(round => round.id === id)))) {
    throw new Error('One or more requested round IDs were not found.');
  }
  const revealSources = new Map();
  if (values.reveals !== undefined) {
    const supplement = JSON.parse(await readFile(values.reveals, 'utf8'));
    if (!supplement) throw new Error('A post-result reveal supplement is required.');
    reviewRevealExamples(video, supplement);
    for (const round of supplement.rounds) {
      if (round.rows.length) revealSources.set(round.roundId, round.rows[0].source);
    }
  }
  const predecessors = values['opening-review'] === undefined ? null : precedingReviewedFrames(video,
    JSON.parse(await readFile(values['opening-review'], 'utf8')));
  await mkdir(values.output, { recursive: true });
  const seekIndex = await buildVideoSeekIndex(values.video);
  const manifest = { schemaVersion: 1, source: video.source, rounds: [] };

  for (const round of selected) {
    const ordinal = video.rounds.indexOf(round) + 1;
    const record = { id: round.id, outcome: round.outcome, start: null, end: null };
    const origins = { start: round.start, end: round.end };
    if (values.reveals !== undefined) {
      origins.reveal = revealSources.get(round.id);
      record.reveal = null;
    }
    if (predecessors) {
      origins.beforeOpening = predecessors.get(round.id);
      record.beforeOpening = null;
    }
    for (const [kind, origin] of Object.entries(origins)) {
      if (!origin || origin.frameIndex == null) continue;
      // The decoder and container index can round the same timestamp in opposite directions.
      const frames = decodeVideo(values.video, {
        seekIndex, startMs: Math.max(0, origin.timeMs - 0.01), endMs: origin.timeMs + 0.01,
      });
      for await (const frame of frames) {
        if (frame.frameIndex !== origin.frameIndex) continue;
        assert(Math.abs(frame.timeMs - origin.timeMs) < 0.01, 'Source timestamp differs.');
        const image = png(frame);
        const file = 'round-' + String(ordinal).padStart(2, '0') + '-' + kind + '.png';
        await writeFile(join(values.output, file), image, { flag: 'wx' });
        record[kind] = {
          file, origin, sha256: createHash('sha256').update(image).digest('hex'),
        };
        break;
      }
      if (!record[kind]) throw new Error('Source decoder did not return ' + round.id + ' ' + kind + ' frame ' + origin.frameIndex + '.');
    }
    manifest.rounds.push(record);
  }

  await writeFile(join(values.output, 'evidence.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({
    rounds: selected.length,
    images: manifest.rounds.reduce((sum, round) =>
      sum + [round.start, round.end, round.reveal, round.beforeOpening].filter(Boolean).length, 0),
  }));
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
