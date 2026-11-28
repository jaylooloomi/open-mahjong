export const SCHEMA_VERSION = 1;
export const SEATS = Object.freeze(['bottom', 'left', 'top', 'right']);

export function emptyState(reason = 'unknown') {
  return {
    seats: SEATS.map(position => ({
      position, concealedCount: null, hand: null, discards: null, melds: null, flowers: null,
    })),
    issues: SEATS.flatMap((_, seat) => ['concealedCount', 'hand', 'discards', 'melds', 'flowers']
      .map(field => ({ path: '/seats/' + seat + '/' + field, reason }))),
  };
}

export function buildSnapshotDocument({ source, snapshots, rounds = [], revisions = [] }) {
  return { schemaVersion: SCHEMA_VERSION, source, snapshots, rounds, revisions };
}

function pointerSegments(pointer) {
  if (typeof pointer !== 'string' || !pointer.startsWith('/') || /~(?![01])/u.test(pointer)) {
    throw new Error('Correction path must be a JSON pointer.');
  }
  return pointer.slice(1).split('/').map(segment => segment.replaceAll('~1', '/').replaceAll('~0', '~'));
}

function findField(state, pointer) {
  const parts = pointerSegments(pointer);
  const last = parts.pop();
  let parent = state;
  for (const part of parts) {
    if (parent === null || typeof parent !== 'object' || !Object.hasOwn(parent, part)) {
      throw new Error('Correction path does not exist: ' + pointer);
    }
    parent = parent[part];
  }
  if (parent === null || typeof parent !== 'object' || !Object.hasOwn(parent, last)) {
    throw new Error('Correction path does not exist: ' + pointer);
  }
  return { parent, last };
}

export function applyCorrection(document, { sequence, path, value, reason }) {
  const snapshot = document.snapshots.find(item => item.sequence === sequence);
  if (!snapshot || typeof reason !== 'string' || !reason.trim() || value === undefined) {
    throw new Error('Correction requires an existing snapshot, a JSON value and a reason.');
  }
  const correctedState = structuredClone(snapshot.state);
  const { parent, last } = findField(correctedState, path);
  const before = parent[last];
  parent[last] = structuredClone(value);
  correctedState.issues = correctedState.issues.filter(issue => issue.path !== path && !issue.path.startsWith(path + '/'));
  const snapshots = document.snapshots.map(item => item === snapshot ? { ...item, state: correctedState } : item);
  return {
    ...document,
    snapshots,
    revisions: [...document.revisions, {
      sequence, path, before, after: structuredClone(value), reason: reason.trim(),
    }],
  };
}
