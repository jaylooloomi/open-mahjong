import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizePanelLayout, validPanelLayout } from '../web/shared/panel-layout.mjs';

test('accepts complete panel layouts with empty columns or reordered panels', () => {
  assert.equal(validPanelLayout({ main: ['board'], middle: ['advice'], side: ['events'] }), true);
  assert.equal(validPanelLayout({ main: [], middle: [], side: ['events', 'board', 'advice'] }), true);
  assert.equal(validPanelLayout({ main: ['advice'], middle: ['board', 'events'], side: [] }), true);
});

test('rejects missing, repeated, unknown or corrupt layout values', () => {
  const malformed = [
    null, [], '{"main":["board"],"side":["advice","events"]}',
    { main: ['board'] },
    { main: ['board'], middle: [], side: ['advice'] },
    { main: ['board'], middle: ['advice'], side: ['advice'] },
    { main: ['board'], middle: ['advice'], side: ['extra'] },
    { main: ['board'], middle: ['advice'], side: ['events'], extra: [] },
    { main: ['board'], middle: [], side: Object.assign(Array(2), { 0: 'advice' }) },
    { main: ['board'], middle: ['advice'], side: ['events', ,] },
    { main: ['board'], middle: 'advice', side: ['events'] },
  ];
  for (const value of malformed) {
    assert.equal(validPanelLayout(value), false);
    assert.equal(normalizePanelLayout(value), null);
  }
});

test('upgrades the old default and retains customized legacy lane order', () => {
  const oldDefault = { main: ['board'], side: ['advice', 'events'] };
  assert.equal(validPanelLayout(oldDefault), false);
  assert.deepEqual(normalizePanelLayout(oldDefault), { main: ['board'], middle: ['advice'], side: ['events'] });
  const oldCustom = { main: ['events', 'advice'], side: ['board'] };
  const normalized = normalizePanelLayout(oldCustom);
  assert.deepEqual(normalized, { main: ['events', 'advice'], middle: [], side: ['board'] });
  normalized.main.reverse();
  assert.deepEqual(oldCustom.main, ['events', 'advice']);
  assert.deepEqual(normalizePanelLayout({ main: [], side: ['advice', 'board', 'events'] }),
    { main: [], middle: [], side: ['advice', 'board', 'events'] });
  assert.equal(normalizePanelLayout({ main: ['board'], side: ['events', 'board'] }), null);
});

test('normalizing an already-current layout returns independent lane arrays', () => {
  const original = { main: ['events'], middle: ['board'], side: ['advice'] };
  const normalized = normalizePanelLayout(original);
  assert.deepEqual(normalized, original);
  for (const lane of Object.keys(original)) assert.notEqual(normalized[lane], original[lane]);
});

test('the practice board validates six independently placed panels without changing the Windows schema', () => {
  const layout = { main: ['advice', 'events'], middle: ['candidates', 'board'], side: ['analysis', 'waits'] };
  assert.equal(validPanelLayout(layout, 'board-display'), true);
  assert.equal(validPanelLayout(layout, 'windows-dashboard'), false);
  assert.equal(normalizePanelLayout(layout, 'windows-dashboard'), null);
  const normalized = normalizePanelLayout(layout, 'board-display');
  assert.deepEqual(normalized, layout);
  assert.notEqual(normalized.main, layout.main);
  assert.equal(validPanelLayout({ ...layout, side: ['analysis', 'board'] }, 'board-display'), false);
  assert.equal(normalizePanelLayout({ ...layout, side: ['analysis', 'board'] }, 'board-display'), null);
});

test('practice board migration splits old groups in their columns without disturbing custom order', () => {
  const customized = { main: ['events', 'advice'], middle: [], side: ['board'] };
  const expanded = { main: ['candidates', 'events', 'advice', 'analysis'], middle: [], side: ['board', 'waits'] };
  assert.equal(validPanelLayout(customized, 'board-display'), false);
  assert.deepEqual(normalizePanelLayout(customized, 'board-display'), expanded);
  assert.deepEqual(normalizePanelLayout({ main: customized.main, side: customized.side }, 'board-display'), expanded);
  assert.deepEqual(normalizePanelLayout({ main: ['board'], side: ['advice', 'events'] }, 'board-display'),
    { main: ['board', 'waits'], middle: ['advice', 'analysis'], side: ['candidates', 'events'] });
  assert.equal(normalizePanelLayout({ main: ['board'], middle: ['advice'], side: ['analysis'] }, 'board-display'), null);
});

test('five-card layouts keep every existing panel position and place waits immediately after the board', () => {
  const customized = { main: ['advice'], middle: ['analysis', 'board', 'events'], side: ['candidates'] };
  assert.equal(validPanelLayout(customized, 'board-display'), false);
  assert.deepEqual(normalizePanelLayout(customized, 'board-display'),
    { main: ['advice'], middle: ['analysis', 'board', 'waits', 'events'], side: ['candidates'] });
  assert.deepEqual(customized.middle, ['analysis', 'board', 'events']);
});
