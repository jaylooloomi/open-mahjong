import { isCliEntry } from '../src/shared/cli-entry.mjs';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { readSnapshotDocument } from '../src/phase1/read-snapshots.mjs';

export function valueAt(object, path) {
  assert(typeof path === 'string' && path.startsWith('/'), 'Reference paths must be JSON pointers.');
  for (const segment of path.slice(1).split('/')) {
    const key = segment.replaceAll('~1', '/').replaceAll('~0', '~');
    if (object === null || typeof object !== 'object' || !Object.hasOwn(object, key)) return undefined;
    object = object[key];
  }
  return object;
}

export function evaluateReferences(documents, reference) {
  assert(Array.isArray(reference.fields) && Array.isArray(reference.rounds), 'Malformed reference annotations.');
  assert(reference.fields.some(row => row.input === 'image') &&
    reference.fields.some(row => row.input !== 'image') && reference.rounds.length > 0,
    'References must cover the image, video changes and verified round boundaries.');
  for (const [input, hash] of Object.entries(reference.sources ?? {})) {
    assert.equal(documents[input]?.source.sha256, hash, 'Reference annotations do not match the ' + input + ' source.');
  }
  const fields = {};
  const observations = reference.fields.map(entry => {
    const { input, fromMs = 0, toMs = fromMs, path, expected } = entry;
    assert(Number.isFinite(fromMs) && Number.isFinite(toMs) && fromMs >= 0 && toMs >= fromMs,
      'Invalid field reference window.');
    const document = documents[input];
    const snapshots = document?.snapshots ?? [];
    const first = snapshots.findIndex(({ source }) => source.timeMs >= fromMs);
    const candidates = [];
    if (first > 0 && document.source.kind === 'video' && snapshots[first].source.timeMs > fromMs) {
      // A retained state remains in effect until the next source observation.
      // Keep the original locator separate from the time being checked.
      const { source, state } = snapshots[first - 1];
      candidates.push({ ...source, effectiveTimeMs: fromMs, value: valueAt(state, path) });
    }
    for (let index = first; index >= 0 && index < snapshots.length; index++) {
      const { source, state } = snapshots[index];
      if (source.timeMs > toMs) break;
      candidates.push({ ...source, value: valueAt(state, path) });
    }
    const found = candidates.find(candidate => isDeepStrictEqual(candidate.value, expected));
    const counts = fields[input + ':' + path] ??= { correct: 0, wrong: 0, unknown: 0, missing: 0 };
    const status = found ? 'correct'
      : candidates.some(item => item.value !== undefined && item.value !== null) ? 'wrong'
      : candidates.some(item => item.value === null) ? 'unknown' : 'missing';
    counts[status]++;
    return { reference: entry, status, actual: found ?? candidates[0] ?? null };
  });
  for (const counts of Object.values(fields)) {
    counts.samples = counts.correct + counts.wrong + counts.unknown + counts.missing;
    counts.matchRate = counts.correct / counts.samples;
    counts.unknownRate = counts.unknown / counts.samples;
  }
  const boundaries = reference.rounds.map(expected => {
    const { input, outcome, startMs, endMs, toleranceMs } = expected;
    assert(Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs &&
      Number.isFinite(toleranceMs) && toleranceMs >= 0, 'Invalid round reference.');
    const round = documents[input]?.rounds.find(round => round.outcome === outcome &&
      Math.abs((round.start?.timeMs ?? Infinity) - startMs) <= toleranceMs &&
      Math.abs((round.end?.timeMs ?? Infinity) - endMs) <= toleranceMs);
    return { expected, matchedRound: round?.id ?? null, observed: round ? { start: round.start, end: round.end } : null };
  });
  return {
    matching: 'Exact value on the labeled still or on an observed state in effect during the labeled video window. Source locator remains the original snapshot.',
    notes: reference.notes ?? null,
    passed: observations.every(row => row.status === 'correct') && boundaries.every(row => row.matchedRound),
    fields, observations, boundaries,
  };
}

async function main() {
  const [, , imagePath, videoPath, output, referencePath] = process.argv;
  if (!imagePath || !videoPath || !output) {
    throw new Error('Usage: node scripts/evaluate-references.mjs <image.json> <video.json> <report.json> [reference.json]');
  }
  const reference = JSON.parse(await readFile(referencePath ?? new URL('../fixtures/phase-one-references.json', import.meta.url), 'utf8'));
  const documents = {
    image: readSnapshotDocument(await readFile(imagePath, 'utf8')),
    video: readSnapshotDocument(await readFile(videoPath, 'utf8')),
  };
  const result = evaluateReferences(documents, reference);
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify({
    passed: result.passed, fields: result.observations.length,
    failedFields: result.observations.filter(row => row.status !== 'correct'),
    unmatchedBoundaries: result.boundaries.filter(row => !row.matchedRound),
  }));
  if (!result.passed) process.exitCode = 1;
}

export async function runCli() {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

if (isCliEntry(import.meta.url)) await runCli();
