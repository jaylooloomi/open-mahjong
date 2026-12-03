import assert from 'node:assert/strict';
import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { table as base, decision as recommendation, confirmedDiscard } from '../fixtures/phase-two-contract.mjs';
import { createPracticeDisplayModel } from '../src/phase3/practice-display-model.mjs';
import { createPracticeDisplayOverlay } from '../src/phase3/practice-display-overlay.mjs';
import { servePracticeDisplay } from '../src/phase3/practice-display-server.mjs';
import { panelLayoutPreferences } from '../src/shared/panel-layout-preferences.mjs';

const box = { x: 0, y: 0, width: 784, height: 784 };

function sample(index = 48, time = 1000, options = {}) {
  const table = structuredClone(base);
  Object.assign(table.source, { timeMs: time - 200, frameIndex: index });
  Object.assign(table, { observedAtMs: time, availableAtMs: time + 20 });
  Object.assign(table.geometry, box);
  table.state.observation = 'table';
  table.state.activeSeat = options.active ?? 'bottom';
  table.turn.activeSeat = table.state.activeSeat;
  table.turn.candidateSlots[0].bounds = [95, 710, 29, 38];
  table.turn.candidateSlots[1].bounds = [127, 710, 29, 38];
  table.turn.candidateSlots[2].bounds = [160, 710, 29, 38];

  const decision = structuredClone(recommendation);
  Object.assign(decision, { recommendedSlotId: 'slot-2', sourceTimeMs: table.source.timeMs, sourceFrameIndex: index,
    computedAtMs: time + 25, basedOnAvailableAtMs: table.availableAtMs });
  decision.candidates[1].offense = { shanten: 0, ukeire: 3, improvements: [{ tile: '3p', shanten: -1, remaining: 3 }] };
  decision.candidates[1].legal = 'valid';
  decision.candidates[1].reasons = ['可聽牌'];
  if (options.turnId) table.turnId = decision.turnId = options.turnId;
  if (options.waiting) {
    Object.assign(table.turn, { canDiscard: false, candidateSlots: null, eligibleSinceMs: null, deadlineAtMs: null });
  }
  const frame = { frameIndex: index, observedAtMs: time, width: 784, height: 784,
    geometry: { ...table.geometry, foreground: options.foreground !== false } };
  return { frame, table, decision: options.waiting ? null : decision,
    view: { family: options.family ?? 'table', board: options.board === null ? null : box, controls: [] },
    events: [...(options.events ?? []), table] };
}

test('live and replay data preserve separate physical duplicates, own waits and unknown risk', () => {
  const display = createPracticeDisplayModel({ now: () => 1030 });
  const state = display.observe(sample());
  assert.equal(state.frameTimeMs, 800);
  assert.equal(state.sourceTimeMs, 830);
  assert.equal(state.decision.recommendedSlotId, 'slot-2');
  assert.equal(state.adviceState, 'ready');
  assert.deepEqual(state.decision.candidates.map(({ tile }) => tile), ['5m', '5m', null]);
  assert.notDeepEqual(state.decision.candidates[0].bounds, state.decision.candidates[1].bounds);
  assert.deepEqual(state.decision.candidates[1].waits, [{ tile: '3p', remaining: 3 }]);
  assert.equal(state.decision.candidates[1].dealInRisk, null);
  assert.equal(state.publicView.status, 'unknown');
  assert.equal(state.seats.find(seat => seat.position === 'left').hand, null);
  assert.equal(state.events[0].type, 'advice');
  const after = display.setMode('side');
  assert.equal(after.autoEnabled, false);
  assert.deepEqual(after.decision, state.decision);
  assert.deepEqual(after.events, state.events);
});

test('the decision event names tied faces while identifying the single primary slot', () => {
  const observation = sample();
  observation.table.state.turnDirection = 'clockwise';
  observation.table.turn.candidateSlots[0].tile = 'C';
  observation.table.turn.candidateSlots[1].tile = 'F';
  for (const candidate of observation.decision.candidates.slice(0, 2)) candidate.legal = 'valid';
  observation.decision.recommendationGroups = { overall: ['slot-2', 'slot-1'], balanced: [], attack: [], defense: [] };
  const state = createPracticeDisplayModel({ now: () => 1030 }).observe(observation);
  assert.equal(state.turnDirection, 'clockwise');
  assert.deepEqual(state.decision.recommendationGroups.overall, ['slot-2', 'slot-1']);
  assert.equal(state.events[0].label, '並列推薦 · 中、發');
  assert.equal(state.events[0].slotId, 'slot-2');
});

test('seat activity keeps confirmed discard order, stable calls and an observed no-chow transition', () => {
  const display = createPracticeDisplayModel({ now: () => 2100 });
  const left = result => result.seats.find(seat => seat.position === 'left').activity;
  const entry = (id, position, tile, timeMs, ordering = 'observed') => ({ id, position, tile, ordering, source: { timeMs } });
  const rows = [entry('unknown-order', 'left', '1p', 850, 'unknown'), entry('discard-top', 'top', '4s', 900)];
  function frame(index, timeMs, { active = 'top', wall = 51, groups = [], history = rows, roundId } = {}) {
    const value = sample(index, timeMs + 200, { waiting: true, active });
    if (roundId) value.table.roundId = roundId;
    Object.assign(value.table.state, { remainingTiles: wall, turnDirection: 'counterclockwise', discardHistory: history });
    for (const seat of value.table.state.seats) seat.melds = seat.position === 'left' ? groups : [];
    value.river = history.length ? ['4s'] : [];
    return display.observe(value);
  }
  frame(48, 950);
  frame(49, 1075);
  const draw = frame(50, 1200, { active: 'left', wall: 50 });
  assert.deepEqual(left(draw).map(({ kind, tiles }) => [kind, tiles]), [['pass', ['4s']]]);
  const withDiscards = [...rows, entry('discard-left-1', 'left', '7m', 1300), entry('discard-left-2', 'left', '7m', 1500)];
  const chow = ['2p', '3p', '4p'];
  const pung = ['F', 'F', 'F'];
  const transient = frame(51, 1350, { active: 'left', wall: 50, groups: [chow], history: withDiscards.slice(0, 3) });
  assert.deepEqual(left(transient).map(({ kind }) => kind), ['pass', 'discard']);
  frame(52, 1475, { active: 'left', wall: 50, groups: [chow], history: withDiscards.slice(0, 3) });
  frame(53, 1600, { active: 'left', wall: 50, groups: [chow, pung], history: withDiscards });
  const afterPung = frame(54, 1725, { active: 'left', wall: 50, groups: [chow, pung], history: withDiscards });
  assert.deepEqual(left(afterPung).map(({ kind, tiles }) => [kind, tiles]), [
    ['pass', ['4s']], ['discard', ['7m']], ['chi', chow], ['discard', ['7m']], ['peng', pung],
  ]);
  const kong = [...pung, 'F'];
  frame(55, 1850, { active: 'left', wall: 50, groups: [chow, kong], history: withDiscards });
  const afterKong = frame(56, 1975, { active: 'left', wall: 50, groups: [chow, kong], history: withDiscards });
  assert.equal(left(afterKong).at(-1).kind, 'kong');
  assert.deepEqual(afterKong.events.filter(event => event.type === 'meld-action')
    .map(({ action, position, tiles }) => [action, position, tiles]), [
    ['kong', 'left', kong], ['peng', 'left', pung], ['chi', 'left', chow],
  ]);
  assert.deepEqual(left(display.block('window-not-foreground')).map(({ kind }) => kind), ['pass', 'discard', 'chi', 'discard', 'peng', 'kong']);
  assert.deepEqual(left(frame(57, 2100, { history: [], roundId: 'round-2' })), []);
});

test('only a later observed discard can confirm sent input, and a gap removes previous advice', () => {
  let now = 1030;
  const display = createPracticeDisplayModel({ now: () => now });
  display.observe(sample());
  now = 1070;
  const sent = display.recordAction({ intentId: 'native-input', performed: true, inputStatus: 'sent', tile: '5m' });
  assert.equal(sent.decision, null);
  assert.equal(sent.action.status, 'sent');

  now = 1220;
  const other = sample(49, 1190, { waiting: true, active: 'right' });
  assert.equal(display.observe(other).action.status, 'sent');
  const ownDiscard = { ...confirmedDiscard, source: { ...other.table.source, frameIndex: 50, timeMs: 1060 },
    discard: { ...confirmedDiscard.discard, position: 'bottom', tile: '5m' } };
  now = 1280;
  const confirmed = display.observe(sample(50, 1260, { waiting: true, active: 'right', events: [ownDiscard] }));
  assert.equal(confirmed.action.status, 'confirmed');
  assert.equal(confirmed.events[0].actionId, 'native-input');
  assert.equal(confirmed.events[0].frameIndex, 50);
  const blocked = display.block('capture-region-occluded');
  assert.equal(blocked.frameIndex, null);
  assert.equal(blocked.decision, null);
  assert.equal(blocked.adviceState, 'blocked');
  assert.equal(blocked.seats.every(seat => seat.hand === null), true);
});

test('a missing river read can be confirmed by two stable images of the exact own rack change', () => {
  let now = 1030;
  const display = createPracticeDisplayModel({ now: () => now });
  const obs = sample();
  const own = obs.table.state.seats.find(seat => seat.position === 'bottom');
  const rack = ['5m', '5m', '3p', 'E'];
  Object.assign(own, { hand: rack, melds: [] });
  display.observe(obs);
  display.recordAction({ intentId: 'duplicate-face', performed: true, tile: '5m' });
  function next(index, hand) {
    now += 90;
    const result = sample(index, now - 20, { waiting: true, active: 'right' });
    Object.assign(result.table.state.seats.find(seat => seat.position === 'bottom'), { hand, melds: [] });
    return display.observe(result);
  }
  assert.equal(next(49, ['5m', '4p', 'E']).action.status, 'sent');
  assert.equal(next(50, ['5m', '3p', 'E']).action.status, 'sent');
  assert.equal(next(51, ['5m', null, 'E']).action.status, 'sent');
  assert.equal(next(52, ['5m', '3p', 'E']).action.status, 'sent');
  const effect = next(53, ['E', '5m', '3p']);
  assert.deepEqual(effect.events.find(event => event.type === 'action-confirmed').evidence,
    { kind: 'own-rack-delta', tile: '5m', firstFrameIndex: 52 });
  assert.equal(effect.action.status, 'confirmed');
});

test('a stable seat marker is not refreshed when the compositor retained it, and side mode clears it', async () => {
  const overlay = createPracticeDisplayOverlay({ now: () => 1030 });
  const display = createPracticeDisplayModel({ now: () => 1030 });
  const obs = sample();
  const state = display.observe(obs);
  const calls = [];
  const source = { showOverlay(_frame, marks, options) {
    calls.push({ marks, options });
    return calls.length === 1 ? { visible: true, captureExcluded: true }
      : { visible: false, retainedPrevious: true };
  },
    hideOverlay() { calls.push('hidden'); } };
  await overlay.update(source, obs, state);
  assert.deepEqual(calls[0].marks.filter(mark => mark.role === 'seat').map(mark => mark.label.split(' ')[0]),
    ['上家', '對家', '下家']);
  assert.equal(calls[0].marks.length, 3);
  assert.deepEqual(calls[0].options.guardRegions,
    calls[0].marks.map(({ x, y, width, height }) => [x, y, width, height]));
  await overlay.update(source, { ...obs, frame: { ...obs.frame, overlayVisible: true } }, state);
  assert.equal(calls.length, 1);
  const update = { ...state, turnDirection: 'clockwise' };
  const next = { ...obs, frame: { ...obs.frame, frameIndex: 49, overlayVisible: true } };
  assert.equal((await overlay.update(source, next, update)).retainedInFrameIndex, 49);
  await overlay.update(source, obs, display.setMode('side'));
  assert.equal(calls.at(-1), 'hidden');
});

test('click-through mode changes disarm an in-flight overlay and hold an expired decision', async () => {
  const overlay = createPracticeDisplayOverlay({ now: () => 1030 });
  const display = createPracticeDisplayModel({ now: () => 1030 });
  const obs = sample();
  const state = display.observe(obs);
  let resolve;
  let clears = 0;
  const source = { showOverlay: () => new Promise(complete => { resolve = complete; }),
    hideOverlay() { clears++; } };
  const update = overlay.update(source, obs, state);
  await overlay.hide(source);
  resolve({ visible: true });
  assert.equal((await update).visible, false);
  assert.equal(clears, 1);
  const expired = display.snapshot(4001);
  assert.equal(expired.decision, null);
  assert.equal(expired.adviceState, 'expired');
  assert.equal(expired.lastPreviewDecision.recommendedSlotId, 'slot-2');
});

test('retains three native seat captions through advice changes and claim prompts', async () => {
  const overlay = createPracticeDisplayOverlay({ now: () => 1030 });
  const display = createPracticeDisplayModel({ now: () => 1030 });
  const original = sample();
  const model = display.observe(original);
  const seatOnly = { ...model, decision: null };
  const calls = [];
  const source = { showOverlay(_frame, marks) { calls.push(marks); return { visible: true }; } };
  await overlay.update(source, original, seatOnly);
  const next = sample(49, 1010, { turnId: 'round-1/turn-8' });
  next.frame.overlayVisible = true;
  const retained = await overlay.update(source, next, seatOnly);
  assert.equal(retained.retainedInFrameIndex, 49);
  assert.equal(calls.length, 1);
  assert.equal((await overlay.update(source, next, model)).retainedInFrameIndex, 49);
  const following = sample(50, 1020, { turnId: 'round-1/turn-9' });
  following.frame.overlayVisible = true;
  assert.equal((await overlay.update(source, following, model)).retainedInFrameIndex, 50);
  const claim = sample(51, 1025, { active: 'left', family: 'claim' });
  claim.frame.overlayVisible = true;
  assert.equal((await overlay.update(source, claim, model)).retainedInFrameIndex, 51);
  assert.equal(calls[0].length, 3);
  assert.ok(calls[0].every(mark => mark.role === 'seat'));
  const variants = sample(52, 1028, { active: 'left', family: 'variants' });
  variants.frame.overlayVisible = true;
  assert.equal((await overlay.update(source, variants, model)).retainedInFrameIndex, 52);
  assert.equal(calls.length, 1);
});

test('expired advice stays in the analysis while the game keeps only the three seat captions', async () => {
  let now = 1030;
  const overlay = createPracticeDisplayOverlay({ now: () => now });
  const display = createPracticeDisplayModel({ now: () => now });
  display.observe(sample());
  now = 4100;
  const expired = sample(49, 4075);
  expired.decision = null;
  const model = display.observe(expired);
  assert.equal(model.decision, null);
  assert.equal(model.adviceState, 'expired');
  assert.equal(model.lastPreviewDecision.recommendedSlotId, 'slot-2');
  const hover = sample(50, 4090, { waiting: true });
  const interrupted = display.observe(hover);
  assert.equal(interrupted.decision, null);
  assert.equal(interrupted.adviceState, 'expired');
  assert.equal(interrupted.lastPreviewDecision.recommendedSlotId, 'slot-2');
  const changed = sample(51, 4095);
  changed.decision = null;
  changed.table.turn.candidateSlots[0].tile = 'S';
  assert.equal(display.observe(changed).lastPreviewDecision, null);
  let marks, cleared = false, released = false;
  const source = { showOverlay(_frame, next) { marks = next; return { visible: true, captureExcluded: true }; },
    hideOverlay() { cleared = true; }, releaseOverlay() { released = true; } };
  await overlay.update(source, expired, model);
  assert.deepEqual(marks.map(mark => mark.anchor).sort(), ['left', 'right', 'top']);
  assert.ok(marks.every(mark => mark.role === 'seat' && !mark.recommended));
  const background = sample(50, 4130, { foreground: false, active: 'left', family: 'claim' });
  background.frame.overlayVisible = true;
  assert.equal((await overlay.update(source, background, { ...model, status: 'paused' })).retainedInFrameIndex, 50);
  background.frame.overlayVisible = false;
  assert.equal((await overlay.update(source, background, { ...model, status: 'paused' })).visible, false);
  assert.equal(cleared, true);
  await overlay.hide(source, 'capture-paused');
  assert.equal(released, true);
});

test('a large panel update is sent once per subscriber despite socket backpressure', async () => {
  const text = '畫面事件'.repeat(10000);
  const panel = await servePracticeDisplay({ initial: { text, mode: 'attached' } });
  const controller = new AbortController();
  try {
    const response = await fetch(panel.url + 'events', { signal: controller.signal });
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = '';
    async function receive() {
      while (!pending.includes('\n\n')) {
        const chunk = await reader.read();
        assert.equal(chunk.done, false);
        pending += decoder.decode(chunk.value, { stream: true });
      }
      const juncture = pending.indexOf('\n\n');
      const message = JSON.parse(pending.slice(6, juncture));
      pending = pending.slice(juncture + 2);
      return message;
    }
    assert.deepEqual(await receive(), { text, mode: 'attached' });
    await new Promise(resolve => setImmediate(resolve));
    panel.publish({ text, mode: 'side' });
    assert.deepEqual(await receive(), { text, mode: 'side' });
  } finally {
    controller.abort();
    await panel.close();
  }
});

test('saved layout stays local and survives a new board display URL and port', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'open-mahjong-layout-'));
  const layoutFile = join(directory, 'board-display.json');
  t.after(async () => {
    await unlink(layoutFile).catch(error => { if (error.code !== 'ENOENT') throw error; });
    await rmdir(directory);
  });
  const createPanel = () => servePracticeDisplay({ layoutStore: panelLayoutPreferences('board-display', directory) });
  const panel = await createPanel();
  t.after(() => panel.close());
  const origin = new URL(panel.url).origin;
  const save = (value, from = origin) => fetch(panel.url + 'layout', { method: 'POST',
    headers: { Origin: from, 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
  const layout = { main: ['events', 'advice'], middle: ['candidates', 'waits'], side: ['analysis', 'board'] };

  for (const asset of ['panel-layout.mjs', 'panel-layout.css']) {
    const response = await fetch(panel.url + asset);
    assert.equal(response.status, 200);
    await response.text();
  }
  assert.equal(await (await fetch(panel.url + 'layout')).json(), null);
  assert.equal((await save(layout, 'http://127.0.0.1:1')).status, 404);
  assert.equal((await save({ ...layout, side: ['board', 'events'] })).status, 400);
  assert.equal((await save({ ...layout, middle: ['candidates'] })).status, 400);
  assert.equal((await save({ main: ['events'], middle: ['advice'], side: ['board'] })).status, 400);
  assert.equal((await save('a'.repeat(300))).status, 413);
  assert.equal(await (await fetch(panel.url + 'layout')).json(), null);
  assert.deepEqual(await (await save(layout)).json(), layout);

  const relaunched = await createPanel();
  t.after(() => relaunched.close());
  assert.notEqual(new URL(relaunched.url).origin, origin);
  assert.deepEqual(await (await fetch(relaunched.url + 'layout')).json(), layout);
  await writeFile(layoutFile, JSON.stringify({ main: ['board'], side: ['advice', 'events'] }));
  assert.deepEqual(await (await fetch(relaunched.url + 'layout')).json(), {
    main: ['board', 'waits'], middle: ['advice', 'analysis'], side: ['candidates', 'events'],
  });
  await writeFile(layoutFile, JSON.stringify({ main: ['events', 'advice'], middle: ['board'], side: [] }));
  assert.deepEqual(await (await fetch(relaunched.url + 'layout')).json(), {
    main: ['candidates', 'events', 'advice', 'analysis'], middle: ['board', 'waits'], side: [],
  });
  await writeFile(layoutFile, JSON.stringify({ main: ['events'], middle: ['candidates', 'board', 'advice'], side: ['analysis'] }));
  assert.deepEqual(await (await fetch(relaunched.url + 'layout')).json(), {
    main: ['events'], middle: ['candidates', 'board', 'waits', 'advice'], side: ['analysis'],
  });
  await writeFile(layoutFile, '{');
  assert.equal(await (await fetch(relaunched.url + 'layout')).json(), null);
});
