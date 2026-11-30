import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readGamesofaPurpleRivers } from '../src/phase1/gamesofa-purple-rivers.mjs';

const width = 948;
const height = 542;
const violet = [184, 150, 212];
const white = [242, 242, 243];
const blue = [89, 154, 242];

function sample() {
  const rgb = new Uint8Array(width * height * 3);
  function rect(x, y, w, h, color) {
    for (let row = y; row < y + h; row++) {
      for (let column = x; column < x + w; column++) rgb.set(color, (row * width + column) * 3);
    }
  }
  rect(0, 0, width, height, violet);
  const frame = {
    pixel(x, y, predicate) {
      const index = (y * width + x) * 3;
      return predicate(rgb[index], rgb[index + 1], rgb[index + 2]);
    },
  };
  function tile(x, y) {
    rect(x, y, 28, 37, white);
    rect(x, y + 37, 28, 7, blue);
  }
  return { frame, rect, tile };
}

test('reports confirmed purple river faces in each seat with correct physical sequence', () => {
  const { frame, tile } = sample();
  tile(207, 334);
  tile(237, 334);
  tile(257, 233);
  tile(595, 166);
  tile(565, 166);
  tile(663, 233);
  const match = (_frame, [x, y]) => y > 330 ? x < 235 ? 'N' : 'W'
    : y < 180 ? x > 591 ? 'F' : 'E' : x < 300 ? '3s' : 'P';
  const rivers = readGamesofaPurpleRivers(frame, match);
  assert.deepEqual(rivers.bottom.discards, ['N', 'W']);
  assert.deepEqual(rivers.left.discards, ['3s']);
  assert.deepEqual(rivers.top.discards, ['F', 'E']);
  assert.deepEqual(rivers.right.discards, ['P']);
  assert.deepEqual(rivers.top.slots[2], { empty: true, present: false, tile: null });
  assert.equal(rivers.right.issue, 'unknown');
});

test('does not treat an overlay as empty or invent a face for conflicting samples', () => {
  const { frame, rect, tile } = sample();
  rect(207, 334, 28, 44, [87, 26, 72]);
  tile(237, 334);
  rect(663, 270, 28, 7, blue);
  const rivers = readGamesofaPurpleRivers(frame, (_frame, [x]) => x % 2 === 0 ? 'S' : 'W');
  assert.deepEqual(rivers.bottom.slots[0], { empty: false, present: false, tile: null });
  assert.deepEqual(rivers.bottom.slots[1], { empty: false, present: true, tile: null });
  assert.deepEqual(rivers.bottom.discards, [null, null]);
  assert.equal(rivers.right.discards, null);
});

test('reads the second side row only after the first row is physically established', () => {
  const { frame, tile } = sample();
  tile(257, 266);
  const match = (_frame, [, y]) => y > 265 ? 'W' : 'E';
  assert.deepEqual(readGamesofaPurpleRivers(frame, match).left.slots[7], { empty: false, present: false, tile: null });
  for (let column = 0; column < 7; column++) tile(Math.round(257 + 29.7 * column), 233);
  tile(257, 266);
  const river = readGamesofaPurpleRivers(frame, match).left;
  assert.deepEqual(river.discards, ['E', 'E', 'E', 'E', 'E', 'E', 'E', 'W']);
  assert.deepEqual(river.slots[8], { empty: true, present: false, tile: null });
});
