import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPracticeActionRunner } from '../src/phase3/practice-actions.mjs';
import { createPracticeControlExercise } from '../src/phase3/practice-control-exercise.mjs';

const board = { x: 20, y: 10, width: 200, height: 200 };
const scope = { runId: 'run', matchId: 'match', roundId: 'round', turnId: 'turn' };
const seen = (family, ...controls) => ({ family, board, controls });
const sample = (frameIndex, foreground = true) => ({ frameIndex, width: 300, height: 340,
  geometry: { version: 'frame', foreground } });

function button(action, { label = action, state = 'enabled', x = 60 } = {}) {
  return { action, label, state, bounds: { x, y: 40, width: 35, height: 30 },
    clickPoint: state === 'enabled' ? { x: x + 15, y: 55 } : null };
}

function proposed(plan) {
  const control = plan.control;
  return control ? { ...scope, action: control.action, bounds: [control.clickPoint.x, control.clickPoint.y, 1, 1],
    deadlineAtMs: 100 } : null;
}

function sent(frame, control) {
  return { performed: true, inputStatus: 'sent', clickMode: 'window', control, ...scope,
    frameIndex: frame.frameIndex, geometryVersion: frame.geometry.version };
}

test('rejects empty, excessive and non-control sequences and copies valid input', () => {
  for (const input of [[], new Array(2), Array(17).fill('ting'), 'ting', ['discard'], [[15, 22]],
    [{ action: 'chi', x: 15 }], [{ action: 'claim-variant', label: 'unrelated' }],
    [{ action: 'claim-variant', label: '456萬', x: 15 }], [{ action: 'discard', tile: 'flower-1' }],
    [{ action: 'discard', tile: 'N', x: 15 }]]) {
    assert.throws(() => createPracticeControlExercise(input), TypeError);
  }
  const request = { action: 'claim-variant', label: '456萬' };
  const exercise = createPracticeControlExercise([request]);
  request.label = '567萬';
  assert.equal(exercise.progress().next.label, '456萬');
});

test('accepts only requested, uniquely visible targets in compatible families', () => {
  const control = button('kong');
  const pass = button('pass');
  const fallback = () => pass;
  const exercise = createPracticeControlExercise(['kong']);
  assert.deepEqual(exercise.select(seen('claim', button('kong', { state: 'disabled' }), pass), sample(1), fallback),
    { control: null, allowDiscard: false, discardTile: null });
  assert.deepEqual(exercise.select(seen('claim', control, button('kong', { x: 110 }), pass), sample(2), fallback),
    { control: null, allowDiscard: false, discardTile: null });
  assert.equal(exercise.select(seen('unknown', control, pass), sample(3), fallback).control, null);
  assert.equal(exercise.select(seen('obscured', control, pass), sample(4), fallback).control, null);
  assert.equal(exercise.select(seen('claim', control), sample(5, false)).control, null);
  assert.equal(exercise.select(seen('claim', { ...control, clickPoint: { x: 95, y: 55 } }), sample(6)).control, null);
  assert.equal(exercise.select(seen('variants', control, pass), sample(7), () => control).control, null);
  assert.equal(exercise.select(seen('claim', control), sample(8)).control, control);
  assert.equal(exercise.select(seen('table', control), sample(9)).control, control);
});

test('unrelated visible windows may use the normal strategy without consuming the exercise', () => {
  const exercise = createPracticeControlExercise(['chi']);
  const start = button('start');
  const frame = sample(1);
  const plan = exercise.select(seen('start', start), frame, () => start);
  assert.equal(plan.control, start);
  assert.equal(exercise.recordDispatch({ plan, frame, intent: proposed(plan), action: sent(frame, 'start') }), false);
  assert.equal(exercise.progress().completed, 0);
  assert.equal(exercise.select(seen('table'), sample(2)).allowDiscard, true);
  assert.equal(exercise.select(seen('claim', button('chi', { state: 'disabled' })), sample(3)).allowDiscard, false);
});

test('an explicit prep discard requests a face without exposing input coordinates or a default discard', () => {
  const exercise = createPracticeControlExercise([{ action: 'discard', tile: 'N' }, 'kong']);
  const frame = sample(2);
  const planOnModal = exercise.select(seen('claim', button('pass')), sample(1));
  assert.equal(planOnModal.discardTile, null);
  const select = () => exercise.select(seen('table'), frame);
  const intent = { ...scope, action: 'discard', tile: 'N', bounds: [31, 42, 4, 5] };
  const outcome = { ...sent(frame), tile: 'N' };
  const prepare = select();
  assert.deepEqual(prepare, { control: null, allowDiscard: false, discardTile: 'N' });
  assert.equal(exercise.recordDispatch({ plan: prepare, frame, intent: { ...intent, tile: 'S' }, action: outcome }), false);
  assert.equal(exercise.recordDispatch({ plan: select(), frame, intent, action: { ...outcome, tile: 'S' } }), false);
  assert.equal(exercise.recordDispatch({ plan: select(), frame, intent: { ...intent, bounds: [31, 42, 0, 5] },
    action: outcome }), false);
  assert.equal(exercise.recordDispatch({ plan: select(), frame, intent, action: outcome }), true);
  assert.deepEqual(exercise.progress().next, { action: 'kong' });
});

test('a variant without an exact label must be unique, and duplicate labels still block', () => {
  const first = button('claim-variant', { label: '456萬' });
  const second = button('claim-variant', { label: '567萬', x: 110 });
  const back = button('back', { x: 150 });
  const variants = seen('variants', first, second, back);
  const unspecified = createPracticeControlExercise(['claim-variant']);
  assert.equal(unspecified.select(variants, sample(1), () => back).control, null);
  const explicit = createPracticeControlExercise([{ action: 'claim-variant', label: '456萬' }]);
  assert.equal(explicit.select(variants, sample(1)).control, first);
  assert.equal(explicit.select(seen('variants', first, { ...second, label: first.label }), sample(2)).control, null);
});

test('advances a control only on a matching confirmed Windows dispatch', () => {
  const exercise = createPracticeControlExercise(['ting', 'ting']);
  const table = seen('table', button('ting'));
  const retry = (frame, verdict) => {
    const plan = exercise.select(table, frame);
    return exercise.recordDispatch({ plan, frame, intent: proposed(plan), action: verdict });
  };
  const stale = sample(1);
  const frame = sample(2);
  const oldPlan = exercise.select(table, stale);
  const plan = exercise.select(table, frame);
  assert.equal(exercise.recordDispatch({ plan: oldPlan, frame: stale, intent: proposed(oldPlan), action: sent(stale, 'ting') }), false);
  assert.equal(exercise.recordDispatch({ plan, frame, intent: { ...proposed(plan), bounds: [61, 55, 1, 1] },
    action: sent(frame, 'ting') }), false);
  assert.equal(retry(frame, sent(stale, 'ting')), false);
  assert.equal(retry(frame, { ...sent(frame, 'ting'), performed: false, inputStatus: 'refused' }), false);
  assert.equal(retry(frame, { ...sent(frame, 'ting'), turnId: 'stale' }), false);
  assert.equal(retry(frame, sent(frame, 'ting')), true);
  assert.equal(retry(frame, sent(frame, 'ting')), false);
  assert.equal(exercise.progress().completed, 1);
  const unknown = sample(3);
  assert.equal(retry(unknown, { performed: false, inputStatus: 'unconfirmed' }), false);
  assert.deepEqual(exercise.select(table, sample(4)), { control: null, allowDiscard: false, discardTile: null });
  assert.equal(exercise.progress().completed, 1);
});

test('the actual action runner rechecks a two-frame choice and dispatches each verified control once', async () => {
  const exercise = createPracticeControlExercise(['chi', { action: 'claim-variant', label: '456萬' }, 'back', 'ting', 'peng']);
  const clicks = [];
  const runtime = createPracticeActionRunner({
    setAutoEnabled() {},
    clickControl(frame, request) {
      clicks.push(request.control);
      return sent(frame, request.control);
    },
    click() { throw new Error('No rack selection in this exercise.'); },
  }, { now: () => 10 });
  runtime.setEnabled(true);
  async function tick(frame, screen, view) {
    const plan = exercise.select(view, frame);
    const intent = proposed(plan);
    const action = await runtime.tick(frame, screen, intent);
    return exercise.recordDispatch({ plan, frame, intent, action });
  }
  const chi = seen('claim', button('chi'));
  const variants = seen('variants', button('claim-variant', { label: '345萬' }),
    button('claim-variant', { label: '456萬', x: 110 }), button('back', { x: 150 }));
  const back = seen('variants', button('back', { x: 150 }));
  const ting = seen('table', button('ting'));
  const peng = seen('claim', button('peng'));
  assert.equal(await tick(sample(1), 'claim-a', chi), false);
  assert.equal(await tick(sample(1), 'claim-a', chi), false);
  assert.equal(await tick(sample(2), 'claim-a', chi), true);
  assert.equal(await tick(sample(3), 'variant-a', variants), false);
  assert.equal(await tick(sample(4), 'variant-a', variants), true);
  assert.equal(await tick(sample(5), 'variant-a', back), false);
  assert.equal(await tick(sample(6), 'variant-b', back), false);
  assert.equal(await tick(sample(7), 'variant-b', back), true);
  assert.equal(await tick(sample(8), 'own-ready', ting), false);
  assert.equal(await tick(sample(9), 'own-ready', ting), true);
  assert.equal(await tick(sample(10), 'claim-b', peng), false);
  assert.equal(await tick(sample(11), 'claim-b', peng), true);
  assert.deepEqual(clicks, ['chi', 'chi-option', 'back', 'ting', 'peng']);
  assert.deepEqual(exercise.progress(), { completed: 5, total: 5, next: null, complete: true });
  assert.deepEqual(exercise.select(seen('table'), sample(12)), { control: null, allowDiscard: false, discardTile: null });
});
