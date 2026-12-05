import assert from 'node:assert/strict';
import test from 'node:test';
import { discardInference, publicThreeTiles, sandwichInference } from '../web/phase3/board-display.mjs';

test('two discards from the same suit mark the middle rank without recording a discard', () => {
  for (const suit of ['m', 'p', 's']) {
    for (const low of [1, 2, 3]) {
      const high = low + 6;
      const middle = (low + 3) + suit;
      const discards = new Set([high + suit, low + suit]);
      assert(discardInference(discards).has(middle));
      assert(!discards.has(middle));
      assert(!discardInference(new Set([low + suit, high + 'E'])).has(middle));
    }
  }
  const marked = discardInference(new Set(['6p']));
  assert(marked.has('3p'));
  assert(marked.has('9p'));
});

test('edge pressure is separate from the other suit inference', () => {
  const pressure = new Set();
  const inferred = discardInference(new Set(['6p', '4m']), [], pressure);
  assert.deepEqual([...pressure].sort(), ['1m', '2m', '3m', '7p', '8p', '9p']);
  assert(inferred.has('3p'));
  assert(inferred.has('7m'));
  assert(!pressure.has('3p'));
  assert(!pressure.has('7m'));
});

test('two public endpoints mark the neighbors within a same-suit gap of at most three ranks', () => {
  const marked = (river, melds = []) =>
    [...sandwichInference(new Set(), publicThreeTiles(river, [{ melds }]))];
  assert.deepEqual(marked(['6p', '6p', '6p'], [['9p', '9p', '9p', '9p']]), ['7p', '8p']);
  assert.deepEqual(marked(['2m', '2m', '2m', '4m', '4m', '4m']), ['3m']);
  assert.deepEqual(marked(['3s', '3s', '3s', '7s', '7s', '7s']), ['4s', '6s']);
  assert.deepEqual(marked(['2p', '2p', '2p', '2p', '6p', '6p', '6p']), ['3p', '5p']);
  assert.deepEqual(marked(['3s', '3s', '3s', '8s', '8s', '8s']), []);
  assert.deepEqual(marked(['6p', '6p', '9p', '9p', '9p']), []);
  assert.deepEqual(marked(['6p', '6p', '6p', '9s', '9s', '9s']), []);
});