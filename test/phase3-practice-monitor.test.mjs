import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { table as base } from '../fixtures/phase-two-contract.mjs';
import { runPracticeMonitor } from '../src/phase3/practice-monitor.mjs';

test('the manual monitor lets the same board display select, pause, resume and replace a capture region', async () => {
  const controller = new AbortController();
  const ready = Promise.withResolvers();
  const picks = [Promise.withResolvers(), Promise.withResolvers(), Promise.withResolvers()];
  const sources = [];
  const logRows = [];
  const reconstructedCounts = [['6p', 3]];
  let overlayCounts;
  const region = { x: 12, y: 30, width: 784, height: 784 };
  let selectionCount = 0;

  const done = runPracticeMonitor({
    signal: controller.signal, displayMode: 'side', captureIntervalMs: 25,
    log: { record: async (type, fields) => { logRows.push({ type, ...fields }); },
      observe: async () => ({ publicTileCounts: reconstructedCounts }), recordOverlay: async () => {}, close: async () => {} },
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
    overlay: { update: async (_source, _observation, model) => {
      overlayCounts = model.publicTileCounts;
      return null;
    }, hide: async () => null },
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
    assert.deepEqual(first.publicTileCounts, reconstructedCounts);
    assert.deepEqual(overlayCounts, reconstructedCounts);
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

test('the launched practice monitor arms in the companion, waits for foreground, and requires re-arming after safety stops', async () => {
  const controller = new AbortController();
  const ready = Promise.withResolvers();
  const board = { x: 0, y: 0, width: 784, height: 784 };
  const firstTarget = { handle: 4, region: board };
  const otherTarget = { handle: 5, region: board };
  const unverified = { handle: 9, region: board };
  const picks = [unverified, otherTarget];
  const validations = [];
  const states = [];
  const sources = [];
  const logs = [];
  const cropIndices = [];
  const settlementCapture = Promise.withResolvers();
  const settlementObservation = Promise.withResolvers();
  let command;
  let disconnect;
  let scene = { family: 'menu', foreground: false, board };

  async function until(predicate) {
    const deadline = performance.now() + 2500;
    while (performance.now() < deadline) {
      const found = predicate();
      if (found) return found;
      await setTimeout(5);
    }
    assert.fail('Expected a matching live monitor state.');
  }

  const done = runPracticeMonitor({
    log: { record: async (type, fields) => logs.push({ type, ...fields }), observe: async () => {},
      recordOverlay: async () => {}, close: async () => {} },
    signal: controller.signal, allowAuto: true, initialTarget: firstTarget, displayMode: 'side', captureIntervalMs: 7,
    chooseTarget: async () => picks.shift(),
    async validateTarget(target) { validations.push(target.handle); return target !== unverified; },
    serveDisplay({ initial, command: handle, onNoViewers }) {
      command = handle;
      disconnect = onNoViewers;
      states.push(initial);
      return { url: 'fixture://board', publish: (state, frame) => states.push({ ...state, publishedFrame: frame?.frameIndex }), close: async () => {} };
    },
    overlay: { update: async () => null, hide: async () => null },
    onReady: ready.resolve,
    openTarget(target, { initialFrameIndex, onObservation, recordActionIntent }) {
      const source = { target, enabled: false, closed: false, frameIndex: initialFrameIndex, actions: [] };
      sources.push(source);
      let handled = null;
      return {
        setAutoEnabled: enabled => { source.enabled = enabled; },
        setStrategyPreference: preference => { source.preference = preference; },
        setCaptureMode: mode => { source.captureMode = mode; },
        close: () => { source.closed = true; },
        async tick() {
          const current = scene;
          if (current.error) throw new Error(current.error);
          const table = structuredClone(base);
          const frameIndex = source.frameIndex++;
          Object.assign(table.source, { frameIndex, timeMs: frameIndex * 20 });
          table.state.observation = current.family === 'table' || current.family === 'settlement' ? current.family : 'unknown';
          const frame = { frameIndex, observedAtMs: performance.now(), width: 1, height: 1, data: Buffer.alloc(3),
            geometry: { ...table.geometry, foreground: current.foreground } };
          const view = { family: current.family, board: current.board };
          if (current.family === 'unknown' && !current.board) cropIndices.push(frameIndex);
          if (current.family === 'settlement') {
            settlementCapture.resolve();
            await settlementObservation.promise;
          }
          await onObservation({ frame, table, view, events: [table], decision: null }, source);
          let action;
          if (source.enabled && current.action && handled !== current) {
            handled = current;
            const intentId = `intent-${frameIndex}`;
            await recordActionIntent({ intentId, control: current.action });
            action = { intentId, control: current.action, performed: !current.unconfirmed,
              ...(current.unconfirmed && { inputStatus: 'unconfirmed', reason: 'window-click-unconfirmed' }) };
            source.actions.push(action);
          }
          return { frame, action };
        },
      };
    },
  });
  void done.catch(ready.reject);

  try {
    await ready.promise;
    assert.deepEqual(validations, [4]);
    assert.equal(states[0].captureControls.targetSelectionStatus, 'selected');
    assert.equal(states[0].autoAllowed, true);
    assert.equal(states[0].autoEnabled, false);
    assert.equal(sources[0].preference, 'balanced');
    assert.equal(states[0].practiceControls.captureMode, 'window');
    await command({ captureMode: 'screen' });
    assert.equal(sources[0].captureMode, 'screen');
    await command({ strategyPreference: 'defense' });
    assert.equal(sources[0].preference, 'defense');
    assert.equal(states.at(-1).practiceControls.strategyPreference, 'defense');
    await command({ overlayEnabled: false });
    assert.equal(states.at(-1).practiceControls.overlayEnabled, false);
    await command({ autoEnabled: true });
    assert.equal(sources[0].enabled, false);
    assert.match(states.at(-1).autoHint, /待命/u);
    scene = { error: 'capture-region-occluded' };
    await until(() => states.at(-1).blockedReason === scene.error);
    assert.equal(states.at(-1).autoEnabled, true);

    scene = { family: 'menu', foreground: true, board, action: 'open-table' };
    await until(() => states.at(-1).action?.status === 'sent');
    assert.equal(sources[0].enabled, true);
    const action = sources[0].actions[0];
    assert.ok(logs.some(item => item.type === 'action-intent' && item.intent.intentId === action.intentId));
    assert.ok(logs.some(item => item.type === 'action' && item.action.intentId === action.intentId));
    assert.ok(states.at(-1).events.some(event => event.type === 'action-sent'));

    scene = { family: 'start', foreground: false, board };
    await until(() => states.at(-1).autoEnabled === false);
    assert.equal(sources[0].enabled, false);
    assert.ok(logs.some(item => item.type === 'auto-disabled' && item.reason === 'window-not-foreground'));

    scene = { family: 'unknown', foreground: true, board: null };
    const warning = await until(() => states.find(state => state.blockedReason?.includes('未辨識到完整桌框')));
    assert.equal(warning.frameIndex, cropIndices[3]);
    assert.equal(warning.publishedFrame, warning.frameIndex);
    assert.equal(warning.board, null);
    scene = { family: 'table', foreground: true, board };
    await until(() => states.at(-1).board && states.at(-1).blockedReason === null);
    assert.equal(sources[0].enabled, false);

    await command({ autoEnabled: true });
    await until(() => sources[0].enabled);
    scene = { family: 'settlement', foreground: true, board, action: 'next-round' };
    await settlementCapture.promise;
    const switchMode = command({ mode: 'attached' });
    settlementObservation.resolve();
    await switchMode;
    await until(() => states.at(-1).status === 'settlement');
    assert.equal(sources[0].enabled, false);
    assert.equal(states.at(-1).autoAllowed, false);
    assert.equal(sources[0].actions.length, 1);
    assert.ok(logs.some(item => item.type === 'auto-disabled' && item.reason === 'settlement-observed'));
    await assert.rejects(command({ autoEnabled: true }), /無法啟用/u);

    scene = { family: 'start', foreground: true, board, action: 'start', unconfirmed: true };
    await until(() => states.at(-1).autoAllowed);
    await command({ autoEnabled: true });
    await until(() => states.at(-1).action?.status === 'unconfirmed');
    assert.equal(sources[0].enabled, false);
    assert.equal(states.at(-1).autoAllowed, false);
    assert.ok(logs.some(item => item.type === 'action-outcome' && item.action.inputStatus === 'unconfirmed'));
    await command({ selectTarget: true });
    assert.equal(states.at(-1).captureControls.targetSelectionStatus, 'failed');
    assert.equal(sources[0].closed, false);
    assert.equal(sources.length, 1);
    assert.equal(states.at(-1).autoAllowed, false);
    await command({ selectTarget: true });
    assert.deepEqual(validations, [4, 9, 5]);
    assert.equal(sources[0].closed, true);
    assert.equal(sources[1].enabled, false);
    assert.equal(states.at(-1).autoAllowed, true);
    assert.equal(states.at(-1).autoEnabled, false);
    scene = { family: 'table', foreground: true, board };
    await command({ autoEnabled: true });
    await until(() => sources[1].enabled);
    disconnect();
    assert.equal(sources[1].enabled, false);
    await until(() => states.at(-1).autoEnabled === false);
    assert.ok(logs.some(item => item.type === 'auto-disabled' && item.reason === 'panel-disconnected'));
  } finally {
    settlementObservation.resolve();
    controller.abort();
    await done;
  }
});

const resizedCapture = 'capture-region-reselection-required';
const resizeTarget = { handle: 4, processId: 50, region: { x: 0, y: 0, width: 784, height: 784 } };
const recoveredTarget = { ...resizeTarget, region: { x: 12, y: 5, width: 620, height: 620 } };

async function monitorForResize(t, { recoverTarget, chooseTarget = async () => null }) {
  const controller = new AbortController();
  const ready = Promise.withResolvers();
  const sources = [];
  const states = [];
  const logs = [];
  let command;
  const done = runPracticeMonitor({ signal: controller.signal, chooseTarget, recoverTarget,
    initialTarget: resizeTarget, allowAuto: true, displayMode: 'side', captureIntervalMs: 8,
    log: { record: async (type, fields) => logs.push({ type, ...fields }), observe: async () => {},
      recordOverlay: async () => {}, close: async () => {} },
    onReady: ready.resolve,
    serveDisplay({ initial, command: handle }) {
      states.push(initial);
      command = handle;
      return { url: 'fixture://board', publish: state => states.push(state), close: async () => {} };
    },
    overlay: { update: async () => null, hide: async () => null },
    openTarget(target, { initialFrameIndex, onObservation }) {
      const source = { target, enabled: false, closed: false, error: null };
      let frameIndex = initialFrameIndex;
      sources.push(source);
      return {
        setAutoEnabled: enabled => { source.enabled = enabled; },
        close: () => { source.closed = true; },
        async tick() {
          if (source.error !== null) throw new Error(source.error);
          const table = structuredClone(base);
          Object.assign(table.source, { frameIndex, timeMs: frameIndex * 10 });
          table.state.observation = 'table';
          const frame = { frameIndex: frameIndex++, observedAtMs: performance.now(), width: 1, height: 1,
            data: Buffer.alloc(3), geometry: { ...table.geometry, foreground: true } };
          await onObservation({ frame, table, view: { family: 'table', board: target.region }, events: [table], decision: null }, source);
        },
      };
    },
  });
  void done.catch(ready.reject);
  t.after(async () => { controller.abort(); await done; });
  await ready.promise;
  async function until(predicate) {
    const deadline = performance.now() + 3400;
    while (performance.now() < deadline) {
      const result = predicate(states.at(-1));
      if (result) return result;
      await setTimeout(5);
    }
    assert.fail('No matching resized monitor state.');
  }
  const firstFrame = await until(state => state.frameIndex !== null && state);
  return { command, firstFrame, until, sources, states, logs };
}

test('resize recovery retries an occluded same window, preserves new frame order, and leaves auto off', async t => {
  let probes = 0;
  const monitor = await monitorForResize(t, { recoverTarget(previous, { signal }) {
    assert.deepEqual(previous, resizeTarget);
    assert.equal(signal.aborted, false);
    probes++;
    if (probes === 1) throw new Error('capture-region-occluded');
    return probes === 2 ? null : recoveredTarget;
  } });
  await monitor.command({ autoEnabled: true });
  await monitor.until(() => monitor.sources[0].enabled);
  monitor.sources[0].error = resizedCapture;
  const recovering = await monitor.until(state => state.captureControls.targetSelectionStatus === 'recovering' && state);
  assert.equal(recovering.captureControls.selecting, false);
  assert.equal(recovering.captureControls.hasTarget, false);
  assert.equal(recovering.autoEnabled, false);
  assert.equal(recovering.autoAllowed, false);
  const restored = await monitor.until(state => monitor.sources.length === 2 && state.frameIndex !== null && state);
  assert.equal(probes, 3);
  assert.equal(monitor.sources[0].closed, true);
  assert.equal(monitor.sources[1].enabled, false);
  assert.deepEqual(monitor.sources[1].target, recoveredTarget);
  assert.ok(restored.frameIndex > monitor.firstFrame.frameIndex);
  assert.equal(restored.autoEnabled, false);
  const record = monitor.logs.find(item => item.type === 'target-auto-recovered');
  assert.deepEqual(record, { type: 'target-auto-recovered', previousRegion: resizeTarget.region, region: recoveredTarget.region, attempt: 3 });
});

test('a manual picker preempts a native resize probe and a late result cannot replace the picked window', async t => {
  const started = Promise.withResolvers();
  const late = Promise.withResolvers();
  const manual = { ...resizeTarget, handle: 28, processId: 51 };
  const monitor = await monitorForResize(t, { chooseTarget: async () => manual,
    recoverTarget(_previous, { signal }) { started.resolve(signal); return late.promise; } });
  t.after(() => late.resolve(null));
  monitor.sources[0].error = resizedCapture;
  const probeSignal = await started.promise;
  await monitor.command({ selectTarget: true });
  assert.equal(probeSignal.aborted, true);
  late.resolve(recoveredTarget);
  await monitor.until(state => state.frameIndex !== null && state.frameIndex > monitor.firstFrame.frameIndex);
  assert.deepEqual(monitor.sources.map(source => source.target.handle), [resizeTarget.handle, manual.handle]);
  assert.equal(monitor.logs.filter(item => item.type === 'target-auto-recovered').length, 0);
});

test('a recovery result from another process falls back to manual selection', async t => {
  const monitor = await monitorForResize(t, { recoverTarget: async () => ({ ...recoveredTarget, processId: 70 }) });
  monitor.sources[0].error = resizedCapture;
  const required = await monitor.until(state => state.captureControls.targetSelectionStatus === 'required' && state);
  assert.equal(required.captureControls.hasTarget, false);
  assert.match(required.blockedReason, /重新框選/u);
  assert.equal(monitor.sources.length, 1);
  assert.ok(monitor.logs.some(item => item.type === 'target-recovery-unavailable' && item.reason === 'window-identity-changed'));
});
