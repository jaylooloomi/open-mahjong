import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildSnapshotDocument, emptyState } from '../src/phase1/snapshot.mjs';
import { measureCoverage } from '../scripts/coverage-report.mjs';

test('coverage distinguishes hidden, unknown, partial and visibly empty data', () => {
  function table({ hand, discards }, hidden) {
    const state = emptyState();
    state.observation = 'table';
    state.seats[0].hand = hand;
    state.seats[0].discards = discards;
    state.issues = state.issues.filter(issue => !['/seats/0/hand','/seats/0/discards','/seats/1/hand'].includes(issue.path));
    if (hidden) {
      state.issues.push({ path: '/seats/1/hand', reason: 'hidden' });
      state.actionPrompts = { visible: true, labels: ['碰'] };
      state.seats[1].visibleMeldGroups = 1;
      state.seats[1].visibleMeldFaces = [{ groupIndex: 0, sizeConfirmed: false, faces: ['P', null, 'P'] }];
      state.seats[2].visibleMeldFaces = [{ groupIndex: 1, sizeConfirmed: false, faces: ['E', null, 'E'] }];
    }
    return state;
  }
  const document = buildSnapshotDocument({
    source: { kind: 'video', name: 'synthetic.mp4', sha256: '0'.repeat(64) },
    snapshots: [
      [0, table({ hand: ['E', null], discards: [] }, true)],
      [1000, table({ hand: ['E', 'S'], discards: null }, false)],
      [3000, { ...emptyState(), observation: 'settlement' }],
      [4000, emptyState()],
    ].map(([timeMs, state], sequence) => ({ sequence, state, roundId: null, source: { timeMs, frameIndex: sequence } })),
  });
  const report = measureCoverage(document);
  const field = path => report.fields.find(row => row.path === path).milliseconds;
  assert.equal(report.tableMs, 3000);
  assert.deepEqual(report.contexts.prompts, { visibleMs: 1000, labelsKnownMs: 1000, labelsPartialMs: 0, labelsUnknownMs: 0 });
  assert.deepEqual(report.contexts.sideMeldFaces.left, { visibleGroupsMs: 1000, someFacesMs: 1000 });
  assert.deepEqual(report.contexts.topMeldFaces, { visibleGroupsMs: 1000, someFacesMs: 1000 });
  assert.equal(report.observationMs.settlement, 1000);
  assert.deepEqual(field('/seats/0/hand'), { observed: 2000, partial: 1000, hidden: 0, unknown: 0 });
  assert.deepEqual(field('/seats/0/discards'), { observed: 1000, partial: 0, hidden: 0, unknown: 2000 });
  assert.deepEqual(field('/seats/1/hand'), { observed: 0, partial: 0, hidden: 1000, unknown: 2000 });
});
