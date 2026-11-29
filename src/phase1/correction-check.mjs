import assert from 'node:assert/strict';
import { applyCorrection } from './snapshot.mjs';
import { readSnapshotDocument } from './read-snapshots.mjs';
import { valueAt } from '../../scripts/evaluate-references.mjs';

export function checkCorrectionRoundTrip(input) {
  const initial = readSnapshotDocument(input);
  assert.equal(initial.source.kind, 'image', 'An image fixture is required.');
  const snapshot = initial.snapshots[0];
  const seats = snapshot.state.seats;
  let path;
  let value;
  for (const [index, seat] of seats.entries()) {
    const slot = seat.hand?.findIndex(tile => tile === null) ?? -1;
    if (slot >= 0) {
      path = '/seats/' + index + '/hand/' + slot;
      value = 'E';
      break;
    }
    if (seat.concealedCount === null) {
      path = '/seats/' + index + '/concealedCount';
      value = 13;
      break;
    }
  }
  if (!path) {
    path = '/seats/0/concealedCount';
    value = seats[0].concealedCount === 13 ? 14 : 13;
  }
  const before = structuredClone(valueAt(snapshot.state, path));
  const changed = applyCorrection(initial, {
    sequence: snapshot.sequence, path, value, reason: 'Synthetic correction for verification only.',
  });
  const reopened = readSnapshotDocument(JSON.stringify(changed));
  assert.deepEqual(reopened.snapshots[0].source, snapshot.source);
  assert.deepEqual(valueAt(snapshot.state, path), before);
  assert.deepEqual(valueAt(reopened.snapshots[0].state, path), value);
  assert.deepEqual(reopened.revisions.at(-1).before, before);
  return { document: reopened, proof: { synthetic: true, path, before, after: value } };
}
