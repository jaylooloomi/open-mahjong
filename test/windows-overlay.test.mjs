import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { localProfileInput, visionProfileFiles } from '../src/shared/local-vision-profiles.mjs';
import { decision, table } from '../fixtures/phase-two-contract.mjs';
import { createWindowsPhaseTwoLive } from '../src/phase2/windows-live.mjs';
import { createWindowsPhaseTwoOverlay } from '../src/phase2/windows-overlay.mjs';
import { decodeVideo } from '../src/shared/media.mjs';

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
    { x: 126, y: 625, width: 33, height: 46, label: '低 估計 1.5%', recommended: false },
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

const delivery = process.env.OPEN_MAHJONG_PHASE2_ROUND_ONE;
const actual = delivery && existsSync(localProfileInput(visionProfileFiles.templates));

test('clearing the live overlay while a capture is pending keeps that frame from repainting it', { skip: !actual }, async () => {
  let clear;
  for await (const sample of decodeVideo(join(delivery, 'round.mp4'), { startMs: 8389, endMs: 8400 })) clear = sample;
  assert.equal(clear?.frameIndex, 501);
  const { width, height } = clear;
  const captured = {
    tickMs: 1000, rgb: Buffer.from(clear.data).toString('base64'),
    geometry: { width, height, version: 'known', processId: 77, foreground: true },
  };
  const firstCapture = Promise.withResolvers();
  const capturing = Promise.withResolvers();
  let captureCount = 0;
  const shown = [];
  const live = createWindowsPhaseTwoLive({
    handle: 10, region: { x: 0, y: 0, width, height }, processId: 77, now: () => 1000,
    worker: {
      async request(command) {
        switch (command.op) {
          case 'overlay-prepare': return { ready: true };
          case 'capture':
            if (++captureCount === 1) {
              capturing.resolve();
              return firstCapture.promise;
            }
            return captured;
          case 'overlay-show':
            shown.push(command.marks);
            return { visible: true, markers: command.marks.length };
          case 'overlay-clear': return { visible: false, markers: 0 };
          default: throw new Error(`Unexpected worker operation: ${command.op}`);
        }
      },
      close() {},
    },
  });
  try {
    await live.setOverlayEnabled(true);
    const pending = live.tick();
    await capturing.promise;
    const cleared = live.clearOverlay();
    firstCapture.resolve(captured);
    assert.ok((await pending).decision?.recommendedSlotId);
    await cleared;
    assert.equal(shown.length, 0);
    assert.equal(live.overlayStatus().visible, false);
    await live.tick();
    assert.equal(shown.length, 1);
    assert.equal(shown[0].length, 17);
    assert.equal(live.overlayStatus().visible, true);
  } finally {
    live.close();
  }
});

test('a native click or overlay layout refusal clears stale advice in the same tick', { skip: !actual }, async () => {
  let clear;
  for await (const sample of decodeVideo(join(delivery, 'round.mp4'), { startMs: 8389, endMs: 8400 })) clear = sample;
  assert.equal(clear?.frameIndex, 501);
  const { width, height } = clear;
  const captured = {
    tickMs: 1000, rgb: Buffer.from(clear.data).toString('base64'),
    geometry: { width, height, version: 'known', processId: 77, foreground: true },
  };
  for (const rejected of ['click', 'overlay-show']) {
    const live = createWindowsPhaseTwoLive({ handle: 10, region: { x: 0, y: 0, width, height }, processId: 77, now: () => 1000,
      worker: {
        async request(command) {
          if (command.op === rejected) throw new Error('capture-region-reselection-required');
          if (command.op === 'capture') return captured;
          if (command.op === 'overlay-prepare') return { ready: true };
          if (command.op === 'overlay-clear') return { visible: false };
          throw new Error(`Unexpected worker operation: ${command.op}`);
        },
        close() {},
      },
    });
    try {
      if (rejected === 'click') live.setAutoEnabled(true);
      else await live.setOverlayEnabled(true);
      const outcome = await live.tick();
      assert.equal(outcome.blocked, 'capture-region-reselection-required');
      assert.equal(outcome.frame, null);
      assert.equal(outcome.decision, null);
      assert.equal(outcome.armed, false);
      assert.equal(live.overlayStatus().enabled, false);
      assert.ok(outcome.messages.some(message => message.type === 'gap' && message.gap.status === 'open'));
    } finally {
      live.close();
    }
  }
});
