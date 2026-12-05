const pageSize = 100;
const confirmationMs = 120;

export function createWindowsEventTimeline({ captureGraceMs = 0 } = {}) {
  const events = [];
  const evidence = new Map();
  const discardFaces = new Map();
  let captureKey = null;
  let pendingCapture = null;
  let roundKey = null;

  function append(type, source, fields) {
    events.push({ seq: events.length + 1, type, timeMs: source?.timeMs ?? null,
      frameIndex: source?.frameIndex ?? null, ...fields });
  }

  function capture(status, reason, table) {
    const key = JSON.stringify([status, reason]);
    if (captureKey === key) {
      pendingCapture = null;
      return;
    }
    const time = table?.source?.timeMs;
    if (captureGraceMs > 0 && captureKey === JSON.stringify(['live', null]) &&
        status === 'unrecognized' && Number.isFinite(time)) {
      pendingCapture ??= time;
      if (time - pendingCapture < captureGraceMs) return;
    }
    pendingCapture = null;
    captureKey = key;
    append('capture', table?.source, { status, reason });
  }

  function stableValue(key, type, source, value) {
    let reading = evidence.get(key);
    if (!reading) evidence.set(key, reading = { last: null, pending: null });
    if (value === null) {
      reading.pending = null;
      return;
    }
    const signature = JSON.stringify(value);
    if (reading.last === signature) {
      reading.pending = null;
      return;
    }
    if (reading.pending?.signature !== signature) {
      reading.pending = { signature, timeMs: source.timeMs };
      return;
    }
    if (source.timeMs - reading.pending.timeMs < confirmationMs) return;
    reading.last = signature;
    reading.pending = null;
    append(type, source, value);
  }

  function observe(messages, blocked = null) {
    const table = messages.at(-1);
    const visible = !blocked && table?.state?.observation === 'table';
    const available = visible || !blocked && table?.state?.observation === 'settlement';
    capture(available ? 'live' : blocked ? 'blocked' : 'unrecognized', blocked, table);
    if (!table) return;

    const nextRound = table.roundId === null ? null : JSON.stringify([table.runId, table.matchId, table.roundId]);
    if (nextRound !== null && nextRound !== roundKey) {
      roundKey = nextRound;
      evidence.clear();
      discardFaces.clear();
      append('round-start', table.source, { roundId: table.roundId, historyComplete: table.state.discardHistoryComplete === true });
    }
    for (const message of messages) {
      if (message.type === 'discard') {
        const { id, tile } = message.discard;
        const previous = discardFaces.get(id);
        if (previous === undefined || previous === null && tile !== null) {
          discardFaces.set(id, tile);
          append('discard', message.source, { ...message.discard, ...(previous !== undefined && { refinement: true }) });
        }
      }
      if (message.type === 'settlement') append('settlement', message.source, message.settlement);
      if (message.type === 'gap') append('gap', message.source, message.gap);
    }

    if (!visible || !nextRound) {
      for (const reading of evidence.values()) reading.pending = null;
      return;
    }
    const { source, state } = table;
    stableValue('active', 'active-seat', source, state.activeSeat ? { position: state.activeSeat } : null);
    stableValue('countdown', 'countdown', source, state.activeSeat && Number.isSafeInteger(state.countdownSeconds)
      ? { position: state.activeSeat, countdownSeconds: state.countdownSeconds } : null);
    stableValue('wall', 'wall-count', source, Number.isSafeInteger(state.remainingTiles) ? { remainingTiles: state.remainingTiles } : null);
    for (const seat of state.seats) {
      const { position } = seat;
      const visibleTiles = seat.visibleDiscards ?? seat.discards;
      const tiles = Array.isArray(visibleTiles) ? visibleTiles.filter(tile => typeof tile === 'string') : [];
      stableValue('river/' + position, 'river-evidence', source, tiles.length ? { position, knownCount: tiles.length, tiles } : null);
      const count = seat.visibleMeldGroups ?? seat.melds?.length;
      stableValue('meld/' + position, 'meld', source, Number.isSafeInteger(count) && count > 0 ? { position, count } : null);
    }
  }

  return {
    observe,
    capture,
    target() {
      captureKey = roundKey = null;
      pendingCapture = null;
      evidence.clear();
      discardFaces.clear();
      append('target', null, {});
    },
    latest: () => events.length,
    read(after) {
      return { events: events.slice(after, after + pageSize), latest: events.length };
    },
  };
}
