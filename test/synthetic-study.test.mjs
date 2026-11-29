import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateSyntheticExercises } from '../src/phase1/synthetic-study.mjs';

test('seeded exercises are reproducible, physically plausible, and cover all outcomes', () => {
  const examples = generateSyntheticExercises({ seed: 20261129, count: 30 });
  assert.deepEqual(examples, generateSyntheticExercises({ seed: 20261129, count: 30 }));
  assert.notDeepEqual(examples, generateSyntheticExercises({ seed: 42, count: 30 }));
  assert.deepEqual([...new Set(examples.map(example => example.answer.status))], ['valid', 'invalid', 'unknown']);
  for (const { concealed, answer } of examples) {
    assert.equal(concealed.length, 17);
    for (const tile of new Set(concealed)) assert(concealed.filter(value => value === tile).length <= 4);
    if (answer.status === 'unknown') assert.equal(concealed.filter(value => value === null).length, 1);
    if (answer.status === 'invalid') assert.equal(answer.reason, 'no-normal-shape');
  }
  assert.throws(() => generateSyntheticExercises({ seed: -1, count: 10 }), /Seed/);
});
