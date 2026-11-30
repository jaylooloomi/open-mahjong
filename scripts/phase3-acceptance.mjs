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
  if (!manifest) {
    const baseline = join(output, 'baseline');
    const baselineReport = join(baseline, 'summary.json');
    const engine = await run('scripts/phase3-practice-baseline.mjs', ['--output', baseline]);
    record(['P3-01'], engine.passed ? 'passed' : 'failed', baselineReport, engine.detail);
    if (engine.passed) {
      const captured = join(output, 'captured');
      const result = await run('scripts/phase3-capture-practice.mjs', ['--oracle', join(baseline, 'practice.oracle.json'), '--output', captured]);
      if (result.passed) manifest = join(captured, 'manifest.json');
      record(['P3-02'], result.passed ? 'pending-windows-capture' : 'failed', manifest, result.detail);
    }
  } else {
    record(['P3-02'], 'pending-windows-capture', manifest, 'Existing headless capture evidence supplied.');
  }
  if (manifest) {
    const visualReport = join(output, 'visual-report.json');
    const visual = await run('scripts/phase3-verify-visual.mjs', ['--manifest', manifest, '--output', visualReport]);
    const detail = await readFile(visualReport, 'utf8').then(bytes => {
      const report = JSON.parse(bytes);
      return { coverage: report.coverage, discrepancies: report.cases.reduce((sum, item) => sum + item.failures.length, 0) };
    }).catch(() => visual.detail);
    record(['P3-03', 'P3-04', 'P3-05'], visual.passed ? 'pending-windows-capture' : 'failed', visualReport, detail);
  }
} finally {
  const report = { version: 1, passed: [...checks.values()].every(check => check.status === 'passed'), checks: Object.fromEntries(checks) };
  const path = join(output, 'summary.json');
  await writeFile(path, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(path);
  if (!report.passed) process.exitCode = 1;
}
