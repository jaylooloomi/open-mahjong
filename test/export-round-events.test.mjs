import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildRoundEvents } from '../scripts/export-round-events.mjs';
import { buildSnapshotDocument, emptyState } from '../src/phase1/snapshot.mjs';

const video = { kind: 'video', name: 'clip.mp4', sha256: 'a'.repeat(64) };
const bounds = [10, 20, 12, 14];

function table({ discards = [], melds = [], animation, activeSeat, countdownSeconds, actionPrompts } = {}) {
  const state = emptyState();
  state.observation = 'table';
  state.issues = state.issues.filter(issue => !['/seats/0/discards', '/seats/0/melds'].includes(issue.path));
  Object.assign(state.seats[0], { discards, melds });
  return Object.assign(state, { discardAnimation: animation, activeSeat, countdownSeconds, actionPrompts });
}

function document(states, { start = 1, end = states.length - 2, partial = false, frames = true } = {}) {
  const roundId = 'round-1';
  const snapshots = states.map(([timeMs, state], index) => ({
    sequence: index + 9,
    source: { timeMs, frameIndex: frames ? index * 2 : null },
    roundId: index >= start && index <= end ? roundId : null,
    state,
  }));
  return buildSnapshotDocument({ source: video, snapshots, rounds: [{
    id: roundId, start: partial ? null : snapshots[start].source, end: partial ? null : snapshots[end].source,
    status: partial ? 'partial' : 'complete', outcome: partial ? 'unknown' : 'win',
    firstSnapshot: snapshots[start].sequence, lastSnapshot: snapshots[end].sequence,
  }] });
}

test('exports only selected observations with clip and original locators', () => {
  const prompts = { visible: true, labels: ['碰'], bounds, buttons: [
    { kind: 'action', label: '碰', enabled: null, bounds },
  ] };
  const moving = { position: 'right', tile: null, bounds };
  const face = { ...moving, tile: 'F' };
  const occluded = table({ discards: [] });
  occluded.issues.push({ path: '/seats/0/discards/0', reason: 'occluded' });
  const result = buildRoundEvents(document([
    [0, table({ animation: { position: 'left', tile: 'E' } })],
    [25, table({ animation: moving, activeSeat: 'right', countdownSeconds: 6, actionPrompts: prompts })],
    [100, table({ animation: face, activeSeat: 'right', countdownSeconds: 6,
      actionPrompts: { ...prompts, bounds: [11, 20, 12, 14] } })],
    [250, table({ discards: ['F'], activeSeat: 'right', countdownSeconds: 5 })],
    [450, table({ discards: ['F', 'N'], activeSeat: 'right', countdownSeconds: 5 })],
    [500, table({ discards: ['F'], melds: [['2p', '3p', '4p']] })],
    [700, occluded],
    [720, table({ discards: ['F', 'P'], melds: [['2p', null, '4p']] })],
    [900, { ...emptyState(), observation: 'settlement', settlement: { kind: 'self-draw-overlay' } }],
    [960, table({ animation: { position: 'bottom', tile: 'N' } })],
  ]), { sourceOffsetMs: 1000.5, sourceOffsetFrame: 300 });

  assert.equal(result.source.sha256, video.sha256);
  assert.equal(result.events[0].type, 'round-start');
  assert.equal(result.events.at(-1).type, 'round-end');
  assert.equal(result.events.at(-1).settlementKind, 'self-draw-overlay');
  assert.deepEqual(result.events.map(event => event.source.snapshotSequence),
    result.events.map(event => event.source.snapshotSequence).sort((a, b) => a - b));
  const [animation, ...extras] = result.events.filter(event => event.type === 'discard-animation');
  assert.equal(extras.length, 0);
  assert.equal(animation.position, 'right');
  assert.equal(animation.tile, null);
  assert.deepEqual(animation.through, animation.identified.source);
  assert.equal(animation.identified.tile, 'F');
  assert.deepEqual(animation.source, {
    timeMs: 25, frameIndex: 2, originalTimeMs: 1025.5, originalFrameIndex: 302, snapshotSequence: 10,
  });
  assert.equal(animation.identified.source.originalFrameIndex, 304);
  assert.deepEqual(result.events.filter(event => event.type === 'discard-row-change')
    .map(({ before, after }) => [before, after]), [[[], ['F']], [null, ['F', 'P']]]);
  assert.deepEqual(result.events.filter(event => event.type === 'visible-meld-change').map(event => event.after),
    [[{ shape: 'chi', tiles: ['2p', '3p', '4p'] }]]);
  assert.deepEqual(result.events.filter(event => event.type === 'countdown-change').map(event => event.value),
    [{ seconds: 6, position: 'right' }, { seconds: 5, position: 'right' }, null]);
  assert.deepEqual(result.events.filter(event => event.type === 'active-seat-change').map(event => event.value),
    ['right', null]);
  const promptEvents = result.events.filter(event => event.type === 'action-prompt-change');
  assert.equal(promptEvents.length, 2);
  assert.equal(promptEvents[0].value.buttons[0].enabled, null);
  assert.equal(promptEvents[1].value, null);
});

test('keeps missing boundaries and frame mapping unknown and rejects mismatched selection or offsets', () => {
  const input = document([[0, table({ activeSeat: 'left' })]], { start: 0, end: 0, partial: true, frames: false });
  const result = buildRoundEvents(input, { sourceOffsetFrame: 50 });
  assert.equal(result.round.start, null);
  assert.equal(result.round.end, null);
  assert.deepEqual(result.events.map(event => [event.type, event.source.frameIndex, event.source.originalFrameIndex]),
    [['active-seat-change', null, null]]);
  assert.throws(() => buildRoundEvents(input, { roundId: 'round-2' }), /Round not found/);
  assert.throws(() => buildRoundEvents(input, { sourceOffsetFrame: 1.25 }), /offset/);
  assert.throws(() => buildRoundEvents(input, { sourceOffsetMs: -1 }), /offset/);
});

test('retains visible gap boundaries, stable wall counts and one source-backed settlement observation', () => {
  const wall = remainingTiles => ({ ...table(), remainingTiles });
  const settlement = (details = {}) => ({
    ...emptyState(), observation: 'settlement',
    settlement: { kind: 'winner-badge', outcome: 'win', ...details },
  });
  const roles = { bottom: { position: 'bottom', label: '自摸', bounds }, left: null, top: null, right: null };
  const currencyDeltas = { bottom: { position: 'bottom', text: '+2,975', value: 2975, bounds },
    left: null, top: null, right: null };
  const result = buildRoundEvents(document([
    [0, wall(59)],
    [175, wall(22)],
    [190, wall(58)],
    [350, { ...emptyState(), observation: 'unknown' }],
    [410, wall(57)],
    [575, settlement()],
    [650, settlement({ roles })],
    [670, settlement({ roles, currencyDeltas })],
    [700, settlement({ roles, currencyDeltas })],
    [730, table()],
    [760, settlement({ roles, currencyDeltas })],
  ], { start: 0, end: 5 }));
  assert.deepEqual(result.events.filter(event => event.type.startsWith('observation-gap')).map(event =>
    [event.type, event.source.timeMs]), [['observation-gap-start', 350], ['observation-gap-end', 410]]);
  assert.deepEqual(result.events.filter(event => event.type === 'wall-count-change').map(event =>
    [event.source.timeMs, event.value]), [[0, 59], [190, 58], [350, null], [410, 57], [575, null]]);
  assert.equal(result.round.end.timeMs, 575);
  const post = result.events.filter(event => event.type === 'post-result-settlement');
  assert.equal(post.length, 1);
  assert.equal(post[0].source.timeMs, 670);
  assert.equal(post[0].settlement.currencyDeltas.bottom.value, 2975);
});
