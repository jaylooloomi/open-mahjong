import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const gameRoot = fileURLToPath(new URL('../simulator/majiang-taiwan/', import.meta.url));
const defaultOracle = fileURLToPath(new URL('../output/phase3-practice-baseline/practice.oracle.json', import.meta.url));
const origin = 'http://127.0.0.1:49199';
const playback = { PLAY_INTERVAL: 500, BOT_DELAY_BEFORE_DISCARD_ENDS: 300 };
const riverMotionSampleMs = 100;
const settlementTailMs = 250;
const mime = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg',
  '.wav': 'audio/wav', '.woff': 'font/woff', '.woff2': 'font/woff2',
};

function loadBrowser() {
  const require = createRequire(import.meta.url);
  const bundled = join(homedir(), '.cache', 'codex-runtimes', 'codex-primary-runtime',
    'dependencies', 'node', 'node_modules', 'playwright');
  const { chromium } = require(process.env.OPEN_MAHJONG_PLAYWRIGHT ?? (existsSync(bundled) ? bundled : 'playwright'));
  const chrome = join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe');
  const executablePath = process.env.OPEN_MAHJONG_BROWSER ?? (process.platform === 'win32' && existsSync(chrome) ? chrome : undefined);
  return chromium.launch({ executablePath, headless: true });
}

// The headless browser always receives the repository's unmodified static files.
// No shared server, fixture styling, user game, or external network is needed.
async function servePracticePage(page) {
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const relative = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const allowed = relative === 'index.html' || /^(?:src|img|audio)\/(?:[-\w.]+\/)*[-\w.]+$/u.test(relative);
    const contentType = mime[extname(relative)];
    if (url.origin !== origin || request.method() !== 'GET' || !allowed ||
        relative.split('/').some(part => part === '..' || part === '.') || !contentType) {
      return route.abort('blockedbyclient');
    }
    try {
      const body = await readFile(join(gameRoot, relative));
      return route.fulfill({ status: 200, contentType, body });
    } catch {
      return route.fulfill({ status: 404 });
    }
  });
  await page.addInitScript(() => {
    const trace = [];
    window.addEventListener('majiang:game-event', ({ detail }) => {
      trace.push({ seq: trace.length + 1, atMs: performance.now(), ...JSON.parse(JSON.stringify(detail)) });
    });
    Object.defineProperty(window, 'phaseThreeCaptureWitness', { value: trace, configurable: false });
  });
}

function inspectPracticePage() {
  const board = document.querySelector('main.board');
  const trace = window.phaseThreeCaptureWitness;
  const rect = element => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return [x, y, width, height];
  };
  const visible = element => {
    const style = getComputedStyle(element);
    const [, , width, height] = rect(element);
    return width > 0 && height > 0 && style.display !== 'none' && style.visibility === 'visible';
  };
  const hit = element => {
    const [x, y, width, height] = rect(element);
    return element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  };
  const tile = node => ({ face: Number(node.getAttribute('tile')), rect: rect(node), exposed: hit(node) });
  const rack = [...board.querySelectorAll('.players .player:first-child > game-tile:not([locked]):not([bonus]):not([hidden])')]
    .filter(visible).map((node, slot) => ({ ...tile(node), slot, selectable: node.classList.contains('selectable') }));
  const riverNodes = [...board.querySelectorAll('.discards > game-tile[from]')].filter(visible);
  const river = riverNodes.map(node => ({ ...tile(node), seat: Number(node.getAttribute('from')) }));
  const melds = [...board.querySelectorAll('.players .player')].map(player =>
    [...player.querySelectorAll('game-tile[locked]:not([hidden])')].filter(visible).map(node => ({
      ...tile(node), bonus: node.hasAttribute('bonus'), group: node.getAttribute('locknum'),
    })));
  const buttons = [...board.querySelectorAll('.modal button,.claim-options button,.ready-controls button')].filter(visible)
    .map(node => {
      const exposed = hit(node);
      return { label: node.getAttribute('aria-label') ?? node.textContent.trim(), rect: rect(node), exposed,
        enabled: !node.disabled && !node.closest('[inert]') && exposed };
    });
  const [x, y, width, height] = rect(board);
  const center = document.elementFromPoint(x + width / 2, y + height / 2);
  const covered = Boolean(center?.closest('.modal:not(.hidden)'));
  const riverAnimating = riverNodes.some(node => node.getAnimations().some(animation => animation.playState === 'running'));
  const motion = board.getAnimations({ subtree: true }).filter(animation =>
    animation.playState === 'running' && Number.isFinite(animation.effect?.getTiming().iterations));
  const active = board.querySelector('.players .player.active');
  return {
    atMs: performance.now(), board: rect(board), dpr: devicePixelRatio, afterEvent: trace.length,
    activeSeat: active ? Number(active.id) : null,
    markerCount: board.querySelectorAll('.open-fixture-mark').length,
    remaining: board.querySelector('.wall.data').textContent.trim(),
    covered, riverAnimating, animations: motion.length,
    rack, river, melds, buttons,
  };
}

function frameSignature(state) {
  return JSON.stringify([state.afterEvent, state.activeSeat, state.remaining, state.animations > 0,
    state.covered, state.riverAnimating,
    state.rack.map(tile => [tile.face, tile.selectable, tile.exposed]),
    state.river.map(tile => [tile.face, tile.seat, tile.exposed]),
    state.melds.map(tiles => tiles.map(tile => [tile.face, tile.exposed])), state.buttons]);
}

function uniqueButton(state, label) {
  const matches = state.buttons.filter(button => button.label === label && button.enabled);
  return matches.length === 1 ? matches[0] : null;
}

function stepTarget(state, step, followup) {
  if (state.afterEvent < step.afterEvent) return null;
  const selected = step.selected;
  if (selected.kind === 'discard') {
    const tile = state.rack[selected.slot];
    return tile?.face === selected.face && tile.selectable && tile.exposed ? tile : null;
  }
  return uniqueButton(state, followup ? selected.optionLabel : selected.label);
}

function verifyOpeningRack(state, step) {
  assert.deepEqual(state.rack.map(tile => tile.face), step.state.ownRack.map(tile => tile.face),
    `Browser rack disagrees with the independent engine at ${step.id}.`);
  if (step.selected.kind !== 'discard') return;
  assert.deepEqual(state.rack.filter(tile => tile.selectable).map(tile => [tile.slot, tile.face]),
    step.actions.filter(action => action.kind === 'discard').map(action => [action.slot, action.face]),
    `Browser discard options disagree with the independent engine at ${step.id}.`);
}

function cropClip(state, viewport) {
  const [left, top, width, height] = state.board;
  const x = Math.floor(left);
  const y = Math.floor(top);
  const clip = { x, y, width: Math.ceil(left + width) - x, height: Math.ceil(top + height) - y };
  assert.ok(width > 0 && height > 0 && x >= 0 && y >= 0 &&
    x + clip.width <= viewport.width && y + clip.height <= viewport.height, 'The complete board must fit in the capture viewport.');
  return clip;
}

function comparableEngineEvent({ atMs, details, ...event }) {
  const { tileId, ...publicDetails } = details;
  return { ...event, details: publicDetails };
}

function compareEngineTrace(reference, observed) {
  assert.equal(observed.length, reference.length, 'Browser and baseline have different numbers of game events.');
  for (let index = 0; index < reference.length; index++) {
    assert.deepEqual(comparableEngineEvent(observed[index]), comparableEngineEvent(reference[index]),
      `Browser and independent baseline disagree at game event ${index + 1}.`);
  }
}

async function clickTarget(page, target) {
  const [x, y, width, height] = target.rect;
  await page.mouse.click(x + width / 2, y + height / 2);
  await page.mouse.move(1, 1);
}

async function captureCase(browser, reference, settings, viewport, dpr, output) {
  const page = await browser.newPage({ viewport, deviceScaleFactor: dpr, locale: 'zh-TW' });
  const folder = `seed-${reference.seed}`;
  const frames = [];
  const evidence = [];
  const decisions = [];
  let nextStep = 0;
  let followup = false;
  let signature;
  let lastState;
  let lastSavedAtMs = -Infinity;
  let landingSamples = 0;
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const pngFolder = join(output, folder, 'frames');
  await mkdir(pngFolder, { recursive: true });

  async function saveFrame(state, stepId = null) {
    const clip = cropClip(state, viewport);
    const id = String(frames.length + 1).padStart(4, '0');
    const path = `${folder}/frames/${id}.png`;
    const captureStartedAtMs = performance.now();
    const image = await page.screenshot({ type: 'png', clip });
    const frame = { id, path, atMs: state.atMs, captureStartedAtMs, board: state.board, clip, dpr: state.dpr,
      width: image.readUInt32BE(16), height: image.readUInt32BE(20),
      sha256: createHash('sha256').update(image).digest('hex'), stepId };
    await writeFile(join(output, path), image);
    frames.push(frame);
    evidence.push({ frameId: id, ...state });
    return id;
  }

  try {
    await servePracticePage(page);
    const baseTime = new Date('2026-01-01T00:00:00Z');
    await page.clock.install({ time: baseTime });
    await page.clock.pauseAt(new Date(baseTime.getTime() + 1000));
    const url = new URL(origin);
    for (const [key, value] of Object.entries({ ...settings, ...playback, SEED: reference.seed, DEBUG: false })) {
      url.searchParams.set(key.toLowerCase(), String(value));
    }
    await page.goto(url.href, { waitUntil: 'load' });
    let settlementAtMs = null;
    for (let elapsed = 0; elapsed <= 120_000; elapsed += 50) {
      await page.clock.runFor(50);
      const state = await page.evaluate(inspectPracticePage);
      if (lastState?.riverAnimating && !state.riverAnimating) landingSamples = 2;
      lastState = state;
      assert.equal(state.markerCount, 0, 'The capture is expected to show a normal, unmarked practice table.');
      assert.deepEqual(errors, [], 'The practice table reported a browser error.');
      const opening = !decisions.length && uniqueButton(state, '我要打麻將！');
      const step = reference.steps[nextStep];
      const target = step && stepTarget(state, step, followup);
      const ending = !step && uniqueButton(state, '打下一局');
      const firstSettlement = ending && settlementAtMs === null;
      if (firstSettlement) settlementAtMs = state.atMs;
      const settlementTail = ending && state.atMs - settlementAtMs >= settlementTailMs;
      const current = frameSignature(state);
      const motionSample = state.riverAnimating && state.atMs - lastSavedAtMs >= riverMotionSampleMs;
      const landingSample = !state.riverAnimating && landingSamples > 0 && state.atMs - lastSavedAtMs >= riverMotionSampleMs;
      if (opening || target || firstSettlement || settlementTail || current !== signature || motionSample || landingSample) {
        const stepId = opening ? 'open-table' : target ? step.id : firstSettlement ? 'settlement' : null;
        const frameId = await saveFrame(state, stepId);
        signature = current;
        lastSavedAtMs = state.atMs;
        if (landingSample) landingSamples--;
        if (opening || target) {
          if (target && !followup) verifyOpeningRack(state, step);
          await clickTarget(page, opening || target);
          decisions.push({ stepId, frameId, atMs: state.atMs, bounds: (opening || target).rect,
            expectedAcknowledgement: stepId === 'open-table' ? null : step.ackEvent });
          if (target) {
            const next = await page.evaluate(inspectPracticePage);
            followup = !followup && step.selected.optionLabel && next.afterEvent < step.ackEvent &&
              Boolean(uniqueButton(next, step.selected.optionLabel));
            if (!followup) nextStep++;
          }
        }
        if (settlementTail) break;
      }
    }
    assert.equal(nextStep, reference.steps.length, `Browser did not expose all scripted steps. Next: ${reference.steps[nextStep]?.id}.`);
    assert.ok(uniqueButton(lastState, '打下一局'), 'Browser did not reach a visible settlement.');
    const trace = await page.evaluate(() => window.phaseThreeCaptureWitness);
    compareEngineTrace(reference.events, trace);
    for (const decision of decisions) {
      if (decision.expectedAcknowledgement === null) continue;
      const event = trace[decision.expectedAcknowledgement - 1];
      assert.ok(event.atMs >= decision.atMs, `Step ${decision.stepId} was not followed by its browser acknowledgement.`);
    }
    const witness = `${folder}/witness.json`;
    await writeFile(join(output, witness), JSON.stringify({ seed: reference.seed, result: reference.settlement.kind,
      engine: trace, evidence, decisions }, null, 2) + '\n');
    return { seed: reference.seed, purpose: reference.purpose, result: reference.settlement.kind, frames, witness,
      engineEvents: trace.length, scriptedSteps: nextStep };
  } catch (error) {
    const trace = await page.evaluate(() => window.phaseThreeCaptureWitness).catch(() => []);
    await writeFile(join(output, folder, 'incomplete.json'), JSON.stringify({
      cause: error.message, nextStep: reference.steps[nextStep], lastState, trace, decisions, frames,
    }, null, 2) + '\n');
    throw error;
  } finally {
    await page.close();
  }
}

const { values } = parseArgs({ options: {
  oracle: { type: 'string' }, output: { type: 'string' }, seed: { type: 'string', multiple: true },
  viewport: { type: 'string', default: '1250x940' }, dpr: { type: 'string', default: '1' },
} });
const oraclePath = resolve(values.oracle ?? defaultOracle);
const oracleBytes = await readFile(oraclePath);
const oracle = JSON.parse(oracleBytes);
assert.ok(oracle.settings && Array.isArray(oracle.cases) && oracle.cases.length, 'Invalid independent practice oracle.');
const picked = values.seed?.map(Number) ?? oracle.cases.map(item => item.seed);
assert.ok(new Set(picked).size === picked.length && picked.every(seed =>
  Number.isSafeInteger(seed) && seed > 0 && oracle.cases.some(item => item.seed === seed)),
  'Every requested seed must be present once in the practice oracle.');
const dimensions = /^(\d+)x(\d+)$/u.exec(values.viewport);
assert.ok(dimensions, 'Viewport must use WIDTHxHEIGHT.');
const viewport = { width: Number(dimensions[1]), height: Number(dimensions[2]) };
const dpr = Number(values.dpr);
assert.ok(Number.isFinite(dpr) && dpr >= 1 && dpr <= 2 && viewport.width >= 800 && viewport.height >= 800 &&
  viewport.width * viewport.height * dpr ** 2 <= 8_000_000, 'Invalid capture viewport or device scale.');
const output = resolve(values.output ?? join(dirname(oraclePath), `practice-capture-${Date.now()}`));
await mkdir(dirname(output), { recursive: true });
await mkdir(output);
const manifest = { version: 1, source: 'headless-practice-screenshots', viewport, dpr, playback,
  browserTime: 'playwright-virtual-monotonic', captureTime: 'node-process-monotonic',
  riverMotionSampleMs, settlementTailMs, oracleSha256: createHash('sha256').update(oracleBytes).digest('hex'), cases: [] };
const browser = await loadBrowser();
try {
  for (const seed of picked) {
    const reference = oracle.cases.find(item => item.seed === seed);
    const result = await captureCase(browser, reference, oracle.settings, viewport, dpr, output);
    manifest.cases.push(result);
    console.log(`Seed ${seed}: ${result.frames.length} frames, ${result.scriptedSteps} steps, ${result.engineEvents} matched engine events, ${result.result}.`);
  }
  await writeFile(join(output, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log(join(output, 'manifest.json'));
} finally {
  await browser.close();
}
