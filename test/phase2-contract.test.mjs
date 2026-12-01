import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { confirmedDiscard, decision, earlyDiscard, settlement, table } from '../fixtures/phase-two-contract.mjs';
import { phaseTwoAdviceDeadline, readPhaseTwoDecision, readPhaseTwoObservation } from '../src/phase2/phase2-contract.mjs';

const oracle = JSON.parse(readFileSync(new URL('../fixtures/phase-two-round-one.json', import.meta.url), 'utf8'));

test('the shared table and decision preserve separate physical slots and hidden or unknown evidence', () => {
  const input = JSON.parse(JSON.stringify(table));
  assert.deepEqual(readPhaseTwoObservation(input), table);
  const output = { ...decision, recommendedSlotId: 'slot-2' };
  assert.deepEqual(readPhaseTwoDecision(JSON.parse(JSON.stringify(output)), input), output);
  assert.throws(() => readPhaseTwoDecision({ ...output, recommendedSlotId: 'slot-3' }, input), /known face/);
  assert.throws(() => readPhaseTwoDecision({ ...output, candidates: [output.candidates[0]] }, input), /every candidate/);
  input.turn.candidateSlots[1].id = 'slot-1';
  assert.throws(() => readPhaseTwoObservation(input), /distinct/u);
});

test('optional recommendation groups preserve primary order and contain only distinct legal slots', () => {
  const output = { ...decision, recommendedSlotId: 'slot-1',
    candidates: decision.candidates.map((candidate, index) => ({ ...candidate, legal: index === 2 ? 'unknown' : 'valid' })),
    recommendations: { attack: 'slot-2', balanced: null, defense: null },
    recommendationGroups: { overall: ['slot-1', 'slot-2'], attack: ['slot-2', 'slot-1'], balanced: [], defense: [] },
  };
  assert.deepEqual(readPhaseTwoDecision(JSON.parse(JSON.stringify(output)), table), output);
  const groups = output.recommendationGroups;
  for (const invalid of [
    { ...groups, overall: ['slot-2', 'slot-1'] },
    { ...groups, attack: ['slot-2', 'slot-2'] },
    { ...groups, attack: ['slot-2', ,] },
    { ...groups, attack: ['slot-2', 'unknown-id'] },
    { ...groups, attack: ['slot-2', 'slot-3'] },
    { ...groups, attack: [] },
    { ...groups, balanced: ['slot-2'] },
    { overall: groups.overall, attack: groups.attack, balanced: [] },
    { ...groups, anotherCategory: [] },
  ]) assert.throws(() => readPhaseTwoDecision({ ...output, recommendationGroups: invalid }, table), /Recommendation groups/u);
  const invalidSecondary = { ...output, candidates: output.candidates.map((candidate, index) =>
    index === 1 ? { ...candidate, legal: 'invalid' } : candidate) };
  assert.throws(() => readPhaseTwoDecision(invalidSecondary, table), /Recommendation groups/u);
});

test('availability, expiry and current-frame identity constrain decisions', () => {
  assert.equal(phaseTwoAdviceDeadline(table), 4000);
  for (const stale of [
    { computedAtMs: table.availableAtMs - 1 }, { computedAtMs: 4000 },
    { runId: 'playback-2' }, { roundId: 'round-2' }, { turnId: 'turn-8' },
    { geometryVersion: 'after-resize' }, { sourceFrameIndex: 49 },
  ]) assert.throws(() => readPhaseTwoDecision({ ...decision, ...stale }, table), /stale/u);
  const noTimer = { ...table, turn: { ...table.turn, deadlineAtMs: null, countdownSeconds: null } };
  assert.equal(phaseTwoAdviceDeadline(noTimer), 6000);
  assert.doesNotThrow(() => readPhaseTwoDecision({ ...decision, computedAtMs: 6000 }, noTimer));
  assert.throws(() => readPhaseTwoDecision({ ...decision, computedAtMs: 6001 }, noTimer), /stale/u);
  assert.equal(phaseTwoAdviceDeadline({ ...table, turn: { ...table.turn, canDiscard: null } }), null);
  assert.throws(() => readPhaseTwoObservation({ ...table, availableAtMs: 999 }), /availability/u);
});

test('repeated evidence retains action identity without collapsing unknown or later evidence', () => {
  assert.equal(readPhaseTwoObservation(earlyDiscard).discard.tile, null);
  assert.equal(readPhaseTwoObservation(confirmedDiscard).discard.id, earlyDiscard.discard.id);
  assert.ok(confirmedDiscard.availableAtMs > earlyDiscard.availableAtMs);
  const updated = readPhaseTwoObservation({
    ...settlement,
    availableAtMs: settlement.availableAtMs + 700,
    settlement: { ...settlement.settlement, selfResult: 'loss', netDelta: -800 },
  });
  assert.equal(updated.settlement.id, readPhaseTwoObservation(settlement).settlement.id);
  assert.equal(settlement.settlement.selfResult, null);
});

test('the first-round oracle explains deduplication, later recognition and late settlement evidence', () => {
  const { openingDiscard, lateDiscardFace, resultAfterGap } = oracle.cases;
  const [, animation, river] = openingDiscard.observations;
  assert.deepEqual(openingDiscard.expectedDiscard, { position: animation.position, tile: animation.tile, count: 1 });
  assert.deepEqual(river.after, [animation.tile]);
  assert.ok(river.offlineConfirmation.frameIndex > river.source.frameIndex);
  const [unknown, transientRiver, confirmed] = lateDiscardFace.observations;
  assert.equal(unknown.tile, null);
  assert.ok(unknown.identified.source.frameIndex > unknown.source.frameIndex);
  assert.deepEqual(transientRiver.after, []);
  assert.equal(confirmed.after.at(-1), unknown.identified.tile);
  const [gapStart, gapEnd, result, details] = resultAfterGap.observations;
  assert.ok(gapStart.source.frameIndex < gapEnd.source.frameIndex);
  assert.equal(gapEnd.source.frameIndex, result.source.frameIndex);
  assert.ok(result.source.frameIndex < details.source.frameIndex);
  assert.equal(details.settlement.outcome, result.outcome);
  assert.equal(resultAfterGap.expectedSettlementCount, 1);
});

const delivery = process.env.OPEN_MAHJONG_PHASE2_ROUND_ONE;
test('first-round oracle agrees with hashed Phase 1 delivery and supporting frames', { skip: !delivery }, () => {
  const read = filename => readFileSync(join(delivery, filename));
  for (const [filename, sha256] of Object.entries(oracle.source.files)) {
    assert.equal(createHash('sha256').update(read(filename)).digest('hex'), sha256, filename);
  }
  const exported = JSON.parse(read('events.json'));
  const snapshots = JSON.parse(read('clip-snapshots.json')).snapshots;
  const seal = JSON.parse(read('clip-validation.json'));
  assert.equal(seal.technical.original.sha256, oracle.source.originalVideoSha256);
  const bySequence = new Map(snapshots.map(snapshot => [snapshot.sequence, snapshot.source]));
  const actualDiscards = exported.events.filter(event => event.type === 'discard-animation' && event.position === 'bottom');
  assert.deepEqual(actualDiscards.map(event => [event.source.frameIndex, event.identified?.tile ?? event.tile]),
    oracle.discardWindows.map(window => [window.discardFrame, window.discard]));
  assert.ok(oracle.discardWindows.every(({ startFrame, endFrame, discardFrame }, index, windows) =>
    startFrame < endFrame && endFrame <= discardFrame && (index === 0 || windows[index - 1].discardFrame < startFrame)));

  function checkLocator(locator) {
    const source = bySequence.get(locator.snapshotSequence);
    assert.equal(locator.timeMs, source.timeMs);
    assert.equal(locator.frameIndex, source.frameIndex);
    assert.equal(locator.originalTimeMs, locator.timeMs + oracle.source.offsets.timeMs);
    assert.equal(locator.originalFrameIndex, locator.frameIndex + oracle.source.offsets.frameIndex);
  }

  for (const { observations } of Object.values(oracle.cases)) {
    for (const { eventSequence, offlineConfirmation, settlement: result, ...expected } of observations) {
      const event = exported.events.find(value => value.sequence === eventSequence);
      for (const key of Object.keys(expected)) assert.deepEqual(event[key], expected[key]);
      checkLocator(expected.source);
      if (expected.identified) checkLocator(expected.identified.source);
      if (offlineConfirmation) {
        checkLocator(offlineConfirmation);
        assert.ok(Math.abs((offlineConfirmation.timeMs - expected.source.timeMs) - expected.heldMs) < 0.001);
      }
      if (result) {
        assert.equal(event.settlement.kind, result.kind);
        assert.equal(event.settlement.outcome, result.outcome);
      }
    }
  }
});
