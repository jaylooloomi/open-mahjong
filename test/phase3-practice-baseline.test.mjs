import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createPracticeBaseline } from '../scripts/phase3-practice-baseline.mjs';

test('the independent practice baseline repeats complete win and draw cases, including a separate holdout', { timeout: 90_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'open-mahjong-p3-baseline-'));
  t.after(async () => {
    await Promise.all(['practice.oracle.json', 'summary.json'].map(name => rm(join(directory, name), { force: true })));
    await rmdir(directory);
  });

  const summary = await createPracticeBaseline(directory);
  const oracleBytes = await readFile(summary.oracleFile, 'utf8');
  const oracle = JSON.parse(oracleBytes);
  assert.equal(summary.passed, true);
  assert.deepEqual(JSON.parse(await readFile(join(directory, 'summary.json'), 'utf8')), summary);
  assert.equal(summary.oracleDigest, createHash('sha256').update(oracleBytes).digest('hex'));
  assert.equal(oracle.clock, 'engine-order-only');
  assert.match(oracle.sourceDigest, /^[\da-f]{64}$/);
  assert.equal(oracle.settings.WALL_HACK, '');
  assert.ok(oracle.cases.length >= 3);
  assert.equal(new Set(oracle.cases.map(value => value.seed)).size, oracle.cases.length);
  assert.equal(oracle.cases.filter(value => value.purpose === 'holdout').length, 1);
  assert.deepEqual(new Set(oracle.cases.map(value => value.settlement.kind)), new Set(['win', 'draw']));

  let hasDifferentSlotsWithSameFace = false;
  let hasExplicitPass = false;
  for (const value of oracle.cases) {
    const { seed, purpose, repetitions, digest, ...trace } = value;
    const stats = summary.cases.find(item => item.seed === seed);
    assert.equal(stats.purpose, purpose);
    assert.equal(stats.repetitions, 2);
    assert.equal(repetitions, 2);
    assert.equal(digest, createHash('sha256').update(JSON.stringify(trace)).digest('hex'));
    assert.equal(trace.initial.ownRack.length, 16);
    const dealtFaces = trace.initial.ownRack.map(tile => tile.face);
    assert.deepEqual(dealtFaces, dealtFaces.toSorted((a, b) => a - b));
    assert.ok(trace.initial.ownRack.every(tile => !tile.latest && !tile.drawn));
    assert.equal(trace.events[0].type, 'round.start');
    assert.equal(stats.engineEvents, trace.events.length);
    assert.equal(stats.decisionWindows, trace.steps.length);
    assert.equal(trace.steps[0].selected.kind, 'start-hand');
    assert.equal(new Set(trace.steps.map(step => step.id)).size, trace.steps.length);
    assert.deepEqual(trace.events.map(event => event.seq), trace.events.map((_, index) => index + 1));
    assert.equal(trace.settlement.next.label, '打下一局');
    assert.equal(trace.events.at(-1).type, trace.settlement.kind === 'win' ? 'round.score' : 'round.draw');

    const expectedOwnDiscards = trace.events.filter(event => event.type === 'discard' && event.details.seat === 0);
    const chosenOwnDiscards = trace.steps.filter(step => step.selected.kind === 'discard');
    assert.deepEqual(chosenOwnDiscards.map(step => step.ackEvent), expectedOwnDiscards.map(event => event.seq));
    for (const step of trace.steps) {
      const ack = trace.events[step.ackEvent - 1];
      assert.ok(ack.seq > step.afterEvent);
      assert.ok(step.actions.some(action => JSON.stringify(action) === JSON.stringify(step.selected)));
      const rack = step.state.ownRack;
      assert.deepEqual(rack.map(tile => tile.slot), rack.map((_, index) => index));
      assert.equal(new Set(rack.map(tile => tile.tileId)).size, rack.length);
      assert.ok(step.state.seats.every(seat => !('rack' in seat)));
      if (step.kind === 'claim') {
        assert.equal(ack.type, 'claim.responses');
        assert.ok(step.actions.some(action => action.kind === 'pass'));
        hasExplicitPass ||= step.selected.kind === 'pass';
      }
      if (step.selected.kind !== 'discard') continue;
      assert.equal(ack.details.face, step.selected.face);
      assert.equal(ack.details.tileId, step.selected.tileId);
      for (const option of step.actions.filter(action => action.kind === 'discard')) {
        assert.equal(rack[option.slot].tileId, option.tileId);
        assert.equal(rack[option.slot].face, option.face);
      }
      const duplicates = step.actions.filter(action => action.kind === 'discard' && action.face === step.selected.face);
      hasDifferentSlotsWithSameFace ||= new Set(duplicates.map(action => action.slot)).size > 1;
    }
  }
  const { initial, steps } = oracle.cases.find(value => value.seed === 11427);
  const openingDiscard = steps.find(step => step.kind === 'discard');
  const openingRack = openingDiscard.state.ownRack;
  assert.deepEqual(openingRack.slice(0, -1), initial.ownRack);
  assert.equal(openingRack.at(-1).latest, true);
  assert.equal(openingRack.at(-1).drawn, true);
  assert.equal(hasDifferentSlotsWithSameFace, true);
  assert.equal(hasExplicitPass, true);
});
