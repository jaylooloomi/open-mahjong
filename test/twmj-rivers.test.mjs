import assert from 'node:assert/strict';
import test from 'node:test';
import { readTwmjRivers } from '../src/phase1/twmj-rivers.mjs';

function tableWith(tiles) {
  return { pixel(x, y, classify) {
    const slot = tiles.find(tile => x >= tile.x && x < tile.x + 27 && y >= tile.y && y < tile.y + 43);
    if (!slot) return classify(40, 122, 38);
    if (!slot.decor && y >= slot.y + 39) return classify(216, 208, 99);
    return classify(244, 245, 245);
  } };
}

test('TWMJ reads four independent first rows and preserves the right river expansion direction', () => {
  const view = tableWith([{ x: 241, y: 411 }, { x: 213, y: 340 }, { x: 241, y: 201 }, { x: 655, y: 271 }, { x: 627, y: 271 }]);
  const rivers = readTwmjRivers(view, (_, [x]) => x > 650 ? 'S' : x > 625 ? 'N' : 'E');
  assert.deepEqual(rivers.bottom.discards, ['E']);
  assert.deepEqual(rivers.left.discards, ['E']);
  assert.deepEqual(rivers.top.discards, ['E']);
  assert.deepEqual(rivers.right.discards, ['S', 'N']);
  assert.equal(rivers.right.issue, 'unknown');
  assert.deepEqual(rivers.right.slots.slice(1, 3), [
    { present: true, empty: false, tile: 'N' }, { present: false, empty: true, tile: null },
  ]);
});

test('TWMJ marks an unverified face and obstructed lane independently of felt and tile bodies', () => {
  const view = tableWith([{ x: 241, y: 411 }, { x: 269, y: 411, decor: true }]);
  const rivers = readTwmjRivers(view, () => null);
  assert.deepEqual(rivers.bottom.discards, [null]);
  assert.deepEqual(rivers.bottom.slots.slice(0, 3), [
    { present: true, empty: false, tile: null },
    { present: false, empty: false, tile: null },
    { present: false, empty: true, tile: null },
  ]);
  assert.equal(rivers.top.discards, null);
});
