import assert from 'node:assert/strict';
import test from 'node:test';
import { locateGamesofaPurple, readGamesofaPurpleOwn } from '../src/phase1/gamesofa-purple.mjs';

function makeTable({ scale = 1, padding = 0, wallBadge = true } = {}) {
  const width = Math.round(948 * scale);
  const height = Math.round(542 * scale) + padding * 2;
  const rgb = Buffer.alloc(width * height * 3, 18);
  const blue = [110, 155, 245];
  const white = [231, 225, 237];
  const purple = [194, 160, 225];
  function draw(x, y, w, h, color) {
    for (let py = Math.round(y * scale) + padding; py < Math.round((y + h) * scale) + padding; py++) {
      for (let px = Math.round(x * scale); px < Math.round((x + w) * scale); px++) {
        rgb.set(color, (py * width + px) * 3);
      }
    }
  }
  draw(0, 0, 948, 497, purple);
  draw(48, 10, 74, 36, [235, 51, 8]);
  draw(130, 10, 74, 36, [235, 51, 8]);
  if (wallBadge) {
    draw(625, 8, 71, 37, [27, 36, 48]);
    draw(656, 14, 10, 23, [41, 241, 242]);
  }
  draw(0, 497, 948, 40, [0, 0, 0]);
  for (let index = 6; index < 16; index++) {
    const x = Math.round(4 + 54.4 * index);
    draw(x, 399, 52, 10, blue);
    draw(x, 411, 52, 86, white);
  }
  for (const x of [7, 55, 103, 167, 215, 263]) {
    draw(x, 423, 47, 64, white);
    draw(x, 487, 47, 9, blue);
  }
  return { width, height, rgb };
}

test('locates the purple table with independent HUD anchors and maps a scaled rack to capture coordinates', () => {
  const image = makeTable({ scale: 0.65, padding: 18 });
  const frame = locateGamesofaPurple(image);
  assert.ok(frame);
  assert.ok(Math.abs(frame.tableBounds[1] - 18) <= 2);
  const recognized = readGamesofaPurpleOwn(frame, (_, [x, , width, height]) =>
    height > 60 ? 'E' : x < 160 || width === 41 ? '7p' : '2m');
  const { handSlots } = recognized;
  assert.deepEqual(handSlots.map(slot => slot.id), Array.from({ length: 10 }, (_, index) => 'hand-' + (index + 6)));
  assert.ok(handSlots.every(slot => slot.tile === 'E'));
  assert.ok(handSlots.every(({ bounds: [x, y, width, height] }) =>
    x >= 0 && y >= 0 && x + width <= image.width && y + height <= image.height));
  assert.equal(recognized.melds, null);
});

test('rejects a purple region without the wall badge and keeps agreement-only melds', () => {
  assert.equal(locateGamesofaPurple(makeTable({ wallBadge: false })), null);
  const frame = locateGamesofaPurple(makeTable());
  const { melds } = readGamesofaPurpleOwn(frame, (_, [x, , , height]) => height > 60 ? 'N' : x < 160 ? '7p' : '2m');
  assert.deepEqual(melds, [['7p', '7p', '7p'], ['2m', '2m', '2m']]);
});
