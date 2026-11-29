import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { analyze } from '../src/phase1/analyze.mjs';
import { readSnapshotDocument } from '../src/phase1/read-snapshots.mjs';
import { applyCorrection } from '../src/phase1/snapshot.mjs';
import { resegmentVideoDocument } from '../src/phase1/timeline.mjs';

const { positionals: [command, input], values } = parseArgs({
  allowPositionals: true,
  options: {
    output: { type: 'string' },
    report: { type: 'string' },
    'sample-ms': { type: 'string' },
    'start-ms': { type: 'string' },
    'end-ms': { type: 'string' },
    correction: { type: 'string' },
    jobs: { type: 'string' },
  },
});

async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(value, null, value.source?.kind === 'video' ? 0 : 2) + '\n');
}

async function resolvedLocation(path) {
  try {
    return await realpath(path);
  } catch (error) {
    const parent = dirname(path);
    if (error.code !== 'ENOENT' || parent === path) throw error;
    return join(await resolvedLocation(parent), basename(path));
  }
}

async function destinationIdentity(path) {
  const absolute = resolve(path);
  const location = await resolvedLocation(absolute);
  const properties = await stat(absolute, { bigint: true }).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  return { name: process.platform === 'win32' ? location.toLowerCase() : location, properties };
}

async function distinctDestinations(inputs, outputs) {
  const used = await Promise.all(inputs.filter(Boolean).map(destinationIdentity));
  for (const output of outputs.filter(Boolean)) {
    const candidate = await destinationIdentity(output);
    if (used.some(item => item.name === candidate.name || (item.properties?.ino && candidate.properties &&
      item.properties.ino === candidate.properties.ino && item.properties.dev === candidate.properties.dev))) {
      throw new Error('Output paths must differ from the inputs and from each other: ' + output);
    }
    used.push(candidate);
  }
}

function millis(key, fallback) {
  if (values[key] === undefined) return fallback;
  const number = Number(values[key]);
  if (!values[key].trim() || !Number.isFinite(number) || number < 0) {
    throw new Error(key + ' must be a nonnegative number.');
  }
  return number;
}

async function main() {
  if (!input || !['image', 'video', 'validate', 'correct', 'resegment'].includes(command)) {
    throw new Error('Usage: node cli.mjs <image|video|validate|correct|resegment> <input> [--output <json>] [--report <json>]');
  }
  if (['validate', 'correct', 'resegment'].includes(command)) {
    if (command !== 'validate') await distinctDestinations([input, values.correction], [values.output]);
    let document = readSnapshotDocument(await readFile(input, 'utf8'));
    if (command === 'correct') {
      if (!values.correction || !values.output) throw new Error('correct needs --correction and --output.');
      const correction = JSON.parse(await readFile(values.correction, 'utf8'));
      document = readSnapshotDocument(applyCorrection(document, correction));
      await writeJson(values.output, document);
    }
    if (command === 'resegment') {
      if (!values.output) throw new Error('resegment needs --output.');
      document = readSnapshotDocument(resegmentVideoDocument(document));
      await writeJson(values.output, document);
    }
    console.log(JSON.stringify({ snapshots: document.snapshots.length, rounds: document.rounds.length, revisions: document.revisions.length }));
    return;
  }
  if (!values.output) throw new Error('Analysis needs --output.');
  await distinctDestinations([input], [values.output, values.report]);
  const { document, coverage } = await analyze(input, {
    kind: command, sampleIntervalMs: millis('sample-ms', 0),
    startMs: millis('start-ms', 0), endMs: millis('end-ms'), jobs: millis('jobs'),
  });
  await writeJson(values.output, document);
  const reopened = readSnapshotDocument(await readFile(values.output, 'utf8'));
  const report = {
    source: document.source,
    coverage,
    structuralValidation: 'passed',
    semanticValidation: 'not-run',
    snapshots: reopened.snapshots.length,
    rounds: reopened.rounds.map(({ id, outcome, status }) => ({ id, outcome, status })),
    issues: reopened.snapshots.reduce((total, snapshot) => total + snapshot.state.issues.length, 0),
  };
  if (values.report) await writeJson(values.report, report);
  console.log(JSON.stringify(report));
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
