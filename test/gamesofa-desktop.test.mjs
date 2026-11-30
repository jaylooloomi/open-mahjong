import assert from 'node:assert/strict';
import test from 'node:test';
import { locateGamesofaDesktop, readGamesofaOwn } from '../src/phase1/gamesofa-desktop.mjs';

const hand = ['4m', '4m', '4p', '5p', '6p', '9s', '9s'];
const melds = [['4s', '6s', '5s'], ['6p', '8p', '7p'], ['5m', '6m', '7m']];
const concealedStarts = hand.map((_, index) => 486 + 37 * index);
const exposedStarts = melds.flatMap((group, index) => group.map((_, slot) => 118 + 117 * index + 37 * slot));

function desktopFrame({ scale = 1, offset = 0, panels = 3, rack = true } = {}) {
  const width = Math.round(956 * scale);
  const height = Math.round(640 * scale) + offset;
  const rgb = Buffer.alloc(width * height * 3);
  const blue = [90, 150, 208];
  const felt = [151, 24, 58];
  const rim = [251, 170, 2];
  const face = [248, 248, 248];
  const scaled = value => Math.round(value * scale);
  function paint(x, y, w, h, color) {
    for (let row = offset + scaled(y); row < offset + scaled(y + h); row++) {
      for (let column = scaled(x); column < scaled(x + w); column++) {
        rgb.set(color, (row * width + column) * 3);
      }
    }
  }

  paint(0, 0, 956, 526, felt);
  paint(0, 526, 956, 114, blue);
  if (panels >= 1) paint(11, 10, 142, 98, blue);
  if (panels >= 2) paint(582, 12, 133, 90, blue);
  if (panels >= 3) paint(833, 10, 123, 92, blue);
  for (const start of rack ? concealedStarts : []) {
    paint(start, 541, 33, 5, rim);
    paint(start, 546, 34, 55, face);
  }
  for (const start of rack ? exposedStarts : []) {
    paint(start, 551, 34, 49, face);
    paint(start, 600, 33, 5, rim);
  }
  return { width, height, rgb };
}

function tileAt(_frame, [x, y]) {
  const starts = y >= 553 ? concealedStarts : exposedStarts;
  const index = starts.findIndex(start => Math.abs(x - start - 4) <= 3);
  return (y >= 553 ? hand : melds.flat())[index] ?? null;
}

test('locates the desktop table in a padded crop and translates rack bounds back to window pixels', () => {
  for (const options of [{ scale: 1, offset: 0 }, { scale: 0.75, offset: 21 }]) {
    const input = desktopFrame(options);
    const frame = locateGamesofaDesktop(input);
    assert.ok(frame);
    assert.deepEqual(frame.geometry, {
      width: 956, height: 640, scale: input.width / 956, offsetX: 0, offsetY: options.offset,
    });
    const result = readGamesofaOwn(frame, tileAt);
    assert.deepEqual(result.handSlots.map(slot => slot.tile), hand);
    assert.deepEqual(result.melds, melds);
    const [first] = result.handSlots;
    assert.equal(first.id, 'hand-0');
    const [x, y, width, height] = first.bounds;
    assert.ok(x <= Math.round(486 * options.scale) && x + width >= Math.round(520 * options.scale));
    assert.ok(y <= options.offset + Math.round(541 * options.scale) && y + height >= options.offset + Math.round(601 * options.scale));
  }
});

test('requires seat panels and retains unknown melds when glyph evidence disagrees', () => {
  assert.equal(locateGamesofaDesktop(desktopFrame({ panels: 0 })), null);
  assert.equal(locateGamesofaDesktop(desktopFrame({ panels: 2, rack: false })), null);
  assert.ok(locateGamesofaDesktop(desktopFrame({ panels: 2 })));
  const frame = locateGamesofaDesktop(desktopFrame());
  const result = readGamesofaOwn(frame, (view, bounds) => tileAt(view, bounds) === '6s' ? null : tileAt(view, bounds));
  assert.deepEqual(result.handSlots.map(slot => slot.tile), hand);
  assert.equal(result.melds, null);
});
