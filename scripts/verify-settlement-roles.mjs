import { isCliEntry } from '../src/shared/cli-entry.mjs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { buildSettlementRoleProfile, locateSettlementRoleSource, readSettlementRoleFixture, readSettlementRoleFrame } from './build-settlement-role-profile.mjs';
import { readSettlementRoles } from '../src/phase1/settlement-roles.mjs';
import { snapshotAtAnchor } from '../src/phase1/read-snapshots.mjs';

function countRoles() {
  return { labeled: 0, correct: 0, abstained: 0, mislabeled: 0, negative: 0, unsupportedClaims: 0 };
}

function recordRole(counts, expected, observed, position) {
  if (expected === null) {
    counts.negative++;
    if (observed !== null) counts.unsupportedClaims++;
    return;
  }
  counts.labeled++;
  if (observed === null) {
    counts.abstained++;
  } else if (observed.label === expected && observed.position === position && Array.isArray(observed.bounds) &&
      observed.bounds.length === 4 && observed.bounds.every(Number.isSafeInteger) &&
      observed.bounds[0] >= 0 && observed.bounds[1] >= 0 && observed.bounds[2] > 0 && observed.bounds[3] > 0) {
    counts.correct++;
  } else {
    counts.mislabeled++;
  }
}

function passes(counts, minimumCorrect) {
  return counts.correct >= minimumCorrect && counts.mislabeled === 0 && counts.unsupportedClaims === 0;
}

export async function verifySettlementRoles(source, { profile, document } = {}) {
  const fixture = await readSettlementRoleFixture();
  if (document != null && (document.source?.kind !== 'video' || document.source.sha256 !== fixture.sourceSha256 ||
      !Array.isArray(document.snapshots) || document.snapshots.length === 0)) {
    throw new Error('These emitted snapshots do not match the settlement badge source.');
  }
  const seekIndex = await locateSettlementRoleSource(source);
  profile ??= await buildSettlementRoleProfile(source, { fixture, seekIndex });
  const counts = countRoles();
  const rows = [];
  const emitted = document == null ? null : { counts: countRoles(), missingLocators: 0, rows: [] };
  for (const [seconds, expected] of fixture.holdout) {
    const frame = await readSettlementRoleFrame(source, seekIndex, seconds);
    const roles = readSettlementRoles(frame, profile);
    const snapshot = emitted ? snapshotAtAnchor(document.snapshots, frame.frameIndex, frame.timeMs) : null;
    if (emitted && !snapshot) emitted.missingLocators++;
    for (const [index, position] of fixture.seatOrder.entries()) {
      const truth = expected[index];
      const observed = roles?.[position] ?? null;
      recordRole(counts, truth, observed, position);
      if (emitted) {
        const saved = snapshot?.state?.settlement?.roles?.[position] ?? null;
        if (snapshot) recordRole(emitted.counts, truth, saved, position);
        emitted.rows.push({
          timeMs: frame.timeMs, frameIndex: frame.frameIndex, heldFrom: snapshot?.source ?? null,
          position, expected: truth, observed: saved,
        });
      }
      rows.push({ timeMs: frame.timeMs, frameIndex: frame.frameIndex, position, expected: truth, observed });
    }
  }
  const rawPassed = passes(counts, fixture.minimumCorrect);
  if (emitted) emitted.passed = emitted.missingLocators === 0 && passes(emitted.counts, fixture.minimumCorrect);
  return {
    passed: rawPassed && (emitted?.passed ?? true),
    rawPassed,
    sourceSha256: fixture.sourceSha256,
    counts,
    rows,
    emitted,
    scope: 'Explicit visible settlement card badges only. Missing or unsupported text remains unknown. No role is inferred from the score, status or seat order.',
  };
}

async function main() {
  const [, , source, output, snapshots] = process.argv;
  if (!source || !output) throw new Error('Usage: node verify-settlement-roles.mjs <recording> <report.json> [video-snapshots.json]');
  const document = snapshots ? JSON.parse(await readFile(snapshots, 'utf8')) : null;
  const report = await verifySettlementRoles(source, { document });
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
