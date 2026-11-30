import assert from 'node:assert/strict';
import test from 'node:test';
import { readGamesofaPurpleClock, readGamesofaPurpleWall } from '../src/phase1/gamesofa-purple-hud.mjs';

function clockFrame(...centers) {
  return { pixel(x, y, predicate) {
    const distance = Math.min(...centers.map(([cx, cy]) => Math.hypot(x - cx, y - cy)));
    if (distance <= 26) return predicate(230, 18, 10);
    if (distance <= 32) return predicate(250, 205, 20);
    return predicate(191, 159, 221);
  } };
}

test('purple countdown requires one gold-rimmed clock in a seat region', () => {
  const readFive = (_frame, bounds, mode) => {
    assert.equal(mode, 'white');
    assert.ok(Math.abs(bounds[0] - 458) < 5);
    return '5';
  };
  assert.deepEqual(readGamesofaPurpleClock(clockFrame([473, 185]), readFive),
    { activeSeat: 'top', countdownSeconds: 5 });
  assert.deepEqual(readGamesofaPurpleClock(clockFrame([473, 185]), () => null),
    { activeSeat: 'top', countdownSeconds: null });
  for (const frame of [clockFrame(), clockFrame([473, 185], [703, 245])]) {
    assert.deepEqual(readGamesofaPurpleClock(frame, assert.fail), { activeSeat: null, countdownSeconds: null });
  }
});

test('purple wall count uses the cyan digits inside the dark HUD', () => {
  const frame = { pixel(x, y, predicate) {
    if (y >= 17 && y <= 34 && (x >= 659 && x <= 668 || x >= 673 && x <= 683)) return predicate(84, 240, 240);
    return predicate(25, 36, 47);
  } };
  const readDigit = (_frame, [x], mode) => {
    assert.equal(mode, 'cyan');
    return x === 659 ? '3' : '9';
  };
  assert.equal(readGamesofaPurpleWall(frame, readDigit), 39);
  assert.equal(readGamesofaPurpleWall(frame, () => '9'), null);
  assert.equal(readGamesofaPurpleWall({ pixel: (_x, _y, predicate) => predicate(84, 240, 240) }, assert.fail), null);
});
