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
  return seats.map((seat) => Array.isArray(seat?.discards) ? seat.discards.length : null);
}

export function createTimeline() {
  const snapshots = [];
  const rounds = [];
  let activeRound = null;
  let previous = null;
  let lastSnapshotKey = null;
  let terminalSeen = false;
  let firstDiscardSeen = false;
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

  function push({ source, state, signals = {}, evidence = null }) {
    if (finished) throw new Error('The timeline is already finished.');
    if (!state || typeof state !== 'object' || Array.isArray(state)) {
      throw new TypeError('A timeline observation needs a state object.');
    }
    checkSource(source, previous?.source);

    const counts = discardCounts(state, signals);
    const allEmpty = counts.length === 4 && counts.every((count) => count === 0);
    const anyDiscard = counts.some((count) => count > 0);
    const result = signals.roundResult === 'win' || signals.roundResult === 'draw'
      ? signals.roundResult : null;
    const explicitStart = signals.firstDiscard === true && !firstDiscardSeen;
    const inferredStart = !activeRound && previous?.allEmpty && anyDiscard && !result;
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
    if (key !== lastSnapshotKey) {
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
    }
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
