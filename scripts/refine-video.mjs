import { isCliEntry } from '../src/shared/cli-entry.mjs';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { auditRounds } from './audit-rounds.mjs';
import { buildVideoSeekIndex, decodeVideo, probeMedia } from '../src/shared/media.mjs';
import { readSnapshotDocument } from '../src/phase1/read-snapshots.mjs';
import { createTimeline } from '../src/phase1/timeline.mjs';
import { recognizeInOrder } from '../src/phase1/vision-pool.mjs';

function replayWindows(document, durationMs, extraWindows) {
  const audit = auditRounds(document);
  const proposed = [];
  function add(startMs, endMs) {
    proposed.push({ startMs: Math.max(0, startMs), endMs: Math.min(durationMs, endMs) });
  }
  for (const round of audit.rounds) {
    const opening = (round.start ?? round.firstObserved).timeMs;
    add(opening - 4500, opening + 750);
    if (round.outcomeEvidence === 'winner-badge') {
      add(round.end.timeMs - 7500, round.end.timeMs + 500);
    } else if (!round.end) {
      add(round.lastObserved.timeMs - 20000, round.lastObserved.timeMs + 1000);
    }
  }
  for (const candidate of audit.needsReview.setupCandidates) {
    add(candidate.source.timeMs - 500, candidate.firstObservedDiscard.timeMs + 750);
  }
  for (const { startMs, endMs } of extraWindows) {
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) add(startMs, endMs);
  }
  const merged = [];
  for (const window of proposed.sort((a, b) => a.startMs - b.startMs)) {
    const previous = merged.at(-1);
    if (previous && previous.endMs >= window.startMs) previous.endMs = Math.max(previous.endMs, window.endMs);
    else if (window.endMs > window.startMs) merged.push(window);
  }
  return merged;
}

async function sourceHash(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

export async function refineVideo(document, original, { workers = 4, onWindow, extraWindows = [] } = {}) {
  readSnapshotDocument(document);
  if (document.source.kind !== 'video' || document.revisions.length) {
    throw new Error('Replay requires an unrevised video snapshot export.');
  }
  if (await sourceHash(original) !== document.source.sha256) {
    throw new Error('The video does not match the source hash in the export.');
  }
  const media = await probeMedia(original);
  const durationMs = media.durationMs ?? document.snapshots.at(-1).source.timeMs + 1;
  const seekIndex = await buildVideoSeekIndex(original, { frameCount: media.frameCount });
  const windows = replayWindows(document, durationMs, extraWindows);
  const timeline = createTimeline();
  let cursor = 0;

  function retain(snapshot) {
    const { state, source, evidence, signals } = snapshot;
    timeline.push({
      state, source, evidence, retain: true,
      signals: { ...signals, retainedBoundary: true, roundResult: signals?.roundResult ?? state.settlement?.outcome },
    });
  }

  for (const window of windows) {
    while (document.snapshots[cursor]?.source.timeMs < window.startMs) retain(document.snapshots[cursor++]);
    while (document.snapshots[cursor]?.source.timeMs < window.endMs) cursor++;
    window.framesAnalyzed = 0;
    const frames = decodeVideo(original, { ...window, seekIndex });
    for await (const { source, observation } of recognizeInOrder(frames, workers)) {
      timeline.push({ source, ...observation });
      window.framesAnalyzed++;
    }
    if (!window.framesAnalyzed) throw new Error('No frame decoded in a selected replay window.');
    onWindow?.(window);
  }
  while (cursor < document.snapshots.length) retain(document.snapshots[cursor++]);
  const refined = readSnapshotDocument({ ...document, ...timeline.finish() });
  return {
    document: refined,
    report: {
      source: document.source, frameCount: media.frameCount, windows,
      replayedFrames: windows.reduce((sum, window) => sum + window.framesAnalyzed, 0),
      baselineSnapshots: document.snapshots.length, refinedSnapshots: refined.snapshots.length,
      baselineRounds: document.rounds.length, refinedRounds: refined.rounds.length,
    },
  };
}

async function main() {
  const [, , input, video, output, reportPath] = process.argv;
  if (!input || !video || !output || !reportPath) {
    throw new Error('Usage: node scripts/refine-video.mjs <baseline.json> <source.mp4> <refined.json> <replay-report.json>');
  }
  const baseline = readSnapshotDocument(await readFile(input, 'utf8'));
  const result = await refineVideo(baseline, video, {
    onWindow: ({ startMs, endMs, framesAnalyzed }) =>
      console.log('Replayed ' + framesAnalyzed + ' frames at ' + Math.round(startMs / 1000) + '–' + Math.round(endMs / 1000) + 's.'),
  });
  await mkdir(dirname(output), { recursive: true });
  await mkdir(dirname(reportPath), { recursive: true });
  await writeFile(output, JSON.stringify(result.document) + '\n');
  await writeFile(reportPath, JSON.stringify(result.report, null, 2) + '\n');
  console.log(JSON.stringify({ replayedFrames: result.report.replayedFrames, rounds: result.report.refinedRounds }));
}

export async function runCli() {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

if (isCliEntry(import.meta.url)) await runCli();
