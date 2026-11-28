function stateKey(state) {
  return JSON.stringify(state, (_, value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]));
  });
}

function checkSource(source, previous) {
  if (!Number.isFinite(source?.timeMs) || source.timeMs < 0) {
    throw new TypeError('A timeline observation needs a nonnegative source time.');
  }
  const index = source.frameIndex;
  if (index != null && (!Number.isSafeInteger(index) || index < 0)) {
    throw new TypeError('A source frame index must be a nonnegative integer.');
  }
  if (previous && (source.timeMs < previous.timeMs ||
      (index != null && previous.frameIndex != null && index <= previous.frameIndex))) {
    throw new RangeError('Timeline observations must follow source order.');
  }
}

function discardCounts(state, signals) {
  if (signals.gap) return [];
  if (Array.isArray(signals.discardCounts) && signals.discardCounts.length === 4) {
    return signals.discardCounts.map((count) =>
      Number.isSafeInteger(count) && count >= 0 ? count : null);
  }
  const seats = Array.isArray(state.seats) ? state.seats : Object.values(state.seats ?? {});
  if (seats.length !== 4) return [];
  return seats.map((seat, index) => {
    const unclear = state.issues?.some(issue => issue.path === '/seats/' + index + '/discards');
    return !unclear && Array.isArray(seat?.discards) ? seat.discards.length : null;
  });
}

export function createTimeline() {
  const snapshots = [];
  const rounds = [];
  let activeRound = null;
  let previous = null;
  let lastSnapshotKey = null;
  let terminalSeen = false;
  let firstDiscardSeen = false;
  let lastPlayedWall = null;
  let freshSetup = null;
  let lastVerifiedEmpty = null;
  let finished = false;

  function openRound(source) {
    activeRound = {
      id: `round-${rounds.length + 1}`,
      start: source && structuredClone(source),
      end: null,
      outcome: 'unknown',
      status: 'partial',
      firstSnapshot: snapshots.length,
      lastSnapshot: null,
    };
    rounds.push(activeRound);
    lastPlayedWall = null;
    freshSetup = null;
  }

  function record(observation) {
    const { source, state, signals, evidence, round } = observation;
    const snapshot = {
      sequence: snapshots.length,
      source: structuredClone(source),
      state: structuredClone(state),
      roundId: round?.id ?? null,
    };
    if (signals) snapshot.signals = signals;
    if (evidence) snapshot.evidence = structuredClone(evidence);
    snapshots.push(snapshot);
    if (round) round.lastSnapshot = snapshot.sequence;
  }

  function push({ source, state, signals = {}, evidence = null, retain = false }) {
    if (finished) throw new Error('The timeline is already finished.');
    if (!state || typeof state !== 'object' || Array.isArray(state)) {
      throw new TypeError('A timeline observation needs a state object.');
    }
    checkSource(source, previous?.source);

    const counts = discardCounts(state, signals);
    const animation = signals.discardAnimation ?? state.discardAnimation;
    const hasDiscardAnimation = ['bottom', 'left', 'top', 'right'].includes(animation?.position);
    const allEmpty = !hasDiscardAnimation && counts.length === 4 && counts.every(count => count === 0);
    const anyDiscard = hasDiscardAnimation || counts.some(count => count > 0);
    const result = signals.roundResult === 'win' || signals.roundResult === 'draw'
      ? signals.roundResult : null;
    const wall = state.remainingTiles;
    const hasWall = Number.isSafeInteger(wall) && wall >= 0 && wall <= 84;
    const visibleDiscards = counts.reduce((sum, count) => sum + (count ?? 0), 0);
    if (activeRound && !result && visibleDiscards >= 6 && hasWall) lastPlayedWall = wall;

    // Repeated empty grids with a replenished wall establish a new setup even
    // when the previous result animation was obscured. Its outcome stays unknown.
    const looksFresh = activeRound && !result && state.observation === 'table' && allEmpty &&
      hasWall && wall >= 55 && lastPlayedWall !== null && wall - lastPlayedWall >= 12;
    if (looksFresh) {
      if (!freshSetup || source.timeMs - freshSetup.timeMs > 8000) {
        freshSetup = { timeMs: source.timeMs, firstSnapshot: snapshots.length, wall, confirmed: false };
      }
      freshSetup.confirmed ||= source.timeMs - freshSetup.timeMs >= 120;
    }
    const setupAge = freshSetup ? source.timeMs - freshSetup.timeMs : Infinity;
    const setupSupported = freshSetup?.confirmed || (previous?.allEmpty && setupAge >= 120);
    const restart = activeRound && freshSetup && setupSupported && setupAge <= 8000 &&
      anyDiscard && visibleDiscards <= 3 && hasWall && wall >= Math.max(53, freshSetup.wall - 5) && !result;
    if (restart) {
      for (let index = freshSetup.firstSnapshot; index < snapshots.length; index++) {
        if (snapshots[index].roundId === activeRound.id) snapshots[index].roundId = null;
      }
      activeRound.lastSnapshot = freshSetup.firstSnapshot - 1;
      activeRound = null;
      freshSetup = null;
    } else if (setupAge > 8000 || anyDiscard || result) {
      freshSetup = null;
    }

    const explicitStart = signals.firstDiscard === true && !firstDiscardSeen &&
      (!signals.retainedBoundary || !activeRound);
    const animationFollowsEmpty = hasDiscardAnimation && lastVerifiedEmpty !== null &&
      source.timeMs - lastVerifiedEmpty.timeMs <= 4000;
    const inferredStart = !activeRound && !result && anyDiscard &&
      (previous?.allEmpty || animationFollowsEmpty);
    const start = explicitStart || inferredStart;

    if (start) {
      // A confirmed new opening can follow a partial round with no recorded result.
      openRound(source);
      terminalSeen = false;
    } else if (!activeRound && !terminalSeen && (anyDiscard || result)) {
      // A recording may begin mid-round or at its result screen.
      openRound(null);
    }

    const terminalResult = activeRound ? result : null;
    const observedSignals = {};
    if (signals.gap === true) observedSignals.gap = true;
    if (start) observedSignals.firstDiscard = true;
    if (result) observedSignals.roundResult = result;
    if (typeof signals.visualChangeKey === 'string' && signals.visualChangeKey.length) {
      observedSignals.visualChangeKey = signals.visualChangeKey;
    }
    const signalState = Object.keys(observedSignals).length ? observedSignals : null;
    const observation = { source, state, signals: signalState, evidence, round: activeRound, allEmpty: allEmpty && !result };
    const key = stateKey([state, signalState, activeRound?.id ?? null]);
    if (retain || key !== lastSnapshotKey) {
      record(observation);
      lastSnapshotKey = key;
      observation.recorded = true;
    }

    if (terminalResult) {
      activeRound.end = structuredClone(source);
      activeRound.outcome = terminalResult;
      activeRound.status = activeRound.start ? 'complete' : 'partial';
      activeRound = null;
      terminalSeen = true;
      freshSetup = null;
    }
    if (result || anyDiscard) lastVerifiedEmpty = null;
    else if (allEmpty && state.observation === 'table') lastVerifiedEmpty = source;
    firstDiscardSeen = signals.firstDiscard === true;
    previous = observation;
  }

  function finish() {
    if (!finished && previous && !previous.recorded) record(previous);
    finished = true;
    return { snapshots, rounds };
  }

  return { push, finish };
}

export function resegmentVideoDocument(document) {
  if (document.source?.kind !== 'video') throw new Error('Round segmentation requires a video document.');
  const timeline = createTimeline();
  for (const { source, state, signals, evidence } of document.snapshots) {
    timeline.push({ source, state, evidence, retain: true,
      signals: { ...signals, retainedBoundary: true, roundResult: signals?.roundResult ?? state.settlement?.outcome },
    });
  }
  return { ...document, ...timeline.finish() };
}