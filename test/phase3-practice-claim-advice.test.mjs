import assert from 'node:assert/strict';
import test from 'node:test';
import { createHandAnalyzer } from '../src/phase2/phase2-hand-efficiency.mjs';
import { practiceClaimAdvice } from '../src/phase3/practice-claim-advice.mjs';

test('passing preserves a complete set of blocks when calling pon gains only one draw', () => {
  const controls = ['peng', 'pass'].map(action => ({ action, state: 'enabled' }));
  const state = {
    visibleRiverFaces: '7s 8s 4s 9p 5m'.split(' '),
    seats: [
      { position: 'bottom', hand: '2s 3s 4s 5s 7s 9s 3m 5m 5m 6m 7m 5p E E W W'.split(' '), melds: [] },
      { position: 'left', melds: [['S', 'S', 'S'], ['P', 'P', 'P']] },
      { position: 'top', melds: [['F', 'F', 'F']] },
    ],
  };
  const advice = practiceClaimAdvice({ family: 'claim', controls }, state, createHandAnalyzer());
  assert.deepEqual(advice.options.map(option => [option.action, option.shanten, option.ukeire]),
    [['pass', 2, 15], ['peng', 2, 16]]);
  assert.equal(advice.recommended, 'pass');
  assert.deepEqual(advice.recommendedIndices, [0]);
});

test('passing beats moving an already complete sequence to a meld at the same shanten', () => {
  const controls = ['chi', 'pass'].map(action => ({ action, state: 'enabled' }));
  const hand = '2s 4s 5s 6s 8s 4m 4m 1p 1p 2p 3p 7p 8p 9p S P'.split(' ');
  const state = {
    visibleRiverFaces: ['6m', '8p', 'N', 'S', 'S', '9p'],
    seats: [{ position: 'bottom', hand, melds: [] }, { position: 'left', melds: [['F', 'F', 'F']] }],
  };
  const advice = practiceClaimAdvice({ family: 'claim', controls }, state, createHandAnalyzer());
  const [pass, chi] = advice.options;
  assert.equal(chi.shanten, pass.shanten);
  assert.ok(chi.ukeire > pass.ukeire);
  assert.equal(advice.recommended, 'pass');
  assert.deepEqual(advice.recommendedIndices, [0]);
});

test('passing keeps the live one-away hand when neither chow nor pon reaches ready', () => {
  const controls = ['chi', 'peng', 'pass'].map(action => ({ action, state: 'enabled' }));
  const hand = '1m 2m 3m 4m 5m 3p 6p 6p 7p 7p 8p S S'.split(' ');
  const state = { visibleRiverFaces: ['6p'], seats: [{ position: 'bottom', hand, melds: [['1s', '2s', '3s']] }] };
  const advice = practiceClaimAdvice({ family: 'claim', controls }, state, createHandAnalyzer());
  assert.ok(advice.options.some(option => option.action !== 'pass' && option.ukeire > advice.options[0].ukeire));
  assert.ok(advice.options.every(option => option.shanten === 1));
  assert.equal(advice.recommended, 'pass');
});

test('an own-turn kong menu evaluates the actual kong tile and offers passing', () => {
  const controls = ['kong', 'pass'].map(action => ({ action, state: 'enabled' }));
  const hand = '1m 1m 1m 1m 2m 3m 4m 5p 6p 7p 3s 4s 5s 8s 9s E E'.split(' ');
  const state = { activeSeat: 'bottom', visibleRiverFaces: ['9m'], seats: [{ position: 'bottom', hand, melds: [] }] };
  const advice = practiceClaimAdvice({ family: 'claim', controls }, state, createHandAnalyzer());
  assert.equal(advice.tile, '1m');
  assert.deepEqual(advice.options.map(option => option.action), ['pass', 'kong']);
  assert.equal(advice.options[1].replacementPending, true);
  assert.ok(advice.options[1].replacement.possibleCopies > 0);
  assert.ok(Number.isFinite(advice.options[1].replacement.expectedShanten));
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
