import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildSnapshotDocument, emptyState } from './snapshot.mjs';
import { buildPractice, buildTeachingReview } from './teach.mjs';

test('practice answers and video source evidence survive the Phase 2 handoff', () => {
  assert.deepEqual(buildPractice().exercises.map(exercise => exercise.answer.status),
    ['valid', 'valid', 'invalid', 'unknown', 'valid', 'invalid', 'valid', 'valid', 'valid', 'unknown']);
  const start = { timeMs: 1500, frameIndex: 10 };
  const end = { timeMs: 4000, frameIndex: 25 };
  const video = buildSnapshotDocument({
    source: { kind: 'video', name: 'synthetic.mp4', sha256: '0'.repeat(64) },
    rounds: [{ id: 'round-1', start, end, firstSnapshot: 0, lastSnapshot: 1, outcome: 'draw', status: 'complete' }],
    snapshots: [
      { sequence: 0, source: start, roundId: 'round-1',
        state: { ...emptyState(), discardAnimation: { position: 'top', tile: 'E' },
          actionPrompts: { visible: true, labels: ['碰'] } } },
      { sequence: 1, source: end, roundId: 'round-1',
        state: { ...emptyState(), settlement: { outcome: 'draw', kind: 'draw-overlay' } } },
    ],
  });
  const [round] = buildTeachingReview(JSON.stringify(video)).rounds;
  assert.deepEqual(round.opening.source, start);
  assert.equal(round.opening.tile, 'E');
  assert.deepEqual(round.visiblePromptExamples, [{ labels: ['碰'], source: start }]);
  assert.deepEqual(round.ending.source, end);
  assert.equal(round.ending.proof, 'draw-overlay');
  assert.equal(round.handShape.status, 'unknown');
});

test('the review associates only verified post-result face observations with a finished round', () => {
  const start = { timeMs: 100, frameIndex: 1 };
  const end = { timeMs: 3000, frameIndex: 30 };
  const observeFrom = { timeMs: 3500, frameIndex: 35 };
  const observeThrough = { timeMs: 4000, frameIndex: 40 };
  const bounds = [50, 50, 31, 43];
  const video = buildSnapshotDocument({
    source: { kind: 'video', name: 'synthetic.mp4', sha256: '1'.repeat(64) },
    rounds: [{ id: 'round-1', start, end, firstSnapshot: 0, lastSnapshot: 1, outcome: 'win', status: 'complete' }],
    snapshots: [
      { sequence: 0, source: start, roundId: 'round-1', state: emptyState() },
      { sequence: 1, source: end, roundId: 'round-1', state: emptyState() },
      { sequence: 2, source: { timeMs: 9000, frameIndex: 90 }, roundId: null, state: emptyState() },
    ],
  });
  const supplement = {
    schemaVersion: 1, source: video.source,
    rounds: [{ roundId: 'round-1', outcome: 'win', startMs: 3000.01, endMs: 9000.01, rows: [{
      source: observeFrom, through: observeThrough,
      reveal: { layout: 'settlement-table-v1', seats: [{ position: 'top', rows: [
        { bounds, faces: [{ tile: 'E', bounds }, { tile: null, bounds }] },
      ] }] },
    }] }],
  };
  const result = buildTeachingReview(video, { reveals: supplement }).rounds[0];
  assert.deepEqual(result.ending.source, end);
  assert.deepEqual(result.postResultReveal.source, observeFrom);
  assert.equal(result.postResultReveal.knownFaces, 1);
  assert.equal(result.handShape.status, 'unknown');
  supplement.rounds[0].rows[0].source = start;
  assert.throws(() => buildTeachingReview(video, { reveals: supplement }), /outside its post-result window/);
  const row = supplement.rounds[0].rows[0];
  row.source = { ...observeFrom, frameIndex: 29 };
  assert.throws(() => buildTeachingReview(video, { reveals: supplement }), /outside its post-result window/);
  row.source = observeFrom;
  supplement.rounds[0].outcome = 'draw';
  assert.throws(() => buildTeachingReview(video, { reveals: supplement }), /mismatched replay window/);
  supplement.rounds[0].outcome = 'win';
  row.reveal.seats[0].rows[0].faces[0].tile = 'unsupported';
  assert.throws(() => buildTeachingReview(video, { reveals: supplement }), /bounds or label/);
});

test('the review shows a stable source settlement without changing the round ending', () => {
  const bounds = [50, 50, 31, 43];
  const field = (label, text, value) => ({ label, text, value, bounds, labelBounds: bounds });
  const display = (hand, total) => ({ kind: 'winner-score-display-v1', bounds,
    fields: { handWinnings: field('當手贏得', hand, Number(hand)),
      totalReceived: field('共得神幣', total, total === null ? null : Number(total)), totalTai: field('總台數', '2', 2) },
  });
  const timed = (sequence, timeMs, state, roundId = null) => ({ sequence, source: { timeMs, frameIndex: sequence }, state, roundId });
  const observations = [
    timed(0, 100, emptyState(), 'round-1'),
    timed(1, 1000, { ...emptyState(), settlement: { outcome: 'win' } }, 'round-1'),
    timed(2, 1100, { ...emptyState(), settlement: { display: display('2', '2') } }),
    timed(3, 1120, emptyState()),
    timed(4, 1450, { ...emptyState(), settlement: { display: display('765', null),
      roles: { bottom: { position: 'bottom', label: '胡牌', bounds }, left: null, top: null, right: null },
      currencyDeltas: { bottom: { position: 'bottom', text: '+765', value: 765, bounds }, left: null, top: null, right: null },
      visibleLineItems: [{ slot: 0, label: null, tai: 2, labelBounds: bounds, taiBounds: bounds }] } }),
    timed(5, 1880, emptyState()),
  ];
  const round = { id: 'round-1', status: 'complete', outcome: 'win', firstSnapshot: 0, lastSnapshot: 1,
    start: observations[0].source, end: observations[1].source };
  const source = { kind: 'video', name: 'synthetic.mp4', sha256: '1'.repeat(64) };
  const [reviewed] = buildTeachingReview(buildSnapshotDocument({ source, snapshots: observations, rounds: [round] })).rounds;
  assert.deepEqual(reviewed.ending.source, round.end);
  assert.deepEqual(reviewed.displayedSettlement.source, observations[4].source);
  assert.deepEqual(reviewed.displayedSettlement.values.map(value => value.text), ['765', null, '2']);
  assert.deepEqual(reviewed.displayedSettlement.roles, [{ position: 'bottom', label: '胡牌' }]);
  assert.deepEqual(reviewed.displayedSettlement.deltas, [{ position: 'bottom', text: '+765', value: 765 }]);
  assert.deepEqual(reviewed.displayedSettlement.lineItems, [{ slot: 0, label: null, tai: 2 }]);
});
