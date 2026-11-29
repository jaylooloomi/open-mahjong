import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createWindowsWindowSource } from '../src/phase2/windows-source.mjs';
import { createWindowsPhaseTwoOverlay } from '../src/phase2/windows-overlay.mjs';
import { recognizePhaseTwoFrame } from '../src/phase2/phase2-live-frame.mjs';
import { createPhaseTwoVision } from '../src/phase2/phase2-vision.mjs';
import { createStrategyRuntime } from '../src/phase2/phase2-strategy.mjs';

const [image, screenshot] = process.argv.slice(2);
if (process.platform !== 'win32' || !image || !screenshot) {
  throw new Error('On interactive Windows run: node scripts/verify-windows-overlay.mjs <known-opening-frame.png> <output-screenshot.png>');
}
const powershell = process.env.SystemRoot + '/System32/WindowsPowerShell/v1.0/powershell.exe';
const firstWitness = [11, 237, 173];
const secondWitness = [235, 17, 199];
const changedBoardPixel = [129, 41, 166];
const mutationPoint = [12, 12];

function fixture(file, args = []) {
  const script = fileURLToPath(new URL('../test/fixtures/' + file, import.meta.url));
  const processHandle = spawn(powershell, ['-NoProfile', '-NonInteractive', '-File', script, ...args], { windowsHide: true });
  const inbox = [];
  const lines = createInterface({ input: processHandle.stdout, crlfDelay: Infinity });
  lines.on('line', line => inbox.push(line));
  let stderr = '';
  processHandle.stderr.setEncoding('utf8').on('data', value => { stderr += value; });
  processHandle.stdin.on('error', error => { stderr += error.message; });
  return {
    pid: processHandle.pid,
    send(value) { processHandle.stdin.write(value + '\n'); },
    async get(prefix) {
      for (let count = 0; count < 150; count++) {
        const index = inbox.findIndex(line => line.startsWith(prefix));
        if (index >= 0) return inbox.splice(index, 1)[0];
        if (stderr || processHandle.exitCode !== null) break;
        await setTimeout(30);
      }
      throw new Error(`Fixture did not reply ${prefix}: ${stderr || inbox.join(', ')}`);
    },
    close() {
      lines.close();
      if (processHandle.exitCode === null) processHandle.kill();
    },
  };
}

const board = fixture('windows-capture-fixture.ps1', ['-ImagePath', resolve(image)]);
const probe = fixture('windows-overlay-screen.ps1');
const runId = 'overlay-fixture';
let source;
let overlay;

function state(frame) {
  const vision = createPhaseTwoVision({ runId, matchId: runId, mediaId: runId });
  const strategy = createStrategyRuntime();
  const observation = recognizePhaseTwoFrame(frame);
  const { version, width, height } = frame.geometry;
  const messages = vision.push({
    source: { timeMs: frame.frameIndex * 34, frameIndex: frame.frameIndex }, observedAtMs: frame.observedAtMs,
    availableAtMs: performance.now(), geometry: { version, width, height }, observation,
  });
  for (const message of messages) strategy.observe(message);
  const table = messages.at(-1);
  const decision = strategy.recommend(table, performance.now());
  return { frame, table, decision };
}

try {
  const [handle, width, height] = (await board.get('ready ')).slice(6).split(' ').map(Number);
  await probe.get('ready');
  source = createWindowsWindowSource({ handle, processId: board.pid, region: { x: 0, y: 0, width, height } });
  overlay = createWindowsPhaseTwoOverlay(source);
  assert.deepEqual(await overlay.prepare(), { ready: true });
  const original = await source.capture();
  const current = await source.capture();
  assert.deepEqual(original.data, current.data, 'Known physical board is static before adding the overlay.');
  const advice = state(current);
  assert.equal(advice.decision?.candidates.length, 17);
  const recommended = advice.table.turn.candidateSlots.find(slot => slot.id === advice.decision.recommendedSlotId);
  assert.equal(recommended.tile, '6m');
  const [x, y, w, h] = recommended.bounds;
  const result = await overlay.update(advice);
  assert.equal(result.visible, true, result.reason);
  assert.equal(result.markers, 17);

  function screenShot(path, [sampleX, sampleY] = [x + 3, y + 3]) {
    const { left, top, width, height } = current.geometry;
    const sample = path
      ? { left, top, width, height, x: sampleX, y: sampleY, path }
      : { left: left + sampleX, top: top + sampleY, width: 2, height: 1, x: 0, y: 0 };
    probe.send(JSON.stringify(sample));
    return probe.get('{').then(JSON.parse);
  }
  function paintExistingMarker(frame) {
    return source.showOverlay(frame, [{ x, y, width: w, height: h, label: 'Fixture', recommended: true }],
      frame.observedAtMs + 850);
  }
  async function mutateBoard() {
    board.send('mutate-board');
    await board.get('done mutate-board');
    for (let attempt = 0; attempt < 6; attempt++) {
      const sample = await screenShot(undefined, mutationPoint);
      assert.equal(sample.foreground, handle, 'Fixture mutation should keep the target in the foreground.');
      if (sample.first.every((value, index) => value === changedBoardPixel[index])) return;
      await setTimeout(16);
    }
    throw new Error('The changed board pixel was not presented on the desktop.');
  }
  async function restoreBoard() {
    board.send('restore-board');
    await board.get('done restore-board');
    for (let attempt = 0; attempt < 6; attempt++) {
      const restored = await source.capture();
      if (Buffer.from(restored.data).equals(Buffer.from(original.data))) return restored;
      await setTimeout(16);
    }
    throw new Error('The original board pixels were not restored.');
  }
  await setTimeout(35);
  const raw = await screenShot(resolve(screenshot));
  assert.deepEqual(raw.first, firstWitness);
  assert.deepEqual(raw.second, secondWitness);
  assert.equal(raw.foreground, handle, 'Overlay must not take focus.');
  assert.equal(raw.hit, handle, 'A visible opaque marker pixel must pass pointer hit testing through to the target.');
  const immediate = await source.capture();
  const renewed = state(immediate);
  assert.equal((await overlay.update(renewed)).visible, true);
  const unchanged = await source.capture();
  assert.deepEqual(unchanged.data, original.data, 'Every RGB byte must match with an overlay mounted.');
  await setTimeout(28);
  const check = await screenShot();
  assert.deepEqual(check.first, firstWitness, 'Overlay must automatically resume after a guarded capture.');

  source.setAutoEnabled(true);
  const request = {
    runId, matchId: runId, roundId: advice.table.roundId, turnId: advice.table.turnId,
    bounds: recommended.bounds, tile: recommended.tile, deadlineAtMs: renewed.table.turn.deadlineAtMs,
  };
  let action;
  let clickAttempts = 0;
  // A late frame is refused before input. Retry only with fresh proof of the same static board.
  do {
    const actionFrame = await source.capture();
    assert.deepEqual(actionFrame.data, original.data);
    clickAttempts++;
    action = await source.click(actionFrame, request);
  } while (action.reason === 'click-deadline-passed' && clickAttempts < 3 && performance.now() < request.deadlineAtMs);
  assert.equal(action.performed, true, action.reason);
  assert.equal(await board.get('clicked '), `clicked ${x + Math.floor(w / 2)} ${y + Math.floor(h / 2)}`);
  const clear = await screenShot();
  assert.notDeepEqual(clear.first, firstWitness, 'Acted-on recommendation should clear.');

  const normal = await source.capture();
  assert.deepEqual(normal.data, original.data);
  assert.equal((await paintExistingMarker(normal)).visible, true);
  await setTimeout(35);
  const beforeMutationWitness = await screenShot();
  assert.deepEqual(beforeMutationWitness.first, firstWitness,
    `The guard fixture marker must be physically presented before mutation (${Math.round(performance.now() - normal.observedAtMs)} ms).`);
  await mutateBoard();
  const stillPainted = await screenShot();
  assert.deepEqual(stillPainted.first, firstWitness,
    `Old markers must be visible before capture-triggered clearing (${Math.round(performance.now() - normal.observedAtMs)} ms).`);
  assert.deepEqual(stillPainted.second, secondWitness);
  const changed = await source.capture();
  const changedPixelOffset = (mutationPoint[1] * width + mutationPoint[0]) * 3;
  assert.equal(changed.geometry.version, normal.geometry.version);
  assert.deepEqual([...changed.data.slice(changedPixelOffset, changedPixelOffset + 3)], changedBoardPixel);
  const afterChangedCapture = await screenShot();
  assert.notDeepEqual(afterChangedCapture.first, firstWitness, 'A capture with changed RGB bytes must clear stale marks.');
  assert.notDeepEqual(afterChangedCapture.second, secondWitness);

  const oldPaintEvidence = await restoreBoard();
  await mutateBoard();
  const refusedPaint = await paintExistingMarker(oldPaintEvidence);
  assert.equal(refusedPaint.visible, false);
  assert.equal(refusedPaint.reason, 'overlay-frame-pixels-changed', 'Painting with outdated RGB proof must be refused.');
  assert.notDeepEqual((await screenShot()).first, firstWitness);
  const restored = await restoreBoard();
  assert.equal((await paintExistingMarker(restored)).visible, true, 'New capture evidence restores the overlay.');

  board.send('cover');
  await board.get('done cover');
  await assert.rejects(source.capture(), /capture-region-occluded/u);
  const occluded = await screenShot();
  assert.notDeepEqual(occluded.first, firstWitness);
  board.send('uncover');
  await board.get('done uncover');
  assert.deepEqual((await source.capture()).data, original.data);

  console.log(JSON.stringify({ passed: true, target: 'physical controlled WinForms showing original board',
    markerCount: result.markers, recommended: recommended.tile, candidateRect: recommended.bounds,
    screenshot: resolve(screenshot), foregroundAndPointerHitStayedOnTarget: true,
    rgbBytesCompared: unchanged.data.length, unchangedFrameSha256: createHash('sha256').update(unchanged.data).digest('hex'),
    nativeAction: action, clickAttempts, foreignOcclusionDenied: true, changedPixelsClearedMarkers: true,
    outdatedPaintRefused: refusedPaint.reason, freshPaintRecovered: true }, null, 2));
} finally {
  await overlay?.dispose();
  source?.close();
  board.close();
  probe.close();
}
