import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createWindowsWindowSource, windowsRegionReselectionRequired } from '../src/phase2/windows-source.mjs';
import { pickWindowsNativeSlot } from '../src/phase2/windows-live.mjs';
import { decision, table } from '../fixtures/phase-two-contract.mjs';

const crop = { x: 20, y: 40, width: 5, height: 4 };
const action = { runId: 'r', matchId: 'm', roundId: 'g', turnId: 't', tile: 'F', bounds: [2, 1, 2, 2], deadlineAtMs: 2500 };

function createFixture(failure = [], layout, handle = 123) {
  let now = 1000;
  const sent = [];
  const pixels = Buffer.alloc(crop.width * crop.height * 3, 123);
  const worker = {
    async request(command) {
      sent.push(command);
      if (command.op === 'capture') return { tickMs: 567000, rgb: pixels.toString('base64'), geometry: {
        version: 'known', processId: 77, width: crop.width, height: crop.height, foreground: true,
      } };
      if (failure.length) throw new Error(failure.shift());
      return { x: 88, y: 99, tickMs: 567050 };
    },
    close() {},
  };
  return { sent, pixels, advance: delay => { now += delay; },
    source: createWindowsWindowSource({ handle, region: crop, layout, worker, now: () => now }) };
}

test('passes a signed native HWND to capture and input without changing its identity', async () => {
  const handle = -2147418112;
  const { source, sent } = createFixture([], undefined, handle);
  try {
    const frame = await source.capture();
    source.setAutoEnabled(true);
    assert.equal(frame.handle, handle);
    assert.equal((await source.click(frame, action)).performed, true);
    assert.deepEqual(sent.map(command => [command.op, command.handle]), [['capture', handle], ['click', handle]]);
  } finally { source.close(); }
});

test('a delayed window capture uses the time its pixels arrive', async () => {
  const { source, sent, advance } = createFixture();
  try {
    source.setCaptureMode('window');
    const delayed = source.capture();
    advance(800);
    const frame = await delayed;
    assert.equal(sent[0].captureMode, 'window');
    assert.equal(frame.observedAtMs, 1800);
    assert.equal(frame.availableAtMs, 1800);

    source.setCaptureMode('screen');
    const screen = source.capture();
    advance(200);
    const screenFrame = await screen;
    assert.equal(screenFrame.observedAtMs, 1800);
    assert.equal(screenFrame.availableAtMs, 2000);
  } finally { source.close(); }
});

test('Windows input requires opt-in, the same freshly captured frame, and one action per turn', async () => {
  const { source, pixels, sent } = createFixture();
  const frame = await source.capture();
  assert.equal((await source.click(frame, action)).reason, 'automation-off');
  source.setAutoEnabled(true);
  assert.equal((await source.click({ ...frame }, action)).reason, 'frame-not-current');
  const cancelled = source.click(frame, action);
  source.setAutoEnabled(false);
  assert.equal((await cancelled).reason, 'cancelled');
  source.setAutoEnabled(true);
  frame.data.fill(0);
  const performed = await source.click(frame, action);
  assert.equal(performed.performed, true);
  assert.deepEqual(performed.screenPoint, { x: 88, y: 99 });
  assert.deepEqual(sent[1], {
    op: 'click', handle: 123, region: crop, processId: 77, version: 'known', x: 3, y: 2,
    digest: createHash('sha256').update(pixels).digest('base64'), until: 567300,
  });
  assert.equal((await source.click(await source.capture(), action)).reason, 'already-clicked');
  assert.equal(sent.filter(command => command.op === 'click').length, 1);
  source.close();
  await assert.rejects(source.capture(), /source closed/);
});

test('an expired frame is inert and only a fresh frame can recover from a confirmed refusal', async () => {
  const { source, advance, sent } = createFixture(['click-frame-pixels-changed', 'transport disappeared']);
  source.setAutoEnabled(true);
  const expired = await source.capture();
  advance(300);
  assert.equal((await source.click(expired, action)).reason, 'click-deadline-passed');
  const fresh = await source.capture();
  assert.equal((await source.click(fresh, action)).reason, 'click-frame-pixels-changed');
  assert.equal((await source.click(fresh, action)).reason, 'new-frame-required');
  assert.equal((await source.click(await source.capture(), action)).reason, 'transport disappeared');
  assert.equal((await source.click(await source.capture(), action)).reason, 'already-clicked');
  assert.equal(sent.filter(command => command.op === 'click').length, 2);
  source.close();
});

test('uses the selected layout and permanently disables capture and rendering after a crop layout refusal', async () => {
  const layout = { clientWidth: 80, clientHeight: 60, dpi: 120 };
  const { source, sent } = createFixture([windowsRegionReselectionRequired], layout);
  try {
    layout.dpi = 96;
    const frame = await source.capture();
    assert.deepEqual(sent[0].layout, { clientWidth: 80, clientHeight: 60, dpi: 120 });
    source.setAutoEnabled(true);
    assert.equal((await source.click(frame, action)).reason, windowsRegionReselectionRequired);
    assert.deepEqual(await source.showOverlay(frame, [], 2500), {
      visible: false, reason: windowsRegionReselectionRequired, markers: 0,
    });
    source.setAutoEnabled(true);
    assert.equal((await source.click(frame, action)).reason, windowsRegionReselectionRequired);
    await assert.rejects(source.capture(), { message: windowsRegionReselectionRequired });
    assert.deepEqual(sent.map(command => command.op), ['capture', 'click']);
  } finally { source.close(); }
});

test('requires valid paired layout values covering the entire selected crop', () => {
  for (const layout of [null, { clientWidth: 24, clientHeight: 50, dpi: 96 }, { clientWidth: 30, clientHeight: 50, dpi: 0 }]) {
    assert.throws(() => createFixture([], layout), /layout must contain the region/);
  }
});

test('native selection withholds a known recommendation when advice is observational or a prompt is still visible', () => {
  const complete = { ...table, turn: { ...table.turn,
    candidateSlots: table.turn.candidateSlots.map(slot => ({ ...slot, tile: slot.tile ?? '6m' })),
  } };
  const recommended = { ...decision, recommendedSlotId: 'slot-1',
    candidates: decision.candidates.map(candidate => ({ ...candidate, legal: 'valid' })) };
  assert.deepEqual(pickWindowsNativeSlot(complete, recommended), complete.turn.candidateSlots[0]);
  const advisory = { ...complete, turn: { ...complete.turn, advisoryOnly: true } };
  assert.equal(pickWindowsNativeSlot(advisory, recommended), null);
  const actionPrompt = { ...complete, state: { ...complete.state, actionPrompts: { visible: true } } };
  assert.equal(pickWindowsNativeSlot(actionPrompt, recommended), null);
  const unknownClock = { ...complete, turn: { ...complete.turn, deadlineAtMs: null } };
  assert.equal(pickWindowsNativeSlot(unknownClock, recommended), null);
});

test('native selection waits for a complete hand even when one candidate could be legally recommended', () => {
  const partial = { ...decision, recommendedSlotId: 'slot-1',
    candidates: decision.candidates.map((candidate, index) => ({ ...candidate, legal: index === 2 ? 'unknown' : 'valid' })),
  };
  assert.equal(pickWindowsNativeSlot(table, partial), null);
});
