import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateHandShape, RULE_PROFILE } from '../src/shared/rules-tw16.mjs';

const closedHand = [
  '1m', '2m', '3m', '7m', '8m', '9m', '2p', '3p', '4p',
  '7s', '7s', '7s', 'F', 'F', 'F', 'E', 'E',
];

test('CML normal shape includes five groups and a pair', () => {
  const result = evaluateHandShape({ concealed: closedHand, melds: [] });
  assert.equal(RULE_PROFILE.groups, 5);
  assert.equal(result.status, 'valid');
  assert.equal(result.groups.length, 6);
  assert.deepEqual(result.groups.at(-1), { type: 'pair', tiles: ['E', 'E'], source: 'concealed' });
  assert.deepEqual(evaluateHandShape({ concealed: [...closedHand].reverse(), melds: [] }), result);
});

test('a declared kong counts as one group even though it contains four tiles', () => {
  const concealed = ['E', 'E', 'P', 'P', 'P', '4s', '5s', '6s'];
  const melds = [
    { type: 'chi', tiles: ['3m', '1m', '2m'] },
    { type: 'pon', tiles: ['2p', '2p', '2p'] },
    { type: 'kong', tiles: ['3s', '3s', '3s', '3s'] },
  ];
  const result = evaluateHandShape({ concealed, melds });
  assert.equal(result.status, 'valid');
  assert.equal(result.groups.filter(group => group.source === 'declared').length, 3);
  assert.equal(evaluateHandShape({ concealed: concealed.slice(1), melds }).reason, 'concealed-count');
});

test('an impossible normal shape or an illegal declared set is invalid', () => {
  const bad = [...closedHand.slice(0, -1), 'S'];
  assert.equal(evaluateHandShape({ concealed: bad, melds: [] }).reason, 'no-normal-shape');
  const concealed = closedHand.slice(3);
  for (const tiles of [['8m', '9m', '1p'], ['E', 'S', 'W'], ['1m', '1m', '2m']]) {
    assert.equal(evaluateHandShape({ concealed, melds: [{ type: 'chi', tiles }] }).reason, 'invalid-meld-shape');
  }
});

test('missing evidence remains unknown unless visible evidence establishes invalidity', () => {
  assert.equal(evaluateHandShape({ concealed: [...closedHand.slice(0, -1), null], melds: [] }).status, 'unknown');
  assert.equal(evaluateHandShape({ concealed: closedHand, melds: null }).status, 'unknown');
  assert.equal(evaluateHandShape({ concealed: closedHand.slice(3), melds: [null] }).status, 'unknown');
  assert.equal(evaluateHandShape({ concealed: closedHand.slice(3), melds: [{ type: 'chi', tiles: ['E', null, null] }] }).status, 'invalid');
  const tooManyEast = [...closedHand.slice(3, -1), 'E'];
  assert.equal(evaluateHandShape({ concealed: tooManyEast, melds: [{ type: 'pon', tiles: ['E', 'E', 'E'] }] }).reason, 'tile-copy-count');
});
