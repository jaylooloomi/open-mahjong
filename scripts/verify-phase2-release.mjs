import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { mediaToolPath } from '../src/shared/media.mjs';
import { acceptPhaseTwo } from './phase2-acceptance.mjs';

const run = promisify(execFile);
const scriptDir = dirname(fileURLToPath(import.meta.url));

async function verifyRelease(values) {
  const round = resolve(values.round);
  const original = resolve(values['profile-source']);
  const output = resolve(values.output);
  const video = join(round, 'round.mp4');
  const manifest = join(round, 'clip-validation.json');
  const pdfDirectory = values['pdf-dir'] ? resolve(values['pdf-dir']) : dirname(original);
  const summary = { passed: false, desktop: Boolean(values.desktop), checks: [] };

  await mkdir(output);
  const save = (name, value) => writeFile(join(output, name + '.json'),
    JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });

  async function check(name, verify) {
    console.log(name);
    try {
      const evidence = await verify();
      await save(name, evidence);
      summary.checks.push({ name, passed: evidence.passed === true, report: name + '.json' });
      if (evidence.passed !== true) throw new Error(evidence.error || '檢查未通過。');
    } catch (error) {
      if (summary.checks.at(-1)?.name !== name) summary.checks.push({ name, passed: false });
      throw new Error(name + '：' + error.message, { cause: error });
    }
  }

  async function nodeReport(script, args = []) {
    const { stdout } = await run(process.execPath, [join(scriptDir, script), ...args],
      { windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
    return JSON.parse(stdout);
  }

  try {
    if (values.desktop) {
      const image = join(output, 'round-01-frame-501.png');
      await run(mediaToolPath('ffmpeg'), [
        '-hide_banner', '-loglevel', 'error', '-nostdin', '-n', '-i', video,
        '-vf', 'select=eq(n\\,501)', '-frames:v', '1', '-pix_fmt', 'rgb24', '-threads', '1', image,
      ], { windowsHide: true });
      await check('windows-picker', () => nodeReport('verify-windows-picker.mjs'));
      await check('windows-guards', () => nodeReport('verify-windows-source.mjs'));
      await check('windows-canvas', () => nodeReport('verify-windows-canvas.mjs', [image]));
      await check('windows-dashboard', () => nodeReport('verify-windows-canvas.mjs',
        [image, '--dashboard', join(output, 'windows-dashboard.png')]));
      await check('windows-overlay', () => nodeReport('verify-windows-overlay.mjs',
        [image, join(output, 'windows-overlay.png')]));
      await check('windows-scale', () => nodeReport('verify-windows-canvas-scale.mjs', [image]));
      await check('windows-multi-round', () => nodeReport('verify-windows-multi-round.mjs',
        ['--clip', video, '--original', original]));
    }
    await check('video', () => acceptPhaseTwo({
      video, manifest, profileSource: original, pdfDirectory,
    }));
    summary.passed = true;
  } catch (error) {
    summary.error = error.message;
    throw error;
  } finally {
    await save('release', summary);
  }
}

const usage = 'npm run accept:phase2:release -- --round <封存第1局目錄> --profile-source <原片.mp4> --output <新報告目錄> [--pdf-dir <教材目錄>] [--desktop]';
try {
  const { values } = parseArgs({ options: {
    round: { type: 'string' }, 'profile-source': { type: 'string' }, output: { type: 'string' },
    'pdf-dir': { type: 'string' }, desktop: { type: 'boolean' }, help: { type: 'boolean' },
  } });
  if (values.help) console.log(usage);
  else {
    if (!values.round || !values['profile-source'] || !values.output) throw new Error(usage);
    if (values.desktop && process.platform !== 'win32') throw new Error('桌面驗收需互動式 Windows。');
    await verifyRelease(values);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
