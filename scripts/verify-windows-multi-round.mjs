import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { parseArgs, promisify } from 'node:util';
import { mediaToolPath } from '../src/shared/media.mjs';
import { prepareLocalProfiles } from '../src/phase1/prepare-profiles.mjs';
import { createWindowsWindowSource } from '../src/phase2/windows-source.mjs';
import { activateChromeFixture, findChromeFixture } from './windows-chrome-fixture.mjs';

const run = promisify(execFile);
const require = createRequire(import.meta.url);
const usage = 'node scripts/verify-windows-multi-round.mjs --clip <sealed-round-1.mp4> --original <original.mp4>';
const media = {
  clip: {
    sha256: '0e6a34392d3b5cc5a6ccdddf4488d861f9dd208a5e178fd5c5a9ae1a2a27c003',
    offset: 1224,
    frames: { first: 501, firstDiscard: 526, second: 880, secondDiscard: 979, beforeCall: 1328, callPrompt: 1400, optionalPrompt: 1458,
      transition: 4606, settlement: 4657, settlementDetail: 4937 },
  },
  original: {
    sha256: '3aa71c0ff7d279d2bc0eced365343a36bb7ec947ffb5d93e0dfd47f115c86450',
    offset: 0,
    frames: { nextOpening: 7102, nextMeld: 7191, nextDiscard: 7264, nextOpponent: 7270,
      nextBeforeDraw: 7709, nextDraw: 7710, nextSeparator: 7812, nextLaterDraw: 8209,
      carryInProgress: 23169, carryGap: 23348, carryLossRole: 23587, carryLossDetail: 23676,
      carryDealt: 24387, carryOpponent: 24487, carryClaimPrompt: 24556, carryMeld: 24690,
      carryWaiting: 24779, carryPreliminary: 25056, carryOwnTurn: 25072 },
  },
};

async function sha256(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

async function extractFrames(directory, paths) {
  const frames = new Map();
  for (const [source, selected] of Object.entries(media)) {
    assert.equal(await sha256(paths[source]), selected.sha256, `${source} must match the retained acceptance material.`);
    const anchors = Object.entries(selected.frames).sort((left, right) => left[1] - right[1]);
    const filter = anchors.map(([, index]) => `eq(n\\,${index})`).join('+');
    await run(mediaToolPath('ffmpeg'), ['-hide_banner', '-nostdin', '-loglevel', 'error', '-n', '-i', paths[source],
      '-vf', 'select=' + filter, '-frames:v', String(anchors.length), '-pix_fmt', 'rgb24', '-threads', '1',
      '-fps_mode', 'vfr', join(directory, source + '-%02d.png')], { windowsHide: true });
    for (const [offset, [id, frameIndex]] of anchors.entries()) {
      const bytes = await readFile(join(directory, source + '-' + String(offset + 1).padStart(2, '0') + '.png'));
      frames.set(id, { bytes, source, frameIndex, originalFrameIndex: frameIndex + selected.offset,
        sha256: createHash('sha256').update(bytes).digest('hex') });
    }
  }
  return frames;
}

const mark = [25, 229, 77];
const fixtureWidth = 1150;
const fixtureHeight = 720;

function findCrop(frame) {
  const match = (x, y) => mark.every((channel, index) => frame.data[(y * frame.width + x) * 3 + index] === channel);
  for (let y = 1; y < frame.height - 2; y++) for (let x = 1; x < frame.width - 2; x++) {
    if (match(x, y) && !match(x - 1, y) && !match(x, y - 1) && match(x + 2, y + 2)) {
      return { x: x + 4, y: y + 4, width: fixtureWidth, height: fixtureHeight };
    }
  }
  throw new Error('The owned Chrome fixture crop marker was not visible.');
}

function startFixture(frames, title) {
  const page = `<!doctype html><meta charset="utf-8"><title>${title}</title>
<style>body {margin:0;background:#243349} canvas {display:block;position:absolute;top:24px;left:24px}
#mark {position:absolute;top:20px;left:20px;width:3px;height:3px;background:rgb(${mark.join(',')})}</style>
<canvas width="${fixtureWidth}" height="${fixtureHeight}"></canvas><div id="mark"></div>
<script>
const board = document.querySelector('canvas');
const context = board.getContext('2d');
const images = new Map();
let presented = null;
window.fixtureInput = [];
window.presentFrame = async id => {
  let image = images.get(id);
  if (!image) {
    image = new Image();
    image.src = '/frame/' + encodeURIComponent(id);
    await image.decode();
    images.set(id, image);
  }
  context.drawImage(image, 0, 0);
  presented = id;
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const { data } = context.getImageData(0, 0, board.width, board.height);
  const witness = [];
  for (let y = 7; y < board.height; y += 19) for (let x = 11; x < board.width; x += 23) {
    const offset = (y * board.width + x) * 4;
    witness.push(x, y, data[offset], data[offset + 1], data[offset + 2]);
  }
  return witness;
};
board.addEventListener('mousedown', event => {
  fixtureInput.push({ presented, x: event.offsetX, y: event.offsetY, trusted: event.isTrusted });
});
</script>`;
  return createServer((request, response) => {
    const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
    if (pathname === '/') return response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page);
    const image = pathname.startsWith('/frame/') ? frames.get(pathname.slice('/frame/'.length)) : null;
    if (image) return response.writeHead(200, { 'Content-Type': 'image/png' }).end(image.bytes);
    return response.writeHead(404).end();
  });
}

async function untilReady(check, message) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const value = await check();
    if (value) return value;
    await setTimeout(80);
  }
  throw new Error(message);
}

function observeFixture({ tab, live, frames, collect = () => {} }) {
  async function readTick() {
    const result = await live.tick();
    assert.equal(result.blocked, null);
    assert.ok(result.frame.geometry.foreground, 'Only the foreground fixture may be involved.');
    collect(result.messages);
    return { ...result, table: result.messages.at(-1) };
  }

  async function present(id) {
    assert.ok(frames.has(id));
    return tab.evaluate(anchor => window.presentFrame(anchor), id);
  }

  async function capturePresented(witness, id) {
    let different;
    for (let attempt = 0; attempt < 5; attempt++) {
      const result = await readTick();
      const { frame } = result;
      different = 0;
      for (let index = 0; index < witness.length; index += 5) {
        const offset = (witness[index + 1] * frame.width + witness[index]) * 3;
        if (Math.abs(frame.data[offset] - witness[index + 2]) > 2 ||
            Math.abs(frame.data[offset + 1] - witness[index + 3]) > 2 ||
            Math.abs(frame.data[offset + 2] - witness[index + 4]) > 2) different++;
      }
      if (different <= 2) return result;
      assert.equal(result.action?.performed ?? false, false, 'An unconfirmed fixture frame must not submit input.');
      await setTimeout(40);
    }
    throw new Error(`Native pixels did not match presented ${id} (${different} mismatches of ${witness.length / 5}).`);
  }

  return { readTick, present, capturePresented };
}

async function verifyTurns({ tab, live, frames }) {
  const checks = [];
  const observedSettlements = [];
  const expectedInputs = [];
  const issuedActions = [];
  const countInputs = () => tab.evaluate(() => window.fixtureInput.length);
  const { readTick, present, capturePresented } = observeFixture({ tab, live, frames, collect(messages) {
    observedSettlements.push(...messages.flatMap(event => event.type === 'settlement' ? [event.settlement] : []));
  } });

  async function noClick(id, check, repeats = 1) {
    const witness = await present(id);
    let result;
    for (let index = 0; index < repeats; index++) {
      result = await capturePresented(witness, id);
      assert.equal(result.action?.performed ?? false, false, `Unexpected native input on ${id}.`);
      check(result);
    }
    assert.equal(await countInputs(), expectedInputs.length);
    checks.push({ id, actualClicks: 0, observedRoundId: result.table.roundId, observedTurnId: result.table.turnId,
      capture: result.frame.frameIndex, advisoryOnly: result.table.turn.advisoryOnly === true,
      candidateCount: result.decision?.candidates.length ?? null, callUnknown: result.table.turn.precedingCallUnknownReason });
    return result;
  }

  async function oneClick(id, expectedRoundId, expectedTurnId, slotCount) {
    const paintRequestedAt = performance.now();
    const witness = await present(id);
    let result;
    let act;
    const until = performance.now() + 3500;
    do {
      result = await capturePresented(witness, id);
      assert.equal(result.table.roundId, expectedRoundId);
      assert.equal(result.table.turnId, expectedTurnId);
      assert.equal(result.table.turn.candidateSlots?.length, slotCount);
      assert.ok(result.table.turn.candidateSlots.every(slot => slot.tile && slot.bounds));
      assert.equal(result.decision?.candidates.length, slotCount);
      act = result.action;
    } while (!act?.performed && performance.now() < until);
    assert.ok(act?.performed, act?.reason ?? `No current native action for ${id}.`);
    assert.deepEqual([act.roundId, act.turnId], [expectedRoundId, expectedTurnId]);
    const slot = result.table.turn.candidateSlots.find(candidate => candidate.id === result.decision.recommendedSlotId);
    assert.equal(act.frameIndex, result.frame.frameIndex);
    assert.equal(act.geometryVersion, result.table.geometry.version);
    assert.equal(act.tile, slot.tile);
    const decisionMsAfterPaintRequest = result.decision.computedAtMs - paintRequestedAt;
    assert.ok(decisionMsAfterPaintRequest >= 0 && decisionMsAfterPaintRequest < 5000);
    const [x, y, width, height] = slot.bounds;
    const point = { presented: id, x: x + Math.floor(width / 2), y: y + Math.floor(height / 2), trusted: true };
    assert.deepEqual(act.screenPoint, { x: result.frame.geometry.left + point.x, y: result.frame.geometry.top + point.y });
    expectedInputs.push(point);
    await tab.waitForFunction(count => window.fixtureInput.length >= count, expectedInputs.length, { timeout: 1500 });
    assert.deepEqual(await tab.evaluate(() => window.fixtureInput), expectedInputs);
    issuedActions.push({ id, roundId: act.roundId, turnId: act.turnId, slotId: slot.id, tile: act.tile, candidateCount: slotCount,
      decisionMsAfterPaintRequest, nativeFrame: act.frameIndex, nativePoint: act.screenPoint, canvasInput: point });

    // The same current pixels remain on screen for further physical samples.
    for (let index = 0; index < 3; index++) {
      const repeat = await readTick();
      assert.equal(repeat.table.turnId, expectedTurnId);
      assert.equal(repeat.action?.performed ?? false, false, 'A repeated eligible frame must not click again.');
    }
    assert.equal(await countInputs(), expectedInputs.length);
    checks.push({ id, actualClicks: 1, repeatedSamples: 3, observedRoundId: result.table.roundId });
  }

  await readTick(); // Warm native capture without exposing any eligible board.
  const first = await noClick('first', result => {
    assert.equal(result.table.turnId, 'round-1/turn-1', JSON.stringify({
      observation: result.table.state.observation, active: result.table.turn.activeSeat, hand: result.table.state.seats[0].hand,
    }));
    assert.equal(result.decision?.candidates.length, 17);
  });
  const delay = first.table.turn.deadlineAtMs - performance.now();
  assert.ok(Number.isFinite(delay) && delay < 4900 && delay > 0);
  await setTimeout(delay + 60);
  live.setAutoEnabled(true);
  await noClick('first', result => {
    assert.equal(result.table.turnId, first.table.turnId);
    assert.equal(result.decision, null);
  }, 3);
  checks.at(-1).reason = 'armed-after-same-turn-expired';

  await noClick('firstDiscard', result => {
    assert.equal(result.table.turnId, null);
    assert.ok(result.messages.some(event => event.type === 'discard' && event.discard.position === 'bottom'));
  });
  await oneClick('second', 'round-1', 'round-1/turn-2', 17);
  await noClick('secondDiscard', result => assert.equal(result.table.turnId, null));
  await noClick('beforeCall', result => assert.equal(result.table.turn.canDiscard, false));
  await setTimeout(170);
  await noClick('beforeCall', result => assert.equal(result.table.turn.canDiscard, false));
  await noClick('callPrompt', result => assert.equal(result.table.state.actionPrompts?.visible, true));
  await noClick('optionalPrompt', result => {
    assert.equal(result.table.state.actionPrompts?.visible, true);
    if (result.table.turn.advisoryOnly) {
      assert.equal(result.table.turn.precedingCall?.type, 'pon');
      assert.equal(result.decision?.candidates.length, 14);
    } else {
      assert.notEqual(result.table.turn.canDiscard, true);
      assert.equal(result.decision, null);
    }
  });
  await noClick('transition', result => assert.ok(result.messages.some(event => event.type === 'gap' && event.gap.status === 'open')));
  await noClick('settlement', result => assert.equal(result.table.turnId, null));
  await noClick('settlementDetail', result => assert.equal(result.table.turnId, null));
  assert.deepEqual(observedSettlements.map(({ id, outcome, selfResult }) => ({ id, outcome, selfResult })), [
    { id: 'round-1/settlement', outcome: 'win', selfResult: null },
    { id: 'round-1/settlement', outcome: 'win', selfResult: 'win' },
  ]);
  assert.ok(observedSettlements.every(result => result.netDelta === null || result.netDelta === 2975));
  assert.ok(observedSettlements.some(result => result.selfResult === 'win' && result.netDelta === 2975),
    'The native Windows crop must confirm the independently labeled bottom-seat payout.');

  await noClick('nextOpening', result => assert.equal(result.table.roundId, 'round-1'));
  await setTimeout(130);
  await noClick('nextOpening', result => assert.equal(result.table.roundId, 'round-2'));
  for (const id of ['nextMeld', 'nextDiscard', 'nextOpponent', 'nextBeforeDraw']) {
    await noClick(id, result => assert.equal(result.table.roundId, 'round-2'));
  }
  await oneClick('nextDraw', 'round-2', 'round-2/turn-1', 14);
  await noClick('nextSeparator', result => assert.equal(result.table.turnId, null));
  await oneClick('nextLaterDraw', 'round-2', 'round-2/turn-2', 14);
  assert.equal(new Set(issuedActions.map(({ roundId, turnId }) => roundId + '/' + turnId)).size, 3);
  assert.deepEqual(await tab.evaluate(() => window.fixtureInput), expectedInputs);
  return { checks, issuedActions, observedSettlements };
}

async function verifyStrategyCarry({ tab, live, frames }) {
  // This is a separate live attachment. Its first observed round is the
  // original recording's fourth round. The next dealt scene is round five.
  const settlements = [];
  const initialInputCount = await tab.evaluate(() => window.fixtureInput.length);
  const { present, capturePresented } = observeFixture({ tab, live, frames, collect(messages) {
    settlements.push(...messages.flatMap(message => message.type === 'settlement' ? [message.settlement] : []));
  } });

  async function sample(id) {
    const result = await capturePresented(await present(id), id);
    assert.equal(result.armed, false);
    assert.equal(result.action, null);
    return result;
  }

  const initial = await sample('carryInProgress');
  assert.equal(initial.table.roundId, 'round-1');
  assert.equal(initial.strategy.mode, 'offense');
  const gap = await sample('carryGap');
  assert.equal(gap.strategy.mode, 'offense');
  assert.equal(gap.strategy.nextMode, 'offense');
  assert.equal(settlements.length, 0);

  const role = await sample('carryLossRole');
  assert.equal(role.table.roundId, 'round-1');
  assert.equal(role.strategy.mode, 'offense');
  assert.equal(role.strategy.nextMode, 'defense');
  assert.equal(settlements.at(-1)?.selfResult, 'loss');
  const loss = await sample('carryLossDetail');
  assert.equal(loss.strategy.mode, 'offense');
  assert.equal(loss.strategy.nextMode, 'defense');
  assert.match(loss.strategy.nextReason, /輸局或淨損/u);
  assert.equal(loss.strategy.nextWinningStreak, 0);
  const lossEvidence = settlements.at(-1);
  assert.deepEqual(lossEvidence, { id: 'round-1/settlement', outcome: 'win', selfResult: 'loss', netDelta: -1100 });

  const seenCount = settlements.length;
  const repeated = await sample('carryLossDetail');
  assert.equal(repeated.strategy.nextMode, 'defense');
  assert.equal(repeated.strategy.nextWinningStreak, 0);
  assert.equal(settlements.length, seenCount, 'The same payout must not emit a new settlement.');
  assert.equal(new Set(settlements.map(result => result.id)).size, 1);

  const firstDealt = await sample('carryDealt');
  assert.equal(firstDealt.table.roundId, 'round-1');
  assert.equal(firstDealt.strategy.mode, 'offense');
  await setTimeout(140);
  const confirmedDealt = await sample('carryDealt');
  assert.equal(confirmedDealt.table.roundId, 'round-2');
  assert.equal(confirmedDealt.strategy.mode, 'defense');
  assert.match(confirmedDealt.strategy.reason, /輸局或淨損/u);

  for (const id of ['carryOpponent', 'carryClaimPrompt', 'carryMeld', 'carryWaiting', 'carryPreliminary']) {
    const frame = await sample(id);
    assert.equal(frame.table.roundId, 'round-2');
    assert.equal(frame.strategy.mode, 'defense');
  }
  const ownTurn = await sample('carryOwnTurn');
  assert.equal(ownTurn.table.turnId, 'round-2/turn-1');
  assert.equal(ownTurn.decision?.strategyMode, 'defense');
  assert.equal(ownTurn.decision.candidates.length, 14);
  assert.ok(ownTurn.decision.candidates.every(candidate => candidate.tile));
  assert.ok(ownTurn.decision.recommendedSlotId);
  const selected = ownTurn.table.turn.candidateSlots.find(slot => slot.id === ownTurn.decision.recommendedSlotId);
  assert.equal(await tab.evaluate(() => window.fixtureInput.length), initialInputCount);
  return {
    originalRounds: [4, 5], initialMode: initial.strategy.mode, settlementUpdates: settlements,
    settlementMode: loss.strategy.mode, plannedNextMode: loss.strategy.nextMode, repeatedSettlementDidNotAdvance: true,
    nextRoundMode: confirmedDealt.strategy.mode, nextRoundReason: confirmedDealt.strategy.reason,
    firstOwnTurn: { roundId: ownTurn.table.roundId, turnId: ownTurn.table.turnId, strategyMode: ownTurn.decision.strategyMode,
      candidateCount: ownTurn.decision.candidates.length, recommended: selected.tile },
    nativeActions: 0,
  };
}

async function verify(paths) {
  const root = resolve(tmpdir());
  const prefix = 'open-mahjong-multiple-rounds-';
  const temporary = await mkdtemp(join(root, prefix));
  let server, browser, discovery, live;
  try {
    const frames = await extractFrames(temporary, paths);
    await prepareLocalProfiles(paths.original);
    const { createWindowsPhaseTwoLive } = await import('../src/phase2/windows-live.mjs');
    const title = `Open Mahjong local Canvas fixture ${process.pid} ${Date.now()}`;
    server = startFixture(frames, title);
    await new Promise((ready, reject) => server.once('error', reject).listen(0, '127.0.0.1', ready));
    const address = `http://127.0.0.1:${server.address().port}/`;
    const bundled = join(process.env.USERPROFILE, '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
    const { chromium } = require(process.env.OPEN_MAHJONG_PLAYWRIGHT || bundled);
    const executablePath = process.env.OPEN_MAHJONG_BROWSER || join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe');
    browser = await chromium.launchPersistentContext(join(temporary, 'chrome'), { executablePath, headless: false, viewport: null,
      args: [`--app=${address}`, '--window-position=100,80', '--window-size=1240,870', '--force-device-scale-factor=1'] });
    const tab = await untilReady(() => browser.pages().find(page => page.url() === address), 'Fixture Canvas did not open.');
    await tab.waitForFunction(() => Boolean(window.presentFrame));
    assert.equal(await tab.evaluate(() => devicePixelRatio), 1);
    const target = await untilReady(() => findChromeFixture(title), 'Owned Chrome fixture did not expose a handle.');
    await tab.bringToFront();
    const activationAccepted = activateChromeFixture(title, target);
    discovery = createWindowsWindowSource({ ...target, region: { x: 0, y: 0, width: 1190, height: 775 } });
    const visible = await untilReady(async () => {
      try {
        const frame = await discovery.capture();
        return frame.geometry.foreground ? frame : null;
      } catch (error) {
        if (error.message !== 'capture-region-occluded') throw error;
        return null;
      }
    }, 'Controlled Chrome is not in the foreground. Activation accepted: ' + activationAccepted);
    const crop = findCrop(visible);
    discovery.close();
    discovery = null;
    live = createWindowsPhaseTwoLive({ ...target, region: crop });
    const evidence = await verifyTurns({ tab, live, frames });
    live.close();
    live = createWindowsPhaseTwoLive({ ...target, region: crop });
    const strategyCarry = await verifyStrategyCarry({ tab, live, frames });
    return { passed: true, target: 'controlled loopback Chrome Canvas with retained frame transitions',
      sourceHashes: Object.fromEntries(Object.entries(media).map(([name, item]) => [name, item.sha256])),
      crop, frames: Object.fromEntries([...frames].map(([name, { bytes, ...origin }]) => [name, origin])), ...evidence, strategyCarry };
  } finally {
    discovery?.close();
    live?.close();
    try { await browser?.close(); }
    finally {
      if (server) {
        server.closeAllConnections();
        await new Promise(ready => server.close(ready));
      }
      if (dirname(temporary) === root && basename(temporary).startsWith(prefix)) {
        await rm(temporary, { recursive: true, force: true, maxRetries: 4 });
      }
    }
  }
}

try {
  const { values } = parseArgs({ options: { clip: { type: 'string' }, original: { type: 'string' }, help: { type: 'boolean' } } });
  if (values.help) console.log(usage);
  else {
    if (process.platform !== 'win32' || !values.clip || !values.original) throw new Error(usage);
    const report = await verify({ clip: resolve(values.clip), original: resolve(values.original) });
    console.log(JSON.stringify(report, null, 2));
  }
} catch (error) {
  console.error(error.stack || error.message);
  process.exitCode = 1;
}
