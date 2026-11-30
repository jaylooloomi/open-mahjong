import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { resolveWindowsTarget } from '../src/phase2/windows-target-selection.mjs';

if (process.platform !== 'win32') throw new Error('The Windows picker test requires an interactive Windows desktop.');
const powershell = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
const run = promisify(execFile);
const flags = ['-NoProfile', '-NonInteractive', '-STA', '-File'];
const pickerFile = fileURLToPath(new URL('./windows-target-picker.ps1', import.meta.url));
const dashboardFile = fileURLToPath(new URL('./phase2-windows-dashboard.mjs', import.meta.url));
const launcherFile = fileURLToPath(new URL('../Open-Mahjong.cmd', import.meta.url));
const fixtureFile = fileURLToPath(new URL('../test/fixtures/windows-capture-fixture.ps1', import.meta.url));
const driveFile = fileURLToPath(new URL('../test/fixtures/windows-picker-input.ps1', import.meta.url));
const board = spawn(powershell, [...flags, fixtureFile], { windowsHide: true });
const lines = createInterface({ input: board.stdout, crlfDelay: Infinity });
const messages = [];
lines.on('line', line => messages.push(line));
let boardError = '';
board.stderr.setEncoding('utf8').on('data', value => { boardError += value; });
board.stdin.on('error', error => { boardError += error.message; });

async function boardMessage(prefix) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const line = messages.find(value => value.startsWith(prefix));
    if (line) return line;
    if (boardError || board.exitCode !== null) break;
    await setTimeout(35);
  }
  throw new Error('Missing controlled board message ' + prefix + ': ' + boardError);
}

async function runPicker(action, handle) {
  const child = spawn(powershell, [...flags, pickerFile]);
  const timeout = setTimeout(15000, undefined, { ref: false }).then(() => { throw new Error('Desktop picker did not finish.'); });
  const complete = Promise.race([once(child, 'close'), timeout]);
  complete.catch(() => {});
  let output = '';
  let errors = '';
  child.stdout.setEncoding('utf8').on('data', value => { output += value; });
  child.stderr.setEncoding('utf8').on('data', value => { errors += value; });
  const drive = (step, extra = []) => run(powershell, [...flags, driveFile, '-PickerId', String(child.pid), '-Action', step, ...extra],
    { windowsHide: true, timeout: 8000 });
  try {
    if (action === 'select') {
      await drive('ready');
      board.stdin.write('restore\n');
      await boardMessage('done restore');
      await drive('select', ['-BoardHandle', String(handle), '-BoardProcess', String(board.pid)]);
    } else await drive('cancel');
    const [code] = await complete;
    assert.equal(code, 0, errors);
    return output.trim() ? JSON.parse(output) : null;
  } catch (error) {
    throw new Error(errors ? error.message + '\n' + errors : error.message, { cause: error });
  } finally {
    if (child.exitCode === null) child.kill();
  }
}

async function verifyLaunch(args) {
  const child = spawn(process.execPath, [dashboardFile, ...args, '--port', '0'], { windowsHide: true });
  const exited = once(child, 'close');
  const output = createInterface({ input: child.stdout, crlfDelay: Infinity });
  let errors = '';
  child.stderr.setEncoding('utf8').on('data', value => { errors += value; });
  try {
    const url = await Promise.race([
      once(output, 'line').then(([line]) => new URL(line)),
      exited.then(([code]) => { throw new Error('Dashboard exited before startup (' + code + '): ' + errors); }),
      setTimeout(10000, undefined, { ref: false }).then(() => { throw new Error('Dashboard startup timed out.'); }),
    ]);
    assert.equal(url.hostname, '127.0.0.1');
    const config = await fetch(new URL('/config', url), { signal: AbortSignal.timeout(3000) });
    assert.equal(config.status, 200);
    assert.ok((await config.json()).strategy.styles.length > 0);
  } finally {
    output.close();
    if (child.exitCode === null) child.kill();
    await exited;
  }
}

try {
  const [, rawHandle] = (await boardMessage('ready ')).split(' ');
  const handle = Number(rawHandle);
  const selected = { handle, processId: board.pid, region: { x: 10, y: 20, width: 250, height: 155 } };
  const picked = await runPicker('select', handle);
  const { layout, ...rectangle } = picked;
  assert.deepEqual(rectangle, selected);
  const verified = await resolveWindowsTarget(picked);
  assert.equal(verified.handle, handle);
  assert.equal(verified.processId, board.pid);
  assert.deepEqual(verified.region, selected.region);
  assert.deepEqual(layout, { clientWidth: verified.clientWidth, clientHeight: verified.clientHeight, dpi: verified.dpi });
  assert.equal(await runPicker('cancel'), null);
  const { stdout } = await run(process.execPath, [dashboardFile, '--list-windows'], { windowsHide: true, timeout: 12000 });
  assert.ok(JSON.parse(stdout).some(target => target.handle === handle && target.processId === board.pid));
  const command = join(process.env.SystemRoot, 'System32/cmd.exe');
  const launcherHelp = await run(command, ['/d', '/s', '/c', `""${launcherFile}" --help"`], {
    cwd: dirname(fixtureFile), windowsHide: true, windowsVerbatimArguments: true, timeout: 5000,
    env: { ...process.env, PATH: dirname(process.execPath) + ';' + process.env.PATH },
  });
  assert.match(launcherHelp.stdout, /--open/u);
  await verifyLaunch(['--title', verified.title, '--whole-client']);
  await verifyLaunch([`--handle=${handle}`, '--process-id', String(board.pid), '--region', '10,20,250,155']);
  assert.ok(!messages.some(line => line.startsWith('clicked ')), 'Selection must not click through to the board.');
  console.log(JSON.stringify({ passed: true, isolatedWindow: true, region: selected.region, cancelledWithNoSelection: true,
    metadataListing: true, launcherHelp: true, titleLaunch: true, legacyLaunch: true, signedHandleObserved: handle < 0 }, null, 2));
} finally {
  lines.close();
  if (board.exitCode === null) board.kill();
}
