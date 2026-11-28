import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildVideoSeekIndex, decodeVideo } from './media.mjs';
import { readSnapshotDocument } from './read-snapshots.mjs';

export function postRoundWindows(document, horizonMs = 15000) {
  if (document.source.kind !== 'video' || !Number.isFinite(horizonMs) || horizonMs <= 0) {
    throw new Error('A video with a positive replay horizon is required.');
  }
  const lastVideoTime = document.snapshots.at(-1).source.timeMs;
  const bySequence = new Map(document.snapshots.map(snapshot => [snapshot.sequence, snapshot.source]));
  return document.rounds.flatMap((round, i) => {
    if (!round.end || round.outcome === 'unknown') return [];
    const next = document.rounds[i + 1];
    const startMs = round.end.timeMs + 0.01;
    const nextSnapshot = Number.isInteger(next?.firstSnapshot) ? bySequence.get(next.firstSnapshot) : null;
    const nextObserved = next?.start?.timeMs ?? nextSnapshot?.timeMs ?? Infinity;
    const endMs = Math.min(lastVideoTime + 0.01, startMs + horizonMs, nextObserved);
    return endMs > startMs ? [{ roundId: round.id, outcome: round.outcome, startMs, endMs }] : [];
  });
}

async function sourceHash(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

export async function replayReveals(document, video, observeRevealedHands, { onRound } = {}) {
  const source = readSnapshotDocument(document);
  if (source.source.kind !== 'video' || source.source.sha256 !== await sourceHash(video)) {
    throw new Error('The video does not match the source of the rounds.');
  }
  const windows = postRoundWindows(source);
  const seekIndex = await buildVideoSeekIndex(video);
  const rounds = [];
  for (const window of windows) {
    const rows = [];
    let framesReviewed = 0;
    let lastKey = null;
    for await (const frame of decodeVideo(video, { seekIndex, startMs: window.startMs, endMs: window.endMs })) {
      framesReviewed++;
      const reveal = observeRevealedHands(frame);
      const key = reveal ? JSON.stringify(reveal) : null;
      const locator = { timeMs: frame.timeMs, frameIndex: frame.frameIndex };
      if (reveal && key !== lastKey) rows.push({ source: locator, through: locator, reveal });
      else if (reveal) rows.at(-1).through = locator;
      lastKey = key;
    }
    const result = { ...window, framesReviewed, rows };
    rounds.push(result);
    onRound?.(result);
  }
  return {
    schemaVersion: 1, source: source.source, rounds,
    reviewedFrames: rounds.reduce((sum, round) => sum + round.framesReviewed, 0),
    scope: 'Only face-up information visibly displayed after a confirmed result. These observations do not extend the recorded playable round.',
  };
}

async function main() {
  const [, , snapshots, video, output] = process.argv;
  if (!snapshots || !video || !output) {
    throw new Error('Usage: node post-round-replay.mjs <snapshots.json> <source.mp4> <post-round-reveals.json>');
  }
  const document = readSnapshotDocument(await readFile(snapshots, 'utf8'));
  const { observeRevealedHands } = await import('./revealed-rows.mjs');
  const result = await replayReveals(document, video, observeRevealedHands, {
    onRound: round => console.log(round.roundId + ': ' + round.rows.length + ' face-up observations'),
  });
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify({ rounds: result.rounds.length, reviewedFrames: result.reviewedFrames,
    roundsWithReveals: result.rounds.filter(round => round.rows.length > 0).length }));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
