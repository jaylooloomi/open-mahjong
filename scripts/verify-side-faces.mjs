import { isCliEntry } from '../src/shared/cli-entry.mjs';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { buildVideoSeekIndex, decodeVideo } from '../src/shared/media.mjs';
import { prepareLocalProfiles } from '../src/phase1/prepare-profiles.mjs';

export async function verifySideFaces(source) {
  const fixture = JSON.parse(await readFile(new URL('../fixtures/side-meld-holdout.json', import.meta.url), 'utf8'));
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(source)) hash.update(chunk);
  const sourceSha256 = hash.digest('hex');
  if (sourceSha256 !== fixture.sourceSha256) throw new Error('Side-face holdout labels do not match this source.');
  const profiles = await prepareLocalProfiles(source);
  if (!profiles.sideMeldFaces) throw new Error('Side-face profiles were not prepared.');
  const { recognizeFrame } = await import('../src/phase1/vision.mjs');
  const seekIndex = await buildVideoSeekIndex(source);
  const samples = new Map();
  const rows = [];
  const counts = { labeled: 0, correct: 0, abstained: 0, mislabeled: 0, negatives: 0, negativeClaims: 0 };
  const recognizedKinds = new Set();
  for (const [seconds, position, expected] of fixture.rows) {
    if (!samples.has(seconds)) {
      const startMs = seconds * 1000;
      for await (const frame of decodeVideo(source, { seekIndex, startMs, endMs: startMs + 100, maxFrames: 1 })) {
        samples.set(seconds, { observation: recognizeFrame(frame), source: { timeMs: frame.timeMs, frameIndex: frame.frameIndex } });
      }
    }
    const sample = samples.get(seconds);
    if (!sample) throw new Error('Unable to read the held-out frame at ' + seconds + ' seconds.');
    const seat = sample.observation.state.seats.find(seat => seat.position === position);
    const observed = seat.visibleMeldFaces?.find(group => group.groupIndex === 0)?.faces ?? [null, null, null];
    for (let i = 0; i < 3; i++) {
      const truth = expected?.[i] ?? null;
      const prediction = observed[i] ?? null;
      if (truth === null) {
        counts.negatives++;
        if (prediction !== null) counts.negativeClaims++;
      } else {
        counts.labeled++;
        if (prediction === null) counts.abstained++;
        else if (prediction !== truth) counts.mislabeled++;
        else {
          counts.correct++;
          recognizedKinds.add(prediction);
        }
      }
    }
    rows.push({ ...sample.source, position, expected, observed });
  }
  return {
    sourceSha256, counts, recognizedKinds: [...recognizedKinds].sort(), rows,
    passed: counts.correct >= fixture.minimumCorrect && counts.mislabeled === 0 && counts.negativeClaims === 0,
    scope: 'Independently labeled first visible side groups. A reported face does not establish full meld type or count of stacked tiles.',
  };
}

async function main() {
  const [, , source, output] = process.argv;
  if (!source || !output) throw new Error('Usage: node verify-side-faces.mjs <source.mp4> <report.json>');
  const report = await verifySideFaces(source);
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ passed: report.passed, ...report.counts, recognizedKinds: report.recognizedKinds.length }));
  if (!report.passed) process.exitCode = 1;
}

export async function runCli() {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

if (isCliEntry(import.meta.url)) await runCli();
