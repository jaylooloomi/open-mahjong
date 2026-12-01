import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { table } from '../fixtures/phase-two-contract.mjs';
import { serveWindowsDashboard } from '../src/phase2/windows-dashboard.mjs';

const region = { x: 0, y: 0, width: 1, height: 1 };
const profile = { version: 'test', defaultStyle: '均衡', styles: { 均衡: {}, 保守: {} } };

function liveFixture({ handle, style, layout }) {
  let requestedStyle = style ?? profile.defaultStyle;
  let hold;
  let auto = false;
  let closed = false;
  const outcome = { frame: {
    width: 1, height: 1, data: new Uint8Array([handle, 0, 0]), frameIndex: 0, geometry: { foreground: true },
  }, messages: [{ ...table, state: { ...table.state, observation: 'table' } }] };
  return {
    handle, layout, outcome, initialStyle: requestedStyle,
    get auto() { return auto; },
    get closed() { return closed; },
    holdTick(entered, released) { hold = { entered, released }; },
    async tick() {
      if (hold) {
        const { entered, released } = hold;
        hold = null;
        entered.resolve();
        await released.promise;
      }
      return outcome;
    },
    setAutoEnabled(value) { auto = value; },
    setOverlayEnabled() {},
    clearOverlay() {},
    overlayStatus() { return { enabled: false }; },
    setStyle(value) { requestedStyle = value; },
    strategyStatus() { return { requestedStyle }; },
    close() { closed = true; },
  };
}

async function controller(dashboard, boardView = false) {
  const base = new URL(dashboard.url);
  const { key } = await (await fetch(new URL('/config', base))).json();
  const query = new URLSearchParams({ id: randomUUID(), key });
  if (boardView) query.set('view', 'board');
  const stream = await fetch(new URL('/stream?' + query, base), { signal: AbortSignal.timeout(5000) });
  assert.equal(stream.status, 200);
  const reader = stream.body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  return {
    async state(predicate) {
      for (;;) {
        const boundary = pending.indexOf('\n\n');
        if (boundary >= 0) {
          const chunk = pending.slice(0, boundary);
          pending = pending.slice(boundary + 2);
          const state = JSON.parse(chunk.slice('data: '.length));
          if (predicate(state)) return state;
          continue;
        }
        const data = await reader.read();
        assert.equal(data.done, false, 'Controller stream closed before matching state.');
        pending += decoder.decode(data.value, { stream: true });
      }
    },
    post(body, origin = base.origin) {
      return fetch(new URL('/control?' + query, base), { method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    },
    close: () => reader.cancel(),
  };
}

test('the six-card board uses the original Windows controller, capture and diagnostic journal', async () => {
  const sources = [];
  const records = [];
  const dashboard = await serveWindowsDashboard({
    handle: 1, region, port: 0, profile,
    createLive(options) {
      const source = liveFixture(options);
      source.setClickMode = mode => { source.clickMode = mode; };
      sources.push(source);
      return source;
    },
    selectTarget: async () => ({ handle: 2, region }),
    async record(entries) { records.push(...entries); },
  });
  const view = await controller(dashboard, true);
  try {
    assert.match(await (await fetch(dashboard.boardUrl)).text(), /board-display-client\.mjs/u);
    const first = await view.state(state => state.frameIndex !== null);
    assert.equal(first.windowsControls.controller, true);
    assert.equal(first.captureControls.canReselect, true);
    assert.deepEqual(first.windowsControls.styles, ['均衡', '保守']);
    assert.equal(first.seats.length, 4);
    const image = await fetch(new URL(`frame/${first.frameIndex}.bmp`, dashboard.boardUrl));
    assert.equal(image.headers.get('content-type'), 'image/bmp');
    const bytes = new Uint8Array(await image.arrayBuffer());
    assert.deepEqual([...bytes.slice(54, 57)], [0, 0, 1]);

    assert.equal((await view.post({ command: 'click-mode', value: 'window' })).status, 200);
    assert.equal(sources[0].clickMode, 'window');
    assert.equal((await view.post({ command: 'auto', enabled: true })).status, 200);
    assert.equal(sources[0].auto, true);
    assert.equal((await view.post({ command: 'pause', enabled: true })).status, 200);
    const paused = await view.state(state => state.captureControls?.paused === true);
    assert.equal(paused.frameIndex, null);
    assert.equal(paused.autoEnabled, false);
    assert.equal(sources[0].auto, false);

    assert.equal((await view.post({ command: 'select-target' })).status, 200);
    const next = await view.state(state => state.frameIndex !== null && state.captureControls?.targetSelectionStatus === 'selected');
    const replacement = await fetch(new URL(`frame/${next.frameIndex}.bmp`, dashboard.boardUrl));
    assert.deepEqual([...new Uint8Array(await replacement.arrayBuffer()).slice(54, 57)], [0, 0, 2]);
    assert.equal(sources[0].closed, true);
    assert.ok(records.some(event => event.type === 'control' && event.command === 'pause'));
    assert.ok(records.some(event => event.type === 'target-selection' && event.status === 'selected' && event.target.handle === 2));
  } finally {
    await view.close();
    await dashboard.close();
  }
});

test('a large SSE snapshot does not publish itself again when the socket drains', async () => {
  const source = liveFixture({ handle: 1 });
  source.outcome.opponentWaits = { note: '等牌證據'.repeat(9000) };
  const tick = source.tick;
  const entered = Promise.withResolvers();
  const resume = Promise.withResolvers();
  let tickCount = 0;
  source.tick = async () => {
    if (++tickCount === 2) {
      entered.resolve();
      await resume.promise;
    }
    return tick();
  };
  const dashboard = await serveWindowsDashboard({ handle: 1, region, port: 0, profile, createLive: () => source });
  const view = await controller(dashboard);
  try {
    const first = await view.state(state => state.status === 'live');
    await entered.promise;
    const next = view.state(state => state.revision > first.revision);
    assert.equal(await Promise.race([next, delay(220, null)]), null);
    resume.resolve();
    const second = await next;
    assert.equal(second.revision, first.revision + 1);
    assert.equal(second.preview.index, first.preview.index + 1);
  } finally {
    resume.resolve();
    await view.close();
    await dashboard.close();
  }
});

test('the dashboard streams and records opponent waits independently of a discard decision', async () => {
  const recorded = Promise.withResolvers();
  const source = liveFixture({ handle: 1 });
  const playing = { ...table, state: { ...table.state, observation: 'table', remainingTiles: 27,
    seats: table.state.seats.map(seat => seat.position === 'left'
      ? { ...seat, discards: null, visibleDiscards: ['E', '2m'] } : seat.position === 'right'
        ? { ...seat, discards: null } : seat) } };
  source.outcome.messages = [playing];
  const report = {
    schemaVersion: 1, type: 'opponent-waits', source: table.source, roundId: table.roundId, runId: table.runId,
    seats: ['left', 'top', 'right'].map(position => ({ position, tiles: [] })),
  };
  const dashboard = await serveWindowsDashboard({
    handle: 1, region, port: 0, profile,
    createLive() {
      Object.assign(source.outcome, { decision: null, opponentWaits: report, opponentWaitUpdate: report });
      return source;
    },
    async record(entries) { recorded.resolve(entries); },
  });
  const view = await controller(dashboard);
  try {
    const visible = await view.state(state => state.status === 'live');
    assert.equal(visible.observation, 'table');
    assert.deepEqual(visible.opponentWaits, report);
    assert.deepEqual(visible.boardEvidence, { remainingTiles: 27, hand: { read: 2, seen: 3 }, rivers: [
      { position: 'bottom', coverage: { read: 0, seen: 0, partial: false } },
      { position: 'left', coverage: { read: 2, seen: 2, partial: true } },
      { position: 'top', coverage: { read: 0, seen: 0, partial: false } },
      { position: 'right', coverage: null },
    ] });
    assert.equal(visible.decision, null);
    assert.ok((await recorded.promise).some(entry => entry.type === 'opponent-waits' && entry.report === report));
    const asset = await fetch(new URL('/phase2/phase2-opponent-waits-panel.mjs', dashboard.url));
    assert.equal(asset.status, 200);
    assert.match(await asset.text(), /export function mountOpponentWaitsPanel/u);
    source.outcome.messages = [{ ...table, state: { ...table.state, observation: 'unknown' } }];
    const unread = await view.state(state => state.observation === 'unknown');
    assert.equal(unread.status, 'live');
    assert.ok(unread.preview.index > visible.preview.index);
    assert.equal(unread.opponentWaits, null);
    assert.equal(unread.boardEvidence, null);
    source.outcome.messages = [{ ...table, state: { ...table.state, observation: 'settlement' } }];
    const settlement = await view.state(state => state.observation === 'settlement');
    assert.equal(settlement.opponentWaits, null);
    source.outcome.messages = [playing];
    const restored = await view.state(state => state.observation === 'table');
    assert.deepEqual(restored.opponentWaits, report);
    assert.deepEqual(restored.boardEvidence, visible.boardEvidence);
  } finally {
    await view.close();
    await dashboard.close();
  }
});

test('the dashboard journals capture transitions and accepted controls without recording repeated frames or request bodies', async () => {
  const source = liveFixture({ handle: 1 });
  const sample = source.tick;
  const written = [];
  let condition = 'table';
  let frames = 0;
  source.tick = async () => {
    const outcome = await sample();
    frames++;
    if (condition === 'error') throw new Error('worker-failed');
    const observation = condition === 'table' ? 'table' : 'unknown';
    const messages = [{ ...table, source: { ...table.source, frameIndex: frames }, state: { ...table.state, observation } }];
    if (condition === 'occluded') return { messages, blocked: 'capture-region-occluded' };
    const action = source.auto ? { performed: false, reason: 'click-deadline-passed' } : null;
    return { ...outcome, messages, action, recognitionProfile: condition === 'table' ? 'fixture-board' : null };
  };
  const dashboard = await serveWindowsDashboard({ handle: 1, region, port: 0, profile,
    createLive: () => source, selectTarget: async () => null,
    async record(entries) { written.push(...entries); },
  });
  const view = await controller(dashboard);
  try {
    await view.state(state => state.status === 'live');
    assert.equal((await view.post({ command: 'heartbeat' })).status, 200);
    assert.equal((await view.post({ command: 'pause', enabled: true }, 'https://ignored.invalid')).status, 403);
    assert.equal((await view.post({ command: 'auto', enabled: true, extra: 'ignored-request-data' })).status, 200);
    const refused = await view.state(state => state.refusal === 'click-deadline-passed');
    await view.state(state => state.revision > refused.revision + 1 && state.refusal === refused.refusal);
    assert.equal(written.filter(entry => entry.type === 'action-refused').length, 1);
    const nextFrame = frames + 1;
    condition = 'unknown';
    await view.state(state => state.status === 'live' && state.source.frameIndex >= nextFrame);
    condition = 'occluded';
    const blocked = await view.state(state => state.blocked === 'capture-region-occluded');
    await view.state(state => state.revision > blocked.revision && state.blocked === blocked.blocked);
    condition = 'error';
    const failed = await view.state(state => state.blocked === 'worker-failed');
    await view.state(state => state.revision > failed.revision && state.blocked === failed.blocked);
    condition = 'table';
    await view.state(state => state.status === 'live' && !state.armed);

    assert.equal((await view.post({ command: 'pause', enabled: true })).status, 200);
    assert.equal((await view.post({ command: 'auto', enabled: true })).status, 409);
    assert.equal((await view.post({ command: 'select-target' })).status, 200);
    assert.deepEqual(written.filter(entry => entry.type === 'capture-status')
      .map(({ status, reason, observation }) => [status, reason, observation]), [
      ['live', null, 'table'], ['live', null, 'unknown'], ['blocked', 'capture-region-occluded', 'unknown'],
      ['blocked', 'worker-failed', undefined], ['live', null, 'table'],
    ]);
    assert.deepEqual(written.filter(entry => entry.type === 'capture-status' && entry.status === 'live')
      .map(entry => entry.recognition), [
      { profile: 'fixture-board', width: 1, height: 1 }, { profile: null, width: 1, height: 1 },
      { profile: 'fixture-board', width: 1, height: 1 },
    ]);
    assert.deepEqual(written.filter(entry => entry.type === 'control').map(({ command, enabled }) => [command, enabled]),
      [['auto', true], ['pause', true], ['select-target', undefined]]);
    const action = written.find(entry => entry.type === 'action-refused');
    assert.equal(action?.turnId, table.turnId);
    assert.equal(action?.source.mediaId, table.source.mediaId);
    assert.equal(action?.reason, 'click-deadline-passed');
    assert.ok(written.every(entry => Number.isFinite(Date.parse(entry.at))));
    assert.ok(!JSON.stringify(written).includes('ignored-request-data'));
  } finally {
    await view.close();
    await dashboard.close();
  }
});

test('switching click mode disarms the controller before routing changes and requires explicit rearming', async () => {
  const source = liveFixture({ handle: 1 });
  const switched = [];
  const journal = [];
  let startingMode;
  source.setClickMode = mode => switched.push({ mode, armed: source.auto });
  const dashboard = await serveWindowsDashboard({ handle: 1, region, port: 0, profile, initialClickMode: 'window',
    createLive({ clickMode }) { startingMode = clickMode; return source; },
    async record(entries) { journal.push(...entries); },
  });
  const view = await controller(dashboard);
  try {
    const live = await view.state(state => state.status === 'live');
    assert.equal(startingMode, 'window');
    assert.equal(live.clickMode, 'window');
    assert.equal(live.armed, false);
    assert.equal((await view.post({ command: 'auto', enabled: true })).status, 200);
    assert.equal(source.auto, true);
    assert.equal((await view.post({ command: 'click-mode', value: 'automatic' })).status, 400);
    assert.equal(source.auto, true);

    const toPointer = await view.post({ command: 'click-mode', value: 'pointer' });
    assert.equal(toPointer.status, 200);
    const pointer = await toPointer.json();
    assert.equal(pointer.clickMode, 'pointer');
    assert.equal(pointer.armed, false);
    assert.deepEqual(switched, [{ mode: 'pointer', armed: false }]);
    assert.equal((await view.post({ command: 'auto', enabled: true })).status, 200);
    assert.equal(source.auto, true);

    assert.equal((await view.post({ command: 'click-mode', value: 'window' })).status, 200);
    const window = await view.state(state => state.revision > pointer.revision && state.clickMode === 'window');
    assert.equal(window.armed, false);
    assert.deepEqual(switched, [{ mode: 'pointer', armed: false }, { mode: 'window', armed: false }]);
    assert.deepEqual(journal.filter(entry => entry.type === 'control').map(({ command, clickMode }) => [command, clickMode]),
      [['auto', undefined], ['click-mode', 'pointer'], ['auto', undefined], ['click-mode', 'window']]);
  } finally {
    await view.close();
    await dashboard.close();
  }
});

test('reselection waits for old input to settle, requires explicit rearming, and cannot reuse preview IDs', async () => {
  const sources = [];
  const opened = Promise.withResolvers();
  const choice = Promise.withResolvers();
  const inFlight = Promise.withResolvers();
  const finishTick = Promise.withResolvers();
  let pickerOpened = false;
  const layout = { clientWidth: 40, clientHeight: 30, dpi: 144 };
  const dashboard = await serveWindowsDashboard({ handle: 1, region, port: 0, profile,
    selectTarget: () => { pickerOpened = true; opened.resolve(); return choice.promise; },
    createLive: options => { const source = liveFixture(options); sources.push(source); return source; },
  });
  const view = await controller(dashboard);
  try {
    assert.equal((await view.post({ command: 'select-target' }, 'https://foreign.invalid')).status, 403);
    await view.state(state => state.status === 'live');
    assert.equal((await view.post({ command: 'style', value: '保守' })).status, 200);
    const old = await view.state(state => state.status === 'live' && state.strategy.requestedStyle === '保守');
    assert.equal((await view.post({ command: 'auto', enabled: true })).status, 200);
    sources[0].holdTick(inFlight, finishTick);
    await inFlight.promise;
    const pending = view.post({ command: 'select-target' });
    await view.state(state => state.status === 'selecting');
    assert.equal(sources[0].auto, false);
    assert.equal(pickerOpened, false);
    assert.equal((await view.post({ command: 'auto', enabled: true })).status, 409);
    finishTick.resolve();
    await opened.promise;
    choice.resolve({ handle: 2, region, layout });
    assert.equal((await pending).status, 200);
    const replacement = await view.state(state => state.status === 'live' && state.selectionNotice === 'selected');
    assert.equal(sources[0].closed, true);
    assert.equal(sources[1].handle, 2);
    assert.equal(sources[1].initialStyle, '保守');
    assert.deepEqual(sources[1].layout, layout);
    assert.equal(replacement.armed, false);
    assert.ok(replacement.preview.index > old.preview.index);
    assert.equal((await fetch(new URL('/preview/' + old.preview.index, dashboard.url))).status, 404);
  } finally {
    finishTick.resolve();
    choice.resolve(null);
    await view.close();
    await dashboard.close();
  }
});

test('cancelling reselection keeps the original source in advisory mode', async () => {
  const original = liveFixture({ handle: 1 });
  let opened = 0;
  const dashboard = await serveWindowsDashboard({ handle: 1, region, port: 0, profile,
    selectTarget: async () => null,
    createLive: () => { opened++; return original; },
  });
  const view = await controller(dashboard);
  try {
    await view.state(state => state.status === 'live');
    assert.equal((await view.post({ command: 'auto', enabled: true })).status, 200);
    assert.equal((await view.post({ command: 'select-target' })).status, 200);
    const state = await view.state(value => value.status === 'live' && value.selectionNotice === 'cancelled');
    assert.equal(state.armed, false);
    assert.equal(original.closed, false);
    assert.equal(opened, 1);
  } finally {
    await view.close();
    await dashboard.close();
  }
});

test('releasing the proposing controller aborts a picker and ignores its late result', async () => {
  const sources = [];
  const started = Promise.withResolvers();
  const obsolete = Promise.withResolvers();
  const dashboard = await serveWindowsDashboard({ handle: 1, region, port: 0, profile,
    selectTarget: ({ signal }) => { started.resolve(signal); return obsolete.promise; },
    createLive: options => { const source = liveFixture(options); sources.push(source); return source; },
  });
  const old = await controller(dashboard);
  let next;
  try {
    await old.state(state => state.status === 'live');
    const pending = old.post({ command: 'select-target' });
    const signal = await started.promise;
    assert.equal((await old.post({ command: 'release' })).status, 200);
    assert.equal(signal.aborted, true);
    next = await controller(dashboard);
    await next.state(state => state.status === 'live' && state.controller);
    obsolete.resolve({ handle: 2, region });
    await pending;
    assert.equal(sources.length, 1);
    assert.equal(sources[0].closed, false);
  } finally {
    obsolete.resolve(null);
    await old.close();
    await next?.close();
    await dashboard.close();
  }
});

test('a failing journal disarms the dashboard and leaves advisory capture available', async () => {
  const source = liveFixture({ handle: 1 });
  const read = source.tick;
  source.tick = async () => {
    const outcome = await read();
    return source.auto ? { ...outcome, action: { performed: false, reason: 'action-journal-unavailable' } } : outcome;
  };
  const dashboard = await serveWindowsDashboard({ handle: 1, region, port: 0, profile,
    createLive: () => source,
  });
  const view = await controller(dashboard);
  try {
    await view.state(state => state.status === 'live');
    assert.equal((await view.post({ command: 'auto', enabled: true })).status, 200);
    const blocked = await view.state(state => state.journalFailed);
    assert.equal(blocked.status, 'live');
    assert.equal(blocked.armed, false);
    assert.equal(source.auto, false);
    assert.equal((await view.post({ command: 'auto', enabled: true })).status, 409);
  } finally {
    await view.close();
    await dashboard.close();
  }
});
