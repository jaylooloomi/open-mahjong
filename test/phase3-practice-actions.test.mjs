import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPracticeActionRunner } from '../src/phase3/practice-actions.mjs';

const frame = (frameIndex, foreground = true) => ({ frameIndex, width: 800, height: 800,
  geometry: { version: 'sample', foreground } });
const intent = { action: 'start', bounds: [60, 100, 40, 30], deadlineAtMs: 70,
  runId: 'run', matchId: 'match', roundId: 'round', turnId: 'turn' };

function fixture(respond = async () => ({ performed: true, inputStatus: 'sent' }), options = {}) {
  const clicks = [];
  let now = 10;
  const action = kind => async (observation, request) => {
    clicks.push({ kind, observation, request });
    return respond();
  };
  const runtime = createPracticeActionRunner({ setAutoEnabled() {}, clickControl: action('control'),
    click: action('discard') }, { now: () => now, ...options });
  return { runtime, clicks, time(value) { now = value; } };
}

test('practice input requires two distinct matching frames and a visible transition', async () => {
  const { runtime, clicks } = fixture();
  assert.equal((await runtime.tick(frame(0), 'start-menu', intent)).reason, 'practice-auto-disabled');
  await runtime.tick(frame(1), 'start-menu', intent);
  assert.equal(clicks.length, 0);
  runtime.setEnabled(true);
  await runtime.tick(frame(2), 'start-menu', intent);
  await runtime.tick(frame(2), 'start-menu', intent);
  assert.equal(clicks.length, 0);
  await runtime.tick(frame(3), 'start-menu', intent);
  assert.equal(clicks[0].request.control, 'start');
  assert.equal(clicks[0].observation.frameIndex, 3);
  assert.equal((await runtime.tick(frame(4), null, intent)).reason, 'practice-waiting-for-visible-change');
  await runtime.tick(frame(5), 'start-menu', intent);
  assert.equal(clicks.length, 1);
  const tile = { ...intent, action: 'discard', tile: '4m' };
  await runtime.tick(frame(6), 'own-rack', tile);
  await runtime.tick(frame(7), 'own-rack', tile);
  assert.equal(clicks[1].request.clickMode, 'window');
  assert.notEqual(clicks[0].request.stepId, clicks[1].request.stepId);
});

test('practice input discards invalid geometry, lack of focus, and expired evidence', async () => {
  const { runtime, clicks, time } = fixture();
  runtime.setEnabled(true);
  await runtime.tick(frame(1), 'start-menu', intent);
  assert.equal((await runtime.tick(frame(2, false), 'start-menu', intent)).reason, 'practice-target-not-foreground');
  await runtime.tick(frame(3), 'start-menu', intent);
  assert.equal((await runtime.tick(frame(4), 'start-menu', { ...intent, bounds: [790, 5, 20, 20] })).reason,
    'practice-invalid-target-bounds');
  await runtime.tick(frame(5), 'start-menu', intent);
  time(70);
  assert.equal((await runtime.tick(frame(6), 'start-menu', { ...intent, deadlineAtMs: 120 })).reason, 'practice-deadline-passed');
  assert.equal(clicks.length, 0);
});

test('practice input cannot retry an uncertain delivery', async () => {
  const { runtime, clicks } = fixture(async () => ({ performed: false, inputStatus: 'unconfirmed' }));
  runtime.setEnabled(true);
  await runtime.tick(frame(1), 'start-menu', intent);
  await runtime.tick(frame(2), 'start-menu', intent);
  assert.equal((await runtime.tick(frame(3), 'other-menu', intent)).reason, 'practice-input-unconfirmed');
  assert.equal(clicks.length, 1);
});

test('practice input cancelled while recording evidence sends nothing', async () => {
  let enable;
  const { runtime, clicks } = fixture(undefined, { onIntent: () => enable(false) });
  enable = value => runtime.setEnabled(value);
  enable(true);
  await runtime.tick(frame(1), 'start-menu', intent);
  assert.equal((await runtime.tick(frame(2), 'start-menu', intent)).reason, 'practice-cancelled');
  assert.equal(clicks.length, 0);
});
