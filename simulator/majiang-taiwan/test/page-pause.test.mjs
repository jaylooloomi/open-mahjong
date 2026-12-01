import test from 'node:test';
import assert from 'node:assert/strict';
import { bindPagePause } from '../src/js/page/page-pause.js';

test('button focus within the page preserves play, real page loss can resume during pending pause setup', async () => {
  const page = new EventTarget();
  const doc = new EventTarget();
  let focus = true, pauses = 0, resumes = 0, ready;
  doc.hasFocus = () => focus;
  const cleanup = bindPagePause(page, doc, async () => {
    pauses++;
    await new Promise(resolve => { ready = resolve; });
    return () => { resumes++; };
  });
  const button = new EventTarget();
  button.dispatchEvent(new Event('blur'));
  page.dispatchEvent(new Event('focus'));
  await Promise.resolve();
  assert.equal(pauses, 0);
  focus = false;
  page.dispatchEvent(new Event('blur'));
  await new Promise(resolve => setImmediate(resolve));
  doc.hidden = true;
  doc.dispatchEvent(new Event('visibilitychange'));
  focus = true;
  doc.hidden = false;
  page.dispatchEvent(new Event('focus'));
  ready();
  await cleanup();
  assert.deepEqual([pauses, resumes], [1, 1]);
});

test('changing the pause preference applies to the next focus event without replacing the game', async () => {
  const page = new EventTarget();
  const doc = new EventTarget();
  let enabled = false, paused = false;
  doc.hasFocus = () => false;
  const cleanup = bindPagePause(page, doc, () => {
    paused = true;
    return () => { paused = false; };
  }, () => enabled);
  const blur = async () => {
    page.dispatchEvent(new Event('blur'));
    await new Promise(resolve => setImmediate(resolve));
  };
  await blur();
  assert.equal(paused, false);
  enabled = true;
  await blur();
  assert.equal(paused, true);
  enabled = false;
  await blur();
  assert.equal(paused, false);
  await cleanup();
});
