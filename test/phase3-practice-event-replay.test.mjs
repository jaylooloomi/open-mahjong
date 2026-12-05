import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { table } from '../fixtures/phase-two-contract.mjs';
import { createPracticePublicTileProjection, createPracticeReplayReader, createPracticeReplayWriter, readPracticeReplayEvent } from '../src/phase3/practice-event-replay.mjs';
import { openPracticeMonitorLog } from '../src/phase3/practice-monitor-log.mjs';
import { createPracticeResume } from '../src/phase3/practice-resume.mjs';

const sessionId = '76afc913-9b02-4d7e-af50-4f3697493599';
const at = '2026-12-03T15:00:00Z';
const positions = ['bottom', 'left', 'top', 'right'];

function screen({ roundId = 'round-1', frameIndex = 0, seats = [], state = {}, ...rest } = {}) {
  return { sessionId, runId: 'playback-1', roundId, frameIndex, status: 'table',
    seats: positions.map(position => ({ position, hand: null, melds: [], activity: [],
      ...seats.find(item => item.position === position) })), ...state, ...rest };
}

test('same-frame discard events preserve their own marks and suit lines', () => {
  const writer = createPracticeReplayWriter();
  const initial = writer.capture(screen({ state: { visibleRiverFaces: [] } }), [], null, at);
  const activity = ['1p', '5s'].map((tile, index) => ({
    id: 'discard/' + index, kind: 'discard', position: 'bottom', tiles: [tile],
  }));
  const events = activity.map((item, index) => ({ id: index + 1, type: 'discard', activityId: item.id }));
  const update = writer.capture(screen({ frameIndex: 1, seats: [{ position: 'bottom', activity }],
    state: { visibleRiverFaces: ['1p', '5s'] } }), events, null, at);
  const snapshots = events.map(event => {
    const reader = createPracticeReplayReader(sessionId, event.id);
    return [...initial.rows, ...update.rows].map(row => reader.push(row)).find(Boolean);
  });
  assert.deepEqual(snapshots[0].analysis.table.bottom.activity, activity.slice(0, 1));
  assert.equal(snapshots[0].analysis.table.bottom.marks['5s'], undefined);
  assert.equal(snapshots[1].analysis.table.bottom.marks['5s'].black, true);
  assert.ok(snapshots[0].analysis.hands.at(-1).lines.some(line => line.includes('5s')));
  assert.ok(!snapshots[1].analysis.hands.at(-1).lines.some(line => line.includes('5s')));
});

test('all actual Windows baseline discards can be restored at their own event with no fabricated fast actions', async () => {
  const fixture = JSON.parse(await readFile(new URL('../fixtures/phase3/windows-event-baseline.json', import.meta.url)));
  for (const rounds of [fixture.normal, fixture.fast]) {
    const writer = createPracticeReplayWriter();
    let eventId = 0;
    for (const round of rounds) {
      const roundId = 'round-' + round.round;
      const activities = Object.fromEntries(positions.map(position => [position, []]));
      const rows = [];
      for (const [position, face] of round.events) {
        const event = { id: ++eventId, roundId, type: 'discard', position, tiles: [face] };
        activities[position].push(event);
        const model = screen({ roundId, frameIndex: eventId,
          seats: positions.map(position => ({ position, activity: [...activities[position]] })) });
        const update = writer.capture(model, [event], null, at);
        rows.push(...update.rows);
        const target = createPracticeReplayReader(sessionId, eventId);
        const restored = rows.map(row => target.push(row)).at(-1);
        assert.deepEqual(restored.event, event);
        for (const seat of restored.seats) assert.deepEqual(seat.activity, activities[seat.position]);
      }
      assert.equal(rows.filter(row => row.type === 'replay-event').length, round.events.length);
      assert(rows.filter(row => row.type === 'replay-state').slice(1).every(row =>
        Object.keys(row.seats).length === 1 && Object.values(row.seats)[0].append.length === 1));
    }
  }
});

test('persists complete claim options, can recompute both advice types and resolves across journal files', async t => {
  const root = await mkdtemp(join(tmpdir(), 'practice-event-replay-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const prior = await openPracticeMonitorLog(join(root, '2026-12-03T15-00-00-test'));
  const nextPath = join(root, '2026-12-03T15-01-00-test', 'monitor.ndjson');
  t.after(() => prior.close());
  const hand = '3s 5s 5s 6s 7s 2m 2m 4m 6m 7m 8m E E'.split(' ');
  const meld = ['3s', '4s', '5s'];
  const own = { position: 'bottom', hand, melds: [meld], discards: [], flowers: [] };
  const other = positions.filter(position => position !== 'bottom')
    .map(position => ({ position, hand: null, discards: [], melds: [], flowers: [] }));
  const first = { id: 1, type: 'claim-prompt', label: '選擇順子' };
  const view = { family: 'variants', controls: [
    ...['345條', '456條'].map(label => ({ action: 'claim-variant', label, state: 'enabled' })),
    { action: 'pass', label: '過', state: 'enabled' },
  ] };
  const claimTable = { ...table, state: { ...table.state, activeSeat: 'bottom', seats: [own, ...other],
    visibleRiverFaces: ['4s'], issues: [] } };
  await prior.observe(screen({ events: [first], seats: [own] }), {
    observation: { table: claimTable, view, adviceComputedAt: 1600 },
  });
  const nextHand = '5s 6s 7s 2m 2m 4m 6m 7m 8m E E'.split(' ');
  const second = { id: 2, type: 'meld-action', label: '吃四條' };
  const called = { ...own, hand: nextHand, melds: [meld, ['3s', '4s', '5s']] };
  const discardTable = {
    ...claimTable, source: { ...claimTable.source, frameIndex: 49 }, state: { ...claimTable.state, seats: [called, ...other] },
    turn: { ...table.turn, candidateSlots: ['2m', '4m'].map((tile, i) => ({
      id: 'after-call-' + i, tile, bounds: [90 + 36 * i, 625, 33, 46],
    })) },
  };
  await prior.observe(screen({ frameIndex: 1, events: [second, first], seats: [called] }), {
    observation: { table: discardTable, view: { family: 'table', controls: [] }, adviceComputedAt: 1600 },
  });
  await prior.close();
  const claim = await readPracticeReplayEvent(nextPath, sessionId, 1);
  assert.deepEqual(claim.seats[0].hand, hand);
  assert.equal(claim.recomputed.claim.recommendedVariant, '345條');
  const discard = await readPracticeReplayEvent(nextPath, sessionId, 2);
  assert.deepEqual(discard.seats[0].hand, nextHand);
  assert.equal(discard.recomputed.discard.recommendedSlotId, 'after-call-1');
  assert.equal(await readPracticeReplayEvent(nextPath, sessionId, 3), null);
});

test('a matched resume continues the observed own turn count and an unmatched one stays unknown', async t => {
  const root = await mkdtemp(join(tmpdir(), 'practice-turn-resume-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = { handle: 91, processId: 37 };
  const make = () => createPracticeResume(join(root, 'capture', 'monitor.ndjson'));
  const before = make();
  await before.select(target, false);
  const initial = screen({ runId: 'first', turnId: 'round-1/turn-3', geometryVersion: 'g',
    remainingTiles: 32, board: [0, 0, 800, 800], visibleRiverFaces: ['2p'],
    events: [], sourceTimeMs: 0, seats: [{ position: 'bottom', hand: ['3s'] }],
    roundScope: { startObserved: true, ownTurns: 3 } });
  const original = before.project(initial);
  await before.save(initial, original);
  const matched = make();
  await matched.select(target, false);
  const attached = { ...initial, runId: 'second', turnId: 'round-1/turn-1', roundScope: { startObserved: false, ownTurns: 1 } };
  const resumed = matched.project(attached);
  assert.equal(resumed.sessionId, original.sessionId);
  assert.deepEqual(resumed.roundScope, { startObserved: true, ownTurns: 3 });
  assert.equal(matched.project({ ...attached, turnId: 'round-1/turn-2', roundScope: { ownTurns: 2 } }).roundScope.ownTurns, 4);
  const unmatched = make();
  await unmatched.select(target, false);
  assert.deepEqual(unmatched.project({ ...attached, visibleRiverFaces: ['3p'] }).roundScope,
    { startObserved: false, ownTurns: 1 });
});

test('resume waits for a complete river and accepts a short confirmed continuation', async t => {
  const root = await mkdtemp(join(tmpdir(), 'practice-resume-delayed-river-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = { handle: 91, processId: 37 };
  const make = () => createPracticeResume(join(root, 'capture', 'monitor.ndjson'));
  const before = make();
  await before.select(target, false);
  const initial = screen({
    runId: 'first', geometryVersion: 'geometry', board: [0, 0, 800, 800], remainingTiles: 32,
    visibleRiverFaces: ['2p', '3p', '4p', '5p'],
    events: [{ id: 15, type: 'discard', label: '上家捨牌 5筒' }],
    seats: ['bottom', 'left', 'top', 'right'].map(position => ({
      position, melds: [], hand: position === 'bottom' ? ['1s', '2s', '3s', '4m', '5m', '6m'] : null,
    })),
  });
  const original = before.project(initial);
  await before.save(initial, original);
  const resumed = make();
  await resumed.select(target, false);
  const partial = { ...initial, runId: 'second', visibleRiverFaces: null, events: [] };
  const waiting = resumed.project(partial);
  assert.notEqual(waiting.sessionId, original.sessionId);
  await resumed.save(partial, waiting);
  const result = resumed.project({ ...partial, visibleRiverFaces: [...initial.visibleRiverFaces, '6p'], remainingTiles: 31 });
  assert.equal(result.sessionId, original.sessionId);
  assert.equal(result.events.at(-1).label, '上家捨牌 5筒');
});

test('public counts and seat activity project from replay events without counting a claimed discard twice', () => {
  const projection = createPracticePublicTileProjection();
  projection.push({ type: 'replay-state', id: 1, previousId: null, state: { visibleRiverFaces: ['6p'] },
    seats: { bottom: { fields: { melds: [] }, activity: [] } } });
  assert.deepEqual(projection.snapshot().publicTileCounts, [['6p', 1]]);
  const call = { kind: 'peng', tiles: ['6p', '6p', '6p'] };
  projection.push({ type: 'replay-state', id: 2, previousId: 1, state: { visibleRiverFaces: [] },
    seats: { bottom: { fields: { melds: [call.tiles] }, append: [call] } } });
  assert.deepEqual(projection.snapshot().publicTileCounts, [['6p', 3]]);
  assert.deepEqual(projection.snapshot().seats[0].activity, [call]);
  const concealed = { kind: 'kong', kongKind: 'concealed', tiles: Array(4).fill('9p') };
  projection.push({ type: 'replay-state', id: 3, previousId: 2, state: {},
    seats: { bottom: { fields: { melds: [call.tiles, concealed.tiles] }, append: [concealed] } } });
  assert.deepEqual(projection.snapshot().publicTileCounts, [['6p', 3]]);
  projection.push({ type: 'replay-state', id: 4, previousId: null, state: { visibleRiverFaces: [] }, seats: {} });
  assert.deepEqual(projection.snapshot(), {
    publicTileCounts: [], seats: [], claimAdvice: null, decision: null, lastPreviewDecision: null,
  });
});
