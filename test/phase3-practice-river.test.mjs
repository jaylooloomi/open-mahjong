import assert from 'node:assert/strict';
import test from 'node:test';
import { practiceRiverSlots, readPracticeRiver } from '../src/phase3/practice-board.mjs';
import { createPracticeRiverTracker } from '../src/phase3/practice-river.mjs';

const board = { x: 0, y: 0, width: 784, height: 784 };

function paint(frame, x0, y0, width, height, color) {
  for (let y = Math.round(y0); y < Math.round(y0 + height); y++) {
    for (let x = Math.round(x0); x < Math.round(x0 + width); x++) frame.rgb.set(color, (y * frame.width + x) * 3);
  }
}

function tile(frame, { x, y, width, height }, shade = [30, 48, 125]) {
  paint(frame, x, y, width, height, [10, 15, 18]);
  paint(frame, x + 1, y + 1, width - 2, height - 2, [249, 246, 240]);
  paint(frame, x + 4, y + 6, width - 8, height - 12, shade);
}

test('a 43-tile river follows the simulator flex layout with 21, 20 and 2 cards', () => {
  const row = practiceRiverSlots(board, 43);
  assert.deepEqual(row.filter(slot => slot.y === row[0].y).length, 21);
  assert.deepEqual(row.filter(slot => slot.y === row[21].y).length, 20);
  assert.equal(row[21].x, 107.046875);
  assert.equal(row[41].x, 364.390625);
  assert.ok(Math.abs(row[41].y - 571.9375) < 0.02);

  const frame = { ...board, rgb: Buffer.alloc(board.width * board.height * 3, 60) };
  row.forEach(slot => tile(frame, slot));
  const read = readPracticeRiver(frame, board, (_frame, bounds) => row.some(slot =>
    Math.abs(slot.x - bounds.x) < 1 && Math.abs(slot.y - bounds.y) < 1) ? { tile: '2m' } : null);
  assert.equal(read.aligned, true);
  assert.deepEqual(read.settled, Array(43).fill('2m'));
});

test('a continued active nameplate attributes only a single visible append with nearby observations', () => {
  const river = createPracticeRiverTracker(frame => ({ tiles: [], settled: frame.visible }));
  const see = (visible, observedAtMs, seat) => river.observe({ visible, observedAtMs }, board, seat);
  assert.deepEqual(see([], 30, 'bottom').ordered, []);
  assert.deepEqual(see(['E'], 180, 'bottom').ordered, [{ tile: 'E', position: 'bottom' }]);
  const switched = see(['E', 'S'], 350, 'left');
  assert.deepEqual(switched.partialOrdered, [{ tile: 'E', position: 'bottom' }, { tile: 'S', position: null }]);
  assert.equal(switched.ordered, null);
  const interrupted = see(['E', 'S', 'N'], 2450, 'left');
  assert.equal(interrupted.partialOrdered.at(-1).position, null);
  assert.deepEqual(see(['E', 'S'], 2550, 'top').partialOrdered, switched.partialOrdered);
});

test('a flight remains attributed when another discard recenters the river before a fully settled frame', () => {
  const river = createPracticeRiverTracker(frame => frame.visible);
  const see = (visible, observedAtMs, seat) => river.observe({ visible, observedAtMs }, board, seat);
  see({ tiles: [], settled: [] }, 0, 'top');
  const first = practiceRiverSlots(board, 1)[0];
  assert.deepEqual(see({ tiles: [{ tile: 'N', bounds: { ...first, y: first.y - 85 } }], settled: null }, 90, 'top').animation,
    { tile: 'N', position: 'top' });

  const [previous, next] = practiceRiverSlots(board, 2);
  const partiallyPainted = { tiles: [{ tile: 'N', bounds: previous }], settled: null,
    findFlight: (seat, counts) => seat === 'left' && counts.includes(2) ? { tile: 'P', position: seat, count: 2, aligned: 1 } : null };
  assert.deepEqual(see(partiallyPainted, 200, 'left').animation, { tile: 'P', position: 'left' });
  const finished = see({ tiles: [{ tile: 'N', bounds: previous }, { tile: 'P', bounds: next }], settled: ['N', 'P'] }, 260, 'bottom');
  assert.deepEqual(finished.ordered, [{ tile: 'N', position: 'top' }, { tile: 'P', position: 'left' }]);
});
