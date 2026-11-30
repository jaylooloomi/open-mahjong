import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { output: { type: 'string' }, manifest: { type: 'string' }, help: { type: 'boolean' } } });
if (values.help) {
  console.log('Usage: npm run accept:phase3 -- [--output <new-directory>] [--manifest <existing-capture-manifest>]');
  console.log('Runs the available Phase Three gates. Reports remaining native acceptance as pending.');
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

try {
  let manifest = values.manifest ? resolve(values.manifest) : null;
  const baseline = join(output, 'baseline');
  const baselineReport = join(baseline, 'summary.json');
  const engine = await run('scripts/phase3-practice-baseline.mjs', ['--output', baseline]);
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
  }
} finally {
  const report = { version: 1, passed: [...checks.values()].every(check => check.status === 'passed'), checks: Object.fromEntries(checks) };
  const path = join(output, 'summary.json');
  await writeFile(path, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(path);
  if (!report.passed) process.exitCode = 1;
}
