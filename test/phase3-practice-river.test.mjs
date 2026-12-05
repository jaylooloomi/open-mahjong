import assert from 'node:assert/strict';
import test from 'node:test';
import { createPracticeRiverUpperFaceMatcher, practiceRiverSlots, readPracticeRiver } from '../src/phase3/practice-board.mjs';
import { majiangTaiwanSignatureSize, sampleRenderedMajiangTaiwanTile } from '../src/phase1/majiang-taiwan-tiles.mjs';
import { createPracticeRiverTracker } from '../src/phase3/practice-river.mjs';

const board = { x: 0, y: 0, width: 784, height: 784 };

test('a claim prompt can use a legible new discard despite a covered preceding slot', () => {
  const tracker = createPracticeRiverTracker(frame => frame.visible);
  const prefix = ['1s', '2s', '3s', '4s', '5s'];
  tracker.observe({ observedAtMs: 100, visible: { settled: prefix, tiles: [] } }, board, 'right');
  const tiles = [
    ...prefix.slice(0, -1).map(tile => ({ tile })),
    { tile: null, covered: true },
    { tile: '2m' },
  ].map((entry, index) => ({ ...entry, bounds: practiceRiverSlots(board, 6)[index] }));
  const result = tracker.observe({ observedAtMs: 400, visible: { settled: null, tiles, aligned: true } },
    board, 'right', { claimPrompt: true });
  assert.equal(result.fullyObserved, true);
  assert.deepEqual(result.faces, [...prefix, '2m']);
  const ambiguous = tracker.observe({ observedAtMs: 500,
    visible: { settled: null, tiles: tiles.map((entry, index) => index === 1 ? { ...entry, tile: '9s' } : entry), aligned: true } },
  board, 'right', { claimPrompt: true });
  assert.equal(ambiguous.fullyObserved, false);
});

test('a witnessed flight and matching landing survive an immediate claim', () => {
  const tracker = createPracticeRiverTracker(frame => frame.visible, undefined, 3);
  tracker.reset({ visibleEmptyRiver: true });
  const [landing] = practiceRiverSlots(board, 1);
  const observe = (observedAtMs, visible) => tracker.observe({ observedAtMs, visible }, board, 'bottom');
  const flight = observe(100, { settled: null, tiles: [{ tile: '4m', bounds: { ...landing, y: landing.y + 80 } }] });
  assert.deepEqual(flight.history, []);
  const settled = observe(300, { settled: ['4m'], tiles: [] });
  assert.deepEqual(settled.history, [{ tile: '4m', position: 'bottom' }]);
  assert.deepEqual(observe(400, { settled: [], tiles: [] }).history, settled.history);
});

test('new public meld corroborates a briefly visible discard', () => {
  const tracker = createPracticeRiverTracker(frame => frame.visible, undefined, 3);
  tracker.reset({ visibleEmptyRiver: true });
  const observe = (observedAtMs, settled, newClaims = []) =>
    tracker.observe({ observedAtMs, visible: { settled, tiles: [] } }, board, 'right', { newClaims });
  observe(0, []);
  assert.deepEqual(observe(100, ['2m']).history, []);
  assert.deepEqual(observe(300, [], [{ position: 'top', tiles: ['2m', '2m', '2m'] }]).history,
    [{ tile: '2m', position: 'right' }]);
});

test('a visible claim attributes the replacement tail to the claimant after a capture delay', () => {
  const tracker = createPracticeRiverTracker(frame => frame.visible, undefined, 3);
  tracker.reset({ visibleEmptyRiver: true });
  const observe = (observedAtMs, settled, activeSeat, newClaims = []) =>
    tracker.observe({ observedAtMs, visible: { settled, tiles: [] } }, board, activeSeat, { newClaims });
  observe(0, [], 'top');
  for (const time of [200, 400, 600]) observe(time, ['8p'], 'top');
  observe(2200, null, 'left', [{ position: 'left', tiles: ['8p', '8p', '8p'] }]);
  for (const time of [3585, 3765]) observe(time, ['1p'], 'left');
  assert.deepEqual(observe(3945, ['1p'], 'left').history, [
    { tile: '8p', position: 'top' }, { tile: '1p', position: 'left' },
  ]);
});

test('a separately visible same-face discard survives a claim without a readable extra slot', () => {
  const tracker = createPracticeRiverTracker(frame => frame.visible, undefined, 3);
  tracker.reset({ visibleEmptyRiver: true });
  const observe = (observedAtMs, activeSeat, visible, newClaims = []) =>
    tracker.observe({ observedAtMs, visible: { tiles: [], ...visible } }, board, activeSeat, { newClaims });
  observe(0, 'left', { settled: [] });
  observe(200, 'left', { settled: ['8m'] });
  observe(400, 'left', { settled: ['8m'] });
  const [slot] = practiceRiverSlots(board, 1);
  const flight = { tile: '8m', position: 'bottom', count: 1, aligned: 0, layout: 'legacy',
    bounds: { ...slot, y: slot.y + 100 } };
  observe(800, 'bottom', { settled: null, findFlight: () => flight });
  observe(1150, 'bottom', { settled: ['8m'] });
  assert.deepEqual(observe(2650, 'right', { settled: ['8m'] },
    [{ position: 'right', tiles: ['7m', '8m', '9m'] }]).history, [
    { tile: '8m', position: 'left' }, { tile: '8m', position: 'bottom' },
  ]);
});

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

test('a 43-tile archived river follows the stretched 21, 20 and 2 card layout', () => {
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

test('the compact river preserves discard order across row wraps at normal and 125% scale', () => {
  for (const scale of [1, 1.25]) {
    const scaledBoard = { ...board, width: board.width * scale, height: board.height * scale };
    for (const lengths of [[21], [21, 1], [21, 20], [21, 20, 2], [21, 20, 20, 4]]) {
      const count = lengths.reduce((sum, length) => sum + length, 0);
      const slots = practiceRiverSlots(scaledBoard, count, 'compact');
      const faces = slots.map((_, index) => ['2m', '3s', '7p'][index % 3]);
      const rows = [...new Set(slots.map(slot => slot.y))];
      assert.deepEqual(rows.map(y => slots.filter(slot => slot.y === y).length), lengths);
      assert.ok(rows.slice(1).every((y, index) => Math.abs((y - rows[index]) / scale - 45.828125) < 0.02));
      const frame = { ...scaledBoard, rgb: Buffer.alloc(scaledBoard.width * scaledBoard.height * 3, 60) };
      slots.forEach(slot => tile(frame, slot));
      const read = readPracticeRiver(frame, scaledBoard, (_frame, bounds) => {
        const index = slots.findIndex(slot => Math.abs(slot.x - bounds.x) < 1 && Math.abs(slot.y - bounds.y) < 1);
        return index >= 0 ? { tile: faces[index] } : null;
      });
      assert.equal(read.aligned, true);
      assert.deepEqual(read.settled, faces);
    }
  }
});

test('a shifted tail needs the actual edge crop to corroborate its face at the final position', () => {
  const row = practiceRiverSlots(board, 8);
  const tail = row.at(-1);
  function readWithOffset(offset, wrongAtGrid = false) {
    const frame = { ...board, rgb: Buffer.alloc(board.width * board.height * 3, 60) };
    row.slice(0, -1).forEach(slot => tile(frame, slot));
    const shifted = { ...tail, y: tail.y + offset };
    tile(frame, shifted, [248, 246, 240]);
    // The top border lies between the rounded corners, one row above the side edges.
    for (const x of [shifted.x, Math.round(shifted.x + shifted.width) - 1]) paint(frame, x, shifted.y, 1, 1, [60, 60, 60]);
    const match = (_frame, bounds) => Math.abs(bounds.x - tail.x) >= 2 ? { tile: 'E' } :
      { tile: wrongAtGrid && Math.abs(bounds.y - tail.y) < 1 ? 'S' : 'W' };
    return readPracticeRiver(frame, board, match);
  }
  assert.equal(readWithOffset(-3, true).settled, null);
  assert.deepEqual(readWithOffset(-3).settled, [...Array(7).fill('E'), 'W']);
  assert.deepEqual(readWithOffset(0).settled, [...Array(7).fill('E'), 'W']);
});

test('reads the white-dragon top join and both rails while a call plaque covers its lower art', () => {
  const frame = { ...board, rgb: Buffer.alloc(board.width * board.height * 3, 60) };
  const bounds = practiceRiverSlots(board, 1)[0];
  tile(frame, bounds, [249, 246, 240]);
  const { x, y } = bounds;
  const blue = [6, 26, 160];
  paint(frame, x + 6, y + 6, 18, 3, blue);
  paint(frame, x + 6, y + 7, 4, 12, blue);
  paint(frame, x + 22, y + 7, 3, 12, blue);
  paint(frame, x - 2, y + 20, 55, 23, [240, 238, 222]);
  assert.deepEqual(readPracticeRiver(frame, board, () => null).settled, ['P']);
  paint(frame, x + 22, y + 9, 3, 11, [249, 246, 240]);
  assert.ok(!readPracticeRiver(frame, board, () => null).settled?.includes('P'));
});

test('a visible call plaque allows distinctive upper artwork and rejects ambiguous or unoccluded partial matches', () => {
  const frame = { ...board, rgb: Buffer.alloc(board.width * board.height * 3, 60) };
  const bounds = practiceRiverSlots(board, 1)[0];
  const { x, y } = bounds;
  tile(frame, bounds, [249, 246, 240]);
  paint(frame, x + 13, y + 4, 10, 11, [10, 27, 165]);
  paint(frame, x + 3, y + 3, 4, 7, [201, 20, 22]);
  const six = sampleRenderedMajiangTaiwanTile(frame, bounds);
  const other = { ...frame, rgb: Buffer.from(frame.rgb) };
  paint(other, x + 13, y + 4, 10, 11, [249, 246, 240]);
  paint(other, x + 3, y + 9, 9, 6, [10, 27, 165]);
  const seven = sampleRenderedMajiangTaiwanTile(other, bounds);
  const match = createPracticeRiverUpperFaceMatcher({ ...majiangTaiwanSignatureSize, signatures: { '6m': six, '7m': seven } });
  assert.equal(match(frame, bounds), null);

  paint(frame, x + 5, y + 20, 54, 20, [255, 255, 255]);
  paint(frame, x + 9, y + 20, 50, 1, [70, 0, 70]);
  assert.equal(match(frame, bounds), '6m');
  const ambiguous = createPracticeRiverUpperFaceMatcher({ ...majiangTaiwanSignatureSize, signatures: { '6m': six, '7m': six } });
  assert.equal(ambiguous(frame, bounds), null);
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

test('a delayed aligned append preserves the actor across an unchanged public board', () => {
  for (const sameVisiblePublicGroups of [true, false]) {
    const tracker = createPracticeRiverTracker(frame => frame.visible, undefined, 3);
    tracker.reset({ visibleEmptyRiver: true });
    const see = (observedAtMs, activeSeat, settled, tiles = []) => tracker.observe(
      { observedAtMs, visible: { settled, tiles } }, board, activeSeat, { sameVisiblePublicGroups });
    see(0, 'top', []);
    see(200, 'top', ['2m']);
    see(400, 'top', ['2m']);
    see(600, 'left', null, [{ tile: '2m', bounds: practiceRiverSlots(board, 1)[0] }]);
    see(1720, 'left', ['2m', 'W']);
    const result = see(1920, 'left', ['2m', 'W']);
    assert.equal(result.history.some(entry => entry.tile === 'W' && entry.position === 'left'), sameVisiblePublicGroups);
  }
});

test('one obstructed frame between river reads preserves the actor of a clear append', () => {
  const tracker = createPracticeRiverTracker(frame => frame.visible);
  const see = (observedAtMs, activeSeat, settled, tiles = []) =>
    tracker.observe({ observedAtMs, visible: { settled, tiles } }, board, activeSeat);
  see(0, 'top', []);
  see(200, 'top', ['S']);
  see(400, 'left', null, [{ tile: 'S', bounds: practiceRiverSlots(board, 1)[0] }]);
  see(600, 'left', null);
  assert.deepEqual(see(800, 'left', ['S', 'N']).history.at(-1), { tile: 'N', position: 'left' });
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

test('a small overlap does not lose one flight when the earlier tail has a visible matching face', () => {
  const river = createPracticeRiverTracker(frame => frame.visible);
  const see = (visible, observedAtMs, seat) => river.observe({ visible, observedAtMs }, board, seat);
  // Existing cold-joined tiles remain unattributed. Only freshly observed
  // flights enter the ledger even when their final placement is not sampled.
  see({ tiles: [], settled: ['S', '4s', '3m'] }, 10, 'top');
  const fly = (position, tile, count, aligned, tailAnchored) => ({ tiles: [], settled: null,
    findFlight: () => ({ position, tile, count, aligned, tailAnchored }) });
  see(fly('top', 'N', 4, 3, true), 75, 'top');
  see(fly('left', '1m', 5, 3, true), 180, 'left');
  const final = see({ tiles: [], settled: ['S', '4s', '3m', 'N', '1m'] }, 260, 'bottom');
  assert.deepEqual(final.partialOrdered.map(slot => slot.position), [null, null, null, 'top', 'left']);
});

test('history records a flight once, retains a claimed discard, and accepts repeated faces in later events', () => {
  const river = createPracticeRiverTracker(frame => frame.visible);
  const see = (visible, observedAtMs, seat) => river.observe({ visible, observedAtMs }, board, seat);
  const settled = tiles => ({ tiles: [], settled: tiles });
  river.reset();
  assert.equal(see(settled([]), 0, 'bottom').historyComplete, true);
  const bounds = practiceRiverSlots(board, 1)[0];
  const flying = { tiles: [{ tile: 'E', bounds: { ...bounds, y: bounds.y + 40 } }], settled: null };
  const first = [{ tile: 'E', position: 'bottom' }];
  assert.deepEqual(see(flying, 50, 'bottom').history, first);
  assert.deepEqual(see(flying, 100, 'bottom').history, first);
  assert.deepEqual(see(settled(['E']), 350, 'bottom').history, first);
  assert.deepEqual(see(settled([]), 440, 'right').history, first);
  const repeated = see(settled(['E']), 540, 'right');
  assert.equal(repeated.historyComplete, true);
  assert.deepEqual(repeated.history, [...first, { tile: 'E', position: 'right' }]);
});

test('history excludes cold-joined cards and marks a gap when fresh visible ownership is not established', () => {
  const river = createPracticeRiverTracker(frame => ({ tiles: [], settled: frame.visible }));
  const see = (visible, observedAtMs, seat) => river.observe({ visible, observedAtMs }, board, seat);
  const coldJoined = see(['P'], 10, 'right');
  assert.deepEqual(coldJoined.history, []);
  assert.deepEqual(coldJoined.faces, ['P']);
  assert.equal(coldJoined.fullyObserved, true);
  assert.equal(coldJoined.ordered, null);
  assert.equal(see(['P'], 50, 'right').historyComplete, false);
  assert.deepEqual(see(['P', '2m'], 100, 'right').history, [{ tile: '2m', position: 'right' }]);
  river.reset();
  assert.equal(see([], 200, 'top').historyComplete, true);
  const missing = see(['5p'], 350, 'bottom');
  assert.equal(missing.historyComplete, false);
  assert.deepEqual(missing.history, []);
});

test('a temporary centered subset during a witnessed flight does not erase an unseen claim replacement', () => {
  const river = createPracticeRiverTracker(frame => frame.visible);
  const see = (visible, observedAtMs, seat) => river.observe({ visible, observedAtMs }, board, seat);
  const settled = tiles => ({ tiles: [], settled: tiles });
  river.reset();
  see(settled([]), 0, 'bottom');
  see(settled(['S']), 100, 'bottom');
  see(settled(['S', '4s']), 200, 'bottom');
  see(settled(['S', '4s', 'C']), 300, 'bottom');
  const crossing = { tiles: [], settled: null, findFlight: () => ({ tile: 'F', position: 'left', count: 3, aligned: 2 }) };
  see(crossing, 450, 'left');
  const covered = see(settled(['S']), 500, 'left');
  assert.equal(covered.faces, null);
  assert.equal(covered.historyComplete, true);
  const finished = see(settled(['S', '4s', 'F']), 610, 'left');
  assert.deepEqual(finished.history, ['S', '4s', 'C', 'F'].map((tile, i) => ({ tile, position: i === 3 ? 'left' : 'bottom' })));
  assert.equal(finished.historyComplete, true);
});

test('the first short overlapping frame cannot shrink the previously confirmed river by two cards', () => {
  const river = createPracticeRiverTracker(frame => ({ tiles: frame.visible.map(tile => ({ tile })), settled: frame.visible }));
  const see = (visible, observedAtMs, seat) => river.observe({ visible, observedAtMs }, board, seat);
  river.reset();
  see([], 0, 'top');
  see(['S'], 60, 'top');
  see(['S', '4s'], 100, 'top');
  see(['S', '4s', '6p'], 150, 'top');
  const crossing = see(['4s'], 400, 'left');
  assert.equal(crossing.faces, null);
  assert.equal(crossing.history.length, 3);
  const trueRow = see(['S', '4s', '7p'], 500, 'left');
  assert.equal(trueRow.historyComplete, true);
  assert.deepEqual(trueRow.history.at(-1), { tile: '7p', position: 'left' });
  assert.equal(trueRow.history.length, 4);
});

test('a miscentered subset one tile shorter cannot erase the known river', () => {
  const river = createPracticeRiverTracker(frame => ({ tiles: frame.visible.map(tile => ({ tile })), settled: frame.visible }));
  const see = (visible, observedAtMs, seat) => river.observe({ visible, observedAtMs }, board, seat);
  river.reset();
  see([], 0, 'top');
  see(['S'], 60, 'top');
  see(['S', '4s'], 100, 'top');
  see(['S', '4s', '6p'], 150, 'top');
  const crossing = see(['4s', '6p'], 400, 'left');
  assert.equal(crossing.faces, null);
  assert.equal(crossing.historyComplete, true);
  const landed = see(['S', '4s', '6p', '9p'], 500, 'left');
  assert.deepEqual(landed.history.at(-1), { tile: '9p', position: 'left' });
  assert.equal(landed.historyComplete, true);
});

test('a call plaque may hide a previously seen face during a confirmed tail replacement', () => {
  const oldFaces = ['E', '3s', '5m', '2p', 'F', '6m'];
  const obscuredFaces = ['E', null, '5m', '2p', 'F', '2m'];
  const makeReadout = (faces, covered) => ({
    settled: covered === undefined ? faces : null,
    aligned: true,
    tiles: practiceRiverSlots(board, faces.length).map((bounds, index) => ({
      bounds, tile: faces[index], covered: index === covered,
    })),
  });
  const settled = faces => makeReadout(faces);
  function replace(faces, covered, observerSeat, atMs = 380) {
    const river = createPracticeRiverTracker(frame => frame.visible);
    const see = (visible, observedAtMs, seat) => river.observe({ visible, observedAtMs }, board, seat);
    river.reset();
    for (let n = 0; n <= oldFaces.length; n++) see(settled(oldFaces.slice(0, n)), n * 40, 'top');
    see(settled(oldFaces), 300, 'left');
    return see(makeReadout(faces, covered), atMs, observerSeat);
  }
  const replacement = replace(obscuredFaces, 1, 'left');
  assert.deepEqual(replacement.faces, ['E', '3s', '5m', '2p', 'F', '2m']);
  assert.equal(replacement.fullyObserved, false);
  assert.deepEqual(replacement.history.at(-1), { tile: '2m', position: 'left' });
  assert.equal(replacement.historyComplete, true);

  const conflicting = ['E', null, '9m', '2p', 'F', '2m'];
  const unknownTail = ['E', null, '5m', '2p', 'F', null];
  for (const [faces, covered, seat, time] of [
    [obscuredFaces, 0, 'left'],
    [obscuredFaces, 1, 'right'],
    [obscuredFaces, 1, 'left', 900],
    [conflicting, 1, 'left'],
    [unknownTail, 1, 'left'],
  ]) {
    const uncertain = replace(faces, covered, seat, time);
    assert.equal(uncertain.faces, null);
    assert.equal(uncertain.history.length, oldFaces.length);
  }
});

test('an older card under a crossing ray stays tentative until the new card becomes visible', () => {
  const river = createPracticeRiverTracker(frame => frame.visible);
  const see = (visible, observedAtMs, seat) => river.observe({ visible, observedAtMs }, board, seat);
  const settled = tiles => ({ tiles: [], settled: tiles });
  river.reset();
  see(settled([]), 0, 'top');
  see(settled(['S']), 60, 'top');
  see(settled(['S', '4s']), 100, 'top');
  const [first] = practiceRiverSlots(board, 3);
  const crossing = { tiles: [{ tile: 'S', bounds: first }], settled: null, findFlight: () => ({ tile: '4s', position: 'left',
    count: 3, aligned: 2, bounds: { ...first, x: first.x + 8 } }) };
  const tentative = see(crossing, 200, 'left');
  assert.equal(tentative.historyComplete, false);
  assert.deepEqual(tentative.history.map(slot => slot.tile), ['S', '4s']);
  const trueRow = see(settled(['S', '4s', '6s']), 260, 'left');
  assert.equal(trueRow.historyComplete, true);
  assert.deepEqual(trueRow.history.map(slot => slot.tile), ['S', '4s', '6s']);
  assert.equal(trueRow.history.at(-1).position, 'left');
});

test('a vertical crossing still publishes when its tile contour is separated from the stationary row', () => {
  const river = createPracticeRiverTracker(frame => frame.visible);
  const see = (visible, observedAtMs, seat) => river.observe({ visible, observedAtMs }, board, seat);
  river.reset();
  see({ tiles: [], settled: [] }, 0, 'top');
  see({ tiles: [], settled: ['S'] }, 100, 'top');
  const bounds = practiceRiverSlots(board, 2).at(-1);
  const crossing = { tiles: [], settled: null, findFlight: () => ({ tile: '8p', position: 'top',
    count: 2, aligned: 1, bounds: { ...bounds, y: bounds.y - 11 } }) };
  const flying = see(crossing, 180, 'top');
  assert.equal(flying.historyComplete, true);
  assert.deepEqual(flying.history.map(slot => slot.tile), ['S', '8p']);
  const claimed = see({ tiles: [], settled: ['S'] }, 350, 'right');
  assert.deepEqual(claimed.history, flying.history);
});

test('a confirmed flying tile is not counted again when the fixed grid misreads its landing', () => {
  const river = createPracticeRiverTracker(frame => frame.visible);
  const see = (visible, observedAtMs, seat = 'top') => river.observe({ visible, observedAtMs }, board, seat);
  const settled = faces => ({ tiles: [], settled: faces });
  river.reset();
  see(settled([]), 0);
  see(settled(['E']), 60);
  const [previous, incoming] = practiceRiverSlots(board, 2);
  const flight = { tiles: [{ tile: 'E', bounds: previous }, { tile: 'W', bounds: { ...incoming, y: incoming.y - 70 } }],
    settled: null };
  const started = see(flight, 130);
  assert.deepEqual(started.history.at(-1), { tile: 'W', position: 'top' });

  const unaligned = see(settled(['E', 'S']), 180);
  assert.equal(unaligned.faces, null);
  assert.deepEqual(unaligned.history, started.history);
  const landed = see(settled(['E', 'W']), 230);
  assert.deepEqual(landed.faces, ['E', 'W']);
  assert.deepEqual(landed.history, started.history);
  see(settled(['E', 'W']), 280, 'left');
  assert.deepEqual(see(settled(['E', 'S']), 330, 'left').history.at(-1), { tile: 'S', position: 'left' });
});

test('a clear append under a new active seat can be attributed when a known previous discard and new draw bracket it', () => {
  function observeSwitch({ direction, first = 'right', next = 'top', wall = 3, oldWall = 4,
    atMs = 180, confirmPrevious = true, sameVisiblePublicGroups = false, samePublicShapes = false, addedFlowers = 0 } = {}) {
    const river = createPracticeRiverTracker(frame => ({ tiles: [], settled: frame.visible }), direction);
    const see = (visible, observedAtMs, seat, observedWall) =>
      river.observe({ visible, observedAtMs }, board, seat, { observedWall, sameVisiblePublicGroups, samePublicShapes, addedFlowers });
    river.reset();
    see([], 0, confirmPrevious ? first : 'bottom', oldWall);
    see(['1p'], 60, first, oldWall);
    see(['1p'], 100, first, oldWall);
    return see(['1p', '5s'], atMs, next, wall);
  }
  const proven = observeSwitch();
  assert.deepEqual(proven.history.at(-1), { tile: '5s', position: 'top' });
  assert.equal(proven.historyComplete, true);
  assert.deepEqual(observeSwitch({ direction: 'clockwise', first: 'right', next: 'bottom' }).history.at(-1),
    { tile: '5s', position: 'bottom' });
  const comparable = { wall: null, oldWall: null, atMs: 520 };
  assert.deepEqual(observeSwitch({ ...comparable, sameVisiblePublicGroups: true }).history.at(-1),
    { tile: '5s', position: 'top' });
  assert.deepEqual(observeSwitch({ ...comparable, samePublicShapes: true }).history.at(-1),
    { tile: '5s', position: 'top' });
  assert.equal(observeSwitch({ ...comparable, samePublicShapes: true, atMs: 600 }).history
    .some(entry => entry.tile === '5s'), false);
  assert.deepEqual(observeSwitch({ atMs: 370, sameVisiblePublicGroups: true }).history.at(-1),
    { tile: '5s', position: 'top' });
  for (const input of [{ ...comparable, addedFlowers: 1 }, { wall: 2, addedFlowers: 1, atMs: 360 }]) {
    assert.deepEqual(observeSwitch(input).history.at(-1), { tile: '5s', position: 'top' });
  }
  for (const input of [{ wall: 4 }, { wall: 2 }, { wall: null }, { confirmPrevious: false },
    { next: 'left' }, { atMs: 340 }, comparable, { ...comparable, atMs: 600, sameVisiblePublicGroups: true },
    { wall: 3, addedFlowers: 1, atMs: 360 }]) {
    const ambiguous = observeSwitch(input);
    assert.equal(ambiguous.history.some(entry => entry.tile === '5s'), false);
    assert.equal(ambiguous.historyComplete, false);
  }
});

test('a brief gap in the active nameplate preserves the preceding confirmed discard', () => {
  const tracker = createPracticeRiverTracker(frame => frame.visible, 'counterclockwise', 3);
  const see = (observedAtMs, seat, settled, sameVisiblePublicGroups = true) =>
    tracker.observe({ observedAtMs, visible: { settled, tiles: [] } }, board, seat, { sameVisiblePublicGroups });
  see(0, 'left', []);
  see(260, 'left', ['3p']);
  assert.deepEqual(see(520, 'left', ['3p']).history, [{ tile: '3p', position: 'left' }]);
  see(780, null, ['3p']);
  see(1040, 'bottom', ['3p', 'E']);
  assert.deepEqual(see(1300, 'bottom', ['3p', 'E']).history, [
    { tile: '3p', position: 'left' }, { tile: 'E', position: 'bottom' },
  ]);
});

test('a repeated landed append is attributed once a new public meld removes it', () => {
  const tracker = createPracticeRiverTracker(frame => frame.visible, 'counterclockwise', 3);
  const see = (time, seat, settled, newClaims = []) => tracker.observe(
    { observedAtMs: time, visible: { settled, tiles: [] } }, board, seat, { newClaims });
  see(0, 'top', []);
  see(260, 'top', ['7s']);
  see(520, 'top', ['7s']);
  see(780, 'left', ['7s', '3s']);
  assert.equal(see(1040, 'left', ['7s', '3s']).history.length, 1);
  see(1300, 'right', null, [{ position: 'right', tiles: ['3s', '3s', '3s'] }]);
  assert.deepEqual(see(1560, 'right', ['7s', '6s']).history, [
    { tile: '7s', position: 'top' }, { tile: '3s', position: 'left' },
  ]);
});

test('a visibly empty new table can receive a first discard straight from its flight', () => {
  const bounds = practiceRiverSlots(board, 1)[0];
  const flight = { tiles: [{ tile: 'E', bounds: { ...bounds, y: bounds.y + 80 } }], settled: null };
  const river = createPracticeRiverTracker(frame => frame.visible);
  river.reset();
  assert.deepEqual(river.observe({ visible: flight, observedAtMs: 40 }, board, 'bottom').history, []);
  river.reset({ visibleEmptyRiver: true });
  assert.deepEqual(river.observe({ visible: flight, observedAtMs: 40 }, board, 'bottom').history,
    [{ tile: 'E', position: 'bottom' }]);
});

test('an apparent empty first row during a proven normal draw does not remove the first discard', () => {
  function replay({ wall = 60, groups = true, next = 'right', time = 210 } = {}) {
    const river = createPracticeRiverTracker(frame => ({ tiles: [], settled: frame.visible }));
    const see = (visible, observedAtMs, seat, observedWall, sameVisiblePublicGroups) =>
      river.observe({ visible, observedAtMs }, board, seat, { observedWall, sameVisiblePublicGroups });
    river.reset({ visibleEmptyRiver: true });
    see([], 0, 'bottom', 61, groups);
    see(['7s'], 110, 'bottom', 61, groups);
    const temporary = see([], time, next, wall, groups);
    return [temporary, see(['7s', 'W'], time + 170, next, wall, groups)];
  }
  const [recentered, landed] = replay();
  assert.equal(recentered.faces, null);
  assert.deepEqual(landed.history, [{ position: 'bottom', tile: '7s' }, { position: 'right', tile: 'W' }]);
  assert.equal(landed.historyComplete, true);
  for (const [cleared] of [replay({ wall: 61 }), replay({ wall: null }), replay({ groups: false }),
    replay({ next: 'top' }), replay({ time: 300 })]) {
    assert.deepEqual(cleared.faces, []);
  }
});

test('an anchored flight can be confirmed after a delayed frame with exact face and prefix', () => {
  const target = practiceRiverSlots(board, 3).at(-1);
  function seeLanding(faces, observedAtMs, aligned = 2, seat = 'bottom') {
    const river = createPracticeRiverTracker(frame => frame.visible);
    const see = (visible, time, seat) => river.observe({ visible, observedAtMs: time }, board, seat);
    river.reset();
    see({ tiles: [], settled: [] }, 0, 'top');
    see({ tiles: [], settled: ['E'] }, 40, 'top');
    see({ tiles: [], settled: ['E', 'S'] }, 80, 'top');
    const pending = see({ tiles: [], settled: null, findFlight: () => ({ position: 'left', tile: 'W',
      count: 3, aligned, tailAnchored: true, bounds: { ...target, x: target.x - 10 } }) }, 200, 'left');
    assert.equal(pending.history.length, 2);
    return see({ tiles: [], settled: faces }, observedAtMs, seat);
  }
  const confirmed = seeLanding(['E', 'S', 'W'], 1200);
  assert.deepEqual(confirmed.history.at(-1), { position: 'left', tile: 'W' });
  assert.equal(confirmed.historyComplete, true);
  assert.deepEqual(seeLanding(['E', 'S', 'W'], 1966, 2, 'left').history.at(-1), { position: 'left', tile: 'W' });
  for (const [faces, time, aligned] of [[['E', 'S', 'W'], 1600], [['E', 'S', 'N'], 1200],
    [['E', 'C', 'W'], 1200], [['E', 'S', 'W'], 1200, 0]]) {
    assert.equal(seeLanding(faces, time, aligned).history.length, 2);
  }
});

test('a confirmed flight stays in the known prefix across an unobserved landing', () => {
  const river = createPracticeRiverTracker(frame => frame.visible);
  const see = (visible, observedAtMs, seat) => river.observe({ visible, observedAtMs }, board, seat);
  const settled = faces => ({ tiles: [], settled: faces });
  river.reset();
  see(settled([]), 0, 'top');
  see(settled(['E']), 60, 'top');
  const [old, incoming] = practiceRiverSlots(board, 2);
  const flight = { tiles: [{ tile: 'E', bounds: old }, { tile: 'W', bounds: { ...incoming, y: incoming.y - 70 } }],
    settled: null };
  see(flight, 130, 'top');
  see({ tiles: [{ tile: 'E', bounds: old }], settled: null }, 1100, 'left');
  const next = see(settled(['E', 'W', 'N']), 1720, 'left');
  assert.deepEqual(next.history, [
    { tile: 'E', position: 'top' }, { tile: 'W', position: 'top' }, { tile: 'N', position: 'left' },
  ]);
  assert.equal(next.historyComplete, true);
});

test('a local rack change can label one clear new tail and may not label another identical face', () => {
  const river = createPracticeRiverTracker(frame => ({ tiles: [], settled: frame.visible }));
  const see = (visible, observedAtMs, seat, ownRackChange = null) =>
    river.observe({ visible, observedAtMs }, board, seat, { ownRackChange });
  river.reset();
  see([], 0, 'top');
  see(['1p'], 80, 'top');
  const discard = { kind: 'discard', observedAtMs: 500, tile: '5m' };
  see(['1p'], 500, 'bottom', discard);
  const matched = see(['1p', '5m'], 920, null, discard);
  assert.deepEqual(matched.history.at(-1), { tile: '5m', position: 'bottom' });
  const ambiguous = see(['1p', '5m', '5m'], 1020, null, discard);
  assert.deepEqual(ambiguous.history, matched.history);
  assert.equal(ambiguous.historyComplete, false);
});

test('local draw evidence identifies the previous seat only across a direct successor turn', () => {
  function seeDraw(before, direction, time) {
    const river = createPracticeRiverTracker(frame => ({ tiles: [], settled: frame.visible }), direction);
    const see = (visible, observedAtMs, seat, ownRackChange = null) =>
      river.observe({ visible, observedAtMs }, board, seat, { ownRackChange });
    river.reset();
    see([], 0, 'top');
    see(['1p'], 80, 'top');
    see(['1p'], 500, before);
    return see(['1p', '5m'], time, 'bottom', { kind: 'draw' });
  }
  assert.deepEqual(seeDraw('left', undefined, 1500).history.at(-1), { tile: '5m', position: 'left' });
  assert.deepEqual(seeDraw('right', 'clockwise', 1500).history.at(-1), { tile: '5m', position: 'right' });
  for (const [seat, direction, time] of [['right', undefined, 1500], ['top', undefined, 1500], ['left', undefined, 1900]]) {
    const ambiguous = seeDraw(seat, direction, time);
    assert.equal(ambiguous.history.length, 1);
    assert.equal(ambiguous.historyComplete, false);
  }
});

test('draw overlay compensation recovers a visible final flight without mutating the capture', () => {
  const one = practiceRiverSlots(board, 1)[0];
  const flying = { ...one, x: one.x + 57 };
  const river = createPracticeRiverTracker((frame, layout) => readPracticeRiver(frame, layout, (decoded, bounds) => {
    if (Math.abs(bounds.x - flying.x) > 2 || Math.abs(bounds.y - flying.y) > 2) return null;
    const offset = (Math.floor(bounds.y + 5) * decoded.width + Math.floor(bounds.x + 5)) * 3;
    return decoded.rgb[offset] > 220 ? { tile: 'F' } : null;
  }));
  const frame = { ...board, observedAtMs: 0, rgb: Buffer.alloc(board.width * board.height * 3, 60) };
  river.reset();
  river.observe(frame, board, 'right');
  tile(frame, flying, [249, 246, 240]);
  const slate = [14, 23, 27];
  for (let i = 0; i < frame.rgb.length; i++) frame.rgb[i] = Math.round(frame.rgb[i] * 0.298 + slate[i % 3] * 0.702);
  frame.observedAtMs = 200;
  const raw = Buffer.from(frame.rgb);
  const drawn = river.observe(frame, board, 'right', { drawOverlay: true });
  assert.deepEqual(drawn.history, [{ tile: 'F', position: 'right' }]);
  assert.equal(drawn.historyComplete, true);
  assert.deepEqual(frame.rgb, raw);
});

test('a draw overlay preserves a verified final tail when score text hides an older face', () => {
  const rgb = Buffer.alloc(board.width * board.height * 3);
  const settled = faces => ({ tiles: [], settled: faces });
  const obscured = faces => ({
    tiles: practiceRiverSlots(board, faces.length).map((bounds, index) => ({ bounds, tile: faces[index] })),
    settled: null,
    aligned: true,
  });
  const tracker = (active = 'right') => {
    const river = createPracticeRiverTracker(frame => frame.visible);
    const see = (visible, observedAtMs, seat, drawOverlay = false) =>
      river.observe({ ...board, rgb, visible, observedAtMs }, board, seat, { drawOverlay });
    river.reset();
    const tiles = ['E', '4m', '5m', '2p', 'F'];
    for (let n = 0; n <= tiles.length; n++) see(settled(tiles.slice(0, n)), n * 40, 'left');
    see(settled(tiles), 260, active);
    return see;
  };
  const hidden = ['E', null, '5m', '2p', 'F', 'F'];
  const see = tracker();
  const end = see(obscured(hidden), 310, 'right', true);
  assert.equal(end.faces, null);
  assert.equal(end.historyComplete, true);
  assert.equal(end.history.length, 6);
  assert.deepEqual(end.history.at(-1), { tile: 'F', position: 'right' });
  const held = see(obscured(hidden), 360, 'right', true);
  assert.equal(held.historyComplete, true);
  assert.deepEqual(held.history, end.history);

  for (const [before, faces] of [
    ['left', hidden],
    ['right', ['E', null, '9m', '2p', 'F', 'F']],
    ['right', ['E', null, '5m', '2p', null, 'F']],
    ['right', ['E', null, '5m', '2p', 'F', null]],
  ]) {
    const uncertain = tracker(before)(obscured(faces), 310, 'right', true);
    assert.equal(uncertain.historyComplete, false);
    assert.equal(uncertain.history.length, 5);
  }
});

test('a single obstructed incoming turn frame preserves attribution when the river next appends', () => {
  for (const [bridgeTime, groupsStable, expected, wall] of [[250, true, true], [250, true, true, 40], [250, false, false], [800, true, false]]) {
    const river = createPracticeRiverTracker(frame => ({ tiles: [], settled: frame.visible }), 'counterclockwise', 3);
    river.reset({ visibleEmptyRiver: true });
    const see = (time, seat, visible, stable = true, observedWall = null) =>
      river.observe({ observedAtMs: time, visible }, board, seat, { samePublicShapes: stable, observedWall });
    see(0, 'top', []);
    see(50, 'top', ['F']);
    see(100, 'top', ['F']);
    see(200, 'top', ['F'], true, wall);
    see(bridgeTime, 'left', null, groupsStable);
    see(bridgeTime + 230, 'left', ['F', '8m']);
    const output = see(bridgeTime + 460, 'left', ['F', '8m']);
    assert.equal(output.history.some(({ tile, position }) => tile === '8m' && position === 'left'), expected, JSON.stringify({bridgeTime, groupsStable}));
  }
});
test('a slower capture after the incoming seat appears preserves a strictly appended discard', () => {
  for (const [lag, stable, expected] of [[970, true, true], [1095, true, true], [970, false, false], [1300, true, false]]) {
    const river = createPracticeRiverTracker(frame => ({ tiles: [], settled: frame.visible }), 'counterclockwise', 3);
    river.reset({ visibleEmptyRiver: true });
    const see = (time, seat, visible, samePublicShapes = true) =>
      river.observe({ observedAtMs: time, visible }, board, seat, { samePublicShapes });
    see(0, 'top', []);
    see(50, 'top', ['3p']);
    see(150, 'top', ['3p']);
    see(250, 'left', null);
    const landing = see(250 + lag, 'left', ['3p', 'E'], stable);
    assert.equal(landing.history.some(entry => entry.tile === 'E'), false);
    const repeat = see(480 + lag, 'left', ['3p', 'E']);
    assert.equal(repeat.history.some(entry => entry.position === 'left' && entry.tile === 'E'), expected);
  }
});
