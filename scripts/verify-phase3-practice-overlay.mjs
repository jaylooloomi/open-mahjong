import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createMajiangTaiwanTileMatcher, majiangTaiwanAtlasPath } from '../src/phase1/majiang-taiwan-tiles.mjs';
import { createWindowsWindowSource, windowsRegionReselectionRequired } from '../src/phase2/windows-source.mjs';
import { resolveWindowsTarget } from '../src/phase2/windows-target-selection.mjs';
import { readPracticeRack } from '../src/phase3/practice-board.mjs';
import { practiceDiscardGuardRegions } from '../src/phase3/practice-pixel-guard.mjs';
import { locateSimulatorBoard } from '../src/phase3/simulator-controls.mjs';

const { values } = parseArgs({ options: { frame: { type: 'string' }, table: { type: 'string' },
  'table-seq': { type: 'string' }, atlas: { type: 'string' }, output: { type: 'string' },
  'check-input': { type: 'boolean' }, help: { type: 'boolean' } } });
const usage = 'Usage: node scripts/verify-phase3-practice-overlay.mjs --frame <784×784 PPM> --table <independent NDJSON> --table-seq <ui.state seq> [--atlas <JSON>] [--check-input | --output <new directory>]';
if (values.help) { console.log(usage); process.exit(0); }
assert.ok(values.frame && values.table && /^[1-9]\d*$/u.test(values['table-seq'] ?? '') &&
  (values['check-input'] || process.platform === 'win32' && values.output), usage);

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const bytes = value => Buffer.from(value.buffer, value.byteOffset, value.byteLength);
const tileFaces = [...'smp'].flatMap(suit => Array.from({ length: 9 }, (_, index) => `${index + 1}${suit}`)).concat([...'ESWNFCP']);
const referenceSize = 784;
const referencePPM = Buffer.from(`P6\n${referenceSize} ${referenceSize}\n255\n`);
const positions = [
  { anchor: 'left', label: '左家　未知', bounds: [77, 329, 125, 20] },
  { anchor: 'top', label: '對家　未知', bounds: [332, 87, 125, 20] },
  { anchor: 'right', label: '右家　未知', bounds: [580, 329, 125, 20] },
];
const inputFrame = await readFile(resolve(values.frame));
assert.ok(inputFrame.subarray(0, referencePPM.length).equals(referencePPM) &&
  inputFrame.length - referencePPM.length === referenceSize * referenceSize * 3, 'Use a board-only Windows practice PPM.');
const inputTable = await readFile(resolve(values.table));
const sequences = inputTable.toString('utf8').split(/\r?\n/u).filter(line => line.trim()).map(line => JSON.parse(line));
const state = sequences.find(row => row.seq === Number(values['table-seq']));
const expectedHand = state?.details?.discardSlots?.map(({ face, slot }, index) => slot === index ? tileFaces[face] : null);
assert.ok(state?.type === 'ui.state' && state.details.wait === 'your-discard' && String(state.details.activeSeat) === '0' &&
  state.details.discardable === 17 && expectedHand?.length === 17 && expectedHand.every(Boolean),
  'Use an independent ui.state for a full 17-tile legal rack.');
const raw = inputFrame.subarray(referencePPM.length);
const matchTile = createMajiangTaiwanTileMatcher(JSON.parse(await readFile(resolve(values.atlas ?? majiangTaiwanAtlasPath), 'utf8')));

function readRack(frame) {
  const board = locateSimulatorBoard(frame);
  assert.ok(board, 'The physical practice table was not found.');
  const rack = readPracticeRack({ ...frame, rgb: frame.data }, board, { matchTile });
  assert.equal(rack.ready, true, `The detected rack must be ready. Observed ${rack.slots.map(slot => slot.tile).join(' ')}`);
  assert.deepEqual(rack.slots.map(slot => slot.tile), expectedHand, 'Image recognition must match the independent engine witness.');
  return { board, rack: rack.slots, slot: rack.slots[7] };
}

const inputRack = readRack({ width: referenceSize, height: referenceSize, data: raw });
if (values['check-input']) {
  console.log(JSON.stringify({ passed: true, board: inputRack.board, hand: expectedHand, target: inputRack.slot }));
  process.exit(0);
}

function bmp(rgb, width, height) {
  const stride = Math.ceil(width * 3 / 4) * 4;
  const image = Buffer.alloc(54 + stride * height);
  image.write('BM'); image.writeUInt32LE(image.length, 2); image.writeUInt32LE(54, 10);
  image.writeUInt32LE(40, 14); image.writeInt32LE(width, 18); image.writeInt32LE(-height, 22);
  image.writeUInt16LE(1, 26); image.writeUInt16LE(24, 28); image.writeUInt32LE(stride * height, 34);
  for (let row = 0; row < height; row++) for (let column = 0; column < width; column++) {
    const src = (row * width + column) * 3;
    const dest = 54 + row * stride + column * 3;
    image[dest] = rgb[src + 2]; image[dest + 1] = rgb[src + 1]; image[dest + 2] = rgb[src];
  }
  return image;
}

function startFixture(script, args = []) {
  const powershell = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const file = fileURLToPath(new URL(`../test/fixtures/${script}`, import.meta.url));
  const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-File', file, ...args], { windowsHide: true });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const inbox = [];
  let error = '';
  lines.on('line', line => inbox.push(line));
  child.on('error', reason => { error += reason.message; });
  child.stderr.setEncoding('utf8').on('data', text => { error += text; });
  child.stdin.on('error', reason => { error += reason.message; });
  return { pid: child.pid, send(value) { child.stdin.write(`${value}\n`); },
    async receive(prefix) {
      for (let attempt = 0; attempt < 240; attempt++) {
        const at = inbox.findIndex(line => line.startsWith(prefix));
        if (at !== -1) return inbox.splice(at, 1)[0];
        if (child.exitCode !== null || error) break;
        await setTimeout(20);
      }
      throw new Error(`Fixture did not return ${prefix}: ${error || inbox.join(', ')}`);
    },
    close() { lines.close(); if (child.exitCode === null) child.kill(); },
  };
}

const output = resolve(values.output);
await mkdir(dirname(output), { recursive: true });
await mkdir(output);
const fixtureImage = join(output, 'source.bmp');
await writeFile(fixtureImage, bmp(raw, referenceSize, referenceSize), { flag: 'wx' });
const report = { version: 1, source: 'windows-native-practice-overlay-fixture', passed: false,
  sourceFrame: { path: resolve(values.frame), sha256: sha(inputFrame) },
  engine: { path: resolve(values.table), sha256: sha(inputTable), seq: state.seq, round: state.round, turn: state.turn }, checks: {} };
const fixture = startFixture('windows-capture-fixture.ps1', ['-ImagePath', fixtureImage, '-PracticeOverlay']);
const independent = startFixture('windows-overlay-screen.ps1');
const witnessColors = [[11, 237, 173], [235, 17, 199]];
const hasInk = sample => [sample.first, sample.second].every((value, i) => value?.every((channel, j) => channel === witnessColors[i][j]));
let source;
let handle;

async function command(name) {
  fixture.send(name);
  await fixture.receive(`done ${name}`);
}

async function probe(geometry, [x, y], path = null, points = []) {
  const { left, top, width, height } = geometry;
  independent.send(JSON.stringify(path ? { left, top, width, height, x, y, path, points: points.flat() }
    : { left: left + x, top: top + y, width: 2, height: 1, x: 0, y: 0 }));
  const reply = JSON.parse(await independent.receive('{'));
  assert.equal(reply.error, undefined, reply.error);
  return reply;
}

async function openSource() {
  const target = await resolveWindowsTarget({ handle, processId: fixture.pid, wholeClient: true });
  assert.equal(target.title, 'Open Mahjong practice overlay fixture');
  source = createWindowsWindowSource({ handle, processId: fixture.pid, region: target.region, layout: target, practiceControls: true });
  assert.equal((await source.prepareOverlay()).ready, true);
  // The first physical read initializes the capture path. Measure fresh evidence from the next frame.
  await source.capture();
}

function markSeats(board) {
  return positions.map(({ anchor, label, bounds }) => {
    const [x, y, width, height] = bounds.map(value => Math.round(value * board.width / referenceSize));
    return { x: board.x + x, y: board.y + y, width, height, label, role: 'seat', anchor };
  });
}

async function show(frame, evidence) {
  const { board, slot } = evidence;
  const [x, y, width, height] = slot.bounds;
  const guardRegions = practiceDiscardGuardRegions(board, slot.bounds);
  assert.ok(guardRegions, 'The recognized practice tile must support a canonical guard.');
  const marks = [{ x, y, width, height, label: '未知', recommended: true }, ...markSeats(board)];
  const retryable = ['overlay-expired', 'overlay-expired-before-paint', 'overlay-presentation-unconfirmed'];
  let result;
  let started;
  for (let attempt = 0; attempt < 3; attempt++) {
    started = performance.now();
    result = await source.showOverlay(frame, marks, { deadlineAtMs: performance.now() + 3000, guardRegions });
    if (result.visible || !retryable.includes(result.reason) || attempt === 2) break;
    const fresh = await source.capture();
    assert.equal(fresh.geometry.version, frame.geometry.version);
    assert.deepEqual(readRack(fresh), evidence);
    frame = fresh;
  }
  assert.equal(result.visible, true, `${result.reason} (${Math.round(started - frame.observedAtMs)}ms before send, ` +
    `${Math.round(performance.now() - started)}ms submission)`);
  assert.equal(result.markers, marks.length);
  assert.ok(result.confirmedAtMs - frame.observedAtMs < 850);
  return { ...result, frame };
}

async function recordPaint(name, frame, evidence, result) {
  const screen = join(output, `${name}.png`);
  const points = result.presentation.map(ink => [ink.x, ink.y]);
  const snapshot = await probe(frame.geometry, points[0], screen, points);
  assert.equal(snapshot.foreground, handle, 'The overlay changed foreground focus.');
  for (const ink of result.presentation) {
    const sample = snapshot.samples[ink.index];
    assert.equal(sample.hit, handle, `A visible ${ink.role} ink pixel did not pass pointer hit testing.`);
    assert.deepEqual([sample.first, sample.second], witnessColors, `The desktop did not display ${ink.role} ${ink.anchor ?? ''}.`);
  }
  report.checks[name] = { passed: true, screen: { path: screen, sha256: sha(await readFile(screen)) }, geometry: frame.geometry,
    board: evidence.board, scale: evidence.board.width / referenceSize, frameSha256: sha(bytes(frame.data)),
    presentation: result.presentation, rack: evidence.rack };
}

function patch(frame, x, y) {
  return [...frame.data.subarray((y * frame.width + x) * 3, (y * frame.width + x) * 3 + 3)];
}

try {
  [handle] = (await fixture.receive('ready ')).slice(6).split(' ').map(Number);
  await independent.receive('ready');
  await openSource();
  const base = await source.capture();
  const initial = readRack(base);
  assert.equal(Buffer.compare(bytes(base.data), raw), 0, 'The fixture must display the exact reference raster.');
  const painted = await show(base, initial);
  await recordPaint('base', base, initial, painted);
  const marker = painted.presentation[0];
  const point = [marker.x, marker.y];
  await show(await source.capture(), initial);
  const clean = await source.capture();
  const cleanRack = readRack(clean);
  assert.equal(Buffer.compare(bytes(clean.data), raw), 0, 'The layer must not appear in recognition pixels.');
  assert.deepEqual(cleanRack.rack, initial.rack);
  assert.equal(clean.overlayVisible, true);
  assert.ok(hasInk(await probe(clean.geometry, point)));
  report.checks.cleanRecognition = { passed: true, rgbBytes: raw.length, restoredAfterRead: true, sha256: sha(bytes(clean.data)) };

  await show(await source.capture(), initial);
  await command('practice-pulse-on');
  const pulse = await source.capture();
  assert.deepEqual(patch(pulse, 28, 686), [211, 59, 130]);
  assert.notEqual(sha(bytes(pulse.data)), sha(bytes(clean.data)), 'The unguarded pulse must really change the source pixels.');
  assert.deepEqual(readRack(pulse).rack, initial.rack);
  assert.equal(pulse.overlayVisible, true, 'A confirmed unrelated pulse must not invalidate the overlay.');
  assert.ok(hasInk(await probe(pulse.geometry, point)));
  report.checks.pulse = { passed: true, preservedOverlay: true, changedPixel: [28, 686], sha256: sha(bytes(pulse.data)) };
  await command('practice-pulse-off');

  const { frame: clickFrame } = await show(await source.capture(), initial);
  const beforeClick = await probe(clickFrame.geometry, point);
  source.setAutoEnabled(true);
  const clickRequest = { runId: 'practice-overlay-fixture', matchId: 'practice-overlay-fixture',
    roundId: 'round-1', turnId: 'turn-1', stepId: 'step-1', tile: initial.slot.tile, bounds: initial.slot.bounds,
    guardRegions: practiceDiscardGuardRegions(initial.board, initial.slot.bounds), deadlineAtMs: performance.now() + 1500 };
  let clicked = await source.click(clickFrame, clickRequest);
  // A known expiry can recur under Windows scheduling. Dispatch only with refreshed source pixels.
  if (clicked.reason === 'click-deadline-passed') {
    clicked = await source.click(await source.capture(), clickRequest);
  }
  assert.equal(clicked.performed, true, clicked.reason);
  const [x, y, w, h] = initial.slot.bounds;
  const target = [x + Math.floor(w / 2), y + Math.floor(h / 2)];
  assert.equal(await fixture.receive('clicked '), 'clicked ' + target.join(' '));
  const afterClick = await probe(clickFrame.geometry, point);
  assert.equal(beforeClick.hit, handle);
  assert.deepEqual(afterClick.cursor, beforeClick.cursor, 'The native window click shifted the physical pointer.');
  assert.equal(hasInk(afterClick), false, 'A native practice click must clear its marker.');
  source.setAutoEnabled(false);
  report.checks.clickThrough = { passed: true, hitHandle: beforeClick.hit, stationaryCursor: true, action: clicked, target };

  const beforeMutation = await source.capture();
  await show(beforeMutation, initial);
  await command('mutate-board');
  const mutation = await source.capture();
  assert.deepEqual(patch(mutation, 12, 12), [129, 41, 166]);
  assert.equal(mutation.overlayVisible, false, 'Protected board changes must clear stale markers.');
  assert.equal(hasInk(await probe(mutation.geometry, point)), false);
  await command('restore-board');
  const restored = await source.capture();
  assert.equal(Buffer.compare(bytes(restored.data), raw), 0);
  await command('mutate-board');
  const refusal = await source.showOverlay(restored, [{ x, y, width: w, height: h, label: '未知', recommended: true }],
    { deadlineAtMs: performance.now() + 3000, guardRegions: practiceDiscardGuardRegions(initial.board, initial.slot.bounds) });
  assert.equal(refusal.reason, 'overlay-frame-pixels-changed');
  await command('restore-board');
  report.checks.protectedChange = { passed: true, refused: refusal.reason, oldLayerCleared: true };

  await show(await source.capture(), initial);
  await command('move');
  const moved = await source.capture();
  assert.notEqual(moved.geometry.version, base.geometry.version);
  assert.notDeepEqual([moved.geometry.left, moved.geometry.top], [base.geometry.left, base.geometry.top]);
  assert.ok(!moved.overlayVisible && !hasInk(await probe(base.geometry, point)), 'Old screen position retained stale ink.');
  const movedRack = readRack(moved);
  assert.deepEqual(movedRack.rack, initial.rack);
  await recordPaint('moved', moved, movedRack, await show(moved, movedRack));

  await command('defocus');
  const background = await source.capture();
  assert.equal(background.geometry.foreground, false);
  assert.equal(hasInk(await probe(background.geometry, point)), false);
  report.checks.background = { passed: true, oldLayerCleared: true };
  await command('uncover');
  await show(await source.capture(), initial);
  await command('cover');
  await assert.rejects(source.capture(), /capture-region-occluded/u);
  assert.equal(hasInk(await probe(moved.geometry, point)), false);
  report.checks.occlusion = { passed: true, refusal: 'capture-region-occluded', oldLayerCleared: true };
  await command('uncover');

  const beforeResize = await source.capture();
  await show(beforeResize, initial);
  await command('practice-scale-125');
  await assert.rejects(source.capture(), new RegExp(windowsRegionReselectionRequired, 'u'));
  assert.equal((await source.showOverlay(beforeResize, [], { deadlineAtMs: performance.now() + 1000, guardRegions: [] })).reason,
    windowsRegionReselectionRequired);
  assert.equal(hasInk(await probe(beforeResize.geometry, point)), false);
  report.checks.resizeReselect = { passed: true, rejectedOldGeometry: windowsRegionReselectionRequired };
  source.close();
  await openSource();
  const scaled = await source.capture();
  const enlargedRack = readRack(scaled);
  assert.equal(enlargedRack.board.width, 980);
  assert.equal(enlargedRack.board.height, 980);
  const projected = initial.slot.bounds.map(value => value * 1.25);
  projected[0] += enlargedRack.board.x;
  projected[1] += enlargedRack.board.y;
  assert.ok(enlargedRack.slot.bounds.every((coordinate, index) => Math.abs(coordinate - projected[index]) <= 5));
  const enlarged = await show(scaled, enlargedRack);
  await recordPaint('scaled125', scaled, enlargedRack, enlarged);
  const [scaledMarker] = enlarged.presentation;
  await source.hideOverlay();
  assert.equal(hasInk(await probe(scaled.geometry, [scaledMarker.x, scaledMarker.y])), false);
  report.checks.clear = { passed: true, explicitHideClearedLayer: true };
  report.passed = true;
} catch (error) {
  report.error = error.message;
  process.exitCode = 1;
} finally {
  source?.close();
  fixture.close();
  independent.close();
  const json = `${JSON.stringify(report, null, 2)}\n`;
  await writeFile(join(output, 'report.json'), json, { flag: 'wx' });
  console.log(JSON.stringify({ passed: report.passed, checks: Object.keys(report.checks), error: report.error ?? null, output }));
}
