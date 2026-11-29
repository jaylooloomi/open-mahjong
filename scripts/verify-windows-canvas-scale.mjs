import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { recognizePhaseTwoFrame } from '../src/phase2/phase2-live-frame.mjs';
import { createPhaseTwoVision } from '../src/phase2/phase2-vision.mjs';
import { createStrategyRuntime } from '../src/phase2/phase2-strategy.mjs';
import { pickWindowsNativeSlot } from '../src/phase2/windows-live.mjs';
import { createWindowsWindowSource } from '../src/phase2/windows-source.mjs';

const { positionals, values } = parseArgs({ allowPositionals: true, options: { output: { type: 'string' } } });
if (process.platform !== 'win32' || positionals.length !== 1) {
  throw new Error('On interactive Windows: node scripts/verify-windows-canvas-scale.mjs <round-one-frame-501.png> [--output <new-report.json>]');
}

const originalWidth = 1150;
const originalHeight = 720;
const marker = [25, 229, 77];
const cases = [
  { id: 'native-size', width: 1150, height: 720, top: 0, bottom: 0 },
  { id: 'chromium-125-percent', width: 1438, height: 900, top: 0, bottom: 0 },
  { id: 'chromium-80-percent', width: 920, height: 576, top: 0, bottom: 0 },
  { id: 'chromium-80-percent-vertical-letterbox', width: 920, height: 576, top: 32, bottom: 32, allowsUnknown: true },
];
const annotation = JSON.parse(await readFile(new URL('../fixtures/phase-two-round-one.json', import.meta.url), 'utf8'));
const anchorFrame = 501;
const windowAtAnchor = annotation.discardWindows.find(window => window.startFrame <= anchorFrame && anchorFrame < window.endFrame);
const expectedHand = windowAtAnchor?.hand.split(' ');
assert.equal(expectedHand?.length, 17);

const title = `Open Mahjong scale fixture ${process.pid} ${Date.now()}`;
const powershell = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
const require = createRequire(import.meta.url);
const defaultDriver = join(process.env.USERPROFILE, '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const { chromium } = require(process.env.OPEN_MAHJONG_PLAYWRIGHT || defaultDriver);
const chrome = process.env.OPEN_MAHJONG_BROWSER || join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe');
const png = await readFile(resolve(positionals[0]));
const profileParent = resolve(tmpdir());
const profilePrefix = 'open-mahjong-scale-';
const profile = await mkdtemp(join(profileParent, profilePrefix));
const markup = `<!doctype html><meta charset="utf-8"><title>${title}</title>
<style>
html, body { margin:0; background:#243349; }
#stage { position:absolute; left:24px; top:24px; background:#151923; }
canvas { position:absolute; display:block; }
#mark { position:absolute; left:20px; top:20px; width:3px; height:3px; background:rgb(${marker.join(',')}); }
</style>
<div id="mark"></div><div id="stage"><canvas width="${originalWidth}" height="${originalHeight}"></canvas></div>
<script>
const stage = document.querySelector('#stage');
const canvas = document.querySelector('canvas');
const image = new Image();
image.src = '/board.png';
window.showBoard = async ({width,height,top,bottom}) => {
  await image.decode();
  stage.style.width = width+'px';
  stage.style.height = (height+top+bottom)+'px';
  canvas.style.width = width+'px';
  canvas.style.height = height+'px';
  canvas.style.top = top+'px';
  canvas.getContext('2d').drawImage(image, 0, 0);
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const rect = canvas.getBoundingClientRect();
  return { x:rect.x, y:rect.y, width:rect.width, height:rect.height, devicePixelRatio };
};
</script>`;
const server = createServer((request, response) => {
  if (request.url === '/') response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(markup);
  else if (request.url === '/board.png') response.writeHead(200, { 'Content-Type': 'image/png' }).end(png);
  else response.writeHead(404).end();
});

async function until(callback) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const value = await callback();
    if (value) return value;
    await setTimeout(85);
  }
  throw new Error('Only the separately labelled Chromium fixture can be captured.');
}

function findFixtureWindow() {
  const output = execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command',
    'Get-Process chrome | Where-Object { $_.MainWindowTitle.Contains($env:OPEN_MAHJONG_FIXTURE_TITLE) } | Select-Object Id,MainWindowHandle | ConvertTo-Json -Compress'],
  { windowsHide: true, env: { ...process.env, OPEN_MAHJONG_FIXTURE_TITLE: title }, encoding: 'utf8' }).trim();
  if (!output) return null;
  const { Id: processId, MainWindowHandle: handle } = JSON.parse(output);
  assert.ok(processId && handle);
  return { processId, handle };
}

function findStageOrigin(frame) {
  const matches = (x, y) => marker.every((value, channel) => Math.abs(frame.data[(y * frame.width + x) * 3 + channel] - value) <= 2);
  for (let y = 1; y < frame.height - 2; y++) for (let x = 1; x < frame.width - 2; x++) {
    if (matches(x, y) && !matches(x - 1, y) && !matches(x, y - 1) && matches(x + 2, y + 2)) {
      return { x: x + 4, y: y + 4 };
    }
  }
  throw new Error('Could not locate the rectangle declared by the controlled HTML fixture.');
}

async function captureFixture(window, region) {
  const source = createWindowsWindowSource({ ...window, region });
  try { return await source.capture(); }
  finally { source.close(); }
}

function assessCapture(example, frame, referenceSlots) {
  const observed = recognizePhaseTwoFrame(frame);
  const slots = observed.handSlots ?? [];
  const scale = example.width / originalWidth;
  const boundDeltas = slots.map((slot, index) => {
    if (slot.id !== referenceSlots[index]?.id) return null;
    const expected = referenceSlots[index].bounds.map((value, axis) => value * scale + (axis === 1 ? example.top : 0));
    return Math.max(...slot.bounds.map((value, axis) => Math.abs(value - expected[axis])));
  });
  const evidenceProjected = slots.length === expectedHand.length && boundDeltas.every(delta => delta !== null && delta <= 3);
  const exactHand = slots.length === expectedHand.length && slots.every((slot, index) => slot.tile === expectedHand[index]);
  const incorrectFaces = slots.filter((slot, index) => slot.tile !== null && slot.tile !== expectedHand[index]).length;
  const unknownFaces = slots.filter(slot => slot.tile === null).length;
  const vision = createPhaseTwoVision({ runId: example.id, mediaId: example.id, matchId: example.id });
  const strategy = createStrategyRuntime();
  const { width, height, version } = frame.geometry;
  const messages = vision.push({
    source: { timeMs: 0, frameIndex: frame.frameIndex }, observedAtMs: 10, availableAtMs: 11,
    geometry: { width, height, version }, observation: observed,
  });
  for (const message of messages) strategy.observe(message);
  const table = messages.at(-1);
  const decision = strategy.recommend(table, 11);
  const nativeSlot = pickWindowsNativeSlot(table, decision);
  const passed = evidenceProjected && incorrectFaces === 0 &&
    (exactHand ? nativeSlot !== null : example.allowsUnknown && unknownFaces > 0 && nativeSlot === null);
  return {
    passed, exactHand, incorrectFaces, unknownFaces, readHand: slots.map(slot => slot.tile), evidenceProjected,
    maxBoxDeltaPx: boundDeltas.length && boundDeltas.every(delta => delta !== null) ? Math.max(...boundDeltas) : null,
    tableBounds: observed.evidence?.tableBounds ?? null,
    nativeSelection: nativeSlot ? {
      id: nativeSlot.id, tile: nativeSlot.tile, bounds: nativeSlot.bounds,
      desktopCenter: [frame.geometry.left + nativeSlot.bounds[0] + Math.floor(nativeSlot.bounds[2] / 2),
        frame.geometry.top + nativeSlot.bounds[1] + Math.floor(nativeSlot.bounds[3] / 2)],
    } : null,
  };
}

let browser;
const results = [];
try {
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/`;
  browser = await chromium.launchPersistentContext(profile, { executablePath: chrome, headless: false, viewport: null,
    args: [`--app=${url}`, '--window-position=80,15', '--window-size=1600,1040', '--force-device-scale-factor=1'] });
  const page = await until(() => browser.pages().find(tab => tab.url() === url));
  await page.waitForFunction(() => typeof window.showBoard === 'function');
  const window = await until(findFixtureWindow);
  await page.bringToFront();
  await page.evaluate(options => window.showBoard(options), cases[0]);
  const scout = await captureFixture(window, { x: 0, y: 0, width: 160, height: 220 });
  assert.equal(scout.geometry.foreground, true, 'Independent controlled window must own the foreground.');
  const origin = findStageOrigin(scout);
  let baseSlots;
  for (const example of cases) {
    const css = await page.evaluate(options => window.showBoard(options), example);
    assert.equal(css.devicePixelRatio, 1);
    assert.deepEqual([css.width, css.height], [example.width, example.height]);
    const region = { ...origin, width: example.width, height: example.height + example.top + example.bottom };
    const frame = await captureFixture(window, region);
    assert.equal(frame.geometry.foreground, true);
    baseSlots ??= recognizePhaseTwoFrame(frame).handSlots ?? [];
    const assessment = assessCapture(example, frame, baseSlots);
    results.push({ id: example.id, region, renderer: css, dpi: frame.geometry.dpi, ...assessment });
  }
} finally {
  await browser?.close();
  if (server.listening) await new Promise(resolve => server.close(resolve));
  if (dirname(profile) === profileParent && basename(profile).startsWith(profilePrefix)) {
    await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
}
const passed = results.length === cases.length && results.every(result => result.passed);
const report = { passed, fixture: 'visible Chromium with scaled local Canvas at native Windows monitor settings',
  rawFrameSha256: createHash('sha256').update(png).digest('hex'), anchorFrame, expectedHand,
  nativeMixedDpi: false, nativeClicks: 0, results };
const json = JSON.stringify(report, null, 2) + '\n';
if (values.output) await writeFile(values.output, json, { flag: 'wx' });
process.stdout.write(json);
if (!passed) process.exitCode = 1;
