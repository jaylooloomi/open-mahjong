import assert from 'node:assert/strict';
import test from 'node:test';
import { decision, table } from '../fixtures/phase-two-contract.mjs';
import { createWindowsPhaseTwoOverlay } from '../src/phase2/windows-overlay.mjs';

const frame = { frameIndex: table.source.frameIndex, geometry: { ...table.geometry, foreground: true } };
const selected = { ...decision, recommendedSlotId: 'slot-1',
  candidates: decision.candidates.map((candidate, index) => ({ ...candidate, legal: 'valid',
    dealInRisk: index === 1 ? { level: 'low', probability: 0.015, calibrated: true } : null })) };

test('native overlay only uses the current Windows frame and labels every candidate with validated risk', async () => {
  const shown = [];
  const hidden = [];
  let clock = 1600;
  const overlay = createWindowsPhaseTwoOverlay({
    async showOverlay(...args) { shown.push(args); return { visible: true }; },
    async hideOverlay() { hidden.push(clock); return { visible: false }; },
  }, { now: () => clock });
  assert.deepEqual(await overlay.update({ frame, table, decision: selected }), { visible: true });
  assert.deepEqual(shown, [[frame, [
    { x: 90, y: 625, width: 33, height: 46, label: '未知', recommended: true },
    { x: 126, y: 625, width: 33, height: 46, label: '低 1.5%', recommended: false },
    { x: 162, y: 625, width: 33, height: 46, label: '未知', recommended: false },
  ], 4000]]);
  assert.deepEqual(await overlay.update({ frame: { ...frame, frameIndex: frame.frameIndex + 1 }, table, decision: selected }),
    { visible: false });
  assert.deepEqual(await overlay.update({ frame: { ...frame, geometry: { ...frame.geometry, foreground: false } },
    table, decision: selected }), { visible: false });
  clock = 4000;
  assert.deepEqual(await overlay.update({ frame, table, decision: selected }), { visible: false });
  await overlay.dispose();
  clock = 1900;
  assert.deepEqual(await overlay.update({ frame, table, decision: selected }), { visible: false });
  assert.equal(shown.length, 1);
  assert.equal(hidden.length, 5);
});

test('hiding during native overlay prewarm prevents an obsolete update from showing annotations', async () => {
  let shown = 0;
  let hidden = 0;
  let finishPreparation;
  const preparing = new Promise(resolve => { finishPreparation = resolve; });
  const overlay = createWindowsPhaseTwoOverlay({
    prepareOverlay() { return preparing; },
    async showOverlay() { shown++; return { visible: true }; },
    async hideOverlay() { hidden++; return { visible: false }; },
  }, { now: () => 1600 });
  const update = overlay.update({ frame, table, decision: selected });
  await overlay.hide();
  finishPreparation({ ready: true });
  assert.deepEqual(await update, { visible: false, reason: 'overlay-cancelled', markers: 0 });
  assert.equal(shown, 0);
  assert.equal(hidden, 1);
});
