import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { majiangTaiwanAtlasPath } from '../src/phase1/majiang-taiwan-tiles.mjs';

const { values } = parseArgs({ options: { output: { type: 'string' }, manifest: { type: 'string' },
  holdout: { type: 'string' }, 'windows-evidence': { type: 'string' }, help: { type: 'boolean' } } });
if (values.help) {
  console.log('Usage: npm run accept:phase3 -- [--output <new-directory>] [--manifest <existing-capture-manifest>] [--holdout <seed>] [--windows-evidence <file>]');
  console.log('Runs the Phase Three checklist. Windows evidence contains {advice:{table,journal,frames},trials:[{table,journal,frames,cursor,seed,rounds,nextRound}]}.');
  process.exit(0);
}

const output = resolve(values.output ?? join('output', 'phase3-acceptance', new Date().toISOString().replace(/[:.]/gu, '-')));
await mkdir(output, { recursive: true });
const checks = new Map(Array.from({ length: 11 }, (_, index) => ['P3-' + String(index + 1).padStart(2, '0'),
  { status: 'pending', evidence: null }]));

function record(ids, status, evidence, detail) {
  for (const id of ids) checks.set(id, { status, evidence, detail });
}

function run(script, args) {
  return new Promise(resolveExit => {
    const child = spawn(process.execPath, [script, ...args], { stdio: 'inherit', windowsHide: true });
    child.once('error', error => resolveExit({ passed: false, detail: error.message }));
    child.once('exit', code => resolveExit({ passed: code === 0, detail: code === 0 ? null : `Child exit status ${code}.` }));
  });
}

async function verifyWindows(evidencePath, visualReport) {
  const path = resolve(evidencePath);
  const input = JSON.parse(await readFile(path, 'utf8'));
  const toPath = value => resolve(dirname(path), value);
  if (!input.advice) return;
  const common = proof => ['--table', toPath(proof.table), '--native', toPath(proof.journal), '--frames-dir', toPath(proof.frames)];
  const timingReport = join(output, 'windows-advice.json');
  const timing = await run('scripts/phase3-verify-windows-advice.mjs', [...common(input.advice), '--report', timingReport]);
  record(['P3-06'], timing.passed ? 'passed' : 'failed', timingReport, timing.detail);
  if (!timing.passed) return;
  record(['P3-02', 'P3-03', 'P3-05'], 'passed', [visualReport, timingReport], 'Screenshot and Windows observation checks passed.');

  const trials = [];
  for (const [index, proof] of (input.trials ?? []).entries()) {
    const report = join(output, `native-${index + 1}.json`);
    const minimumRounds = proof.rounds ?? 0;
    const result = await run('scripts/phase3-verify-native.mjs', [...common(proof), '--cursor', toPath(proof.cursor),
      '--minimum-rounds', String(minimumRounds), ...(proof.nextRound === true ? ['--require-next-round'] : []), '--report', report]);
    const verified = result.passed ? JSON.parse(await readFile(report, 'utf8')) : null;
    trials.push({ report, verified, minimumRounds, nextRound: proof.nextRound === true });
  }
  if (!trials.length) return;
  const reports = trials.map(trial => trial.report);
  const valid = trials.every(trial => trial.verified !== null);
  const controls = new Set(trials.flatMap(trial => trial.verified?.steps.map(step => step.kind) ?? []));
  const missing = ['open-table', 'start', 'discard', 'chi', 'peng', 'kong', 'hu', 'pass', 'ting', 'chi-option', 'back', 'next-round']
    .filter(control => !controls.has(control));
  record(['P3-07'], valid && missing.length === 0 ? 'passed' : 'failed', reports, { missing });
  const guards = await run('--test', ['test/windows-action-journal.test.mjs', 'test/windows-source.test.mjs',
    'test/phase3-practice-actions.test.mjs', 'test/phase3-practice-control-exercise.test.mjs']);
  record(['P3-08'], valid && guards.passed ? 'passed' : 'failed', reports, guards.detail);
  const autonomous = trials.filter(trial => trial.minimumRounds > 0 && trial.verified?.practiceMode === 'autonomous' && trial.verified.rounds.length > 0);
  const complete = new Map(autonomous.map(trial => [trial.verified.session, trial]));
  record(['P3-09'], valid && complete.size > 0 ? 'passed' : 'failed', reports, { complete: complete.size });
  const distinct = [...complete.values()];
  const seeds = new Set(distinct.map(trial => trial.verified.seed).filter(seed => Number.isInteger(seed) && seed > 0));
  record(['P3-10'], valid && seeds.size >= 2 && distinct.some(trial => trial.nextRound) ? 'passed' : 'failed', reports,
    { distinctSeeds: seeds.size });
  if ([...checks.entries()].filter(([id]) => id !== 'P3-11').every(([, check]) => check.status === 'passed')) {
    const main = await run('--test', ['test/**/*.test.mjs']);
    const simulator = await run('--test', ['simulator/majiang-taiwan/test/*.test.mjs',
      'simulator/majiang-taiwan/src/js/test/open-mahjong-round-rules.test.mjs']);
    record(['P3-11'], main.passed && simulator.passed ? 'passed' : 'failed', reports,
      { main: main.detail, simulator: simulator.detail });
  }
}

try {
  let manifest = values.manifest ? resolve(values.manifest) : null;
  const baseline = join(output, 'baseline');
  const baselineReport = join(baseline, 'summary.json');
  const engine = await run('scripts/phase3-practice-baseline.mjs', ['--output', baseline,
    ...(values.holdout === undefined ? [] : ['--holdout', values.holdout])]);
  record(['P3-01'], engine.passed ? 'passed' : 'failed', baselineReport, engine.detail);
  if (engine.passed && !manifest) {
    const captured = join(output, 'captured');
    const result = await run('scripts/phase3-capture-practice.mjs', ['--oracle', join(baseline, 'practice.oracle.json'), '--output', captured]);
    if (result.passed) manifest = join(captured, 'manifest.json');
    else record(['P3-02'], 'failed', captured, result.detail);
  }
  if (engine.passed && manifest) {
    const baselineEvidence = JSON.parse(await readFile(baselineReport, 'utf8'));
    const captureEvidence = JSON.parse(await readFile(manifest, 'utf8'));
    if (baselineEvidence.oracleDigest !== captureEvidence.oracleSha256) {
      record(['P3-02'], 'failed', manifest, 'This capture was made against a different engine baseline.');
      throw new Error('The Phase Three capture evidence must use the current independent engine baseline.');
    }
    record(['P3-02'], 'pending-windows-capture', manifest, 'Headless capture evidence matches the independent engine trace.');
    if (!existsSync(majiangTaiwanAtlasPath)) {
      const atlas = await run('scripts/build-majiang-taiwan-atlas.mjs', []);
      if (!atlas.passed) {
        record(['P3-03'], 'failed', manifest, 'Cannot build the local practice tile atlas.');
        throw new Error('Cannot build the local practice tile atlas. Check the atlas builder output.');
      }
    }
    const visualReport = join(output, 'visual-report.json');
    const visual = await run('scripts/phase3-verify-visual.mjs', ['--manifest', manifest, '--output', visualReport]);
    const report = await readFile(visualReport, 'utf8').then(JSON.parse).catch(() => null);
    const hasCoverage = report?.coverage === true;
    const isLocation = issue => ['board', 'slot', 'unexpectedButton'].includes(issue.field) || issue.field.startsWith('button:');
    const visualIssues = report?.cases.flatMap(item => item.failures) ?? [];
    const locationIssues = visualIssues.filter(isLocation).length;
    const timelineIssues = report?.cases.filter(item => !item.timeline.passed).length ?? null;
    const recognitionIssues = visualIssues.length - locationIssues;
    const location = await run('--test', ['test/phase3/simulator-controls.test.mjs']);
    record(['P3-03'], hasCoverage && recognitionIssues === 0 && timelineIssues === 0 ? 'pending-windows-capture' : 'failed',
      visualReport, { recognitionIssues, timelineIssues });
    record(['P3-04'], hasCoverage && locationIssues === 0 && location.passed ? 'passed' : 'failed',
      visualReport, { locationIssues, dedicatedControlTestsPassed: location.passed });
    record(['P3-05'], visual.passed && location.passed ? 'pending-windows-capture' : 'failed', visualReport, { hasCoverage });
    if (visual.passed && location.passed) {
      const adviceReport = join(output, 'advice-report.json');
      const advice = await run('scripts/phase3-verify-advice.mjs', ['--manifest', manifest, '--output', adviceReport]);
      record(['P3-06'], advice.passed ? 'pending-windows-timing' : 'failed', adviceReport, advice.detail);
      if (advice.passed && values['windows-evidence']) await verifyWindows(values['windows-evidence'], visualReport);
    }
  }
} finally {
  const report = { version: 1, passed: [...checks.values()].every(check => check.status === 'passed'), checks: Object.fromEntries(checks) };
  const path = join(output, 'summary.json');
  await writeFile(path, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(path);
  if (!report.passed) process.exitCode = 1;
}
