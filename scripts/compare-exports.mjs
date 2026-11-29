import { isCliEntry } from '../src/shared/cli-entry.mjs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { auditRounds } from './audit-rounds.mjs';
import { measureCoverage } from './coverage-report.mjs';
import { readSnapshotDocument } from '../src/phase1/read-snapshots.mjs';

export function compareVideoExports(before, after, { startToleranceMs = 8000 } = {}) {
  const baseline = readSnapshotDocument(before);
  const candidate = readSnapshotDocument(after);
  if (baseline.source.kind !== 'video' || candidate.source.kind !== 'video' ||
    baseline.source.sha256 !== candidate.source.sha256) {
    throw new Error('Compare two exports from the same original video.');
  }
  const earlier = auditRounds(baseline).rounds;
  const later = auditRounds(candidate).rounds;
  const baselineOnly = [];
  const candidateOnly = [];
  const rounds = [];
  let i = 0;
  let j = 0;
  while (i < earlier.length || j < later.length) {
    const first = earlier[i];
    const second = later[j];
    if (!first) {
      candidateOnly.push(later[j++].id);
      continue;
    }
    if (!second) {
      baselineOnly.push(earlier[i++].id);
      continue;
    }
    const firstStart = (first.start ?? first.firstObserved).timeMs;
    const secondStart = (second.start ?? second.firstObserved).timeMs;
    const openingShiftMs = secondStart - firstStart;
    if (openingShiftMs > startToleranceMs) {
      baselineOnly.push(earlier[i++].id);
      continue;
    }
    if (openingShiftMs < -startToleranceMs) {
      candidateOnly.push(later[j++].id);
      continue;
    }
    const endingShiftMs = first.end && second.end ? second.end.timeMs - first.end.timeMs : null;
    const timingReview = Math.abs(openingShiftMs) > 1750 ||
      (endingShiftMs !== null && (endingShiftMs > 1500 || endingShiftMs < -8000));
    rounds.push({
      baseline: first.id, candidate: second.id,
      outcomeBefore: first.outcome, outcomeAfter: second.outcome,
      openingShiftMs,
      endingShiftMs, timingReview,
      endEvidenceBefore: first.outcomeEvidence, endEvidenceAfter: second.outcomeEvidence,
      regression: (first.outcome !== 'unknown' && second.outcome !== first.outcome) ||
        (first.status === 'complete' && second.status !== 'complete'),
    });
    i++;
    j++;
  }

  const priorCoverage = new Map(measureCoverage(baseline).fields.map(row => [row.path, row.fractions]));
  const coverage = measureCoverage(candidate).fields.map(row => ({
    path: row.path, before: priorCoverage.get(row.path) ?? null, after: row.fractions,
  }));
  const regressionCount = rounds.filter(round => round.regression).length;
  return {
    source: baseline.source, startToleranceMs, baselineOnly, candidateOnly, rounds, coverage,
    improvedOutcomeTiming: rounds.filter(row => row.endEvidenceBefore === 'winner-badge' &&
      row.endEvidenceAfter !== 'winner-badge' && row.endingShiftMs < 0).length,
    timingReview: rounds.filter(round => round.timingReview),
    regressionCount, noRoundRegressions: regressionCount === 0 && baselineOnly.length === 0 && candidateOnly.length === 0,
    scope: 'Pairs round boundaries by source timestamps. Coverage is available evidence, not visual accuracy.',
  };
}

async function main() {
  const [, , before, after, output] = process.argv;
  if (!before || !after || !output) throw new Error('Usage: node compare-exports.mjs <baseline.json> <candidate.json> <output.json>');
  const result = compareVideoExports(await readFile(before, 'utf8'), await readFile(after, 'utf8'));
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify({
    matchedRounds: result.rounds.length, baselineOnly: result.baselineOnly.length,
    candidateOnly: result.candidateOnly.length, regressionCount: result.regressionCount,
    improvedOutcomeTiming: result.improvedOutcomeTiming, timingReview: result.timingReview.length,
    noRoundRegressions: result.noRoundRegressions,
  }));
  if (!result.noRoundRegressions) process.exitCode = 1;
}

export async function runCli() {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

if (isCliEntry(import.meta.url)) await runCli();
