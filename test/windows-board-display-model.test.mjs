import assert from 'node:assert/strict';
import test from 'node:test';
import { decision, table as fixture } from '../fixtures/phase-two-contract.mjs';
import { windowsBoardDisplayModel } from '../src/phase2/windows-board-display-model.mjs';

const table = { ...fixture, state: { ...fixture.state, observation: 'table', turnDirection: 'counterclockwise' } };
const waitGroups = { basis: 'equal-candidates', groups: [{ id: 'dot', tiles: ['2p', '5p', '8p'], share: .5 }] };
const snapshot = {
  controller: true, status: 'live', revision: 50, foreground: true, armed: true, clickMode: 'window',
  preview: { index: 103, width: table.geometry.width, height: table.geometry.height }, validMs: 900,
  overlay: { enabled: true, visible: true, markers: 2 }, strategy: { mode: 'offense', styleName: '均衡' },
  opponentWaits: { runId: table.runId, matchId: table.matchId, roundId: table.roundId,
    seats: [{ position: 'right', waitGroups, evidenceCount: 6 }], selfRead: { waitGroups, evidenceCount: 3 } },
  decision: { ...decision, recommendedSlotId: 'slot-1',
    recommendationGroups: { overall: ['slot-1', 'slot-2'], balanced: [], attack: ['slot-1', 'slot-2'], defense: [] },
    candidates: [
      { ...decision.candidates[0], offense: { shanten: 0, improvements: [{ tile: '9p', remaining: 2, shanten: -1 }] } },
      { ...decision.candidates[1], offense: { shanten: 1, improvements: [{ tile: '8p', remaining: 2, shanten: 0 }] } },
      decision.candidates[2],
    ],
  },
  lastAction: { performed: true, intentId: 'click-1', tile: '5m' },
};

test('projects the exact Windows preview, physical slots, decision facts and seat groups to the six-card board', () => {
  const events = [
    { seq: 1, type: 'discard', position: 'left', timeMs: 800, frameIndex: 48, tile: 'E', evidence: 'river' },
    { seq: 2, type: 'target', timeMs: null, frameIndex: null },
  ];
  const model = windowsBoardDisplayModel(snapshot, { table, events, canReselect: true, styles: ['均衡', '防守'] });
  assert.equal(model.frameIndex, 103);
  assert.deepEqual(model.board, [0, 0, 1150, 720]);
  assert.equal(model.geometryVersion, 'geometry-2');
  assert.equal(model.decision.sourceFrameIndex, 48);
  assert.equal(model.remainingMs, 900);
  assert.deepEqual(model.decision.recommendationGroups, snapshot.decision.recommendationGroups);
  assert.deepEqual(model.decision.candidates.map(({ slotId, tile, bounds, waits }) => [slotId, tile, bounds, waits]), [
    ['slot-1', '5m', [90, 625, 33, 46], [{ tile: '9p', remaining: 2 }]],
    ['slot-2', '5m', [126, 625, 33, 46], []],
    ['slot-3', null, [162, 625, 33, 46], null],
  ]);
  assert.deepEqual(model.seats.find(({ position }) => position === 'right').groups,
    [{ id: 'dot', tiles: ['2p', '5p', '8p'], probability: .5 }]);
  assert.equal(model.publicView.evidenceCount, 3);
  assert.equal(model.seats.find(({ position }) => position === 'left').discardCount, 1);
  assert.deepEqual(model.events.map(({ sequence, label }) => [sequence, label]),
    [[2, '已重新框選牌桌'], [1, '左家捨牌 東風']]);
  assert.deepEqual(model.action, { label: '打出5萬', status: 'sent', id: 'click-1', reason: null });
  assert.equal(model.autoAllowed, true);
  assert.deepEqual(model.captureControls, {
    paused: false, selecting: false, hasTarget: true, targetSelectionStatus: null, canReselect: true,
  });
  assert.equal(model.windowsControls.clickMode, 'window');
  assert.deepEqual(model.windowsControls.styles, ['均衡', '防守']);
});

test('stale frame advice loses its markers, and a stale wait report cannot cross rounds', () => {
  const later = { ...table, roundId: 'round-2', source: { ...table.source, frameIndex: 49 } };
  const model = windowsBoardDisplayModel(snapshot, { table: later });
  assert.equal(model.frameIndex, 103);
  assert.equal(model.decision, null);
  assert.equal(model.remainingMs, null);
  assert.ok(model.seats.every(seat => seat.groups.length === 0));
  assert.deepEqual(model.publicView.groups, []);
});

test('board controls follow the Windows lease, capture selection and logging state', () => {
  const passive = windowsBoardDisplayModel({ ...snapshot, controller: false }, { table, canReselect: true });
  assert.equal(passive.captureControls, null);
  assert.equal(passive.autoAllowed, false);
  assert.equal(passive.autoEnabled, false);
  assert.equal(passive.windowsControls.controller, false);
  assert.ok(passive.decision);
  const selecting = windowsBoardDisplayModel({ ...snapshot, status: 'selecting', armed: false }, { table, canReselect: true });
  assert.equal(selecting.captureControls.selecting, true);
  assert.equal(selecting.captureControls.targetSelectionStatus, 'selecting');
  assert.equal(selecting.frameIndex, null);
  assert.equal(selecting.decision, null);
  assert.equal(selecting.autoAllowed, false);
  const blocked = windowsBoardDisplayModel({ ...snapshot, status: 'blocked', armed: false, blocked: 'window-hidden-or-minimized' });
  assert.equal(blocked.blockedReason, '視窗已隱藏或最小化');
  assert.equal(blocked.windowsControls.observing, false);
  const failedJournal = windowsBoardDisplayModel({ ...snapshot, journalFailed: true, armed: false }, { table });
  assert.equal(failedJournal.autoAllowed, false);
  assert.ok(failedJournal.decision);
});
