import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const script = await readFile(new URL('../simulator/majiang-taiwan/integration/majiang-taiwan-accessibility.mjs', import.meta.url), 'utf8');

function practiceTable() {
  const toggle = new EventTarget();
  const window = new EventTarget();
  const emitted = [];
  const requests = [];
  const state = { selecting: false, declared: false, clicks: 0 };
  let timer;
  const tile = { getAttribute: () => '30', click: () => { state.clicks++; } };
  const rack = { querySelectorAll: selector => selector.includes('not([locked])') ? [tile] : [] };
  const board = {
    querySelector(selector) {
      const alternatives = selector.split(',');
      return state.selecting && alternatives.includes('.ready-button[aria-pressed="true"]') ||
        state.declared && alternatives.includes('.ready-status[data-declared="true"]') ? {} : null;
    },
    querySelectorAll(selector) {
      if (selector === '.player') return [rack, rack, rack, rack];
      return selector.includes('selectable') ? [tile] : [];
    },
  };
  const document = Object.assign(new EventTarget(), {
    querySelector: selector => selector === 'main.board' ? board : { prepend() {} },
    createElement: tag => tag === 'input' ? toggle : { append() {} },
    documentElement: { dataset: { turnDirection: 'counterclockwise' } },
  });
  window.addEventListener('majiang:game-event', event => emitted.push(event.detail.type));
  runInNewContext(script, {
    window, document, CustomEvent, crypto, performance, AbortSignal,
    MutationObserver: class { observe() {} },
    setTimeout: callback => { timer = callback; return callback; },
    clearTimeout: callback => { if (callback === timer) timer = undefined; },
    fetch: () => {
      const request = Promise.withResolvers();
      requests.push(request);
      return request.promise;
    },
  });
  toggle.checked = true;
  toggle.dispatchEvent(new Event('change'));
  return {
    state, requests, emitted,
    turn(number) {
      window.dispatchEvent(new CustomEvent('majiang:game-event', { detail: { type: 'turn.start', round: 1, turn: number } }));
      return timer();
    },
  };
}

test('general tab auto-discard leaves ready selection and declared-ready turns to the game', async () => {
  const table = practiceTable();
  table.state.selecting = true;
  await table.turn(1);
  table.state.selecting = false;
  table.state.declared = true;
  await table.turn(2);
  assert.equal(table.requests.length, 0);
  assert.equal(table.state.clicks, 0);
  assert.ok(!table.emitted.includes('auto.dispatch'));
});

test('an in-flight recommendation cannot click after declaration takes ownership', async () => {
  const table = practiceTable();
  const pending = table.turn(1);
  assert.equal(table.requests.length, 1);
  table.state.declared = true;
  table.requests[0].resolve({ ok: true, json: async () => ({ id: '0' }) });
  await pending;
  assert.equal(table.state.clicks, 0);
  assert.ok(!table.emitted.includes('auto.dispatch'));

  table.state.declared = false;
  const next = table.turn(2);
  table.requests[1].resolve({ ok: true, json: async () => ({ id: '0' }) });
  await next;
  assert.equal(table.state.clicks, 1);
  assert.equal(table.emitted.filter(type => type === 'auto.dispatch').length, 1);
});
