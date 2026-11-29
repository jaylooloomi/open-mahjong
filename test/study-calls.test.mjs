import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCallEvidence } from '../src/shared/study-calls.mjs';

test('chi takes the previous seat and three suited consecutive tiles', () => {
  const input = { type: 'chi', actorSeat: 'bottom', discardedBy: 'left', discardedTile: '2p', handTiles: ['3p', '1p'] };
  const result = evaluateCallEvidence(input);
  assert.equal(result.status, 'valid');
  assert.match(result.explanation, /上家.*順子/u);
  assert.equal(evaluateCallEvidence({ ...input, discardedBy: 'right' }).reason, 'not-previous-seat');
  assert.equal(evaluateCallEvidence({ ...input, discardedBy: 'bottom' }).reason, 'own-discard');
  assert.equal(evaluateCallEvidence({ ...input, handTiles: ['3p', '3s'] }).reason, 'invalid-group');
  assert.equal(evaluateCallEvidence({ ...input, actorSeat: 'left', discardedBy: 'top' }).status, 'valid');
});

test('pon and open kong can take any other seat’s discard when the set agrees', () => {
  const input = { actorSeat: 'bottom', discardedBy: 'top', discardedTile: 'E' };
  assert.equal(evaluateCallEvidence({ ...input, type: 'pon', handTiles: ['E', 'E'] }).status, 'valid');
  assert.equal(evaluateCallEvidence({ ...input, type: 'discard-kong', handTiles: ['E', 'E', 'E'] }).status, 'valid');
  assert.equal(evaluateCallEvidence({ ...input, type: 'discard-kong', handTiles: ['E', 'E'] }).reason, 'hand-tile-count');
  assert.equal(evaluateCallEvidence({ ...input, type: 'pon', handTiles: ['E', 'F'] }).reason, 'invalid-group');
});

test('concealed and added kong use hand tiles without another player’s discard', () => {
  const open = { type: 'added-kong', actorSeat: 'right', handTiles: ['7s'], priorPon: ['7s', '7s', '7s'] };
  assert.equal(evaluateCallEvidence(open).status, 'valid');
  assert.equal(evaluateCallEvidence({ ...open, priorPon: ['7s', '7s'] }).reason, 'invalid-prior-pon');
  assert.equal(evaluateCallEvidence({ ...open, discardedTile: '7s' }).reason, 'unexpected-discard');
  assert.equal(evaluateCallEvidence({ ...open, priorPon: ['7s', '7s', '8s'] }).reason, 'invalid-group');
  const concealed = { type: 'concealed-kong', actorSeat: 'left', handTiles: ['C', 'C', 'C', 'C'] };
  assert.equal(evaluateCallEvidence(concealed).status, 'valid');
  assert.equal(evaluateCallEvidence({ ...concealed, discardedBy: 'right' }).reason, 'unexpected-discard');
});

test('partial evidence is unknown unless known tiles or seats prove incompatibility', () => {
  const input = { type: 'chi', actorSeat: 'bottom', discardedBy: 'left', discardedTile: '5p', handTiles: [null, '4p'] };
  assert.equal(evaluateCallEvidence(input).status, 'unknown');
  assert.equal(evaluateCallEvidence({ ...input, handTiles: [null, 'N'] }).reason, 'invalid-group');
  assert.equal(evaluateCallEvidence({ ...input, discardedBy: 'top' }).reason, 'not-previous-seat');
  assert.equal(evaluateCallEvidence({ ...input, discardedBy: null, handTiles: ['4p', '6p'] }).status, 'unknown');
  assert.equal(evaluateCallEvidence({ ...input, handTiles: [null, '0p'] }).reason, 'invalid-tile');
  assert.equal(evaluateCallEvidence({ ...input, handTiles: [null, '4p', '6p'] }).reason, 'hand-tile-count');
});
