import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateBoardAcceptance, verifyModeExercise } from '../../scripts/accept-phase3-board-display.mjs';

const good = { status: 'passed', evidence: ['independent.json'], detail: 'checked' };
const suite = { exitCode: 0, log: 'npm.log' };

function acceptedRaw() {
  return {
    result: { exitCode: 0 },
    evidence: ['actual-native.json'],
    report: {
      source: 'windows-physical-board-display', version: 1, passed: true,
      checks: { captureBinding: 'passed', compositorTiming: 'passed', actionTimeline: 'passed', verifiedNativeRound: 'passed' },
      displayPresentations: [{ stepId: 'step-4', latencyMs: 423, candidateCount: 17, seatLabelCount: 3, nativeTileMarkerCount: 0 }],
      native: { passed: true, practiceMode: 'autonomous', rounds: [{ kind: 'draw' }], steps: [{ kind: 'discard', stepId: 'step-4' }] },
    },
  };
}

test('only exact physical, complete evidence and both full suites satisfy the goal', () => {
  const combinations = { repeated: good, causality: good, geometry: good, experience: good, movie: good, suites: [suite, suite] };
  assert.equal(evaluateBoardAcceptance({ ...combinations, raw: acceptedRaw() }).passed, true);
  for (const mutate of [
    report => { report.source = 'headless-test-fixture'; },
    report => { report.native.practiceMode = 'exercise'; },
    report => { report.native.rounds.length = 0; },
    report => { report.displayPresentations[0].latencyMs = 5000.01; },
    report => { report.displayPresentations[0].seatLabelCount = 4; },
    report => { report.displayPresentations[0].nativeTileMarkerCount = 1; },
    report => { report.displayPresentations[0].stepId = 'unrelated'; },
    report => { report.native.steps.push({ kind: 'discard', stepId: 'missing' }); },
  ]) {
    const raw = acceptedRaw();
    mutate(raw.report);
    assert.equal(evaluateBoardAcceptance({ ...combinations, raw }).passed, false);
  }
  assert.equal(evaluateBoardAcceptance({ ...combinations, raw: acceptedRaw(), causality: null }).checks['P3A-01'].status, 'missing');
  assert.equal(evaluateBoardAcceptance({ ...combinations, raw: acceptedRaw(), geometry: null }).checks['P3A-03'].status, 'missing');
  assert.equal(evaluateBoardAcceptance({ ...combinations, raw: acceptedRaw(), suites: [suite, { ...suite, exitCode: 1 }] })
    .checks['P3A-07'].status, 'failed');
});

const base = Date.parse('2026-12-01T02:36:00.000Z');
const date = milliseconds => new Date(base + milliseconds).toISOString();
const board = [0, 0, 784, 784];
function frame(index) {
  return { type: 'frame', frame: { index, sha256: 'a'.repeat(64), board, observedAt: date(index * 50),
    source: { foreground: true, version: 'geometry-version' } } };
}
function model(frameIndex, at, mode, visible, trigger = null) {
  return { type: 'display', ...(trigger && { trigger }), model: {
    frameIndex, mode, availableAt: date(at), geometryVersion: 'geometry-version', roundId: 'round-1', turnId: 'round-1/turn-3',
    board, width: 784, height: 784, autoEnabled: false,
    decision: { computedAtMs: at, recommendedSlotId: 'tile-2', candidates: [{ slotId: 'tile-2', tile: 'F' }] },
    events: [{ id: 2 }, { id: 1 }], overlay: { frameIndex, visible,
      presentation: visible ? ['left', 'top', 'right'].map(anchor => ({ anchor, role: 'seat' })) : [] },
  } };
}

test('replays a real mode transition across fresh guarded restoration and checks opt-out input independently', () => {
  const frames = [frame(2), frame(3)];
  const display = [
    model(2, 110, 'attached', true), model(2, 120, 'side', false, 'mode'), model(2, 140, 'attached', false, 'mode'),
    model(3, 165, 'attached', true), model(3, 180, 'attached', true),
  ];
  const table = [{ type: 'ui.state', seq: 7, round: 1, turn: 3, at: date(104),
    details: { wait: 'your-discard', activeSeat: '0', discardSlots: [2] } }];
  const result = verifyModeExercise(frames, display, table);
  assert.deepEqual(result.switches.map(item => [item.frameIndex, item.restoredFrame]), [[2, 3]]);
  assert.equal(result.offSamples.length, 4);
  assert.equal(result.optOutInput, false);
  const click = { type: 'action-outcome', at: date(132), action: { performed: true } };
  const endangered = verifyModeExercise([...frames, click], display, table);
  assert.equal(endangered.extraInput, true);
  assert.equal(endangered.optOutInput, true);
  display[3].model.decision.candidates[0].tile = 'P';
  display[4].model.decision.candidates[0].tile = 'P';
  assert.deepEqual(verifyModeExercise(frames, display, table).switches, []);
});

test('accepts one in-flight capture during a mode change only when it still witnessed the same overlay', () => {
  const frames = [frame(1), frame(2), frame(3)];
  const display = [model(1, 75, 'attached', true), model(2, 110, 'side', false, 'mode'),
    model(2, 120, 'attached', false, 'mode'), model(3, 165, 'attached', true)];
  assert.equal(verifyModeExercise(frames, display, []).switches.length, 0);
  frames[1].frame.overlayVisible = true;
  assert.equal(verifyModeExercise(frames, display, []).switches.length, 1);
  display[1].model.decision.candidates[0].tile = 'P';
  assert.equal(verifyModeExercise(frames, display, []).switches.length, 0);
});
