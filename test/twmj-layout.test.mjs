import test from 'node:test';
import assert from 'node:assert/strict';
import { locateTwmjFrame, matchTwmjTile, readTwmjHand } from '../src/phase1/twmj-layout.mjs';

function fixture({ scale = 1, padding = 0, rack = true, badge = true } = {}) {
  const width = Math.round(924 * scale);
  const height = Math.round(717 * scale) + padding * 2;
  const rgb = Buffer.alloc(width * height * 3);
  const felt = [17, 105, 31];
  const white = [253, 251, 250];
  const gold = [205, 168, 78];
  function draw(x, y, w, h, color) {
    for (let row = padding + Math.round(y * scale); row < padding + Math.round((y + h) * scale); row++) {
      for (let column = Math.round(x * scale); column < Math.round((x + w) * scale); column++) {
        rgb.set(color, (row * width + column) * 3);
      }
    }
  }
  draw(0, 0, 924, 717, felt);
  if (badge) {
    draw(860, 0, 64, 63, gold);
    draw(872, 12, 38, 33, white);
  }
  if (rack) {
    for (const [x, w] of [[216, 416], [643, 41]]) {
      draw(x, 626, w, 5, gold);
      draw(x, 631, w, 59, white);
    }
  }
  return { width, height, rgb };
}

test('finds the TWMJ rack and separated drawn tile in a bounded or padded client', () => {
  for (const [scale, padding] of [[1, 0], [0.7, 19]]) {
    const source = fixture({ scale, padding });
    const frame = locateTwmjFrame(source);
    assert.ok(frame);
    assert.ok(Math.abs(frame.tableBounds[1] - padding) <= 2);
    const slots = readTwmjHand(frame, () => '7p');
    assert.equal(slots.length, 11);
    assert.ok(slots.every(slot => slot.tile === '7p'));
    const last = slots.at(-1);
    assert.equal(last.id, 'hand-10');
    assert.ok(Math.abs(last.bounds[0] - Math.round(643 * scale)) <= 2);
    assert.ok(Math.abs(last.bounds[1] - Math.round(626 * scale) - padding) <= 2);
    assert.equal(matchTwmjTile(frame, [647, 634, 32, 53]), null);
  }
});

test('withholds a TWMJ board without a dealer badge or a visible rack', () => {
  assert.equal(locateTwmjFrame(fixture({ rack: false })), null);
  assert.equal(locateTwmjFrame(fixture({ badge: false })), null);
});
