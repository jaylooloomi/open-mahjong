import { isCliEntry } from '../src/shared/cli-entry.mjs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { buildSettlementDeltaProfile, locateSettlementDeltaSource, readSettlementDeltaFixture, readSettlementDeltaFrame } from './build-settlement-delta-profile.mjs';
import { readSettlementDeltas } from '../src/phase1/settlement-deltas.mjs';
import { snapshotAtAnchor } from '../src/phase1/read-snapshots.mjs';

function createCounts() {
  return { labeled: 0, correct: 0, abstained: 0, wrong: 0, blankOrOffPanel: 0, unsupportedClaims: 0, signFlips: 0, falseZeroValues: 0 };
}

function recordDelta(counts, expected, observed, position) {
  const value = expected === null ? null : Number(expected.replaceAll(',', ''));
  if (observed?.value === 0 && value !== 0) counts.falseZeroValues++;
  if (expected === null) {
    counts.blankOrOffPanel++;
    if (observed !== null) counts.unsupportedClaims++;
    return;
  }

  counts.labeled++;
  if (observed === null) {
    counts.abstained++;
    return;
  }
  if ((observed.text?.[0] === '+' || observed.text?.[0] === '-') && observed.text[0] !== expected[0]) counts.signFlips++;
  if (observed.position === position && observed.text === expected && observed.value === value &&
      Array.isArray(observed.bounds) && observed.bounds.length === 4 && observed.bounds.every(Number.isSafeInteger) &&
      observed.bounds[0] >= 0 && observed.bounds[1] >= 0 && observed.bounds[2] > 0 && observed.bounds[3] > 0) {
    counts.correct++;
  } else {
    counts.wrong++;
  }
}

function passes(counts, required) {
  return counts.correct >= required && counts.wrong === 0 && counts.unsupportedClaims === 0 &&
    counts.signFlips === 0 && counts.falseZeroValues === 0;
}

export async function verifySettlementDeltas(source, { profile, document } = {}) {
  const fixture = await readSettlementDeltaFixture();
  if (document != null && (document.source?.kind !== 'video' || document.source.sha256 !== fixture.sourceSha256 ||
      !Array.isArray(document.snapshots) || document.snapshots.length === 0)) {
    throw new Error('These emitted snapshots do not match the settlement delta source.');
  }
  const seekIndex = await locateSettlementDeltaSource(source);
  profile ??= await buildSettlementDeltaProfile(source, { fixture, seekIndex });
  const counts = createCounts();
  const rows = [];
  const emitted = document == null ? null : { counts: createCounts(), missingLocators: 0, rows: [] };
  for (const [seconds, expected] of fixture.holdout) {
    const frame = await readSettlementDeltaFrame(source, seekIndex, seconds);
    const values = readSettlementDeltas(frame, profile);
    const anchor = { timeMs: frame.timeMs, frameIndex: frame.frameIndex };
    const snapshot = emitted ? snapshotAtAnchor(document.snapshots, frame.frameIndex, frame.timeMs) : null;
    if (emitted && !snapshot) emitted.missingLocators++;
    for (const [index, position] of fixture.seatOrder.entries()) {
      const truth = expected[index];
      const observed = values?.[position] ?? null;
      const pilotAbstained = fixture.expectedAbstentions.some(([time, seat]) => time === seconds && seat === position);
      recordDelta(counts, truth, observed, position);
      rows.push({ ...anchor, position, expected: truth, observed, pilotAbstained });
      if (emitted) {
        const saved = snapshot?.state?.settlement?.currencyDeltas?.[position] ?? null;
        if (snapshot) recordDelta(emitted.counts, truth, saved, position);
        emitted.rows.push({ ...anchor, heldFrom: snapshot?.source ?? null, position, expected: truth, observed: saved });
      }
    }
  }
  const rawPassed = passes(counts, fixture.minimumCorrect);
  if (emitted) emitted.passed = emitted.missingLocators === 0 && passes(emitted.counts, fixture.minimumCorrect);
  return {
    passed: rawPassed && (emitted?.passed ?? true), rawPassed,
    sourceSha256: fixture.sourceSha256,
    counts,
    rows,
    emitted,
    scope: 'Explicit signed numbers on four score-panel lanes. Blank or uncertain lanes remain null. No value is inferred from a role or balance.',
  };
}

async function main() {
  const [, , source, output, snapshots] = process.argv;
  if (!source || !output) throw new Error('Usage: node verify-settlement-deltas.mjs <recording> <report.json> [video-snapshots.json]');
  const document = snapshots ? JSON.parse(await readFile(snapshots, 'utf8')) : null;
  const report = await verifySettlementDeltas(source, { document });
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(report, null, 2) + '\n');
  const emitted = report.emitted && {
    passed: report.emitted.passed, missingLocators: report.emitted.missingLocators, ...report.emitted.counts,
  };
  console.log(JSON.stringify({ passed: report.passed, ...report.counts, emitted }));
  if (!report.passed) process.exitCode = 1;
}

export async function runCli() {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

if (isCliEntry(import.meta.url)) await runCli();
