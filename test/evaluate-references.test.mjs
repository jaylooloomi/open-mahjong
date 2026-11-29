import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluateReferences } from '../scripts/evaluate-references.mjs';

test('reference windows can use a held state without moving its original locator', () => {
  const video = {
    source: { kind: 'video' },
    snapshots: [
      { source: { timeMs: 1000, frameIndex: 10 }, state: { labels: ['吃'] } },
      { source: { timeMs: 4000, frameIndex: 40 }, state: { labels: null } },
      { source: { timeMs: 5000, frameIndex: 50 }, state: { labels: null } },
    ],
    rounds: [{ id: 'round-1', start: { timeMs: 1000 }, end: { timeMs: 5000 }, outcome: 'win' }],
  };
  const image = { source: { kind: 'image' }, snapshots: [{ source: { timeMs: 0 }, state: { tile: 'E' } }] };
  const reference = {
    fields: [
      { input: 'image', path: '/tile', expected: 'E' },
      { input: 'video', fromMs: 2500, toMs: 2650, path: '/labels', expected: ['吃'] },
    ],
    rounds: [{ input: 'video', startMs: 1000, endMs: 5000, outcome: 'win', toleranceMs: 0 }],
  };
  const result = evaluateReferences({ image, video }, reference);
  assert.equal(result.passed, true);
  assert.deepEqual(result.observations[1].actual, {
    timeMs: 1000, frameIndex: 10, effectiveTimeMs: 2500, value: ['吃'],
  });
  reference.fields[1].fromMs = 4000;
  reference.fields[1].toMs = 4500;
  assert.equal(evaluateReferences({ image, video }, reference).observations[1].status, 'unknown');
});
