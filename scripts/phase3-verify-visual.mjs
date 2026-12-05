import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { parseArgs, isDeepStrictEqual } from 'node:util';
import { createPracticeObservationReader } from '../src/phase3/practice-observation.mjs';
import { readPracticeMelds } from '../src/phase3/practice-melds.mjs';
import { createPhaseTwoVision } from '../src/phase2/phase2-vision.mjs';

const require = createRequire(import.meta.url);
const bundledPng = join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/pngjs');
const { PNG } = require(process.env.OPEN_MAHJONG_PNGJS ?? (existsSync(bundledPng) ? bundledPng : 'pngjs'));
const faces = [...'smp'].flatMap(suit => Array.from({ length: 9 }, (_, rank) => `${rank + 1}${suit}`))
  .concat([...'ESWNFCP'], Array.from({ length: 8 }, (_, index) => `flower-${index + 1}`));
const seats = ['bottom', 'right', 'top', 'left'];
const relevantButton = /^(?:我要打麻將！|開始|吃|碰|槓|補槓|胡|自摸|胡了！|我胡了|過|聽牌|取消聽牌|返回|取消|打下一局|對子|不，我還能更大\.\.\.|\d{3}[萬條筒])$/u;
const canonicalLabel = label => label?.replace(/[「」\s]/gu, '')
  .replace(/^([1-9])([萬條筒])([1-9])\2([1-9])\2$/u, '$1$3$4$2');

function inside(point, bounds, frame) {
  if (!point) return false;
  const [x, y, width, height] = bounds;
  const localX = point.x / frame.dpr + frame.clip.x;
  const localY = point.y / frame.dpr + frame.clip.y;
  return localX >= x && localY >= y && localX < x + width && localY < y + height;
}

function containedPath(directory, path) {
  const absolute = resolve(directory, path);
  const local = relative(directory, absolute);
  assert.ok(local && !isAbsolute(local) && !/^\.\.(?:$|[/\\])/u.test(local), 'Evidence must live under its manifest directory.');
  return absolute;
}

function compareDiscardTimeline(expected, actual) {
  const costs = Array.from({ length: expected.length + 1 }, () => new Uint16Array(actual.length + 1));
  const same = (left, right) => left[0] === right[0] && left[1] === right[1];
  for (let i = expected.length; i >= 0; i--) {
    for (let j = actual.length; j >= 0; j--) {
      costs[i][j] = i === expected.length ? actual.length - j : j === actual.length ? expected.length - i :
        same(expected[i], actual[j]) ? costs[i + 1][j + 1] :
          1 + Math.min(costs[i + 1][j], costs[i][j + 1], costs[i + 1][j + 1]);
    }
  }
  const differences = [];
  let i = 0;
  let j = 0;
  let matched = 0;
  while (i < expected.length || j < actual.length) {
    const wanted = expected[i];
    const seen = actual[j];
    if (wanted && seen && same(wanted, seen)) { matched++; i++; j++; continue; }
    if (wanted && seen && costs[i][j] === costs[i + 1][j + 1] + 1) {
      differences.push({ kind: wanted[0] === seen[0] ? 'wrong-tile' : wanted[1] === seen[1] ? 'wrong-seat' : 'wrong-seat-and-tile',
        expectedIndex: ++i, actualIndex: ++j, expected: wanted, actual: seen });
    } else if (wanted && costs[i][j] === costs[i + 1][j] + 1) {
      differences.push({ kind: 'missing', expectedIndex: ++i, expected: wanted });
    } else {
      differences.push({ kind: 'extra', actualIndex: ++j, actual: seen });
    }
  }
  return { matched, differences };
}

function checkFrame(expected, frame, readout, verify) {
  const { view, observation, river } = readout;
  const own = observation.state.seats[0];
  const coversBoard = new Set(['我要打麻將！', '開始', '打下一局']);
  const cover = expected.covered === true || expected.buttons.some(button => coversBoard.has(canonicalLabel(button.label)));
  verify('board', true, view.board !== null);

  for (const button of expected.buttons.filter(button => relevantButton.test(canonicalLabel(button.label) ?? ''))) {
    const relevant = view.controls.filter(control => canonicalLabel(control.label) === canonicalLabel(button.label));
    verify(`button:${canonicalLabel(button.label)}`, button.enabled, relevant.some(control => control.state === 'enabled' &&
      inside(control.clickPoint, button.rect, frame)));
  }
  for (const control of view.controls.filter(control => control.state === 'enabled' && relevantButton.test(canonicalLabel(control.label) ?? ''))) {
    if (!expected.buttons.some(button => button.enabled && canonicalLabel(button.label) === canonicalLabel(control.label) &&
        inside(control.clickPoint, button.rect, frame))) verify('unexpectedButton', false, canonicalLabel(control.label));
  }
  if (!cover && expected.activeSeat !== null) verify('activeSeat', seats[expected.activeSeat], observation.state.activeSeat);
  const visibleWall = /^剩餘\s*(\d+)\s*張$/u.exec(expected.remaining);
  if (!cover && visibleWall) verify('visibleWall', Number(visibleWall[1]), observation.state.remainingTiles);
  const rack = expected.rack.filter(tile => tile.exposed);
  if (!cover && rack.length) {
    verify('ownHand', rack.map(tile => faces[tile.face]), own.hand);
    const actual = observation.handSlots ?? [];
    const selectable = rack.filter(tile => tile.selectable);
    verify('discardWindow', selectable.length > 0, observation.signals.observedLocalDiscardWindow);
    for (const tile of selectable) {
      const slot = actual[tile.slot];
      const point = slot ? { x: slot.bounds[0] + Math.floor(slot.bounds[2] / 2), y: slot.bounds[1] + Math.floor(slot.bounds[3] / 2) } : null;
      verify('slot', [faces[tile.face], true], [slot?.tile ?? null, inside(point, tile.rect, frame)]);
    }
  }
  if (!cover && expected.riverAnimating === false) {
    const visibleRiver = expected.river.filter(tile => tile.exposed !== false);
    verify('riverFaces', visibleRiver.map(tile => faces[tile.face]), river);
    verify('riverSeats', visibleRiver.map(tile => seats[tile.seat]), observation.signals.orderedVisibleDiscards?.map(tile => tile.position) ?? null);
  }
  if (!cover && expected.melds.every(pile => pile.every(tile => Object.hasOwn(tile, 'bonus')))) {
    for (const [index, expectedPile] of expected.melds.entries()) {
      const seen = observation.state.seats.find(seat => seat.position === seats[index]);
      const exposed = expectedPile.filter(tile => tile.exposed !== false);
      const exposedFlowers = exposed.filter(tile => tile.bonus).map(tile => faces[tile.face]);
      const exposedMelds = exposed.filter(tile => !tile.bonus).map(tile => faces[tile.face]);
      if (exposedFlowers.length) verify('exposedFlowers', exposedFlowers.sort(), seen.flowers?.slice().sort() ?? null);
      if (exposedMelds.length) verify('exposedMelds', exposedMelds.sort(), seen.melds?.flat().sort() ?? null);
    }
  }
  if (frame.stepId === 'settlement') verify('settlement', expected.outcome, observation.state.settlement?.outcome ?? null);
}

const { values } = parseArgs({ options: { manifest: { type: 'string' }, output: { type: 'string' },
  'confirmation-frames': { type: 'string', default: '3' } } });
const discardConfirmationFrames = Number(values['confirmation-frames']);
assert.ok(Number.isInteger(discardConfirmationFrames) && discardConfirmationFrames >= 1 && discardConfirmationFrames <= 3);
assert.ok(values.manifest, 'Usage: node scripts/phase3-verify-visual.mjs --manifest <capture manifest> [--output <report.json>]');
const manifestPath = resolve(values.manifest);
const directory = dirname(manifestPath);
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
assert.ok(manifest.version === 1 && manifest.source === 'headless-practice-screenshots' && manifest.cases?.length,
  'Expected Phase Three practice capture evidence.');
const cases = [];
for (const entry of manifest.cases) {
  const witness = JSON.parse(await readFile(containedPath(directory, entry.witness), 'utf8'));
  assert.equal(entry.seed, witness.seed);
  const expected = new Map(witness.evidence.map(row => [row.frameId, row]));
  assert.equal(expected.size, entry.frames.length);
  const read = createPracticeObservationReader({ readMelds: readPracticeMelds, discardConfirmationFrames });
  const vision = createPhaseTwoVision({ runId: `audit-${entry.seed}`, matchId: `practice-${entry.seed}`,
    mediaId: `practice-${entry.seed}` });
  const emittedDiscards = new Map();
  const counts = {};
  const failures = [];
  let lastTime = -1;
  let lastSourceTime = -1;
  for (const [frameIndex, frame] of entry.frames.entries()) {
    assert.ok(frame.atMs >= lastTime, 'Screenshot times must be ordered.');
    lastTime = frame.atMs;
    const witnessFrame = expected.get(frame.id);
    assert.ok(witnessFrame && witnessFrame.markerCount === 0, 'An independent unmarked-table witness is required.');
    const bytes = await readFile(containedPath(directory, frame.path));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), frame.sha256);
    const { width, height, data } = PNG.sync.read(bytes);
    assert.deepEqual([width, height], [frame.width, frame.height]);
    const rgb = Buffer.allocUnsafe(width * height * 3);
    for (let input = 0, output = 0; input < data.length; input += 4, output += 3) {
      rgb[output] = data[input];
      rgb[output + 1] = data[input + 1];
      rgb[output + 2] = data[input + 2];
    }
    const readout = read({ width, height, rgb, observedAtMs: frame.atMs });
    lastSourceTime = Math.max(lastSourceTime + 0.001, frame.atMs);
    const messages = vision.push({ source: { timeMs: lastSourceTime, frameIndex },
      observedAtMs: frame.atMs, availableAtMs: frame.atMs, geometry: { version: `${width}x${height}`, width, height },
      observation: readout.observation });
    for (const message of messages) {
      if (message.type === 'discard') emittedDiscards.set(message.discard.id,
        [message.discard.position, message.discard.tile]);
    }
    checkFrame({ ...witnessFrame, outcome: witness.result }, frame, readout, (field, wanted, actual) => {
      const count = counts[field] ??= { checked: 0, missed: 0, mismatched: 0 };
      count.checked++;
      if (isDeepStrictEqual(wanted, actual)) return;
      if (actual === null) count.missed++;
      else count.mismatched++;
      failures.push({ frame: frame.id, screenshot: frame.path, step: frame.stepId, field, expected: wanted, actual });
    });
  }
  const expectedDiscards = witness.engine.filter(event => event.type === 'discard')
    .map(event => [seats[event.details.seat], faces[event.details.face]]);
  const actualDiscards = [...emittedDiscards.values()];
  const timeline = { expected: expectedDiscards, actual: actualDiscards,
    passed: isDeepStrictEqual(expectedDiscards, actualDiscards), ...compareDiscardTimeline(expectedDiscards, actualDiscards) };
  cases.push({ seed: entry.seed, purpose: entry.purpose, frames: entry.frames.length, counts, failures, timeline });
  console.log(`Seed ${entry.seed}: ${entry.frames.length} frames, ${failures.length} visual discrepancies.`);
}
const coverage = cases.length >= 3 && cases.some(entry => entry.purpose === 'holdout') &&
  cases.every(entry => entry.counts.ownHand && entry.counts.riverFaces && entry.counts.settlement);
const report = { version: 1, source: manifestPath, coverage, discardConfirmationFrames,
  passed: coverage && cases.every(entry => !entry.failures.length && entry.timeline.passed), cases };
const output = resolve(values.output ?? join(directory, 'visual-report.json'));
await writeFile(output, JSON.stringify(report, null, 2) + '\n');
console.log(output);
if (!report.passed) process.exitCode = 1;
