import assert from 'node:assert/strict';
import test from 'node:test';
import { createHandAnalyzer } from '../src/phase2/phase2-hand-efficiency.mjs';
import { practiceClaimAdvice } from '../src/phase3/practice-claim-advice.mjs';

test('an own-turn kong menu evaluates the actual kong tile and offers passing', () => {
  const controls = ['kong', 'pass'].map(action => ({ action, state: 'enabled' }));
  const hand = '1m 1m 1m 1m 2m 3m 4m 5p 6p 7p 3s 4s 5s 8s 9s E E'.split(' ');
  const state = { activeSeat: 'bottom', visibleRiverFaces: ['9m'], seats: [{ position: 'bottom', hand, melds: [] }] };
  const advice = practiceClaimAdvice({ family: 'claim', controls }, state, createHandAnalyzer());
  assert.equal(advice.tile, '1m');
  assert.deepEqual(advice.options.map(option => option.action), ['pass', 'kong']);
  assert.equal(advice.options[1].replacementPending, true);
});

test('a chow displays each discard that reaches tenpai, with its own waits', () => {
  const controls = ['chi', 'pass'].map(action => ({ action, state: 'enabled' }));
  const hand = '3s 5s 5s 6s 7s 2m 2m 4m 6m 7m 8m E E'.split(' ');
  const state = { visibleRiverFaces: ['4s'], seats: [{ position: 'bottom', hand, melds: [['3s', '4s', '5s']] }] };
  const advice = practiceClaimAdvice({ family: 'claim', controls }, state, createHandAnalyzer());
  assert.equal(advice.recommended, 'chi');
  assert.deepEqual(advice.recommendedIndices.map(index => advice.options[index].discard), ['4m']);
  const choices = advice.options.filter(option => option.action === 'chi' && option.shanten === 0);
  assert.deepEqual(choices.find(option => option.discard === '2m')?.waits, ['3m']);
  assert.deepEqual(choices.find(option => option.discard === '4m')?.waits, ['2m', 'E']);
  const variantControls = [
    ...['345條', '456條'].map(label => ({ action: 'claim-variant', label, state: 'enabled' })),
    ...controls.filter(control => control.action === 'pass'),
  ];
  const variant = practiceClaimAdvice({ family: 'variants', controls: variantControls }, state, createHandAnalyzer());
  assert.equal(variant.recommendedVariant, '345條');
  assert.deepEqual(variant.recommendedIndices.map(index => variant.options[index].discard), ['4m']);
});
