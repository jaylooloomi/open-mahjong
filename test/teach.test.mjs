import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildSnapshotDocument, emptyState } from '../src/phase1/snapshot.mjs';
import { buildPractice, buildStudyPractice, buildTeachingReview } from '../scripts/teach.mjs';

test('practice answers and video source evidence survive the Phase 2 handoff', () => {
  assert.deepEqual(buildPractice().exercises.slice(0, 10).map(exercise => exercise.answer.status),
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

test('teaches two-sided and edge completions and preserves uncertainty from a visible prompt', () => {
  const { lessons, exercises } = buildPractice();
  assert.equal(exercises.length, 13);
  assert.deepEqual(exercises.slice(10).map(({ id, answer }) => [id, answer.status, answer.reason]), [
    ['chi-two-sided', 'valid', 'basic-evidence-consistent'],
    ['chi-edge', 'invalid', 'invalid-group'],
    ['chi-prompt-unknown', 'unknown', 'missing-evidence'],
  ]);
  assert.match(exercises[11].answer.explanation, /只能補七條/u);
  const prompt = exercises[12];
  assert.match(prompt.title, /畫面顯示「吃」/u);
  assert.deepEqual(prompt.call.handTiles, ['4p', null]);
  assert.match(prompt.answer.explanation, /未亮出的手牌與玩家意圖仍未知/u);
  const lesson = lessons.find(item => item.id === 'sequence');
  assert.match(lesson.text, /雙頭.*二萬或五萬.*站壁.*七條/u);
  assert.match(lesson.source, /牌支的組合，第 1–2 頁/u);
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

test('the review indexes actual round changes without losing source sequence or counting surrounding states', () => {
  const bounds = [10, 12, 30, 40];
  const observed = { ...emptyState(), observation: 'table', activeSeat: 'bottom', countdownSeconds: 5,
    remainingTiles: 61, discardAnimation: { position: 'bottom', tile: 'E', bounds } };
  observed.seats[0].hand = ['N', '2s'];
  const middlegame = structuredClone(observed);
  middlegame.discardAnimation = null;
  middlegame.activeSeat = 'right';
  middlegame.countdownSeconds = 4;
  middlegame.remainingTiles = 60;
  middlegame.actionPrompts = { visible: true, labels: ['碰'], buttons: [{ kind: 'action', label: '碰', enabled: true, bounds }] };
  middlegame.seats[0].discards = ['E'];
  const state = [emptyState(), observed, {
    ...observed, discardAnimation: { ...observed.discardAnimation, bounds: [14, 16, 30, 40] },
  }, middlegame, { ...emptyState(), observation: 'unknown' },
  { ...emptyState(), observation: 'settlement', settlement: { outcome: 'draw', kind: 'draw-overlay' } }, emptyState()];
  const snapshots = state.map((item, sequence) => ({ sequence, state: item,
    source: { timeMs: sequence * 1000.1234, frameIndex: sequence * 59 },
    roundId: sequence > 0 && sequence < 6 ? 'round-1' : null }));
  const source = { kind: 'video', name: 'source.mp4', sha256: '3'.repeat(64) };
  const rounds = [{ id: 'round-1', status: 'complete', outcome: 'draw', firstSnapshot: 1, lastSnapshot: 5,
    start: snapshots[1].source, end: snapshots[5].source }];
  const original = buildSnapshotDocument({ source, snapshots, rounds });
  const timeline = buildTeachingReview(original).rounds[0].snapshotTimeline;

  assert.deepEqual(timeline.entries.map(({ sequence }) => sequence), [1, 3, 4, 5]);
  assert.deepEqual(timeline.entries.map(({ source }) => source), [1, 3, 4, 5].map(index => snapshots[index].source));
  assert.equal(timeline.snapshotCount, 5);
  assert.deepEqual([timeline.firstSequence, timeline.lastSequence], [1, 5]);
  assert(timeline.entries[0].changes.includes('捨牌動畫：下方 東'));
  assert(timeline.entries[1].changes.includes('倒數：4 秒'));
  assert(timeline.entries[1].changes.includes('下方捨牌：東（可能缺漏）'));
  assert(timeline.entries[1].changes.includes('操作提示：碰（可選）'));
  assert(timeline.entries[2].changes.includes('倒數：未知'));
  assert(timeline.entries[2].changes.includes('畫面：牌桌暫時無法確認'));
  assert(timeline.entries[3].changes.includes('終局：流局'));
  assert.equal(original.snapshots.length, 7);
});

test('study practice retains synthetic exercises and adds stable examples tied to the reviewed source', () => {
  const seen = { ...emptyState(), observation: 'table' };
  seen.seats[0].melds = [['1m', '2m', '3m']];
  seen.issues = seen.issues.filter(issue => issue.path !== '/seats/0/melds');
  const snapshots = [seen, seen, { ...emptyState(), settlement: { outcome: 'win' } }].map((state, sequence) => ({
    sequence, state, roundId: 'round-1', source: { timeMs: 100.1234 + sequence * 610, frameIndex: 1 + sequence * 35 },
  }));
  const source = { kind: 'video', name: 'source.mp4', sha256: '4'.repeat(64) };
  const rounds = [{ id: 'round-1', status: 'complete', outcome: 'win', firstSnapshot: 0, lastSnapshot: 2,
    start: snapshots[0].source, end: snapshots[2].source }];
  const review = buildTeachingReview(buildSnapshotDocument({ source, snapshots, rounds }));
  const { sourceExercises, ...originalPractice } = buildStudyPractice(review);
  assert.deepEqual(originalPractice, buildPractice());
  assert.equal(sourceExercises.length, 1);
  assert.equal(sourceExercises[0].answer.kind, 'chi');
  assert.equal(sourceExercises[0].sourceSha256, source.sha256);
  assert.deepEqual(sourceExercises[0].source, snapshots[0].source);
  assert.deepEqual(sourceExercises[0].evidence.lastObserved, snapshots[1].source);
});
