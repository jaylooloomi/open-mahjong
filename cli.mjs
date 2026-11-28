import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { analyze } from './analyze.mjs';
import { readSnapshotDocument } from './read-snapshots.mjs';
import { applyCorrection } from './snapshot.mjs';
import { resegmentVideoDocument } from './timeline.mjs';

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
