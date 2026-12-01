import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildBoardReplayTimeline, buildReplayConcat, requireCompletedWindowsReplay, verifyReplayMedia, verifyReplayPortrait,
} from '../../scripts/render-phase3-board-replay.mjs';

const start = Date.parse('2026-12-01T02:36:00.000Z');
const wall = relative => new Date(start + relative).toISOString();

function capture(index, time, family = 'table') {
  return {
    type: 'frame',
    frame: {
      index, observedAtMs: 100 + time, observedAt: wall(time), image: `frames/${String(index).padStart(6, '0')}.ppm`,
      sha256: 'a'.repeat(64),
    },
    view: { family },
    events: family === 'settlement' ? [{ type: 'settlement', roundId: 'round-1', settlement: { outcome: 'draw' } }] : [],
  };
}

function display(index, frameTimeMs, sourceTimeMs, values = {}) {
  return {
    type: 'display',
    model: {
      mode: 'anchored', frameIndex: index, frameTimeMs, sourceTimeMs, availableAt: wall(sourceTimeMs),
      ...values,
    },
  };
}

const evidence = timeline => timeline.samples.map(sample => [
  sample.videoPtsMs, sample.capture?.frame.index ?? null, sample.status, sample.model?.decision?.tile ?? null,
]);

test('associates only current authenticated images with models at their actual logged availability', () => {
  const initial = [capture(2, 0), capture(4, 120.25)];
  const shown = [display(2, 0, 55.20, { decision: { tile: 'E' } })];
  const captureFuture = capture(7, 245.55, 'settlement');
  const late = display(2, 0, 135.00, { decision: { tile: 'F' } });
  const next = display(4, 120.25, 160.10, { decision: { tile: 'P' } });
  const last = display(7, 245.55, 248.90, { status: '結算' });
  const past = buildBoardReplayTimeline(initial, shown);
  const full = buildBoardReplayTimeline([...initial, captureFuture], [...shown, late, next, last]);
  assert.deepEqual(evidence(full).slice(0, past.samples.length), evidence(past));
  assert.deepEqual(evidence(full), [
    [0, 2, 'display-pending', null], [56, 2, 'display', 'E'],
    [121, 4, 'display-pending', null], [135, 4, 'display-pending', null], [161, 4, 'display', 'P'],
    [246, 7, 'display-pending', null], [249, 7, 'display', null],
  ]);
  assert.ok(full.samples.every(sample => sample.videoPtsMs >= sample.time));
});

test('declines future, missing, and reordered display references', () => {
  const frames = [capture(0, 0), capture(2, 100)];
  for (const rows of [
    [display(2, 100, 99)],
    [display(2, 100, 110, { availableAt: wall(99) })],
    [display(1, 0, 10)],
    [display(0, 0, 0), display(2, 101.5, 120)],
    [display(0, 0, 99), display(0, 0, 20)],
    [display(0, 0, 99, { events: [{ timeMs: 103 }] })],
    [display(null, null, 99, { decision: { tile: '2m' } })],
  ]) {
    assert.throws(() => buildBoardReplayTimeline(frames, rows));
  }
  assert.throws(() => buildBoardReplayTimeline([...frames, capture(2, 200)], [display(0, 0, 10)]), /序號/u);
  assert.throws(() => buildBoardReplayTimeline(frames, []), /補錄/u);
});

test('calibrates a run clock with an origin before the first physical capture', () => {
  const withOffset = (index, time, available) => display(index, time + 150, available + 150, { availableAt: wall(available) });
  const opening = display(null, null, 30, { availableAt: wall(-120) });
  const timeline = buildBoardReplayTimeline([capture(0, 0), capture(2, 90)], [
    opening, withOffset(0, 0, 15), withOffset(2, 90, 120),
  ]);
  assert.equal(timeline.sourceOffset, 150);
  assert.deepEqual(evidence(timeline), [
    [0, 0, 'display-pending', null], [15, 0, 'display', null],
    [90, 2, 'display-pending', null], [120, 2, 'display', null],
  ]);
});

test('marks missing capture time without inventing intervening source pictures', () => {
  const rows = [capture(0, 0), { type: 'capture-gap', from: wall(0), until: wall(500), reasons: ['window-not-foreground'] },
    capture(2, 500), capture(3, 4000)];
  const status = display(null, null, 100, { status: '等候視窗' });
  const timeline = buildBoardReplayTimeline(rows, [display(0, 0, 0), status, display(2, 500, 555), display(3, 4000, 4050)]);
  assert.deepEqual(evidence(timeline), [
    [0, 0, 'display', null], [1, null, 'capture-gap', null], [100, null, 'capture-gap', null],
    [500, 2, 'display-pending', null], [555, 2, 'display', null], [2500, 2, 'no-saved-frame', null],
    [4000, 3, 'display-pending', null], [4050, 3, 'display', null],
  ]);
  assert.deepEqual(timeline.gaps.map(gap => gap.kind), ['capture-gap', 'no-saved-frame']);

  const paused = buildBoardReplayTimeline([capture(0, 0), capture(2, 500)], [
    display(0, 0, 0), status, display(2, 500, 555),
  ]);
  assert.deepEqual(evidence(paused), [
    [0, 0, 'display', null], [100, null, 'display-status', null],
    [500, 2, 'display-pending', null], [555, 2, 'display', null],
  ]);
});

test('holds only prior round analysis while a new playable image awaits its own result', () => {
  const seats = [{ position: 'left', groups: [{ tiles: ['1m', '4m'], probability: 1 }] }];
  const publicView = { groups: [{ tiles: ['3s', '6s'], probability: 1 }] };
  const rows = [
    capture(1, 0), capture(2, 100), capture(3, 200, 'settlement'), capture(4, 300),
    { type: 'capture-gap', from: wall(300), until: wall(500) }, capture(5, 500),
  ];
  const decision = { tile: 'P' };
  const stream = [{ id: 1, timeMs: 10 }];
  const displays = [display(1, 0, 20, { status: 'table', seats, publicView, events: stream, decision }),
    display(4, 300, 320, { status: 'table', seats, publicView })];
  const { samples } = buildBoardReplayTimeline(rows, displays);
  const pending = samples.find(sample => sample.time === 100).model;
  assert.deepEqual(pending.seats, seats);
  assert.deepEqual(pending.publicView, publicView);
  assert.deepEqual(pending.events, stream);
  assert.equal(pending.decision, undefined);
  for (const boundary of [200, 300, 500]) {
    assert.equal(samples.find(sample => sample.time === boundary).model.seats, undefined);
  }
});

test('keeps distinct original frames across a millisecond collision without moving observations earlier', () => {
  const timeline = buildBoardReplayTimeline([capture(0, 0), capture(1, 14.10), capture(2, 14.40)], [
    display(0, 0, 0), display(2, 14.40, 14.70),
  ]);
  assert.deepEqual(evidence(timeline), [
    [0, 0, 'display', null], [15, 1, 'display-pending', null], [16, 2, 'display-pending', null], [17, 2, 'display', null],
  ]);
  const concat = buildReplayConcat(timeline.samples, timeline.samples.map((_, index) => `state-00000${index}.png`), 300);
  assert.match(concat, /duration 0\.015\nfile 'composited\/state-000001\.png'/u);
  assert.match(concat, /duration 0\.300\nfile 'composited\/state-000003\.png'\noption framerate 1000\n$/u);
});

test('requires a real completed Windows run and optical settlement evidence', () => {
  const source = 'windows-physical-practice';
  const summary = { source, snapshots: 2, failure: null, completedRounds: 1 };
  const frames = [{ type: 'native.start', source }, capture(0, 0), capture(2, 500, 'settlement'),
    { type: 'native.end', failure: null }];
  const timeline = buildBoardReplayTimeline(frames, [display(0, 0, 10)]);
  assert.deepEqual(requireCompletedWindowsReplay(frames, summary, timeline).map(entry => entry.capture.frame.index), [2]);
  assert.throws(() => requireCompletedWindowsReplay(frames, { ...summary, completedRounds: 2 }, timeline), /結算/u);
  assert.throws(() => requireCompletedWindowsReplay(frames.slice(0, -1), summary, timeline), /結算/u);
  assert.throws(() => requireCompletedWindowsReplay(frames, { ...summary, failure: 'cancelled' }, timeline), /結算/u);
});

test('verification checks every decoded MP4 presentation time including the held final sample', () => {
  const samples = [{ time: 0, videoPtsMs: 0 }, { time: 423.711, videoPtsMs: 424 }];
  const options = { width: 864, height: 1440, finalHoldMs: 200 };
  const probe = {
    streams: [{ width: 864, height: 1440, codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p',
      time_base: '1/1000', nb_read_frames: '3', has_b_frames: 0 }],
    frames: [0, 424, 624].map(time => ({ best_effort_timestamp: time })),
    format: { duration: '0.625' },
  };
  const result = verifyReplayMedia(probe, samples, options);
  assert.equal(result.decodedFrames, 3);
  assert.ok(result.maximumPresentationDelayMs < 1);
  assert.throws(() => verifyReplayMedia({ ...probe, frames: [{ best_effort_timestamp: 0 }, { best_effort_timestamp: 624 }] },
    samples, options), /解碼/u);
  assert.throws(() => verifyReplayMedia({ ...probe, format: { duration: '0.624' } }, samples, options), /解碼/u);
});

test('a portrait frame must contain every distinct physical slot, all seat cards and the latest ordered events', () => {
  const slots = Array.from({ length: 17 }, (_, index) => 'web-tile-' + (index + 1));
  const layout = {
    candidateSlots: [slots.at(-1), ...slots.slice(0, -1)], expectedSlots: slots,
    seatCards: ['左家', '對家', '右家', '我', '別人怎麼讀我'],
    eventIds: ['41', '40', '39', '38'], expectedEvents: ['41', '40', '39', '38'],
    ownWaitsVisible: true, boardVisible: true, boardWidth: 414,
    eventTop: 1236, analysisTop: 250, comparisonBottom: 1185, eventsVisible: true,
  };
  assert.equal(verifyReplayPortrait(layout, 29).candidateSlots.length, 17);
  for (const change of [
    { candidateSlots: slots.slice(0, -1) },
    { candidateSlots: [...slots.slice(0, -1), slots[0]] },
    { seatCards: ['左家', '對家', '右家', '右家', '別人怎麼讀我'] },
    { eventIds: ['40', '41', '39', '38'] },
    { ownWaitsVisible: false },
    { boardVisible: false },
    { comparisonBottom: 1250 },
  ]) {
    assert.throws(() => verifyReplayPortrait({ ...layout, ...change }, 29), /影格 29/u);
  }
  for (const change of [{ eventTop: 1225 }, { analysisTop: 235 }]) {
    assert.throws(() => verifyReplayPortrait({ ...layout, ...change }, 29, layout), /位置移動/u);
  }
  assert.doesNotThrow(() => verifyReplayPortrait({ ...layout, comparisonBottom: 780 }, 29, layout));
});
