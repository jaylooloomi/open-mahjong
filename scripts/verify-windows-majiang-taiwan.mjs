import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { access, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { locateTaiwanWebBoard } from '../src/phase1/majiang-taiwan-board.mjs';
import { majiangTaiwanAtlasPath } from '../src/phase1/majiang-taiwan-tiles.mjs';
import { createWindowsWindowSource } from '../src/phase2/windows-source.mjs';
import { resolveWindowsTarget } from '../src/phase2/windows-target-selection.mjs';
import { serveWindowsDashboard } from '../src/phase2/windows-dashboard.mjs';
import { openWindowsEventJournal } from '../src/phase2/windows-event-journal.mjs';
import { createWindowsPhaseTwoLive } from '../src/phase2/windows-live.mjs';
import { activateChromeFixture, findChromeFixture } from './windows-chrome-fixture.mjs';

const { values } = parseArgs({ options: {
  calibrate: { type: 'boolean' }, output: { type: 'string' }, port: { type: 'string' }, seed: { type: 'string' },
  seconds: { type: 'string' }, 'external-browser': { type: 'boolean' },
} });
if (!values['external-browser']) throw new Error('This optional diagnostic opens Chromium. For in-app testing use scripts/serve-majiang-taiwan-fixture.mjs.');
if (!values.calibrate && process.platform !== 'win32') throw new Error('The full-hand acceptance needs interactive Windows.');
const port = Number(values.port ?? 8765);
const seed = Number(values.seed ?? 11427);
const seconds = Number(values.seconds ?? 165);
for (const [value, label, max] of [[port, 'port', 65535], [seed, 'seed', 2147483647], [seconds, 'seconds', 600]]) {
  if (!Number.isInteger(value) || value < 1 || value > max) throw new Error(`Invalid ${label}.`);
}
if (!values.calibrate) await access(majiangTaiwanAtlasPath).catch(() => {
  throw new Error('Generate the local tile atlas with node scripts/build-majiang-taiwan-atlas.mjs before running native acceptance.');
});

const out = resolve(values.output ?? join('output', 'majiang-taiwan', `hand-${Date.now()}`));
await mkdir(out, { recursive: true });
const require = createRequire(import.meta.url);
const bundled = join(process.env.USERPROFILE, '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const { chromium } = require(process.env.OPEN_MAHJONG_PLAYWRIGHT || bundled);
const executablePath = process.env.OPEN_MAHJONG_BROWSER || join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe');
const url = new URL(`http://127.0.0.1:${port}/`);
url.search = new URLSearchParams({ seed: String(seed), turn_direction: 'counterclockwise', use_sound: 'false', pause_on_blur: 'false', show_bot_suggestion: 'false',
  play_interval: '440', claim_interval: '1050', bot_delay_before_discard_ends: '200' });
const css = await readFile(new URL('../simulator/majiang-taiwan/integration/majiang-taiwan-visual.css', import.meta.url), 'utf8');
const title = `Open Mahjong local Canvas fixture ${process.pid} ${Date.now()}`;
const seatNames = ['bottom', 'right', 'top', 'left'];
const faces = [...'smp'].flatMap(suit => Array.from({ length: 9 }, (_, i) => `${i + 1}${suit}`)).concat([...`ESWNFCP`]);
const boardSize = 784;
const waitSelector = '.open-fixture-eligibility';
const profilePrefix = 'open-mahjong-local-web-test-';

async function eventually(callback, timeoutMs, message) {
  const until = performance.now() + timeoutMs;
  do {
    const result = await callback();
    if (result) return result;
    await setTimeout(80);
  } while (performance.now() < until);
  throw new Error(message);
}

async function connectController(address) {
  const base = new URL(address);
  const config = await (await fetch(new URL('/config', base))).json();
  const query = new URLSearchParams({ key: config.key, id: randomUUID() });
  const stop = new AbortController();
  async function send(command, options) {
    const response = await fetch(new URL(`/control?${query}`, base), { method: 'POST', signal: stop.signal,
      headers: { Origin: base.origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ command, ...options }) });
    if (!response.ok) throw new Error(`The dashboard refused ${command}: ${await response.text()}`);
    return response.json();
  }
  const response = await fetch(new URL(`/stream?${query}`, base), { signal: stop.signal });
  assert.equal(response.status, 200);
  let current;
  let failure;
  const read = (async () => {
    let buffered = '';
    for await (const text of response.body.pipeThrough(new TextDecoderStream())) {
      buffered += text;
      let index;
      while ((index = buffered.indexOf('\n\n')) >= 0) {
        const event = buffered.slice(0, index);
        buffered = buffered.slice(index + 2);
        if (event.startsWith('data: ')) current = JSON.parse(event.slice(6));
      }
    }
  })().catch(error => { if (!stop.signal.aborted) failure = error; });
  const heartbeat = setInterval(() => {
    send('heartbeat').catch(error => { if (!stop.signal.aborted) failure = error; });
  }, 700);
  return {
    current() { if (failure) throw failure; return current; },
    arm() { return send('auto', { enabled: true }); },
    async close() { clearInterval(heartbeat); stop.abort(); await read; },
  };
}

async function setupPage(page) {
  await page.addInitScript(({ title }) => {
    window.fixtureWitness = { clicks: [], discards: [], claims: [], turns: [] };
    const tileFace = tile => Number(tile.getAttribute('tile'));
    const rack = '.players .player:first-child > game-tile:not([locked]):not([bonus]):not([hidden])';
    const rect = node => { const { x, y, width, height } = node.getBoundingClientRect(); return [x, y, width, height]; };
    window.fixtureTiles = () => [...document.querySelectorAll(rack)].map(tile => ({ tile: tileFace(tile), bounds: rect(tile) }));
    document.addEventListener('DOMContentLoaded', () => {
      document.title = title;
      const board = document.querySelector('.board');
      const river = document.querySelector('.discards');
      const players = document.querySelector('.players');
      if (!board || !river || !players) return;
      for (const suffix of ['origin', 'corner', 'eligibility', 'active', 'result']) {
        const mark = document.createElement('span');
        mark.className = `open-fixture-mark open-fixture-${suffix}`;
        mark.setAttribute('aria-hidden', 'true');
        board.append(mark);
      }
      document.addEventListener('mousedown', event => {
        const tile = event.target.closest(rack);
        if (!tile) return;
        window.fixtureWitness.clicks.push({ tile: tileFace(tile), trusted: event.isTrusted,
          selectable: tile.classList.contains('selectable'), hand: window.fixtureTiles(),
          point: [event.clientX, event.clientY], at: performance.now() });
      }, true);
      const discardRecords = new WeakMap();
      new MutationObserver(records => {
        for (const record of records) {
          for (const tile of record.addedNodes) {
            if (tile.nodeName !== 'GAME-TILE' || !tile.hasAttribute('from')) continue;
            const event = { seat: Number(tile.getAttribute('from')), tile: tileFace(tile), at: performance.now(), painted: false };
            discardRecords.set(tile, event);
            window.fixtureWitness.discards.push(event);
            requestAnimationFrame(() => { if (tile.parentElement === river) event.painted = true; });
          }
          for (const tile of record.removedNodes) {
            if (tile.nodeName !== 'GAME-TILE' || !tile.hasAttribute('from')) continue;
            const at = performance.now();
            const event = discardRecords.get(tile);
            if (event) event.removedAt = at;
            window.fixtureWitness.claims.push({ seat: Number(tile.getAttribute('from')), tile: tileFace(tile), at });
          }
        }
      }).observe(river, { childList: true });
      new MutationObserver(records => {
        if (!records.some(record => record.target.classList.contains('player'))) return;
        const active = players.querySelector('.player.active');
        const turns = window.fixtureWitness.turns;
        if (active && turns.at(-1)?.seat !== Number(active.id)) turns.push({ seat: Number(active.id), at: performance.now() });
      }).observe(players, { attributes: true, attributeFilter: ['class'], subtree: true });
    }, { once: true });
  }, { title });
  await page.goto(url.href, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: '我要打麻將！', exact: true }).waitFor();
  await page.addStyleTag({ content: css });
  if (values.calibrate) {
    // The calibration images measure settled tile positions.
    await page.addStyleTag({ content: '.board, .board *, .board *::before, .board *::after { animation: none !important; transition: none !important; }' });
  }
  await page.addStyleTag({ content: 'html, body { overflow: hidden !important; }' });
  await page.getByRole('button', { name: '我要打麻將！', exact: true }).click();
  await page.getByRole('button', { name: '開始', exact: true }).waitFor();
  const board = await page.locator('.board').boundingBox();
  assert.deepEqual([board?.width, board?.height], [boardSize, boardSize]);
  assert.equal(await page.evaluate(() => devicePixelRatio), 1);
  const centers = await page.locator('.players .player').evaluateAll(nodes => nodes.map(node => {
    const rect = node.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  }));
  assert.equal(centers.length, 4);
  assert.ok(centers[1].x > centers[0].x && centers[3].x < centers[0].x && centers[2].y < centers[0].y,
    'The fixture must put the next player on the right.');
  return board;
}

function matchTrace(witness, captured, compare) {
  const missing = [];
  const unexpected = [];
  let cursor = 0;
  for (const event of captured) {
    const next = witness.findIndex((expected, index) => index >= cursor && compare(expected, event));
    if (next < 0) unexpected.push(event);
    else {
      missing.push(...witness.slice(cursor, next));
      cursor = next + 1;
    }
  }
  missing.push(...witness.slice(cursor));
  return { missing, unexpected };
}

function verifyHand(witness, records, result) {
  const observations = records.filter(r => r.type === 'observation').map(r => r.observation);
  const acknowledged = records.filter(r => r.type === 'action').map(r => r.action);
  const seen = [...new Map(observations.filter(r => r.type === 'discard' && r.discard.tile).map(r => [r.discard.id, r.discard])).values()];
  const settlement = observations.find(r => r.type === 'settlement');
  const trace = matchTrace(witness.discards, seen, (reference, event) =>
    seatNames[reference.seat] === event.position && faces[reference.tile] === event.tile);
  const ownDiscards = witness.discards.filter(r => r.seat === 0);
  const inputFailures = [];
  const handFailures = [];
  for (const [i, event] of acknowledged.entries()) {
    const hit = witness.clicks[i];
    const intent = records.find(r => r.type === 'action-intent' && r.intent.intentId === event.intentId)?.intent;
    const decision = records.find(r => r.type === 'decision' && r.decision.turnId === event.turnId)?.decision;
    const expectedTile = faces[ownDiscards[i]?.tile];
    if (!hit?.trusted || !hit.selectable || !intent || event.inputStatus !== 'sent' ||
        event.tile !== faces[hit?.tile] || event.tile !== expectedTile) inputFailures.push({ i, event, hit, expectedTile });
    const expectedHand = hit?.hand?.map(r => faces[r.tile]).sort();
    const actualHand = decision?.candidates?.map(r => r.tile).sort();
    if (!expectedHand || JSON.stringify(expectedHand) !== JSON.stringify(actualHand)) handFailures.push({ i, expectedHand, actualHand });
  }
  const conflicts = acknowledged.length - new Set(acknowledged.map(r => r.turnId)).size;
  const unseenInBrowser = trace.missing.filter(discard => discard.painted === false && discard.removedAt !== undefined);
  const missedVisible = trace.missing.filter(discard => !unseenInBrowser.includes(discard));
  const rotations = { counterclockwise: 0, claimSkips: [], unexpected: [] };
  for (const [index, turn] of witness.turns.entries()) {
    const previous = witness.turns[index - 1];
    if (!previous) continue;
    if ((previous.seat + 1) % 4 === turn.seat) {
      rotations.counterclockwise++;
      continue;
    }
    const next = witness.turns[index + 1]?.at ?? Infinity;
    const claim = witness.claims.find(item => item.at >= previous.at && item.at < next && item.seat === previous.seat);
    const transition = { from: seatNames[previous.seat], to: seatNames[turn.seat] };
    if (claim) rotations.claimSkips.push({ ...transition, tile: faces[claim.tile] });
    else rotations.unexpected.push(transition);
  }
  const passed = Boolean(result && settlement?.settlement?.outcome === result.outcome && acknowledged.length > 0 &&
    acknowledged.length === witness.clicks.length && acknowledged.length === ownDiscards.length && !conflicts &&
    !inputFailures.length && !handFailures.length && !trace.unexpected.length && seen.length > 0 &&
    rotations.counterclockwise > 0 && !rotations.unexpected.length);
  return { passed, result, settlement: settlement?.settlement ?? null, browserDiscards: witness.discards.length,
    recognizedDiscards: seen.length, discardCoverage: witness.discards.length ? seen.length / witness.discards.length : null,
    missingDiscards: trace.missing, unpaintedDiscards: unseenInBrowser, missedVisibleDiscards: missedVisible,
    unexpectedDiscards: trace.unexpected, playerDiscards: ownDiscards.length,
    trustedNativeInputs: witness.clicks.length, confirmedAutoClicks: acknowledged.length, duplicateTurns: conflicts,
    inputFailures, handFailures, rotations, acknowledged, observed: seen };
}

let context, browser, source, dashboard, controller, observer, journal, profile;
const entries = [];
const lastTicks = [];
const pageErrors = [];
const diagnostics = { stage: 'launch' };
const verifiedTarget = { version: null, stableCount: 0, frameIndex: null };
let game, panel;
try {
  if (values.calibrate) {
    browser = await chromium.launch({ executablePath, headless: true });
    context = await browser.newContext({ viewport: { width: 1070, height: 915 }, deviceScaleFactor: 1 });
    game = await context.newPage();
  } else {
    if (!(await fetch(url)).ok) throw new Error('The local practice game is not running.');
    profile = await mkdtemp(join(tmpdir(), profilePrefix));
    context = await chromium.launchPersistentContext(profile, { executablePath, headless: false, viewport: null,
      args: [`--app=${url.href}`, '--window-position=110,26', '--window-size=1070,925', '--force-device-scale-factor=1'] });
    game = await eventually(() => context.pages().find(page => page.url() === url.href), 6000, 'Chrome did not open its isolated local game page.');
  }
  game.on('pageerror', error => pageErrors.push(error.message));
  diagnostics.stage = 'game-ready';
  const board = await setupPage(game);
  if (values.calibrate) {
    await game.getByRole('button', { name: '開始', exact: true }).click();
    await game.waitForFunction(selector => getComputedStyle(document.querySelector(selector)).backgroundColor === 'rgb(59, 230, 210)', waitSelector);
    await game.screenshot({ path: join(out, 'board.png'), clip: board });
    await writeFile(join(out, 'opening.json'), JSON.stringify(await game.evaluate(() => ({
      hand: window.fixtureTiles(), seats: [...document.querySelectorAll('.players .player')].map(seat => {
        const box = seat.getBoundingClientRect();
        return { id: seat.id, x: box.x + box.width / 2, y: box.y + box.height / 2 }; }),
    })), null, 2));
    console.log(out);
  } else {
    diagnostics.stage = 'find-owned-window';
    const owned = await eventually(() => findChromeFixture(title), 8000, 'The owned Chrome test window was not discoverable.');
    diagnostics.window = owned;
    diagnostics.stage = 'describe-owned-window';
    const { handle, processId, clientWidth, clientHeight, dpi, region: whole } = await resolveWindowsTarget({ ...owned, wholeClient: true });
    diagnostics.stage = 'activate-owned-window';
    await game.bringToFront();
    const activated = activateChromeFixture(title, owned);
    diagnostics.activated = activated;
    diagnostics.stage = 'capture-owned-window';
    const layout = { clientWidth, clientHeight, dpi };
    source = createWindowsWindowSource({ handle, processId, region: whole, layout });
    const crop = await eventually(async () => {
      try {
        const frame = await source.capture();
        if (!diagnostics.nativeFrame) {
          await writeFile(join(out, 'native-opening.ppm'), Buffer.concat([Buffer.from(`P6\n${frame.width} ${frame.height}\n255\n`), frame.data]));
        }
        const found = locateTaiwanWebBoard(frame);
        diagnostics.nativeFrame = { width: frame.width, height: frame.height, foreground: frame.geometry.foreground, board: found };
        return frame.geometry.foreground && found;
      } catch (error) {
        if (error.message !== 'capture-region-occluded') throw error;
        diagnostics.captureBlocked = error.message;
        return null;
      }
    }, 9000, `The owned Chrome board could not be located in front (activation ${activated}).`);
    source.close();
    source = null;
    diagnostics.stage = 'dashboard-ready';
    diagnostics.crop = crop;
    journal = await openWindowsEventJournal(join(out, 'events.ndjson'));
    dashboard = await serveWindowsDashboard({ handle, processId, region: crop, layout, port: 0,
      async record(records, options) { await journal.record(records, options); entries.push(...records); },
      createLive(options) {
        return observedLive(options, owned);
      },
    });
    controller = await connectController(dashboard.url);
    const snapshot = await eventually(() => {
      const state = controller.current();
      return state?.controller && state?.status === 'live' && state;
    }, 10000, 'The dashboard did not start capturing the owned game window.');
    assert.equal(snapshot.armed, false);
    const start = game.getByRole('button', { name: '開始', exact: true });
    if (await start.isVisible()) await start.click({ timeout: 2000 });
    await eventually(() => game.evaluate(selector => getComputedStyle(document.querySelector(selector)).backgroundColor === 'rgb(59, 230, 210)', waitSelector),
      4000, 'The owned practice game did not enter its first discard turn.');
    assert.equal((await controller.arm()).armed, true);
    diagnostics.stage = 'hand-running';
    const result = await eventually(async () => {
      const state = controller.current();
      const done = await game.evaluate(() => {
        const modal = document.querySelector('.modal:not(.hidden)');
        if (!modal) return null;
        if (document.querySelector('.discards.exhausted')) return { outcome: 'draw', title: modal.innerText };
        if (modal.querySelector('.scores .hand-result')) return { outcome: 'win', title: modal.querySelector('.hand-result-heading').textContent, table: modal.innerText };
        return null;
      });
      if (done) return done;
      if (state?.status === 'live' && state.foreground && !state.armed && !state.journalFailed &&
          verifiedTarget.stableCount >= 2 && state.source?.frameIndex === verifiedTarget.frameIndex) {
        const sameWindow = findChromeFixture(title);
        if (sameWindow?.handle === owned.handle && sameWindow.processId === owned.processId) {
          const result = await controller.arm();
          diagnostics.rearmedAt ??= [];
          diagnostics.rearmedAt.push({ frame: state.source.frameIndex, armed: result.armed });
        }
      }
      const decline = game.locator('.modal:not(.hidden)').getByRole('button', { name: /^(不了，算了|不要|不胡|繼續玩|否|取消|過|不，我還能更大\.{3})$/u });
      if (await decline.count() === 1 && await decline.isVisible()) await decline.click();
      return null;
    }, seconds * 1000, 'The practice hand did not reach its end-of-hand modal.');
    await eventually(() => entries.find(r => r.type === 'observation' && r.observation.type === 'settlement'), 9000,
      'Open Mahjong did not observe the visible end-of-hand modal.');
    diagnostics.stage = 'compare-hand';
    const witness = await game.evaluate(() => window.fixtureWitness);
    const summary = { ...verifyHand(witness, entries, result), seed, url: url.href, captureRegion: crop,
      foregroundRecoveries: diagnostics.foregroundRecoveries ?? [], rearmedAt: diagnostics.rearmedAt ?? [],
      captureGaps: diagnostics.captureGaps ?? [], pageErrors };
    await game.screenshot({ path: join(out, 'finished-board.png'), clip: board });
    observer = await chromium.launch({ executablePath, headless: true });
    panel = await observer.newPage({ viewport: { width: 1200, height: 1060 } });
    panel.on('pageerror', error => pageErrors.push(error.message));
    await panel.goto(dashboard.url);
    await panel.getByText(result.outcome === 'win' ? '本局胡牌' : '本局流局', { exact: true }).first().waitFor({ timeout: 8000 });
    await panel.screenshot({ path: join(out, 'finished-dashboard.png'), fullPage: true });
    await writeFile(join(out, 'game-witness.json'), JSON.stringify(witness, null, 2));
    await writeFile(join(out, 'summary.json'), JSON.stringify(summary, null, 2));
    console.log(JSON.stringify({ ...summary, observed: undefined, acknowledged: undefined, output: out }, null, 2));
    assert.ok(summary.passed && !pageErrors.length, 'The actual fixture and the Open Mahjong event/click records did not agree.');
  }
} catch (error) {
  await writeFile(join(out, 'failure.json'), JSON.stringify({ message: error.message, diagnostics, pageErrors, lastTicks,
    lastEvents: entries.slice(-12).map(r => ({ type: r.type, frame: r.action?.frameIndex, reason: r.action?.reason })) }, null, 2));
  const witness = await game?.evaluate(() => window.fixtureWitness).catch(() => null);
  if (witness) {
    await writeFile(join(out, 'game-witness.json'), JSON.stringify(witness, null, 2));
    await writeFile(join(out, 'partial-summary.json'), JSON.stringify(verifyHand(witness, entries, null), null, 2));
  }
  await game?.screenshot({ path: join(out, 'failure-board.png') }).catch(() => {});
  await panel?.screenshot({ path: join(out, 'failure-dashboard.png'), fullPage: true }).catch(() => {});
  throw error;
} finally {
  source?.close();
  await observer?.close();
  await controller?.close();
  await dashboard?.close();
  await journal?.close();
  await context?.close();
  await browser?.close();
  if (profile && dirname(profile) === resolve(tmpdir()) && basename(profile).startsWith(profilePrefix))
    await rm(profile, { recursive: true, force: true, maxRetries: 4 });
}

function observedLive(options, owned) {
  const source = createWindowsPhaseTwoLive(options);
  let reacquiredAt = -Infinity;
  let focusAttempts = 0;
  let lastBlocked = null;
  return { ...source, async tick() {
    const start = performance.now();
    const result = await source.tick();
    const table = result.messages.at(-1);
    const { frame } = result;
    const foreground = frame?.geometry.foreground;
    if (frame && frame.handle === owned.handle && frame.geometry.processId === owned.processId &&
        frame.width === boardSize && frame.height === boardSize && foreground &&
        result.recognitionProfile === 'majiang-taiwan-fixture-v1') {
      verifiedTarget.stableCount = verifiedTarget.version === frame.geometry.version ? verifiedTarget.stableCount + 1 : 1;
      verifiedTarget.version = frame.geometry.version;
      verifiedTarget.frameIndex = frame.frameIndex;
    } else verifiedTarget.stableCount = 0;
    if (result.blocked && lastBlocked !== result.blocked) {
      diagnostics.captureGaps ??= [];
      diagnostics.captureGaps.push({ afterFrame: verifiedTarget.frameIndex, reason: result.blocked });
    }
    lastBlocked = result.blocked;
    lastTicks.push({ frame: result.frame?.frameIndex, profile: result.recognitionProfile, foreground, blocked: result.blocked,
      geometry: frame?.geometry.version, stableCaptureCount: verifiedTarget.stableCount,
      captureMs: frame && frame.availableAtMs - frame.observedAtMs,
      recognitionMs: frame && table?.availableAtMs - frame.availableAtMs,
      decisionAndDispatchMs: frame && performance.now() - table?.availableAtMs,
      totalMs: performance.now() - start,
      activeSeat: table?.state?.activeSeat, observation: table?.state?.observation, hand: table?.state?.seats?.[0]?.hand,
      canDiscard: table?.turn?.canDiscard, recommendation: result.decision?.recommendedSlotId,
      action: result.action?.performed ? result.action.tile : result.action?.reason });
    if (lastTicks.length > 12) lastTicks.shift();
    if (foreground === false && performance.now() - reacquiredAt > 3500 && focusAttempts < 6) {
      reacquiredAt = performance.now();
      focusAttempts++;
      const activated = activateChromeFixture(title, owned);
      diagnostics.foregroundRecoveries ??= [];
      diagnostics.foregroundRecoveries.push({ frame: result.frame.frameIndex, activated });
    }
    return result;
  } };
}
