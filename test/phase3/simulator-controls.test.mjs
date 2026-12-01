import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { createPracticeObservationReader } from '../../src/phase3/practice-observation.mjs';
import { locateSimulatorBoard, locateSimulatorControls } from '../../src/phase3/simulator-controls.mjs';

const evidence = JSON.parse(readFileSync(new URL('../../fixtures/phase3/simulator-control-crops.json', import.meta.url)));
const selfDraw = JSON.parse(readFileSync(new URL('../../fixtures/phase3/simulator-control-selfdraw.json', import.meta.url)));
const windowsClaim = JSON.parse(readFileSync(new URL('../../fixtures/phase3/simulator-control-windows-claim.json', import.meta.url)));
const windowsVariants = JSON.parse(readFileSync(new URL('../../fixtures/phase3/simulator-control-windows-variants.json', import.meta.url)));
const cases = new Map([...evidence.cases, ...selfDraw.cases, windowsClaim, windowsVariants].map(row => [row.name, row]));

function recoverFrame({ width, height, regions }) {
  const rgb = Buffer.alloc(width * height * 3, 0xaa);
  for (const [x, y, w, h, encoded] of regions) {
    const source = gunzipSync(Buffer.from(encoded, 'base64'));
    for (let row = 0; row < h; row++) {
      source.copy(rgb, 3 * ((y + row) * width + x), 3 * w * row, 3 * w * (row + 1));
    }
  }
  return { width, height, rgb };
}

function inside(point, bounds) {
  return point.x >= bounds.x && point.x < bounds.x + bounds.width &&
    point.y >= bounds.y && point.y < bounds.y + bounds.height;
}

function verify(actual, expected, transform = value => value) {
  assert.equal(actual.controls.length, expected.length);
  for (const [index, control] of actual.controls.entries()) {
    const goal = expected[index];
    assert.deepEqual([control.action, control.label, control.state], [goal.action, goal.label, goal.state]);
    if (goal.state === 'enabled') {
      assert.ok(control.clickPoint);
      assert.ok(inside(control.clickPoint, control.bounds));
      assert.ok(inside(control.clickPoint, transform(goal.bounds)),
        goal.label + ' click ' + JSON.stringify(control.clickPoint) + ' outside independently witnessed button');
    } else {
      assert.equal(control.clickPoint, null);
    }
  }
}

function reposition(frame, scale, dx, dy) {
  const width = Math.round(frame.width * scale) + dx + 31;
  const height = Math.round(frame.height * scale) + dy + 17;
  const rgb = Buffer.alloc(width * height * 3, 0x00);
  for (let y = 0; y < Math.round(frame.height * scale); y++) {
    for (let x = 0; x < Math.round(frame.width * scale); x++) {
      const at = 3 * (Math.floor(y / scale) * frame.width + Math.floor(x / scale));
      const target = 3 * ((y + dy) * width + dx + x);
      rgb[target] = frame.rgb[at]; rgb[target + 1] = frame.rgb[at + 1]; rgb[target + 2] = frame.rgb[at + 2];
    }
  }
  return { width, height, rgb };
}

for (const row of cases.values()) {
  test('the genuine marker-free simulator screenshot provides only visible actions · ' + row.name, () => {
    const frame = recoverFrame(row);
    assert.deepEqual(locateSimulatorBoard(frame), row.board);
    const actual = locateSimulatorControls(frame);
    assert.equal(actual.family, row.family);
    verify(actual, row.expected);
  });
}

test('practice pixel observations mark only the first table return after a recognized settlement', () => {
  for (const [outcome, showsStart] of [['win', false], ['draw', true]]) {
    const observe = createPracticeObservationReader();
    let observedAtMs = 0;
    const read = name => observe({ ...recoverFrame(cases.get(name)), observedAtMs: observedAtMs += 200 }).observation;
    assert.equal(read('own-turn').signals.practiceTable.resumedAfterSettlement, false);
    assert.equal(read('settlement-' + outcome).state.settlement.outcome, outcome);
    assert.equal(read('settings-cover').signals.practiceTable, undefined);
    if (showsStart) assert.equal(read('start').signals.roundStartVisible, true);
    assert.equal(read('own-turn').signals.practiceTable.resumedAfterSettlement, true);
    assert.equal(read('own-turn').signals.practiceTable.resumedAfterSettlement, false);
  }
});

test('re-estimates the translated and enlarged board instead of using a stale click position', () => {
  const row = cases.get('chi-variants');
  const frame = reposition(recoverFrame(row), 1.25, 31, 19);
  const actual = locateSimulatorControls(frame);
  assert.equal(actual.family, row.family);
  verify(actual, row.expected, box => ({
    x: 1.25 * box.x + 31, y: 1.25 * box.y + 19, width: 1.25 * box.width, height: 1.25 * box.height,
  }));
});

test('a near-identical rendered button with an obscured hit area has no usable click', () => {
  const row = cases.get('start');
  const frame = recoverFrame(row);
  const { clickPoint } = locateSimulatorControls(frame).controls[0];
  for (let y = clickPoint.y - 2; y < clickPoint.y + 3; y++) {
    for (let x = clickPoint.x - 2; x < clickPoint.x + 3; x++) {
      const at = 3 * (y * frame.width + x);
      frame.rgb.fill(0x4a, at, at + 3);
    }
  }
  assert.equal(locateSimulatorControls(frame).controls.some(control => control.clickPoint), false);
});

test('the lobby still offers play when the cursor splits a secondary button', () => {
  const frame = recoverFrame(cases.get('menu'));
  const original = locateSimulatorControls(frame).controls;
  const board = locateSimulatorBoard(frame);
  for (let y = 104; y < 280; y += 8) {
    for (let x = 240; x < 360; x += 8) frame.rgb.set([0x1b, 0x29, 0x2b], 3 * ((board.y + y) * frame.width + board.x + x));
  }
  const { bounds } = original.find(control => control.action === 'theme');
  const left = bounds.x + Math.floor(bounds.width * 0.58);
  for (let y = bounds.y; y < bounds.y + bounds.height; y++) {
    const at = 3 * (y * frame.width + left);
    frame.rgb.fill(0x62, at, at + 3 * 48);
  }
  const result = locateSimulatorControls(frame);
  assert.equal(result.family, 'menu');
  assert.deepEqual(result.controls.slice(0, 3), original.slice(0, 3));
  assert.equal(result.controls[3].clickPoint, null);

  const point = original[0].clickPoint;
  frame.rgb.fill(0x62, 3 * (point.y * frame.width + point.x), 3 * (point.y * frame.width + point.x + 1));
  assert.equal(locateSimulatorControls(frame).family, 'obscured');
});

test('color and bounds without the action label cannot become a usable click', () => {
  const frame = recoverFrame(cases.get('start'));
  const { bounds } = locateSimulatorControls(frame).controls[0];
  for (let y = bounds.y + 5; y < bounds.y + bounds.height - 5; y++) {
    for (let x = bounds.x + 5; x < bounds.x + bounds.width - 5; x++) {
      const at = 3 * (y * frame.width + x);
      frame.rgb[at] = 249;
      frame.rgb[at + 1] = 231;
      frame.rgb[at + 2] = 190;
    }
  }
  assert.equal(locateSimulatorControls(frame).controls.some(control => control.clickPoint), false);
});

test('a misplaced glyph on a correctly positioned claim rectangle cannot produce a click', () => {
  const frame = recoverFrame(cases.get('kong-peng'));
  const { controls } = locateSimulatorControls(frame);
  const peng = controls.find(control => control.action === 'peng').bounds;
  const pass = controls.find(control => control.action === 'pass').bounds;
  for (let row = 4; row < peng.height - 4; row++) {
    const from = 3 * ((pass.y + row) * frame.width + pass.x + 4);
    const to = 3 * ((peng.y + row) * frame.width + peng.x + 4);
    frame.rgb.copy(frame.rgb, to, from, from + 3 * (peng.width - 8));
  }
  const result = locateSimulatorControls(frame);
  assert.equal(result.family, 'claim');
  assert.equal(result.controls[1].clickPoint, null);
  assert.equal(result.controls.filter(control => control.action === 'pass').length, 1);
});

test('native glyph agreement still requires an unobscured fill at the click point', () => {
  const frame = recoverFrame(windowsClaim);
  const { controls } = locateSimulatorControls(frame);
  const win = controls.find(control => control.action === 'hu');
  assert.ok(win.clickPoint);
  const { x, y } = win.clickPoint;
  frame.rgb[3 * (y * frame.width + x)]--;
  const result = locateSimulatorControls(frame);
  assert.equal(result.family, 'claim');
  assert.equal(result.controls.find(control => control.action === 'hu').clickPoint, null);
});

test('a native glyph matches its text rather than the expected slot', () => {
  const frame = recoverFrame(windowsClaim);
  const { controls } = locateSimulatorControls(frame);
  const hu = controls.find(control => control.action === 'hu').bounds;
  const peng = controls.find(control => control.action === 'peng').bounds;
  for (let row = 5; row < hu.height - 5; row++) {
    const from = 3 * ((hu.y + row) * frame.width + hu.x + 5);
    const to = 3 * ((peng.y + row) * frame.width + peng.x + 5);
    frame.rgb.copy(frame.rgb, to, from, from + 3 * (hu.width - 10));
  }
  const result = locateSimulatorControls(frame);
  assert.equal(result.family, 'claim');
  assert.equal(result.controls[1].action, 'unknown');
  assert.equal(result.controls[1].clickPoint, null);
  assert.equal(result.controls.filter(control => control.action === 'hu').length, 1);
});

test('unclear native chow art does not inherit a variant name from its slot', () => {
  const frame = recoverFrame(windowsVariants);
  const variant = locateSimulatorControls(frame).controls.find(control => control.label === '456筒');
  assert.ok(variant.clickPoint);
  const { x, y, width, height } = variant.bounds;
  const activeFill = [249, 231, 190];
  for (let row = y + 4; row < y + height - 4; row++) {
    for (let col = x + 5; col < x + width - 5; col++) {
      frame.rgb.set(activeFill, 3 * (row * frame.width + col));
    }
  }
  const observed = locateSimulatorControls(frame);
  assert.equal(observed.family, 'variants');
  assert.deepEqual(observed.controls.filter(control => control.action === 'claim-variant').map(control => control.label), ['345筒']);
  assert.equal(observed.controls[1].clickPoint, null);
});

test('refuses arbitrary frames and supplied bounds outside the capture', () => {
  assert.deepEqual(locateSimulatorControls({ width: 800, height: 800, rgb: Buffer.alloc(800 * 800 * 3) }),
    { family: 'unknown', board: null, controls: [] });
  assert.deepEqual(locateSimulatorControls(recoverFrame(cases.get('start')),
    { board: { x: 400, y: 0, width: 784, height: 784 } }), { family: 'unknown', board: null, controls: [] });
});
