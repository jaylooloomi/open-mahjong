import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { probeMedia } from './media.mjs';
import { readSnapshotDocument } from './read-snapshots.mjs';
import { applyCorrection } from './snapshot.mjs';

const { values } = parseArgs({ options: {
  image: { type: 'string' }, video: { type: 'string' }, references: { type: 'string', default: fileURLToPath(new URL('./fixtures/phase-one-references.json', import.meta.url)) },
  output: { type: 'string', default: 'output' },
  'short-ms': { type: 'string', default: '15000' },
  'sample-ms': { type: 'string', default: '0' }, jobs: { type: 'string' },
} });

const result = { checks: [], sources: {}, semantic: { matching: 'Exact value on a labeled still or at least one retained snapshot in the labeled video window', fields: {}, boundaries: [] } };

async function check(name, execute) {
  try {
    await execute();
    result.checks.push({ name, passed: true });
  } catch (error) {
    result.checks.push({ name, passed: false, error: error.message });
  }
}

async function write(name, value) {
  const path = join(values.output, name + '.json');
  await writeFile(path, JSON.stringify(value, null, name === 'video-snapshots' ? 0 : 2) + '\n');
  return path;
}

function valueAt(object, path) {
  assert(path.startsWith('/'), 'Reference paths must be JSON pointers.');
  for (const segment of path.slice(1).split('/')) {
    const key = segment.replaceAll('~1', '/').replaceAll('~0', '~');
    if (object === null || typeof object !== 'object' || !Object.hasOwn(object, key)) return undefined;
    object = object[key];
  }
  return object;
}

function fieldReference(docs, reference) {
  const document = docs[reference.input];
  const start = reference.fromMs ?? 0;
  const end = reference.toMs ?? start;
  const range = document?.snapshots.filter(snapshot => snapshot.source.timeMs >= start && snapshot.source.timeMs <= end) ?? [];
  const observations = range.map(snapshot => ({
    timeMs: snapshot.source.timeMs, frameIndex: snapshot.source.frameIndex,
    value: valueAt(snapshot.state, reference.path),
  }));
  const accepted = observations.find(observation => isDeepStrictEqual(observation.value, reference.expected));
  const key = reference.input + ':' + reference.path;
  const stats = result.semantic.fields[key] ??= { correct: 0, wrong: 0, unknown: 0, missing: 0 };
  const status = accepted ? 'correct'
    : observations.some(item => item.value !== undefined && item.value !== null) ? 'wrong'
    : observations.some(item => item.value === null) ? 'unknown' : 'missing';
  stats[status]++;
  return { reference, status, actual: (accepted ?? observations[0]) || null };
}

async function run() {
  if (!values.image || !values.video) throw new Error('Specify --image and --video.');
  const sampleIntervalMs = Number(values['sample-ms']);
  const endMs = Number(values['short-ms']);
  const jobs = values.jobs === undefined ? undefined : Number(values.jobs);
  assert(Number.isFinite(sampleIntervalMs) && sampleIntervalMs >= 0 && Number.isFinite(endMs) && endMs > 0,
    'Invalid sampling or short-fixture duration.');
  await mkdir(values.output, { recursive: true });

  await check('Automated unit and contract tests', () => {
    const run = spawnSync(process.execPath, ['--test'], { cwd: new URL('.', import.meta.url), encoding: 'utf8' });
    assert.equal(run.status, 0, run.error?.message ?? run.stdout + run.stderr);
  });

  await check('Local visual profile is available', async () => {
    const profile = new URL('./vision-templates.local.json', import.meta.url);
    try {
      await access(profile);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      const builder = fileURLToPath(new URL('./build-vision-profile.mjs', import.meta.url));
      const build = spawnSync(process.execPath, [builder, values.video], { encoding: 'utf8' });
      assert.equal(build.status, 0, build.error?.message ?? build.stderr);
      await access(profile);
    }
  });

  const { analyze } = await import('./analyze.mjs');
  const docs = {};
  for (const [label, path, options] of [
    ['image', values.image, { kind: 'image' }],
    ['short', values.video, { kind: 'video', endMs, jobs }],
    ['video', values.video, { kind: 'video', sampleIntervalMs, jobs }],
  ]) {
    await check(label + ' source analysis, export and independent read', async () => {
      const { document, coverage } = await analyze(path, {
        ...options,
        onProgress: (source, frames) => console.log(label + ' reviewed ' + frames + ' frames through ' + Math.floor(source.timeMs / 1000) + 's'),
      });
      const exported = await write(label + '-snapshots', document);
      const reopened = readSnapshotDocument(await readFile(exported, 'utf8'));
      assert.deepEqual(reopened, document);
      const media = await probeMedia(path);
      for (const snapshot of reopened.snapshots) {
        assert(snapshot.source.timeMs <= (options.endMs ?? media.durationMs ?? Infinity),
          'Snapshot is outside its source media.');
      }
      result.sources[label] = {
        coverage, media, snapshots: document.snapshots.length,
        rounds: document.rounds.map(({ id, start, end, outcome, status }) => ({ id, start, end, outcome, status })),
        first: document.snapshots[0].source, last: document.snapshots.at(-1).source,
      };
      docs[label] = reopened;
    });
  }

  await check('Correction preserves original evidence and is independently readable', async () => {
    const original = docs.image;
    assert(original, 'Image analysis output is unavailable.');
    const snapshot = original.snapshots[0];
    const position = snapshot.state.seats.findIndex(seat => seat.concealedCount === null);
    assert(position >= 0, 'No unresolved concealed count is available for the test correction.');
    const path = '/seats/' + position + '/concealedCount';
    const corrected = applyCorrection(original, {
      sequence: snapshot.sequence, path, value: 13, reason: 'Synthetic correction for round-trip verification only.',
    });
    const saved = await write('correction-test', corrected);
    const reopened = readSnapshotDocument(await readFile(saved, 'utf8'));
    assert.deepEqual(reopened.snapshots[0].source, snapshot.source);
    assert.equal(valueAt(snapshot.state, path), null);
    assert.equal(valueAt(reopened.snapshots[0].state, path), 13);
    assert.equal(reopened.revisions.at(-1).before, null);
  });

  await check('Source-frame coverage', () => {
    assert(docs.video, 'Full-video export is unavailable.');
    assert(sampleIntervalMs === 0, 'The full-video run sampled frames; change coverage is not exhaustive.');
    const full = result.sources.video;
    assert.equal(full.first.frameIndex, 0, 'Full-video decode did not start at its first frame.');
    assert.equal(full.last.frameIndex + 1, full.coverage.framesAnalyzed,
      'Decoded full-video source frame indices are incomplete.');
    if (full.media.frameCount !== null) {
      assert.equal(full.coverage.framesAnalyzed, full.media.frameCount,
        'Decoded frame count differs from the video stream frame count.');
    }
  });

  await check('Independent labeled image, video changes and round boundaries', async () => {
    const reference = JSON.parse(await readFile(values.references, 'utf8'));
    assert(Array.isArray(reference.fields) && Array.isArray(reference.rounds), 'Malformed reference annotations.');
    result.semantic.notes = reference.notes ?? null;
    for (const [input, expectedHash] of Object.entries(reference.sources ?? {})) {
      assert.equal(docs[input]?.source.sha256, expectedHash, 'Reference annotations do not match the ' + input + ' source.');
    }
    result.semantic.observations = reference.fields.map(entry => fieldReference(docs, entry));
    for (const expected of reference.rounds) {
      const observed = docs[expected.input]?.rounds.find(round => round.outcome === expected.outcome &&
        Math.abs((round.start?.timeMs ?? Infinity) - expected.startMs) <= expected.toleranceMs &&
        Math.abs((round.end?.timeMs ?? Infinity) - expected.endMs) <= expected.toleranceMs);
      result.semantic.boundaries.push({ expected, matchedRound: observed?.id ?? null });
    }
    assert(reference.fields.some(row => row.input === 'image') && reference.fields.some(row => row.input !== 'image') &&
      reference.rounds.length > 0, 'References must cover the image, video changes and verified round boundaries.');
    assert(result.semantic.observations.every(item => item.status === 'correct') &&
      result.semantic.boundaries.every(item => item.matchedRound), 'One or more semantic references failed.');
  });
}

try {
  await run();
} catch (error) {
  result.checks.push({ name: 'Acceptance setup', passed: false, error: error.message });
}
for (const counts of Object.values(result.semantic.fields)) {
  counts.samples = counts.correct + counts.wrong + counts.unknown + counts.missing;
  counts.accuracy = counts.correct / counts.samples;
  counts.unknownRate = counts.unknown / counts.samples;
}
result.passed = result.checks.every(item => item.passed);
await mkdir(values.output, { recursive: true });
const report = await write('acceptance-report', result);
console.log(report);
for (const item of result.checks) console.log((item.passed ? 'PASS ' : 'FAIL ') + item.name + (item.error ? ' — ' + item.error : ''));
if (!result.passed) process.exitCode = 1;
