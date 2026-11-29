export const roundResultPath = '/settlement/outcome';
export const roundResultRevisionKind = 'round-result';

function isResult(value) {
  return value === 'win' || value === 'draw';
}

function sameSource(left, right) {
  return left?.timeMs === right.timeMs && (left?.frameIndex ?? null) === (right.frameIndex ?? null);
}

function roundAtEnd(document, sequence) {
  const snapshot = Number.isSafeInteger(sequence) ? document.snapshots[sequence - document.snapshots[0].sequence] : null;
  const round = document.rounds.find(item => item.id === snapshot?.roundId);
  if (document.source.kind !== 'video' || !snapshot || snapshot.sequence !== sequence ||
      !round?.end || round.lastSnapshot !== sequence || !sameSource(round.end, snapshot.source) || !isResult(round.outcome)) {
    throw new Error('A round result correction requires an existing confirmed terminal snapshot.');
  }
  const observed = [snapshot.signals?.roundResult, snapshot.state.settlement?.outcome].filter(isResult);
  if (!observed.length || observed.some(value => value !== round.outcome)) {
    throw new Error('The terminal snapshot lacks consistent observed round result evidence.');
  }
  const { timeMs, frameIndex = null } = snapshot.source;
  return { round, source: { timeMs, frameIndex } };
}

export function reviewedRoundResults(document) {
  const results = new Map();
  for (const revision of document.revisions) {
    if (revision.kind !== roundResultRevisionKind) continue;
    const { sequence, path, roundId, before, after, reason } = revision;
    if (path !== roundResultPath || !isResult(before) || !isResult(after) || before === after ||
        typeof reason !== 'string' || !reason.trim()) {
      throw new Error('Invalid round result revision.');
    }
    const { round, source } = roundAtEnd(document, sequence);
    if (roundId !== round.id || !sameSource(revision.source, source) ||
        before !== (results.get(round.id)?.after ?? round.outcome)) {
      throw new Error('Round result revision conflicts with its source or previous result.');
    }
    results.set(round.id, { before, after, reason, sequence, source });
  }
  return results;
}

export function applyReviewedRoundResult(document, { sequence, path, value, reason }) {
  if (path !== roundResultPath || !isResult(value) || typeof reason !== 'string' || !reason.trim()) {
    throw new Error('A round result correction requires the settlement outcome path, win or draw, and a reason.');
  }
  const { round, source } = roundAtEnd(document, sequence);
  const before = reviewedRoundResults(document).get(round.id)?.after ?? round.outcome;
  if (value === before) throw new Error('The correction must change the current round result.');
  return {
    ...document,
    revisions: [...document.revisions, {
      kind: roundResultRevisionKind, roundId: round.id, sequence, path, before, after: value, reason: reason.trim(), source,
    }],
  };
}
