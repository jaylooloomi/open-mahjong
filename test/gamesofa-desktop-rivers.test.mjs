import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readGamesofaRivers } from '../src/phase1/gamesofa-desktop-rivers.mjs';

const felt = [137, 19, 47];
const face = [230, 229, 227];
const rim = [242, 171, 17];
const red = [197, 20, 32];
const black = [21, 21, 23];
const view = getColor => ({ pixel: (x, y, classify) => classify(...getColor(Math.round(x), Math.round(y))) });

test('an unobserved river stays unknown even when the glyph matcher can return a label', () => {
  const rivers = readGamesofaRivers(view(() => felt), () => 'W');
  for (const river of Object.values(rivers)) {
    assert.equal(river.discards, null);
    assert.equal(river.issue, 'unknown');
    assert.ok(river.slots.every(slot => slot.empty === true && slot.present === false && slot.tile === null));
  }
});

test('detached strokes distinguish 三萬 from a conflicting template without completing history', () => {
  const bottom = view((x, y) => {
    if (x < 323 || x > 347 || y < 466 || y > 503) return felt;
    if (y >= 501) return rim;
    if ((y === 469 || y === 473) && x >= 333 && x <= 338 || (y === 476 || y === 477) && x >= 330 && x <= 341) return black;
    if (x >= 332 && x <= 340 && y >= 481 && y <= 490) return red;
    return face;
  });
  const rivers = readGamesofaRivers(bottom, () => '5m');
  assert.deepEqual(rivers.bottom.discards, ['3m']);
  assert.equal(rivers.bottom.issue, 'unknown');
  assert.deepEqual(rivers.bottom.slots[0], { tile: '3m', empty: false, present: true });
  assert.deepEqual(rivers.bottom.slots[1], { tile: null, empty: true, present: false });
  assert.equal(rivers.left.discards, null);
});

test('a river identifies an exposed but unreadable tile body without filling its face', () => {
  const bottom = view((x, y) => {
    if (x < 323 || x > 347 || y < 466 || y > 503) return felt;
    return y >= 501 ? rim : face;
  });
  const rivers = readGamesofaRivers(bottom, () => null);
  assert.deepEqual(rivers.bottom.slots[0], { tile: null, empty: false, present: true });
});
