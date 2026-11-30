import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readPracticeActiveSeat, readPracticeRiver, readPracticeSettlement } from '../src/phase3/practice-board.mjs';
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
