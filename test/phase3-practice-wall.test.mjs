import assert from 'node:assert/strict';
import test from 'node:test';
import { readPracticeWallCount } from '../src/phase3/practice-wall.mjs';

// Pack the visible cream-ink mask from the normal table into one bit per pixel.
const doubleDigits = [
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAPwRQgAAAMDzAQAglOQAf3AAAgAA/JcfAQNwAPIBAOgU+AMDeI',
  'ADAADsl0cAH2QA8AEA+JT0AzBiAAAAAOSXRwBg/oH/AQBwlGABYGAAQgEAqJRSATFgAMIAACSBTgIfYACyAAAgjGUA',
  'AACAGQEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
];
const singleDigit = [
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD4I4QAAMDzAQAAQCjJAXAAAgAAAPgvPwJwAPIBAADQKfAHeI',
  'ADAAAA2C+PAGQA8AEAAPAp6QdiAAAAAADIL48A/oH/AQAA4CjBAmAAQgEAAFAppQJgAMIAAABIAp0EYACyAAAAQBjL',
  'AACAGQEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
];
const scaledDigits = [
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABDAAAAAAAAAAAAAHxAEAgAAA',
  'AA+PwAAEBAOAwA/+ADgAQAAPxDTBYAAzgHgPwAAEBA/CMAAxgGgAQAAEhBAH8AAxgG8PwAAExDfAgAPzgGEAQAAHhB',
  'RAgAcPABEP8BAEhBfH8A4BAHEAQAAGRDRAgA4BgO8AQAAOBAfCoA4BwOAKQBAHBBJEqA4BgOQOQAAEhCJEmAcTgGQE',
  'QAAERA/EkAH/ADQJwAAEB4TA4AAAAAcAQBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
];

function frameWithMask(rows, { x, y, width, height }, size = 784) {
  const board = { x: 12, y: 6, width: size, height: size };
  const frame = { width: size + 24, height: size + 12, rgb: new Uint8Array((size + 24) * (size + 12) * 3) };
  const mask = Buffer.from(rows.join(''), 'base64');
  assert.equal(mask.length * 8, width * height);
  for (let index = 0; index < width * height; index++) {
    if ((mask[index >> 3] & (1 << (index & 7))) === 0) continue;
    const pixel = (board.y + y + Math.floor(index / width)) * frame.width + board.x + x + (index % width);
    frame.rgb.set([255, 225, 161], pixel * 3);
  }
  return { frame, board };
}

test('reads the single and double digit modern wall label with the wide glyph for four', () => {
  const crop = { x: 598, y: 94, width: 80, height: 17 };
  const one = frameWithMask(singleDigit, crop);
  const two = frameWithMask(doubleDigits, crop);
  assert.equal(readPracticeWallCount(one.frame, one.board), 4);
  assert.equal(readPracticeWallCount(two.frame, two.board), 54);
});

test('reads a real 125 percent wall-glyph raster without changing the board crop', () => {
  const fixture = frameWithMask(scaledDigits, { x: 750, y: 116, width: 96, height: 26 }, 980);
  assert.equal(readPracticeWallCount(fixture.frame, fixture.board), 58);
});

test('declines a covered or non-wall label even if its digit and color are present', () => {
  const { frame, board } = frameWithMask(doubleDigits, { x: 598, y: 94, width: 80, height: 17 });
  for (let y = 96; y < 110; y++) {
    const start = ((board.y + y) * frame.width + board.x + 650) * 3;
    frame.rgb.fill(0, start + 24, start + 3 * 33);
  }
  assert.equal(readPracticeWallCount(frame, board), null);
  assert.equal(readPracticeWallCount(frame, null), null);
});
