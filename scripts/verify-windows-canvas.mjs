import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createWindowsWindowSource } from '../src/phase2/windows-source.mjs';

if (process.platform !== 'win32' || !process.argv[2])
  throw new Error('On interactive Windows run: node scripts/verify-windows-canvas.mjs <known-opening-frame.png>');
const require = createRequire(import.meta.url);
const bundled = join(process.env.USERPROFILE, '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const { chromium } = require(process.env.OPEN_MAHJONG_PLAYWRIGHT || bundled);
const chrome = process.env.OPEN_MAHJONG_BROWSER || join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe');
const powershell = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
const image = await readFile(resolve(process.argv[2]));
const title = `Open Mahjong local Canvas fixture ${process.pid} ${Date.now()}`;
const marker = [25, 229, 77];
const temporaryParent = resolve(tmpdir());
const temporaryPrefix = 'open-mahjong-canvas-test-';
const browserProfile = await mkdtemp(join(temporaryParent, temporaryPrefix));
const urlMarkup = `<!doctype html><meta charset="utf-8"><title>${title}</title>
<style>body {margin:0;background:#243349} canvas {display:block;position:absolute;top:24px;left:24px}
#mark {position:absolute;top:20px;left:20px;width:3px;height:3px;background:rgb(${marker.join(',')})}</style>
<canvas width="1150" height="720"></canvas><div id="mark"></div>
<script>
const board = document.querySelector('canvas');
const image = new Image();
const context = board.getContext('2d');
window.inputAt = [];
window.paintBoard = async () => { image.src = '/board.png'; await image.decode(); context.drawImage(image,0,0); };
board.addEventListener('mousedown', event => {
  inputAt.push({ x: event.offsetX, y: event.offsetY, trusted: event.isTrusted });
});
</script>`;
const server = createServer((request, response) => {
  if (request.url === '/board.png') response.writeHead(200, { 'Content-Type': 'image/png' }).end(image);
  else if (request.url === '/') response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(urlMarkup);
  else response.writeHead(404).end();
});

async function until(callback, message) {
  for (let attempt = 0; attempt < 60; attempt++) {
    const value = await callback();
    if (value) return value;
    await setTimeout(80);
  }
  throw new Error(message);
}

function ownBrowserWindow() {
  const found = execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command',
    'Get-Process chrome | Where-Object { $_.MainWindowTitle.Contains($env:OPEN_MAHJONG_FIXTURE_TITLE) } | Select-Object Id,MainWindowHandle | ConvertTo-Json -Compress'],
  { windowsHide: true, env: { ...process.env, OPEN_MAHJONG_FIXTURE_TITLE: title }, encoding: 'utf8' }).trim();
  if (!found) return null;
  const result = JSON.parse(found);
  assert.ok(result.MainWindowHandle && result.Id, 'Only the distinctly named test Chrome window is allowed.');
  return result;
}

function findCanvasOrigin(frame) {
  const { data, width, height } = frame;
  const matches = (x, y) => {
    const offset = (y * width + x) * 3;
    return marker.every((value, index) => value === data[offset + index]);
  };
  for (let y = 1; y < height - 2; y++) for (let x = 1; x < width - 2; x++) {
    if (matches(x, y) && !matches(x - 1, y) && !matches(x, y - 1) && matches(x + 2, y + 2))
      return { x: x + 4, y: y + 4, width: 1150, height: 720 };
  }
  throw new Error('Windows screen RGB did not contain the controlled crop marker.');
}

let browser, capture, cliProcess;
try {
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/`;
  browser = await chromium.launchPersistentContext(browserProfile, { executablePath: chrome, headless: false, viewport: null,
    args: [`--app=${url}`, '--window-position=100,80', '--window-size=1240,870', '--force-device-scale-factor=1'] });
  const page = await until(() => browser.pages().find(tab => tab.url() === url), 'Chrome did not show the controlled Canvas.');
  await page.waitForFunction(() => Boolean(window.paintBoard));
  assert.equal(await page.evaluate(() => devicePixelRatio), 1);
  const { MainWindowHandle: handle, Id: processId } = await until(ownBrowserWindow, 'Chrome fixture window was not discoverable.');
  capture = createWindowsWindowSource({ handle, processId, region: { x: 0, y: 0, width: 1190, height: 775 } });
  const frame = await capture.capture();
  assert.equal(frame.geometry.foreground, true, 'Chrome fixture did not own the foreground.');
  const crop = findCanvasOrigin(frame);
  capture.close();
  capture = null;

  const cli = fileURLToPath(new URL('./phase2-window.mjs', import.meta.url));
  cliProcess = spawn(process.execPath, [cli, '--handle', String(handle), '--process-id', String(processId),
    '--region', [crop.x, crop.y, crop.width, crop.height].join(','), '--frames', '6', '--auto-click'], { windowsHide: true });
  let stderr = '';
  const records = [];
  cliProcess.stderr.setEncoding('utf8').on('data', value => { stderr += value; });
  const exit = new Promise(resolve => {
    cliProcess.once('error', error => resolve({ error }));
    cliProcess.once('close', code => resolve({ code }));
  });
  for await (const line of createInterface({ input: cliProcess.stdout, crlfDelay: Infinity })) {
    const record = JSON.parse(line);
    records.push(record);
    if (records.length === 1) {
      assert.equal(record.blocked, null);
      assert.equal(record.decision, null);
      await page.evaluate(() => window.paintBoard());
    }
  }
  const { error, code } = await exit;
  if (error) throw error;
  assert.equal(code, 0, stderr);
  assert.equal(records.length, 6);
  const decision = records.find(record => record.decision?.recommendedSlotId);
  assert.ok(decision, 'CLI did not issue a complete recommendation from the actual Canvas.');
  assert.equal(decision.decision.candidates.length, 17);
  assert.ok(decision.decision.candidates.every(candidate => candidate.tile));
  const latency = decision.decision.computedAtMs - decision.turn.eligibleSinceMs;
  assert.ok(latency < 5000);
  const clicks = records.filter(record => record.action?.performed);
  assert.equal(clicks.length, 1, JSON.stringify(records.map(record => record.blocked ?? record.action?.reason ?? 'none')));
  const selected = clicks[0].turn.candidateSlots.find(slot => slot.id === clicks[0].decision.recommendedSlotId);
  assert.equal(clicks[0].action.tile, selected.tile);
  const [x, y, width, height] = selected.bounds;
  const event = { x: x + Math.floor(width / 2), y: y + Math.floor(height / 2), trusted: true };
  const browserClicks = await page.evaluate(() => window.inputAt);
  assert.deepEqual(browserClicks, [event]);
  const cdp = await browser.browser()?.newBrowserCDPSession();
  const browserGraphics = cdp ? (await cdp.send('SystemInfo.getInfo')).gpu.featureStatus : null;
  await cdp?.detach();
  console.log(JSON.stringify({ passed: true, target: 'controlled local visible Chrome Canvas', crop,
    imageSha256: createHash('sha256').update(image).digest('hex'), candidateCount: 17, latencyMs: latency,
    recommended: selected.tile, sourceWindowDpi: frame.geometry.dpi, browserClicks,
    browserGraphics: { canvas2d: browserGraphics?.['2d_canvas'] ?? null,
      compositing: browserGraphics?.gpu_compositing ?? null } }, null, 2));
} finally {
  capture?.close();
  if (cliProcess?.exitCode === null) cliProcess.kill();
  try {
    await browser?.close();
  } finally {
    await new Promise(resolve => server.close(resolve));
    if (dirname(browserProfile) === temporaryParent && basename(browserProfile).startsWith(temporaryPrefix))
      await rm(browserProfile, { recursive: true, force: true, maxRetries: 4 });
  }
}
