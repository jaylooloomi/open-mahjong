import { createPracticeSeatActivity } from '../src/phase3/practice-seat-activity.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readPracticeMelds } from '../src/phase3/practice-melds.mjs';
import { observedAutomaticOwnKong } from '../src/phase3/practice-observation.mjs';

const rotations = { bottom: 0, right: 270, top: 180, left: 90 };
const size = 784;

function rackFixture(scale = 1, background = [216, 217, 197]) {
  const offset = { x: 12, y: 19 };
  const board = { ...offset, width: size * scale, height: size * scale };
  const width = Math.ceil(board.width) + 24;
  const height = Math.ceil(board.height) + 38;
  const rgb = Buffer.alloc(width * height * 3, 25);
  const boxes = [];

  function position(u, v, seat) {
    const coords = {
      bottom: [u, v], right: [v, size - u], top: [size - u, size - v], left: [size - v, u],
    }[seat];
    return [offset.x + coords[0] * scale, offset.y + coords[1] * scale];
  }

  function fill(seat, x, y, w, h, color) {
    const [a, b] = position(x, y, seat);
    const [c, d] = position(x + w, y + h, seat);
    for (let py = Math.round(Math.min(b, d)); py < Math.round(Math.max(b, d)); py++) {
      for (let px = Math.round(Math.min(a, c)); px < Math.round(Math.max(a, c)); px++) {
        const at = (py * width + px) * 3;
        rgb[at] = color[0];
        rgb[at + 1] = color[1];
        rgb[at + 2] = color[2];
      }
    }
  }

  function draw(seat, x, code, { flower = false, backed = false, full = false, flowerRow = false } = {}) {
    const w = full ? 27.594 : 21.688;
    const h = full ? 37.828 : 29.562;
    const y = flowerRow ? 752.99 : full ? 710.75 : 706.35;
    const border = flower ? [207, 24, 24] : [0, 0, 0];
    // The shorter outer edges on the first row reproduce the rounded corners.
    fill(seat, x + 1, y + 0.4, w - 2, 1.8, border);
    fill(seat, x, y + 1.4, w, h - 2.5, border);
    fill(seat, x + 1, y + 2.2, w - 2, h - 4, backed ? [84, 158, 48] : [247, 247, 245]);
    const [cx, cy] = position(x + w / 2, y + h / 2, seat);
    boxes.push({ cx, cy, rotation: rotations[seat], code, backed });
  }

  for (const seat of Object.keys(rotations)) {
    fill(seat, 35, 701, 666, 49, background);
    // Unlocked ordinary cards must never be counted among exposed melds.
    draw(seat, 370, 'S', { full: true });
    draw(seat, 399, 'P', { full: true });
    draw(seat, 428, 'unknown', { full: true, backed: true });
  }
  const read = () => readPracticeMelds({ width, height, rgb }, board, {
    matchTile(_frame, rect, { rotation }) {
      const x = rect.x + rect.width / 2;
      const y = rect.y + rect.height / 2;
      const sample = boxes.find(box => box.rotation === rotation && Math.hypot(box.cx - x, box.cy - y) < 2.1 * scale);
      assert.ok(!sample?.backed, 'tile backs must never be submitted to the face matcher');
      return sample?.code ? { tile: sample.code } : null;
    },
  });
  return { board, width, height, rgb, fill, draw, read };
}

test('reads eight flowers in the local row below the main rack', () => {
  const expected = Array.from({ length: 8 }, (_, index) => `flower-${index + 1}`);
  for (const scale of [1, 1.25]) {
    const fixture = rackFixture(scale);
    expected.forEach((tile, index) => fixture.draw('bottom', 35 + 23.6875 * index, tile, { flower: true, flowerRow: true }));
    assert.deepEqual(fixture.read().bottom.flowers, expected);
    assert.deepEqual(fixture.read().right.flowers, []);
  }
});

test('reads flowers and separate groups in all four orientations across board scales and rack themes', () => {
  const flowers = ['flower-1', 'flower-2', 'flower-8'];
  const groups = [['1p', '2p', '3p'], ['C', 'C', 'C'], ['5m', '5m', '5m', null]];
  for (const [scale, palette] of [[1, [216, 217, 197]], [0.8, [207, 215, 230]], [1.25, [245, 240, 220]]]) {
    const fixture = rackFixture(scale, palette);
    for (const seat of Object.keys(rotations)) {
      fixture.draw(seat, 109, flowers[0], { flower: true });
      fixture.draw(seat, 132, flowers[1], { flower: true });
      fixture.draw(seat, 159, flowers[2], { full: true, flower: true });
      let x = 193;
      for (const group of groups) {
        for (const code of group) {
          fixture.draw(seat, x, code, { backed: code === null });
          x += 22.6875;
        }
        x += 4;
      }
    }
    for (const result of Object.values(fixture.read())) {
      assert.deepEqual(result.melds, groups, `melds at ${scale}`);
      assert.deepEqual(result.flowers, flowers, `flowers at ${scale}`);
      assert.equal(result.meldCountReliable, true);
      assert.equal(result.flowerCountReliable, true);
      assert.equal(result.meldSlots[2][3].backed, true);
      assert.ok(result.flowerSlots.every(slot => slot.bounds.width > 0 && slot.bounds.height > 0));
    }
  }
});

test('distinguishes a clean empty rack, a blocked rack, a partial group, and unknown faces', () => {
  const fixture = rackFixture();
  fixture.fill('right', 35, 701, 666, 49, [78, 90, 87]);
  fixture.draw('top', 211, 'E');
  fixture.draw('top', 234, 'E');
  fixture.draw('left', 211, 'S');
  fixture.draw('left', 234, null);
  fixture.draw('left', 257, 'E');
  const { bottom, right, top, left } = fixture.read();
  assert.deepEqual(bottom.melds, []);
  assert.deepEqual(bottom.flowers, []);
  assert.equal(right.melds, null);
  assert.equal(right.flowers, null);
  assert.equal(top.meldCountReliable, false);
  assert.equal(top.melds, null);
  assert.equal(top.meldSlots[0].length, 2);
  assert.equal(left.meldCountReliable, true);
  assert.deepEqual(left.melds, [['S', null, 'E']]);
  assert.equal(left.meldSlots[0][1].backed, false);
});

test('recognizes the green cap on shifted concealed-kong faces in every orientation', () => {
  const fixture = rackFixture();
  for (const seat of Object.keys(rotations)) {
    for (let index = 0; index < 4; index++) {
      const x = 169 + 22.6875 * index;
      fixture.draw(seat, x, 'S');
      fixture.fill(seat, x + 1, 708.55, 19.688, 5, [50, 120, 50]);
    }
  }
  for (const exposure of Object.values(fixture.read())) {
    assert.deepEqual(exposure.melds, [[null, null, null, null]]);
    assert.ok(exposure.meldSlots[0].every(slot => slot.backed));
  }
});

test('recognizes an auto-play concealed kong even when the rack is first observed after discard', () => {
  const chow = ['6m', '5m', '7m'];
  const before = { groups: [chow],
    hand: ['2s', '3s', '4s', '4s', '5s', '6s', '8s', '1m', '3m', '8m', 'S', 'S', 'S'] };
  const hand = ['2s', '3s', '4s', '4s', '5s', '6s', '8s', '8s', '1m', '3m'];
  const groups = [chow, [null, null, null, null]];
  const slots = [[], Array.from({ length: 4 }, () => ({ backed: true }))];
  assert.deepEqual(observedAutomaticOwnKong(before, hand, groups, slots),
    { index: 1, tile: 'S', kongKind: 'concealed' });
  assert.equal(observedAutomaticOwnKong(before, hand, groups, [[], []]), null);
  assert.equal(observedAutomaticOwnKong(before, [...hand.slice(0, -1), 'F'], groups, slots), null);
});

test('keeps visible flowers when badges interrupt the rack scan, but rejects an isolated top rim', () => {
  const fixture = rackFixture();
  fixture.draw('bottom', 99, 'flower-4', { flower: true });
  fixture.draw('bottom', 122, 'flower-6', { flower: true });
  fixture.fill('bottom', 148, 705, 112, 1, [255, 218, 117]);
  const { bottom } = fixture.read();
  assert.deepEqual(bottom.flowers, ['flower-4', 'flower-6']);
  assert.equal(bottom.flowerCountReliable, true);

  fixture.fill('bottom', 35, 705, 666, 45, [78, 90, 87]);
  const covered = fixture.read().bottom;
  assert.equal(covered.flowers, null);
  assert.equal(covered.flowerCountReliable, false);
});

test('uses the opposite rim to recognize an ink-heavy tile between two other meld faces', () => {
  const fixture = rackFixture();
  for (const x of [169, 192, 215]) fixture.draw('right', x, '9s');
  fixture.fill('right', 193, 709, 20, 25, [80, 140, 207]);
  fixture.fill('right', 196, 724, 14, 2, [247, 247, 245]);
  const { right } = fixture.read();
  assert.deepEqual(right.melds, [['9s', '9s', '9s']]);
  assert.equal(right.meldSlots[0][1].source, 'atlas');
});

test('keeps flowers across a wide badge and ignores an edge over a taller concealed tile', () => {
  const fixture = rackFixture();
  fixture.draw('bottom', 99, 'flower-5', { flower: true });
  fixture.draw('bottom', 122, 'flower-7', { flower: true });
  fixture.draw('bottom', 145, 'flower-8', { flower: true });
  fixture.fill('bottom', 184, 704, 64, 6, [100, 145, 182]);
  fixture.fill('bottom', 269, 705, 42, 1, [100, 145, 182]);
  fixture.fill('bottom', 265, 706, 21, 2, [20, 22, 30]);
  fixture.draw('bottom', 262, '2p', { full: true });
  const { bottom } = fixture.read();
  assert.deepEqual(bottom.flowers, ['flower-5', 'flower-7', 'flower-8']);
  assert.deepEqual(bottom.melds, []);
});

test('records unique meld-shape deductions separately from raw matches and never completes a backed tile', () => {
  const fixture = rackFixture();
  fixture.draw('bottom', 168, '1m');
  fixture.draw('bottom', 191, null);
  fixture.draw('bottom', 214, '3m');
  fixture.draw('bottom', 241, null);
  fixture.draw('bottom', 264, '7s');
  fixture.draw('bottom', 287, '7s');
  fixture.draw('bottom', 314, '2p');
  fixture.draw('bottom', 337, '2p');
  fixture.draw('bottom', 360, null, { backed: true });
  const { bottom } = fixture.read();
  assert.deepEqual(bottom.melds, [['1m', '2m', '3m'], ['7s', '7s', '7s'], ['2p', '2p', null]]);
  assert.equal(bottom.meldSlots[0][0].source, 'atlas');
  assert.equal(bottom.meldSlots[0][1].source, 'meld-shape');
  assert.equal(bottom.meldSlots[1][0].source, 'meld-shape');
  assert.equal(bottom.meldSlots[2][2].source, 'back');
});

test('an invalid or truncated crop returns no supported rack or flower count', () => {
  const { width, height, rgb, board } = rackFixture();
  for (const invalid of [{ ...board, x: -1 }, { ...board, height: 500 }, { ...board, width: width + 4 }, null]) {
    const result = readPracticeMelds({ width, height, rgb }, invalid);
    assert.ok(Object.values(result).every(seat => seat.melds === null && seat.flowers === null));
  }
});

test('an unreadable older opponent meld does not hide a newly readable claim', () => {
  const activity = createPracticeSeatActivity();
  const unreadable = [null, null, null];
  const chow = ['5m', '6m', '7m'];
  const pung = ['5p', '5p', '5p'];
  const observe = (timeMs, melds) => activity.observe({
    table: {
      runId: 'run', matchId: 'match', roundId: 'round',
      state: { observation: 'table', seats: [{position: 'top', melds: null}] },
      source: { timeMs, frameIndex: timeMs / 200 },
    },
    frame: { geometry: { version: 'fixed' } },
    events: [],
    observedOpponentMelds: { top: melds },
  });
  observe(0, [unreadable]);
  observe(200, [unreadable]);
  observe(400, [unreadable, chow]);
  observe(600, [unreadable, chow]);
  observe(800, [unreadable, chow, pung]);
  observe(1000, [unreadable, chow, pung]);
  assert.deepEqual(activity.rows('top').map(({ kind, tiles, timeMs }) => [kind, tiles, timeMs]), [
    ['chi', chow, 400],
    ['peng', pung, 800],
  ]);
});
test('an opening concealed kong is attributed only after the new round is established', () => {
  const activity = createPracticeSeatActivity();
  const observe = (timeMs, roundId, observation, concealedOpponentKongs) => activity.observe({
    table: {
      runId: 'run', matchId: 'match', roundId,
      state: { observation, seats: [] },
      source: { timeMs, frameIndex: timeMs / 200 },
    },
    frame: { geometry: { version: 'fixed' } },
    events: [],
    concealedOpponentKongs,
  });
  observe(0, 'round-8', 'settlement');
  observe(200, 'round-8', 'table', { right: [0] });
  observe(400, 'round-8', 'table', { right: [0] });
  assert.deepEqual(activity.rows('right'), []);
  observe(600, 'round-9', 'table', { right: [0] });
  observe(800, 'round-9', 'table', { right: [0] });
  assert.deepEqual(activity.rows('right').map(({ roundId, kongKind }) => [roundId, kongKind]),
    [['round-9', 'concealed']]);
});
