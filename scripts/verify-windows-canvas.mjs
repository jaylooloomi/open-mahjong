import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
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
import { activateChromeFixture, findChromeFixture } from './windows-chrome-fixture.mjs';

if (process.platform !== 'win32' || !process.argv[2])
  throw new Error('On interactive Windows run: node scripts/verify-windows-canvas.mjs <known-opening-frame.png> [--dashboard <screenshot.png>]');
const dashboardScreenshot = process.argv[3] === '--dashboard' && process.argv[4] ? resolve(process.argv[4]) : null;
const require = createRequire(import.meta.url);
const bundled = join(process.env.USERPROFILE, '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const { chromium } = require(process.env.OPEN_MAHJONG_PLAYWRIGHT || bundled);
const chrome = process.env.OPEN_MAHJONG_BROWSER || join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe');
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
window.clearBoard = () => context.clearRect(0,0,board.width,board.height);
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

async function verifyDashboard(page, { handle, processId, crop }) {
  const { serveWindowsDashboard } = await import('../src/phase2/windows-dashboard.mjs');
  const { compileStrategyProfile } = await import('../src/phase2/phase2-strategy.mjs');
  const { openWindowsEventJournal } = await import('../src/phase2/windows-event-journal.mjs');
  const profile = compileStrategyProfile([
    '\x60\x60\x60mahjong-strategy',
    '{"name":"受控牌桌驗收","defaultStyle":"均衡","styles":{"均衡":{},"保守":{"weights":{"risk":6}}}}',
    '\x60\x60\x60',
  ].join('\n'));
  const records = [];
  const journalPath = join(browserProfile, 'events.ndjson');
  const journal = await openWindowsEventJournal(journalPath);
  const startDashboard = port => serveWindowsDashboard({
    handle, processId, region: crop, profile, port,
    async record(entries, options) {
      await journal.record(entries, options);
      records.push(...entries);
    },
    selectTarget: async () => ({ handle, processId, region: crop }),
  });
  let dashboard, observer;
  try {
    observer = await chromium.launch({ executablePath: chrome, headless: true });
    const viewing = await observer.newContext({ viewport: { width: 1380, height: 1080 } });
    async function openViewer() {
      const viewer = await viewing.newPage();
      const pageErrors = [];
      let address;
      viewer.on('pageerror', error => pageErrors.push(error.message));
      viewer.on('request', request => {
        const url = new URL(request.url());
        if (url.pathname === '/stream') {
          url.pathname = '/control';
          address = url;
        }
      });
      await viewer.goto(dashboard.url);
      const ready = () => viewer.waitForFunction(() => !document.getElementById('auto').disabled, null, { timeout: 9000 });
      try {
        await ready();
      } catch (initialError) {
        let activationAccepted = null;
        try {
          const canRetry = pageErrors.length === 0 && await viewer.evaluate(() =>
            document.getElementById('state')?.dataset.status === 'blocked');
          if (!canRetry) throw initialError;
          await page.bringToFront();
          activationAccepted = activateChromeFixture(title, { handle, processId });
          await ready();
        } catch (error) {
          const pageStatus = await viewer.evaluate(() => ({
            state: document.getElementById('state')?.textContent,
            control: document.getElementById('control-status')?.textContent,
            hidden: document.hidden,
          }));
          throw new Error('Dashboard control did not become ready: ' + JSON.stringify({
            ...pageStatus, streamRequested: Boolean(address), pageErrors, activationAccepted,
          }), { cause: error });
        }
      }
      assert.ok(address);
      return { viewer, address };
    }
    dashboard = await startDashboard(0);
    const port = Number(new URL(dashboard.url).port);
    const { viewer: preview, address } = await openViewer();
    const denied = await fetch(address, {
      method: 'POST', headers: { Origin: 'https://not-local.invalid', 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: 'auto', enabled: true }),
    });
    assert.equal(denied.status, 403);
    assert.equal(await preview.locator('#auto').isChecked(), false);
    const overlayToggle = preview.locator('#target-overlay');
    assert.equal(await overlayToggle.isChecked(), false);
    await overlayToggle.check();
    await preview.waitForFunction(() => document.getElementById('target-overlay').checked &&
      !document.getElementById('target-overlay').disabled);
    const displayStartedAt = performance.now();
    await page.evaluate(() => window.paintBoard());
    const observed = await preview.waitForFunction(() => {
      const rows = document.querySelectorAll('#candidates tr[data-slot-id]');
      const marker = document.querySelector('#markers [data-recommended]');
      if (rows.length !== 17 || !marker || document.querySelectorAll('#markers [data-slot-id]').length !== 17) return null;
      const resolved = getComputedStyle(marker);
      const marked = marker.getBoundingClientRect();
      const board = document.getElementById('board').getBoundingClientRect();
      return { recommendation: document.getElementById('recommendation').textContent,
        countdown: document.getElementById('countdown').textContent, risk: rows[0].cells[2].textContent,
        finalRowFits: rows[16].getBoundingClientRect().bottom <= document.querySelector('.native-comparison').getBoundingClientRect().bottom + 1,
        callout: marker.textContent, border: resolved.borderLeftWidth, color: resolved.borderLeftColor,
        dx: Math.abs(marked.x - board.x - 7 / 1150 * board.width), dy: Math.abs(marked.y - board.y - 568 / 720 * board.height) };
    }, null, { timeout: 5000 });
    const displayLatencyMs = performance.now() - displayStartedAt;
    assert.ok(displayLatencyMs < 5000);
    await preview.screenshot({ path: dashboardScreenshot, animations: 'disabled' });
    const appearance = await observed.jsonValue();
    assert.match(appearance.recommendation, /6萬/u);
    assert.match(appearance.countdown, /3 秒/u);
    assert.match(appearance.risk, /未知/u);
    assert.match(appearance.callout, /推薦 · 未知/u);
    assert.equal(appearance.border, '3px');
    assert.equal(appearance.color, 'rgb(255, 225, 92)');
    assert.ok(appearance.finalRowFits && appearance.dx < 2 && appearance.dy < 2);
    assert.deepEqual(await page.evaluate(() => window.inputAt), []);
    await preview.waitForFunction(() => document.getElementById('overlay-status').textContent.includes('原視窗顯示 17 個標註'));
    await preview.locator('#pause').click();
    await preview.waitForFunction(() => document.getElementById('overlay-status').textContent.includes('標註已暫停') &&
      document.getElementById('state').textContent === '擷取已暫停');
    await preview.locator('#style').selectOption('保守');
    await preview.waitForFunction(() => document.getElementById('strategy-next').textContent.includes('下一手使用「保守」') &&
      document.getElementById('strategy').textContent.includes('均衡'));
    await preview.locator('#select-target').click();
    await preview.waitForFunction(() => document.getElementById('target-status').textContent.includes('已選取牌桌') &&
      document.getElementById('state').dataset.status === 'live');
    assert.equal(await preview.locator('#auto').isChecked(), false);
    assert.equal(await overlayToggle.isChecked(), false);
    assert.match(await preview.locator('#strategy').textContent(), /保守.*偏進攻/u);
    await preview.close();
    await dashboard.close();

    await page.evaluate(() => window.clearBoard());
    dashboard = await startDashboard(port);
    const { viewer } = await openViewer();
    const auto = viewer.locator('#auto');
    assert.equal(await auto.isChecked(), false);
    assert.equal(await viewer.locator('#target-overlay').isChecked(), false);
    assert.match(await viewer.locator('#strategy').textContent(), /保守.*偏進攻/u);
    await auto.check();
    await viewer.waitForFunction(() => document.getElementById('control-status').textContent.startsWith('已開啟'));
    await viewer.locator('#mode').selectOption('defense');
    await viewer.waitForFunction(() => document.getElementById('strategy').textContent.includes('偏防守') &&
      document.getElementById('strategy-reason').textContent.includes('手動') && !document.getElementById('auto').checked);
    await viewer.locator('#mode').selectOption('offense');
    await viewer.waitForFunction(() => document.getElementById('strategy').textContent.includes('偏進攻') &&
      !document.getElementById('auto').disabled);
    await auto.check();
    await viewer.waitForFunction(() => document.getElementById('control-status').textContent.startsWith('已開啟'));
    assert.deepEqual(await page.evaluate(() => window.inputAt), []);
    await page.evaluate(() => window.paintBoard());
    await viewer.waitForFunction(() => document.getElementById('action').textContent.includes('6萬'));
    assert.deepEqual(await page.evaluate(() => window.inputAt), [{ x: 39, y: 618, trusted: true }]);
    await until(() => records.find(record => record.type === 'action'), 'The native action journal did not record the click.');
    const recordedActions = records.filter(record => record.type === 'action');
    assert.equal(recordedActions.length, 1);
    assert.equal(recordedActions[0].action.tile, '6m');
    const receipt = recordedActions[0].action;
    assert.equal(receipt.inputStatus, 'sent');
    const onDisk = (await readFile(journalPath, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    const intentAt = onDisk.findIndex(entry => entry.type === 'action-intent' && entry.intent.intentId === receipt.intentId);
    const actionAt = onDisk.findIndex(entry => entry.type === 'action' && entry.action.intentId === receipt.intentId);
    assert.ok(intentAt >= 0 && actionAt > intentAt);
    assert.deepEqual(onDisk[intentAt].intent.screenPoint, receipt.screenPoint);
    assert.equal(onDisk[intentAt].intent.window.geometryVersion, receipt.geometryVersion);
    assert.ok(records.some(record => record.type === 'decision' && record.decision.strategyVersion.endsWith(':保守')));
    assert.ok(records.some(record => record.type === 'observation' && record.observation.type === 'gap'));

    await viewer.locator('#pause').click();
    await viewer.waitForFunction(() => document.getElementById('state').textContent === '擷取已暫停' &&
      !document.getElementById('auto').checked && document.getElementById('auto').disabled &&
      !document.querySelector('#candidates tr[data-slot-id]'));
    await viewer.locator('#pause').click();
    await viewer.waitForFunction(() => !document.getElementById('auto').disabled);
    assert.equal(await auto.isChecked(), false);
    await auto.check();
    await viewer.waitForFunction(() => document.getElementById('control-status').textContent.startsWith('已開啟'));
    await viewer.close();
    const { viewer: reopened } = await openViewer();
    assert.equal(await reopened.locator('#auto').isChecked(), false);
    assert.deepEqual(await page.evaluate(() => window.inputAt), [{ x: 39, y: 618, trusted: true }]);
    await reopened.locator('#auto').check();
    await page.close();
    await reopened.waitForFunction(() => document.getElementById('state').dataset.status === 'blocked' &&
      document.getElementById('auto').disabled && !document.getElementById('auto').checked &&
      !document.querySelector('#markers [data-slot-id]'));
    console.log(JSON.stringify({ passed: true, target: 'controlled local visible Chrome Canvas',
      candidates: 17, markers: 17, recommendation: '6m', countdown: 3, riskWhenUnseen: 'unknown', nativeClicks: 1,
      defaultOff: true, pausedOff: true, closedAndReopenedOff: true, windowLostOff: true, foreignOriginDenied: true,
      modeChangeDisarmed: true, styleRestored: true, recorded: records.map(record => record.type),
      targetOverlayDefaultOff: true, targetOverlayDisplayed: true, targetOverlayPaused: true,
      dashboardReselectionReturnedToAdvisory: true,
      intentJournaledBeforeAction: true,
      displayLatencyMs, screenshot: dashboardScreenshot }, null, 2));
  } finally {
    await observer?.close();
    await dashboard?.close();
    await journal.close();
  }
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
  const fixtureWindow = await until(() => findChromeFixture(title), 'Chrome fixture window was not discoverable.');
  const { handle, processId } = fixtureWindow;
  capture = createWindowsWindowSource({ handle, processId, region: { x: 0, y: 0, width: 1190, height: 775 } });
  await page.bringToFront();
  const activationAccepted = activateChromeFixture(title, fixtureWindow);
  let lastCapture = 'no frame';
  const frame = await until(async () => {
    try {
      const candidate = await capture.capture();
      lastCapture = candidate.geometry.foreground ? 'foreground' : 'not foreground';
      return candidate.geometry.foreground ? candidate : null;
    } catch (error) {
      if (error.message !== 'capture-region-occluded') throw error;
      lastCapture = error.message;
      return null;
    }
  }, 'Chrome fixture stayed behind another window during launch (Windows activation ' +
    (activationAccepted ? 'accepted' : 'declined') + ').').catch(error => {
    throw new Error(`${error.message} Capture: ${lastCapture}.`, { cause: error });
  });
  const crop = findCanvasOrigin(frame);
  capture.close();
  capture = null;
  if (dashboardScreenshot) {
    await verifyDashboard(page, { handle, processId, crop });
  } else {

    const cli = fileURLToPath(new URL('./phase2-window.mjs', import.meta.url));
    cliProcess = spawn(process.execPath, [cli, `--handle=${handle}`, '--process-id', String(processId),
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
  }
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
