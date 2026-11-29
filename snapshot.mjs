import { isDeepStrictEqual } from 'node:util';
import { applyReviewedRoundResult, roundResultPath, roundResultRevisionKind } from './reviewed-result.mjs';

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
  if (typeof pointer !== 'string' || !pointer.startsWith('/') || /~(?![01])/u.test(pointer)) return null;
  return pointer.slice(1).split('/').map(segment => segment.replaceAll('~1', '/').replaceAll('~0', '~'));
}

function hasField(parent, part) {
  return parent !== null && typeof parent === 'object' &&
    (!Array.isArray(parent) || /^(?:0|[1-9]\d*)$/u.test(part)) && Object.hasOwn(parent, part);
}

function findField(state, parts) {
  let parent = state;
  for (const part of parts.slice(0, -1)) {
    if (!hasField(parent, part)) return null;
    parent = parent[part];
  }
  const last = parts.at(-1);
  return hasField(parent, last) ? { parent, last } : null;
}

function atPath(state, path) {
  const parts = pointerSegments(path);
  const field = parts && findField(state, parts);
  return field?.parent[field.last];
}

export function applyCorrection(document, correction) {
  const { sequence, path, value, reason, kind } = correction;
  if (kind === roundResultRevisionKind || (document.source.kind === 'video' && kind == null && path === roundResultPath)) {
    return applyReviewedRoundResult(document, correction);
  }
  if (kind != null) throw new Error('Unknown correction kind: ' + kind);
  const snapshot = document.snapshots.find(item => item.sequence === sequence);
  if (!snapshot || typeof reason !== 'string' || !reason.trim() || value === undefined) {
    throw new Error('Correction requires an existing snapshot, a JSON value and a reason.');
  }
  const parts = pointerSegments(path);
  if (!parts) throw new Error('Correction path must be a JSON pointer.');
  const correctedState = structuredClone(snapshot.state);
  const field = findField(correctedState, parts);
  if (!field) throw new Error('Correction path does not exist: ' + path);
  const { parent, last } = field;
  const before = parent[last];
  parent[last] = structuredClone(value);
  if (document.source.kind === 'video' && correctedState.settlement?.outcome !== snapshot.state.settlement?.outcome) {
    throw new Error('Use an explicit round result correction at /settlement/outcome.');
  }
  if (path !== '/issues' && !path.startsWith('/issues/')) {
    correctedState.issues = correctedState.issues.filter(issue => {
      if (issue.path === path) return value === null;
      if (!issue.path.startsWith(path + '/')) return true;
      const remaining = atPath(correctedState, issue.path);
      return remaining === null || (remaining !== undefined && isDeepStrictEqual(remaining, atPath(snapshot.state, issue.path)));
    });
    if (value === null && !correctedState.issues.some(issue => issue.path === path)) {
      correctedState.issues.push({ path, reason: 'unknown' });
    }
  }
  const snapshots = document.snapshots.map(item => item === snapshot ? { ...item, state: correctedState } : item);
  return {
    ...document,
    snapshots,
    revisions: [...document.revisions, {
      sequence, path, before, after: structuredClone(value), reason: reason.trim(),
    }],
  };
}
