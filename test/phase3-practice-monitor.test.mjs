import assert from 'node:assert/strict';
import { test } from 'node:test';
import { table as base } from '../fixtures/phase-two-contract.mjs';
import { runPracticeMonitor } from '../src/phase3/practice-monitor.mjs';

test('the manual monitor lets the same board display select, pause, resume and replace a capture region', async () => {
  const controller = new AbortController();
  const ready = Promise.withResolvers();
  const picks = [Promise.withResolvers(), Promise.withResolvers(), Promise.withResolvers()];
  const sources = [];
  const logRows = [];
  const region = { x: 12, y: 30, width: 784, height: 784 };
  let selectionCount = 0;

  const done = runPracticeMonitor({
    signal: controller.signal, displayMode: 'side', captureIntervalMs: 25,
    log: { record: async (type, fields) => { logRows.push({ type, ...fields }); }, observe: async () => {}, close: async () => {} },
    chooseTarget: () => picks[selectionCount++].promise,
    openTarget(target, { initialFrameIndex, onObservation }) {
      let frameIndex = initialFrameIndex;
      const source = { target, disabled: false, closed: false, frames: 0 };
      sources.push(source);
      return {
        setAutoEnabled(value) { source.disabled = value === false; },
        close() { source.closed = true; },
        async tick() {
          const now = performance.now();
          const table = structuredClone(base);
          Object.assign(table.source, { frameIndex, timeMs: ++source.frames * 5 });
          table.state.observation = 'table';
          const frame = { frameIndex: frameIndex++, observedAtMs: now, width: 2, height: 2,
            data: Buffer.alloc(12, target.handle), geometry: { ...table.geometry, foreground: true } };
          await onObservation({ frame, table, events: [table], view: { family: 'table', board: region }, decision: null }, source);
        },
      };
    },
    overlay: { update: async () => null, hide: async () => null },
    onReady: ready.resolve,
  });
  void done.catch(ready.reject);

  try {
    const { boardDisplay } = await ready.promise;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]);
    const set = command => fetch(boardDisplay + 'control', { method: 'POST', signal,
      headers: { origin: new URL(boardDisplay).origin, 'content-type': 'application/json' }, body: JSON.stringify(command) });
    const response = await fetch(boardDisplay + 'events', { signal });
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    async function receive(predicate) {
      while (true) {
        const end = buffer.indexOf('\n\n');
        if (end === -1) {
          const part = await reader.read();
          assert.equal(part.done, false);
          buffer += part.value;
          continue;
        }
        const model = JSON.parse(buffer.slice(6, end));
        buffer = buffer.slice(end + 2);
        if (predicate(model)) return model;
      }
    }

    const start = await receive(() => true);
    assert.equal(start.captureControls.targetSelectionStatus, 'required');
    assert.equal(start.frameIndex, null);
    assert.equal((await set({ autoEnabled: true })).status, 400);
    assert.equal((await set({ capturePaused: false })).status, 400);

    const choose = set({ selectTarget: true });
    await receive(model => model.captureControls.selecting);
    assert.equal((await set({ selectTarget: true })).status, 400);
    picks[0].resolve({ handle: 4, region });
    assert.equal((await choose).status, 200);
    const first = await receive(model => model.frameIndex !== null);
    assert.equal(first.autoAllowed, false);
    assert.equal((await fetch(`${boardDisplay}frame/${first.frameIndex}.bmp`, { signal })).status, 200);

    assert.equal((await set({ capturePaused: true })).status, 200);
    const paused = await receive(model => model.captureControls.paused);
    assert.equal(paused.frameIndex, null);
    assert.equal((await set({ capturePaused: false })).status, 200);
    const resumed = await receive(model => !model.captureControls.paused && model.frameIndex > first.frameIndex);

    const cancel = set({ selectTarget: true });
    await receive(model => model.captureControls.selecting);
    picks[1].resolve(null);
    assert.equal((await cancel).status, 200);
    const afterCancel = await receive(model => model.frameIndex > resumed.frameIndex);
    assert.equal(afterCancel.captureControls.targetSelectionStatus, 'cancelled');
    assert.equal(sources.length, 1);
    assert.equal(sources[0].closed, false);

    const replace = set({ selectTarget: true });
    await receive(model => model.captureControls.selecting);
    picks[2].resolve({ handle: 5, region: { ...region, x: 17 } });
    assert.equal((await replace).status, 200);
    const replaced = await receive(model => model.frameIndex > afterCancel.frameIndex);
    assert.equal(replaced.captureControls.targetSelectionStatus, 'selected');
    assert.equal(sources[0].closed, true);
    assert.equal(sources[1].disabled, true);
    const replacementFrame = await fetch(`${boardDisplay}frame/${replaced.frameIndex}.bmp`, { signal });
    assert.equal(replacementFrame.status, 200);
    assert.equal(new Uint8Array(await replacementFrame.arrayBuffer())[54], 5);
  } finally {
    for (const pick of picks) pick.resolve(null);
    controller.abort();
    await done;
  }
  assert.deepEqual(logRows.map(row => row.type), ['session-start', 'target-selection-start', 'target-selected',
    'capture-paused', 'capture-resumed', 'target-selection-start', 'target-selection-cancelled',
    'target-selection-start', 'target-selected', 'session-end']);
});
