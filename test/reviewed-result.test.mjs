import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readSnapshotDocument } from '../src/phase1/read-snapshots.mjs';
import { applyReviewedRoundResult, reviewedRoundResults, roundResultPath } from '../src/phase1/reviewed-result.mjs';
import { buildSnapshotDocument, emptyState } from '../src/phase1/snapshot.mjs';

function fixture() {
  const snapshots = [10, 11, 12, 13].map((sequence, index) => ({
    sequence,
    roundId: index < 2 ? 'round-a' : 'round-b',
    source: { timeMs: index * 500, frameIndex: index < 2 ? index * 30 : null },
    state: emptyState(),
  }));
  snapshots[1].signals = { roundResult: 'win' };
  snapshots[1].state.settlement = { outcome: 'win', kind: 'self-draw-overlay' };
  snapshots[3].state.settlement = { outcome: 'draw', kind: 'draw-overlay' };
  return buildSnapshotDocument({
    source: { name: 'fixture.mp4', kind: 'video', sha256: 'a'.repeat(64) },
    snapshots,
    rounds: [
      { id: 'round-a', outcome: 'win', status: 'complete', firstSnapshot: 10, lastSnapshot: 11,
        start: snapshots[0].source, end: snapshots[1].source },
      { id: 'round-b', outcome: 'draw', status: 'partial', firstSnapshot: 12, lastSnapshot: 13,
        start: null, end: snapshots[3].source },
    ],
    revisions: [{ sequence: 10, path: '/seats/0/hand', before: ['E'], after: null, reason: 'Earlier hand review' }],
  });
}

function correct(document, value, sequence = 11, reason = '  Rechecked original video  ') {
  return applyReviewedRoundResult(document, { sequence, path: roundResultPath, value, reason });
}

test('reopens a correction trail without altering the observed result or overwriting original evidence', () => {
  const document = readSnapshotDocument(fixture());
  const original = JSON.stringify(document);
  assert.equal(reviewedRoundResults(document).size, 0);

  const first = correct(document, 'draw');
  assert.equal(first.snapshots, document.snapshots);
  assert.equal(first.rounds, document.rounds);
  assert.equal(first.source, document.source);
  assert.equal(JSON.stringify(document), original);
  assert.deepEqual(first.revisions[1], {
    kind: 'round-result', roundId: 'round-a', sequence: 11, path: '/settlement/outcome', before: 'win', after: 'draw',
    reason: 'Rechecked original video', source: { timeMs: 500, frameIndex: 30 },
  });
  assert.throws(() => correct(first, 'draw'), /must change/);

  const second = correct(first, 'win', 13);
  const third = correct(second, 'win', 11, 'Reviewed an earlier frame');
  const reopened = readSnapshotDocument(JSON.stringify(third));
  assert.deepEqual(reopened.snapshots, document.snapshots);
  assert.deepEqual(reopened.rounds, document.rounds);
  assert.deepEqual(reopened.revisions.slice(0, 2), first.revisions);
  assert.deepEqual(reviewedRoundResults(reopened), new Map([
    ['round-a', { before: 'draw', after: 'win', reason: 'Reviewed an earlier frame', sequence: 11,
      source: { timeMs: 500, frameIndex: 30 } }],
    ['round-b', { before: 'draw', after: 'win', reason: 'Rechecked original video', sequence: 13,
      source: { timeMs: 1500, frameIndex: null } }],
  ]));
});

test('requires a confirmed final snapshot with a consistent observed result and a reason', () => {
  const document = fixture();
  assert.throws(() => correct(document, 'draw', 10), /confirmed terminal snapshot/);
  assert.throws(() => correct(document, 'draw', '11'), /confirmed terminal snapshot/);
  assert.throws(() => correct(document, 'unknown'), /win or draw/);
  assert.throws(() => correct(document, 'draw', 11, '  '), /reason/);
  assert.throws(() => applyReviewedRoundResult(document, {
    sequence: 11, path: '/settlement', value: 'draw', reason: 'wrong field',
  }), /outcome path/);
  document.snapshots[1].signals.roundResult = 'draw';
  assert.throws(() => correct(document, 'draw'), /consistent observed/);
  delete document.snapshots[1].signals;
  delete document.snapshots[1].state.settlement;
  assert.throws(() => correct(document, 'draw'), /consistent observed/);
  document.rounds[1].end = null;
  document.rounds[1].outcome = 'unknown';
  assert.throws(() => correct(document, 'win', 13), /confirmed terminal snapshot/);
});

test('rejects stale terminal identity, source locators and invalid previous results', () => {
  const corrected = correct(fixture(), 'draw');
  const assertConflict = (change, error) => {
    const document = structuredClone(corrected);
    change(document.revisions[1]);
    assert.throws(() => reviewedRoundResults(readSnapshotDocument(document)), error);
  };
  assertConflict(revision => { revision.source.frameIndex++; }, /conflicts with its source/);
  assertConflict(revision => { revision.source.timeMs++; }, /conflicts with its source/);
  assertConflict(revision => { revision.roundId = 'round-b'; }, /conflicts with its source/);
  assertConflict(revision => { revision.sequence = 13; }, /conflicts with its source/);
  assertConflict(revision => { revision.path = '/settlement'; }, /Invalid round result revision/);
  assertConflict(revision => { revision.reason = ' '; }, /Invalid round result revision/);
  assertConflict(revision => { revision.before = 'draw'; revision.after = 'win'; }, /previous result/);
});
