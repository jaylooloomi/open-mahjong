import assert from 'node:assert/strict';
import test from 'node:test';
import { RULE_PROFILE } from '../src/shared/rules-tw16.mjs';
import { buildSourceExercises } from '../src/phase1/source-practice.mjs';

const source = { kind: 'video', name: 'synthetic.mp4', sha256: 'a'.repeat(64) };
const locator = timeMs => ({ timeMs, frameIndex: timeMs / 10 });
const example = (type, tiles, from, to, observations = 5) => ({
  type, tiles, position: 'bottom', firstObserved: locator(from), lastObserved: locator(to), observations,
});
const round = (id, start, end, visibleGroupExamples) => ({
  id, opening: { source: locator(start) }, ending: { source: locator(end) }, visibleGroupExamples,
});

test('selects one stable verified group per eligible round and retains the original source', () => {
  const review = {
    profile: RULE_PROFILE,
    source,
    rounds: [
      round('one', 1000, 3000, [
        example('chi', ['1p', '2p', '3p'], 1210, 1910),
        example('pon', ['P', 'P', 'P'], 1100, 2400, 11),
        example('chi', ['3m', '2m', '1m'], 1400, 2700, 11),
        example('pon', ['E', 'E', null], 1000, 2600),
      ]),
      round('two', 4000, 7000, [
        example('kong', ['S', 'S', 'S', 'S'], 4310, 6620),
      ]),
      round('three', 8000, 9000, [
        example('pon', ['W', 'W', null], 8120, 8800),
        example('chi', ['4m', '4m', '4m'], 8120, 8800),
        example('chi', ['4m', '5m', '6m'], 8030, 8330),
        example('pon', ['F', 'F', 'F'], 7900, 8700),
        { ...example('pon', ['P', 'P', 'P'], 8100, 9000), firstObserved: { timeMs: 8100, frameIndex: null } },
      ]),
    ],
  };
  const before = structuredClone(review);
  const exercises = buildSourceExercises(review);
  assert.deepEqual(exercises.map(row => [row.roundId, row.answer.kind]), [['one', 'pon'], ['two', 'kong']]);
  assert.deepEqual(exercises[0].tiles, ['P', 'P', 'P']);
  assert.deepEqual(exercises[0].source, { timeMs: 1100, frameIndex: 110 });
  assert.deepEqual(exercises[0].evidence, { lastObserved: { timeMs: 2400, frameIndex: 240 }, observations: 11 });
  assert.equal(exercises[0].sourceSha256, source.sha256);
  assert.deepEqual(exercises[0].choices.map(row => row.label), ['順子', '刻子', '槓子']);
  assert.match(exercises[0].answer.explanation, /三張.*刻子/u);
  assert.match(exercises[1].answer.explanation, /四張.*槓子/u);
  assert.equal(exercises[0].answer.ruleSource, RULE_PROFILE.source);
  assert.deepEqual(exercises, buildSourceExercises(review));
  exercises[0].tiles[0] = '1m';
  assert.deepEqual(review, before);
  assert.throws(() => buildSourceExercises({ ...review, source: { ...source, sha256: 'bad' } }), /source-identified/);
});
