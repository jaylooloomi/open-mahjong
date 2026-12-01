import assert from 'node:assert/strict';
import test from 'node:test';
import { validPanelLayout } from '../web/shared/panel-layout.mjs';

test('accepts complete panel layouts with either lane empty or reordered', () => {
  assert.equal(validPanelLayout({ main: ['board'], side: ['advice', 'events'] }), true);
  assert.equal(validPanelLayout({ main: [], side: ['events', 'board', 'advice'] }), true);
  assert.equal(validPanelLayout({ main: ['advice', 'board', 'events'], side: [] }), true);
});

test('rejects missing, repeated, unknown or corrupt layout values', () => {
  const malformed = [
    null, [], '{"main":["board"],"side":["advice","events"]}',
    { main: ['board'] },
    { main: ['board'], side: ['advice'] },
    { main: ['board'], side: ['advice', 'advice'] },
    { main: ['board'], side: ['advice', 'extra'] },
    { main: ['board'], side: ['advice', 'events'], extra: [] },
    { main: ['board'], side: Object.assign(Array(2), { 0: 'advice' }) },
  ];
  for (const value of malformed) assert.equal(validPanelLayout(value), false);
});
