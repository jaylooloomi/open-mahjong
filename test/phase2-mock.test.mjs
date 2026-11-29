import assert from 'node:assert/strict';
import test from 'node:test';
import { createPhaseTwoMockController, projectPhaseTwoSlot } from '../src/phase2/phase2-mock.mjs';
import { decision, settlement, table } from '../fixtures/phase-two-contract.mjs';

const chosen = { ...decision, recommendedSlotId: 'slot-2' };

function playback() {
  let clock = 1600;
  let nativePlaying = true;
  let next = 0;
  const scheduled = new Map();
  const cancellations = [];
  const router = createPhaseTwoMockController({
    now: () => clock,
    isPlaybackCurrent: () => nativePlaying,
    onCancel: value => cancellations.push(value),
    schedule(callback) { scheduled.set(++next, callback); return next; },
    unschedule(handle) { scheduled.delete(handle); },
  });
  router.beginRun(table.runId, table.source.mediaId);
  router.setStrategyVersion(chosen.strategyVersion);
  router.setPlaying(true);
  assert.equal(router.receiveObservation(table), true);
  return {
    router, cancellations,
    advance(ms) { clock = ms; },
    pauseNative() { nativePlaying = false; },
    flush() { for (const [id, callback] of scheduled.entries()) { scheduled.delete(id); callback(); } },
    pending() { return scheduled.size; },
  };
}

test('overlay letterboxing and mock targeting preserve the actual slot center', () => {
  assert.deepEqual(projectPhaseTwoSlot([126, 625, 33, 46], { width: 1150, height: 720 }, { width: 575, height: 400 }),
    { left: 63, top: 332.5, width: 16.5, height: 23 });
  assert.equal(projectPhaseTwoSlot(null, table.geometry, { width: 575, height: 400 }), null);
  const { router } = playback();
  const slot = router.bindingFor('slot-2');
  const action = router.selectSlot('slot-2', slot);
  assert.deepEqual(action.point, { x: 142.5, y: 648 });
  assert.equal(action.tile, '5m');
  assert.equal(action.slotId, 'slot-2');
  assert.equal(router.selectSlot('slot-1', router.bindingFor('slot-1')), null);
});

test('recommendation defaults to advisory, then simulates one selected location per turn', () => {
  const { router, pending, flush, advance } = playback();
  assert.equal(router.receiveDecision(chosen, table), true);
  assert.equal(router.readState().autoEnabled, false);
  assert.equal(pending(), 0);
  const nextFrame = { ...table, source: { ...table.source, timeMs: 817, frameIndex: 49 },
    observedAtMs: 1510, availableAtMs: 1610 };
  advance(1630);
  assert.equal(router.receiveObservation(nextFrame), true);
  router.setAuto(true);
  flush();
  assert.equal(router.readState().actions[0].source.frameIndex, 49);
  assert.equal(router.readState().actions[0].slotId, 'slot-2');
  assert.equal(router.readState().actions[0].mode, 'automatic');
  assert.equal(router.receiveDecision(chosen, table), true);
  flush();
  assert.equal(router.readState().actions.length, 1);
});

test('pending actions are cancelled on user or evidence changes', () => {
  for (const [reason, change] of [
    ['automation-off', ({ router }) => router.setAuto(false)],
    ['paused', ({ router }) => router.setPlaying(false)],
    ['seek', ({ router }) => router.invalidate('seek')],
    ['new-run', ({ router }) => router.beginRun('different-run', 'same-film', { preserveAuto: true })],
    ['strategy-changed', ({ router }) => router.setStrategyVersion(chosen.strategyVersion, { changed: true })],
    ['observation-changed', ({ router }) => router.receiveObservation({ ...table, roundId: 'round-2' })],
    ['observation-changed', ({ router }) => router.receiveObservation({ ...table, geometry: { ...table.geometry, version: 'resize' } })],
    ['observation-changed', ({ router }) => router.receiveObservation({ ...table, turn: { ...table.turn,
      candidateSlots: table.turn.candidateSlots.map(slot => slot.id === 'slot-2' ? { ...slot, bounds: [220, 625, 33, 46] } : slot),
    } })],
    ['action-invalid', ({ advance }) => advance(table.turn.deadlineAtMs)],
    ['action-invalid', ({ pauseNative }) => pauseNative()],
  ]) {
    const context = playback();
    const { router, pending, flush, cancellations } = context;
    router.setAuto(true);
    assert.equal(router.receiveDecision(chosen, table), true);
    assert.equal(pending(), 1);
    change(context);
    flush();
    assert.equal(router.readState().actions.length, 0, reason);
    assert.equal(cancellations[0].reason, reason);
  }
});

test('unknown deadline or masked coordinates leave automatic selection idle', () => {
  for (const turn of [
    { ...table.turn, deadlineAtMs: null, countdownSeconds: null },
    { ...table.turn, candidateSlots: table.turn.candidateSlots.map(slot => slot.id === 'slot-2' ? { ...slot, bounds: null } : slot) },
  ]) {
    const { router, flush } = playback();
    const partial = { ...table, turn };
    assert.equal(router.receiveObservation(partial), true);
    router.setAuto(true);
    assert.equal(router.receiveDecision(chosen, partial), true);
    flush();
    assert.equal(router.readState().actions.length, 0);
  }
});

test('optional ready advice remains visible while both mock selection modes are blocked', () => {
  const { router, pending, flush, cancellations } = playback();
  const binding = router.bindingFor('slot-2');
  router.setAuto(true);
  assert.equal(router.receiveDecision(chosen, table), true);
  assert.equal(pending(), 1);
  const ready = { ...table, turn: { ...table.turn, advisoryOnly: true } };
  assert.equal(router.receiveObservation(ready), true);
  assert.equal(cancellations[0].reason, 'advisory-only');
  assert.equal(router.receiveDecision(chosen, ready), true);
  flush();
  assert.equal(router.readState().advice.decision.recommendedSlotId, 'slot-2');
  router.setAuto(false);
  assert.equal(router.bindingFor('slot-2'), null);
  assert.equal(router.selectSlot('slot-2', binding), null);
  assert.deepEqual(router.readState().actions, []);
});

test('a candidate explicitly ruled out by the Taiwan decision cannot be selected', () => {
  const { router } = playback();
  const blocked = { ...chosen, candidates: chosen.candidates.map(candidate =>
    candidate.slotId === 'slot-1' ? { ...candidate, legal: 'invalid' } : candidate) };
  assert.equal(router.receiveDecision(blocked, table), true);
  assert.equal(router.bindingFor('slot-1'), null);
  assert.equal(router.receiveDecision({ ...blocked, recommendedSlotId: 'slot-1' }, table), false);
  assert.deepEqual(router.readState().actions, []);
});

test('pausing and resuming never creates a second choice for the same physical turn', () => {
  const { router, flush } = playback();
  router.setAuto(true);
  assert.equal(router.receiveDecision(chosen, table), true);
  flush();
  assert.equal(router.readState().actions.length, 1);
  router.setPlaying(false);
  assert.equal(router.readState().observation, null);
  assert.equal(router.readState().history.length, 1);
  router.setPlaying(true);
  assert.equal(router.receiveObservation(table), true);
  assert.equal(router.receiveDecision(chosen, table), true);
  flush();
  assert.equal(router.readState().actions.length, 1);
  const nextTurn = { ...table, turnId: 'fresh-turn' };
  assert.equal(router.receiveObservation(nextTurn), true);
  assert.equal(router.receiveDecision({ ...chosen, turnId: nextTurn.turnId }, nextTurn), true);
  flush();
  assert.equal(router.readState().actions.length, 2);
});

test('two different manual choices preserve the same original observation and settlement', () => {
  const results = ['slot-1', 'slot-2'].map(slot => {
    const context = playback();
    const { router } = context;
    assert.equal(router.receiveDecision(chosen, table), true);
    const action = router.selectSlot(slot, router.bindingFor(slot));
    assert.equal(router.receiveObservation(settlement), true);
    assert.equal(router.readState().observation, null);
    assert.equal(router.readState().history[0].inputTable.source.frameIndex, 48);
    assert.equal(settlement.settlement.outcome, 'win');
    return action;
  });
  assert.notDeepEqual(results[0].point, results[1].point);
  assert.deepEqual(results[0].source, results[1].source);
});
