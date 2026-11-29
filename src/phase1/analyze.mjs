import { availableParallelism } from 'node:os';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { basename } from 'node:path';
import { readImage, decodeVideo } from '../shared/media.mjs';
import { recognizeFrame } from './vision.mjs';
import { buildSnapshotDocument } from './snapshot.mjs';
import { createTimeline } from './timeline.mjs';
import { recognizeInOrder } from './vision-pool.mjs';
import { readSnapshotDocument } from './read-snapshots.mjs';

async function sha256(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

function locator(frame) {
  return { timeMs: frame.timeMs ?? 0, frameIndex: frame.frameIndex ?? null };
}

async function classify(frame, source) {
  return await recognizeFrame({ ...frame, rgb: frame.data, source });
}

async function* recognizeSerial(frames) {
  for await (const frame of frames) {
    const source = locator(frame);
    yield { source, observation: await classify(frame, source) };
  }
}

export async function analyze(path, { kind, sampleIntervalMs = 0, startMs = 0, endMs, onProgress, jobs } = {}) {
  if (!['image', 'video'].includes(kind)) throw new Error('Expected image or video input.');
  const timeline = createTimeline();
  const source = { kind, name: basename(path), sha256: await sha256(path) };
  const workers = kind === 'image' ? 1 : jobs ?? (sampleIntervalMs === 0 ? Math.min(12, availableParallelism()) : 1);
  if (!Number.isSafeInteger(workers) || workers < 1 || workers > 32) throw new Error('jobs must be an integer from 1 through 32.');
  const coverage = { startMs, endMs: endMs ?? null, sampleIntervalMs, workers, framesAnalyzed: 0 };
  let result;
  if (kind === 'image') {
    const frame = await readImage(path);
    const reference = locator(frame);
    const { state, evidence } = await classify(frame, reference);
    result = { snapshots: [{ sequence: 0, source: reference, state, roundId: null, ...(evidence ? { evidence } : {}) }], rounds: [] };
    coverage.framesAnalyzed = 1;
  } else {
    let nextProgressMs = startMs + 300000;
    const frames = decodeVideo(path, { sampleIntervalMs, startMs, endMs });
    const observations = workers > 1 ? recognizeInOrder(frames, workers) : recognizeSerial(frames);
    for await (const { source: reference, observation } of observations) {
      timeline.push({ source: reference, ...observation });
      coverage.framesAnalyzed++;
      if (reference.timeMs >= nextProgressMs) {
        onProgress?.(reference, coverage.framesAnalyzed);
        nextProgressMs = reference.timeMs + 300000;
      }
    }
    result = timeline.finish();
  }
  const document = buildSnapshotDocument({ source, ...result });
  readSnapshotDocument(document);
  return { document, coverage };
}
