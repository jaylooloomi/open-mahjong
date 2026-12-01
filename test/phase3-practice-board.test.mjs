import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { inflateSync } from 'node:zlib';
import { createMajiangTaiwanTileMatcher } from '../src/phase1/majiang-taiwan-tiles.mjs';
import { readPracticeActiveSeat, readPracticeRack, readPracticeRiver, readPracticeSettlement } from '../src/phase3/practice-board.mjs';
import { createPracticeRiverTracker } from '../src/phase3/practice-river.mjs';

const board = { x: 0, y: 0, width: 784, height: 784 };
const frame = () => ({ ...board, rgb: Buffer.alloc(board.width * board.height * 3, 75) });

function fill(image, [x0, y0, width, height], color) {
  for (let y = y0; y < y0 + height; y++) {
    for (let x = x0; x < x0 + width; x++) image.rgb.set(color, (y * image.width + x) * 3);
  }
}

function tile(image, x, y) {
  fill(image, [x, y + 2, 28, 34], [12, 17, 19]);
  fill(image, [x + 1, y + 2, 25, 34], [249, 245, 240]);
}

test('the normal blue seat nameplate identifies a single physical seat', () => {
  const image = frame();
  assert.equal(readPracticeActiveSeat(image, board), null);
  fill(image, [705, 712, 25, 22], [20, 50, 180]);
  assert.equal(readPracticeActiveSeat(image, board), 'right');
  fill(image, [40, 711, 30, 25], [20, 50, 180]);
  assert.equal(readPracticeActiveSeat(image, board), null);
});

test('reads the tile next to native click focus, and preserves an unknown face behind a pointer', () => {
  const fixture = JSON.parse(readFileSync(new URL('../fixtures/phase3/rack-focus-crops.json', import.meta.url)));
  const image = frame();
  const matchTile = createMajiangTaiwanTileMatcher(fixture.atlas);
  const expected = ['3s', '5s', '7s', '1m', '5m', '6m', '8m', '5p', '6p', '7p', '8p', 'W', 'W', 'F', 'C', 'P', '4p'];
  function applyCrop({ rect: [x, y, width, height], rgb }, offsetX = 0) {
    const pixels = inflateSync(Buffer.from(rgb, 'base64'));
    const stride = width * 3;
    for (let row = 0; row < height; row++) {
      image.rgb.set(pixels.subarray(row * stride, (row + 1) * stride), ((y + row) * image.width + x + offsetX) * 3);
    }
  }
  fill(image, [40, 711, 30, 25], [20, 50, 180]);
  fill(image, [264, 602, 256, 7], [48, 35, 43]);
  applyCrop(fixture.clean);
  const clear = readPracticeRack(image, board, { matchTile });
  assert.deepEqual(clear.slots.map(slot => slot.tile), expected);
  assert.equal(clear.ready, true);

  applyCrop(fixture.focus);
  const focused = readPracticeRack(image, board, { matchTile });
  assert.deepEqual(focused, clear);
  assert.deepEqual(focused.slots[1].bounds, [177, 711, 28, 38]);

  applyCrop(fixture.clean);
  applyCrop(fixture.westPair);
  const west = readPracticeRack(image, board, { matchTile });
  assert.deepEqual(west.slots.map(slot => slot.tile), [...expected.slice(0, 9), '5p', '6p', ...expected.slice(11)]);
  assert.deepEqual(west.slots.filter(slot => slot.tile === 'W').map(slot => slot.bounds),
    [[463, 711, 28, 38], [492, 711, 27, 38]]);
  assert.equal(west.ready, true);

  fill(image, [468, 718, 19, 25], [26, 33, 38]);
  const hiddenWest = readPracticeRack(image, board, { matchTile });
  assert.deepEqual(hiddenWest.slots.filter(slot => slot.tile === 'W').map(slot => slot.bounds), [[492, 711, 27, 38]]);
  assert.equal(hiddenWest.ready, false);

  applyCrop(fixture.clean);
  applyCrop(fixture.pointer);
  const covered = readPracticeRack(image, board, { matchTile });
  assert.deepEqual(covered.slots.map(slot => slot.tile), [null, ...expected.slice(1)]);
  assert.equal(covered.ready, false);

  fill(image, [95, 706, 620, 45], [75, 75, 75]);
  applyCrop(fixture.clean, 11);
  applyCrop(fixture.wideFace);
  const wide = readPracticeRack(image, board, { matchTile });
  assert.deepEqual(wide.slots.map(slot => slot.tile), ['3s', '8s', ...expected.slice(2)]);
  assert.deepEqual(wide.slots[1].bounds, [188, 711, 28, 38]);
  assert.equal(wide.ready, true);

  fill(image, [211, 718, 4, 25], [30, 31, 32]);
  assert.equal(readPracticeRack(image, board, { matchTile }).ready, false);

  fill(image, [83, 706, 632, 45], [75, 75, 75]);
  applyCrop(fixture.clean, -12);
  applyCrop(fixture.fittedFace);
  const fitted = readPracticeRack(image, board, { matchTile });
  assert.deepEqual(fitted.slots.map(slot => slot.tile), [...expected.slice(0, 4), '4s', '7s', '2m', ...expected.slice(7)]);
  assert.deepEqual(fitted.slots[6].bounds, [308, 711, 28, 38]);
  assert.equal(fitted.ready, true);

  fill(image, [315, 716, 15, 28], [30, 31, 32]);
  assert.equal(readPracticeRack(image, board, { matchTile }).ready, false);

  applyCrop(fixture.clean, -12);
  applyCrop(fixture.whitePair);
  const whites = readPracticeRack(image, board, { matchTile });
  assert.deepEqual(whites.slots.map(slot => slot.tile), [...expected.slice(0, 12), 'C', 'C', 'P', 'P', '9s']);
  assert.deepEqual(whites.slots.filter(slot => slot.tile === 'P').map(slot => slot.bounds),
    [[537, 711, 28, 38], [566, 711, 28, 38]]);
  assert.equal(whites.ready, true);

  fill(image, [560, 718, 4, 25], [30, 31, 32]);
  assert.equal(readPracticeRack(image, board, { matchTile }).ready, false);

  fill(image, [83, 706, 632, 45], [75, 75, 75]);
  applyCrop(fixture.clean);
  applyCrop(fixture.terminalFace);
  const terminal = readPracticeRack(image, board, { matchTile });
  assert.deepEqual(terminal.slots.map(slot => slot.tile), [...expected.slice(0, 14), 'N', 'F', '5m']);
  assert.deepEqual(terminal.slots.at(-1).bounds, [606, 711, 28, 38]);
  assert.equal(terminal.ready, true);

  fill(image, [614, 716, 15, 28], [30, 31, 32]);
  assert.equal(readPracticeRack(image, board, { matchTile }).ready, false);
});

test('visible tile flight is kept separate from a settled river', () => {
  const image = frame();
  const classify = () => ({ tile: '1s' });
  tile(image, 378, 415);
  const flight = readPracticeRiver(image, board, classify);
  assert.equal(flight.settled, null);
  assert.equal(flight.tiles[0].tile, '1s');
  image.rgb.fill(75);
  tile(image, 378, 372);
  assert.deepEqual(readPracticeRiver(image, board, classify).settled, ['1s']);
  assert.equal(readPracticeRiver(image, board, () => null).settled, null);
});

test('track the seat only when on-screen tile flight supports it', () => {
  const image = frame();
  const tracker = createPracticeRiverTracker((pixels, layout) => readPracticeRiver(pixels, layout, () => ({ tile: '1s' })));
  assert.deepEqual(tracker.observe(image, board, 'bottom').ordered, []);
  tile(image, 378, 415);
  assert.deepEqual(tracker.observe(image, board, 'bottom').animation, { tile: '1s', position: 'bottom' });
  image.rgb.fill(75);
  tile(image, 378, 372);
  assert.deepEqual(tracker.observe(image, board, 'right').ordered, [{ tile: '1s', position: 'bottom' }]);
  tracker.reset();
  const joined = tracker.observe(image, board, 'right');
  assert.deepEqual(joined.faces, ['1s']);
  assert.equal(joined.ordered, null);
});

test('settlement uses its visible button size and winner rack color', () => {
  const image = frame();
  const next = width => [{ action: 'next-round', state: 'enabled', bounds: { width } }];
  assert.deepEqual(readPracticeSettlement(image, board, next(85)), { outcome: 'draw', winner: null });
  assert.equal(readPracticeSettlement(image, board, next(300)), null);
  fill(image, [100, 712, 500, 30], [255, 215, 0]);
  assert.deepEqual(readPracticeSettlement(image, board, next(540)), { outcome: 'win', winner: 'bottom' });
});
