import assert from 'node:assert/strict';
import test from 'node:test';
import { locateTaiwanWebBoard, readTaiwanWebBoard } from '../src/phase1/majiang-taiwan-board.mjs';
import { recognizeMajiangTaiwanFrame } from '../src/phase1/majiang-taiwan-state.mjs';

function makeFrame() {
  const width = 810;
  const height = 815;
  const board = { x: 14, y: 29, width: 784, height: 784 };
  const rgb = Buffer.alloc(width * height * 3);
  const frame = { width, height, rgb };
  function paint(x, y, columns, rows, color) {
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < columns; i++) {
        rgb.writeUIntBE(color, ((board.y + y + j) * width + board.x + x + i) * 3, 3);
      }
    }
  }
  paint(4, 4, 8, 8, 0xaf19d3);
  paint(776, 776, 5, 5, 0x16be9f);
  return { frame, board, paint };
}

test('uses two visual anchors and resolves global discards by physical seat and visual order', () => {
  const { frame, board, paint } = makeFrame();
  assert.deepEqual(locateTaiwanWebBoard(frame), { ...board, turnDirection: 'counterclockwise' });
  paint(57, 620, 10, 8, 0xfb4eab);
  paint(222, 432, 6, 4, 0x00dce8);
  paint(252, 432, 6, 4, 0xfb4eab);
  const { activeSeat, ownEligible, rows, orderedDiscards } = readTaiwanWebBoard(frame, board,
    (_frame, bounds) => ({ tile: bounds.x === board.x + 220 ? '3m' : '4p' }));
  assert.equal(activeSeat, 'right');
  assert.equal(ownEligible, false);
  assert.deepEqual(rows, { bottom: ['3m'], left: [], top: [], right: ['4p'] });
  assert.deepEqual(orderedDiscards, [{ position: 'bottom', tile: '3m' }, { position: 'right', tile: '4p' }]);
  assert.equal(readTaiwanWebBoard(frame, board, () => null).orderedDiscards, null);
  paint(4, 4, 8, 8, 0xd319af);
  assert.deepEqual(locateTaiwanWebBoard(frame), { ...board, turnDirection: 'clockwise' });
  paint(776, 776, 5, 5, 0);
  assert.equal(locateTaiwanWebBoard(frame), null);
});

test('requires a clear own-turn marker and gives prompts and settlement priority', () => {
  const { frame, board, paint } = makeFrame();
  const read = () => readTaiwanWebBoard(frame, board, () => null);
  paint(57, 620, 10, 8, 0x00dce8);
  paint(57, 609, 10, 8, 0x3be6d2);
  assert.equal(read().ownEligible, true);
  paint(57, 631, 10, 8, 0x9343f7);
  assert.deepEqual(read().actionPrompts, { visible: true });
  assert.equal(read().orderedDiscards, null);
  assert.equal(read().ownEligible, false);
  paint(57, 631, 10, 8, 0xf61e75);
  assert.equal(read().observation, 'settlement');
  assert.deepEqual(read().settlement, { outcome: 'win' });
  assert.equal(read().ownEligible, false);
  paint(57, 631, 10, 8, 0xe3d429);
  assert.deepEqual(read().settlement, { outcome: 'draw' });
});

test('distinguishes cooldown, partial selections, and a declared locked rack from a full discard window', () => {
  const { frame, board, paint } = makeFrame();
  const read = () => readTaiwanWebBoard(frame, board, () => null);
  const recognize = () => recognizeMajiangTaiwanFrame(frame);
  paint(57, 620, 10, 8, 0x00dce8);
  assert.equal(read().ownEligibility, 'waiting');
  assert.equal(recognize().signals.discardEligibilityPartial, false);

  paint(57, 609, 10, 8, 0xf3be43);
  assert.equal(read().ownEligibility, 'partial');
  assert.equal(recognize().signals.discardEligibilityUnknown, true);
  assert.equal(recognize().signals.discardEligibilityPartial, true);
  assert.equal(recognize().signals.observedLocalDiscardWindow, false);

  paint(57, 609, 10, 8, 0x3be6d2);
  assert.equal(read().ownEligible, true);
  assert.equal(recognize().signals.observedLocalDiscardWindow, true);
  paint(57, 599, 10, 5, 0xd1585e);
  assert.equal(read().ownEligibility, 'partial');
  assert.equal(recognize().state.seats[0].declaredTenpai, true);
  assert.equal(recognize().signals.observedLocalDiscardWindow, false);

  paint(57, 631, 10, 8, 0x9343f7);
  assert.equal(read().ownEligibility, 'unavailable');
  assert.equal(recognize().state.actionPrompts.visible, true);
  assert.equal(recognize().signals.observedLocalDiscardWindow, false);
});
