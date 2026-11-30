import assert from 'node:assert/strict';
import test from 'node:test';
import { confirmedDiscard, earlyDiscard, table } from '../fixtures/phase-two-contract.mjs';
import { createWindowsEventTimeline } from '../src/phase2/windows-event-timeline.mjs';

function at(timeMs) {
  return { ...table, source: { ...table.source, timeMs }, state: { ...table.state, observation: 'table',
    activeSeat: 'left', countdownSeconds: 5, remainingTiles: 27, seats: table.state.seats.map(seat => seat.position === 'top'
      ? { ...seat, visibleDiscards: ['5m'], discards: ['5m', null] } : seat) } };
}

test('Windows timeline separates confirmed events from stable board evidence and retains their source', () => {
  const timeline = createWindowsEventTimeline();
  timeline.observe([at(60)]);
  timeline.observe([at(180)]);
  timeline.observe([earlyDiscard, at(230)]);
  timeline.observe([confirmedDiscard, confirmedDiscard, at(290)]);
  timeline.observe([], 'capture-region-occluded');
  const { events, latest } = timeline.read(0);
  assert.deepEqual(events.map(({ type }) => type), ['capture', 'round-start', 'active-seat', 'countdown', 'wall-count',
    'river-evidence', 'river-evidence', 'discard', 'discard', 'capture']);
  assert.equal(events.find(event => event.type === 'round-start').historyComplete, false);
  assert.equal(events.find(event => event.type === 'countdown').countdownSeconds, 5);
  assert.deepEqual(events.find(event => event.position === 'top').tiles, ['5m']);
  assert.equal(events.find(event => event.refinement).tile, '9p');
  assert.equal(events.find(event => event.refinement).timeMs, confirmedDiscard.source.timeMs);
  assert.deepEqual(timeline.read(latest), { events: [], latest });
  timeline.target();
  assert.equal(timeline.read(latest).events[0].type, 'target');
});

test('Windows timeline uses a bounded page cursor without truncating earlier events', () => {
  const timeline = createWindowsEventTimeline();
  for (let index = 0; index < 114; index++) timeline.observe([], `test-${index}`);
  assert.equal(timeline.read(0).events.length, 100);
  assert.equal(timeline.read(100).events[0].seq, 101);
  assert.equal(timeline.read(100).events.at(-1).seq, 114);
  assert.equal(timeline.latest(), 114);
});
