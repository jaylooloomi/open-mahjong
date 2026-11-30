import assert from 'node:assert/strict';
import test from 'node:test';
import { createMajiangTaiwanTileMatcher, majiangTaiwanSignatureSize, readMajiangTaiwanRack } from '../src/phase1/majiang-taiwan-tiles.mjs';

const { width: atlasWidth, height: atlasHeight } = majiangTaiwanSignatureSize;
const glyphs = {
  '6s': (x, y) => x >= 2 && x <= 5 && y >= 2 && y <= 8 && (x === 2 || x === 5 || y === 5) ? [12, 128, 48] : null,
  '7p': (x, y) => x >= 2 && x <= 5 && y >= 2 && y <= 8 && (x + y === 10 || y === 2) ? [18, 31, 192] : null,
  'C': (x, y) => x >= 2 && x <= 5 && y >= 2 && y <= 8 && (x === 4 || y === 5) ? [175, 5, 26] : null,
};
const signatures = Object.fromEntries(Object.entries(glyphs).map(([label, draw]) => {
  const samples = Array.from({ length: atlasHeight * atlasWidth }, (_, index) =>
    draw(index % atlasWidth, Math.floor(index / atlasWidth)) ?? [245, 246, 243]);
  return [label, Buffer.from(samples.flat()).toString('base64')];
}));
const matchTile = createMajiangTaiwanTileMatcher({ width: atlasWidth, height: atlasHeight, signatures });

function syntheticFrame(width, height) {
  return { width, height, rgb: new Uint8Array(width * height * 3).fill(73) };
}

function paintFingerprint(frame, { x, y, width, height }, label, quarterTurns = 0) {
  const cells = Buffer.from(signatures[label], 'base64');
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      const pixel = ((y + row) * frame.width + x + column) * 3;
      if (row === 0 || column === 0 || row === height - 1 || column === width - 1) {
        frame.rgb.fill(10, pixel, pixel + 3);
        continue;
      }
      const horizontal = (column - 0.5) / (width - 2);
      const vertical = (row - 0.5) / (height - 2);
      const u = quarterTurns === 1 ? vertical : horizontal;
      const v = quarterTurns === 1 ? 1 - horizontal : vertical;
      const offset = (Math.floor(v * atlasHeight) * atlasWidth + Math.floor(u * atlasWidth)) * 3;
      frame.rgb.set(cells.subarray(offset, offset + 3), pixel);
    }
  }
}

test('matches an upright and rotated web tile and rejects a blank slot', () => {
  const frame = syntheticFrame(160, 100);
  const upright = { x: 11, y: 13, width: 28, height: 38 };
  const rotated = { x: 71, y: 13, width: 38, height: 28 };
  paintFingerprint(frame, upright, '7p');
  paintFingerprint(frame, rotated, 'C', 1);
  assert.equal(matchTile(frame, upright)?.tile, '7p');
  assert.equal(matchTile(frame, rotated, { rotation: 90 })?.tile, 'C');
  assert.equal(matchTile(frame, { ...upright, x: 120 }), null);
});

test('locates each distinct rack slot even when adjacent tile identities agree', () => {
  const frame = syntheticFrame(784, 784);
  const faces = ['6s', '6s', '7p', 'C'];
  for (const [index, face] of faces.entries()) {
    paintFingerprint(frame, { x: 171 + index * 29, y: 711, width: 28, height: 38 }, face);
  }
  const board = { x: 0, y: 0, width: frame.width, height: frame.height };
  const rack = readMajiangTaiwanRack(frame, board, matchTile);
  assert.deepEqual(rack.slots.map(slot => slot.tile), faces);
  assert.equal(new Set(rack.slots.map(slot => slot.id)).size, faces.length);
  assert.equal(rack.melds, null);
  assert.deepEqual(readMajiangTaiwanRack(frame, board, () => null).slots.map(slot => slot.tile), faces.map(() => null));
});
