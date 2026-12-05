import { nextSeatOf } from '../phase2/phase2-strategy-rules.mjs';
import { classifyVisibleGroup } from '../shared/rules-tw16.mjs';

const groupHoldMs = 120;
const drawWindowMs = 550;
const chiWindowMs = 2000;
const suitedTile = /^[1-9][mps]$/u;
const isGroup = group => classifyVisibleGroup(group) !== null;

function groupsAt(state, position) {
  const groups = state.seats.find(seat => seat.position === position)?.melds;
  return Array.isArray(groups) && groups.every(isGroup)
    ? groups.map(group => [...group].sort()) : null;
}

function groupChanges(before, after) {
  const rest = [...after];
  for (const group of before) {
    const match = rest.findIndex(candidate => candidate.join() === group.join());
    if (match >= 0) rest.splice(match, 1);
    else {
      const addedKong = rest.find(candidate => candidate.length === 4 && group.length === 3 &&
        classifyVisibleGroup(group) === 'pon' && candidate[0] === group[0]);
      if (!addedKong) return null;
    }
  }
  return rest;
}

export function createPracticeSeatActivity() {
  const byId = new Map();
  const seen = new Map();
  const unreadableMelds = new Map();
  const concealedCandidates = new Map();
  let scope;
  let previous;
  let serial = 0;
  let direction;
  let settled = false;

  function interrupt() {
    previous = null;
    for (const groups of seen.values()) {
      groups.pending = null;
      groups.interrupted = true;
    }
  }

  function observe({ table, frame, river, events, confirmedOwnKong, concealedOpponentKongs, observedOpponentMelds, winnerReveal }) {
    const { state, source, roundId } = table;
    direction = state.turnDirection;
    const currentScope = JSON.stringify([table.runId, table.matchId, roundId]);
    if (currentScope !== scope) {
      byId.clear();
      seen.clear();
      unreadableMelds.clear();
      concealedCandidates.clear();
      previous = null;
      scope = currentScope;
      settled = false;
    }
    // Captured, unobstructed background frames still carry public evidence.
    // Foreground is required for input, not for recording observed discards.
    if (!roundId) return interrupt();
    const discards = [...(state.discardHistory ?? []), ...events.filter(event => event.type === 'discard' && event.roundId === roundId)
      .map(event => ({ ...event.discard, source: event.source }))];
    for (const { id, position, tile, ordering, source: evidence } of discards) {
      if (!(ordering === 'observed' || byId.has('discard/' + id)) || !position) continue;
      const key = 'discard/' + id;
      const recorded = byId.get(key);
      if (recorded && recorded.tiles[0] !== null) continue;
      byId.set(key, { id: key, kind: 'discard', position, tiles: [tile ?? null], roundId,
        timeMs: recorded?.timeMs ?? evidence.timeMs });
    }
    settled ||= state.observation === 'settlement';
    if (settled || state.observation !== 'table' || winnerReveal) return interrupt();

    const { timeMs, frameIndex } = source;
    for (const [position, indices] of Object.entries(concealedOpponentKongs ?? {})) {
      const seenIndices = new Set(indices ?? []);
      for (const [key, candidate] of concealedCandidates) {
        if (candidate.position === position && !seenIndices.has(candidate.index)) concealedCandidates.delete(key);
      }
      for (const index of seenIndices) {
        const id = 'concealed-kong/' + position + '/' + index;
        if (byId.has(id)) continue;
        const candidate = concealedCandidates.get(id);
        if (!candidate) concealedCandidates.set(id, { position, index, timeMs });
        else if (timeMs - candidate.timeMs >= groupHoldMs) {
          byId.set(id, { id, kind: 'kong', kongKind: 'concealed', position,
            tiles: Array(4).fill(null), roundId, timeMs: candidate.timeMs });
          concealedCandidates.delete(id);
        }
      }
    }
    if (confirmedOwnKong) {
      const id = 'own-kong/' + confirmedOwnKong.tile;
      byId.set(id, { id, kind: 'kong', kongKind: confirmedOwnKong.kongKind,
        position: 'bottom', tiles: Array(4).fill(confirmedOwnKong.tile), roundId, timeMs });
    }
    const groups = state.seats.map(seat => [seat.position, groupsAt(state, seat.position) ??
      observedOpponentMelds?.[seat.position]?.map(group => [...group].sort()) ?? null]);
    for (const [position, current] of groups) {
      if (!seen.has(position)) seen.set(position, { stable: null, pending: null, interrupted: false });
      const reading = seen.get(position);
      if (!current || current.some(group => !isGroup(group))) {
        const gaps = unreadableMelds.get(position) ?? [];
        const last = gaps.at(-1);
        if (last && timeMs - last.end <= drawWindowMs) last.end = timeMs;
        else gaps.push({ start: timeMs, end: timeMs });
        unreadableMelds.set(position, gaps);
      }
      if (!current) { reading.pending = null; continue; }
      const signature = JSON.stringify(current);
      if (signature === reading.stable?.signature) {
        reading.stable.lastSeenMs = timeMs;
        reading.pending = null;
        reading.interrupted = false;
        continue;
      }
      if (signature !== reading.pending?.signature) { reading.pending = { signature, timeMs }; continue; }
      if (timeMs - reading.pending.timeMs < groupHoldMs) continue;
      let added = reading.stable ? groupChanges(reading.stable.groups, current) : current;
      const withdrawn = [];
      if (added === null) {
        const retained = reading.stable.groups.filter(group => {
          if (current.some(tiles => tiles.join() === group.join())) return true;
          const snapshot = [...byId.values()].find(item => item.position === position &&
            item.id.startsWith('meld/') && item.timeMs === null && item.tiles.join() === group.join());
          if (!snapshot) return true;
          withdrawn.push(snapshot.id);
          return false;
        });
        added = groupChanges(retained, current);
      }
      if (added === null) continue;
      for (const id of withdrawn) byId.delete(id);
      const continuous = Boolean(reading.stable && !reading.interrupted && !withdrawn.length);
      for (const tiles of added) {
        const type = classifyVisibleGroup(tiles);
        if (!type) continue;
        if (position === 'bottom' && type === 'kong' && byId.has('own-kong/' + tiles[0])) continue;
        const kind = type === 'pon' ? 'peng' : type;
        const id = 'meld/' + ++serial;
        const meldTime = continuous ? reading.pending.timeMs : null;
        const discard = state.discardHistory?.at(-1);
        const elapsed = meldTime - discard?.source?.timeMs;
        const matchingDiscard = discard?.ordering === 'observed' && discard.position &&
          discard.position !== position && discard.tile === tiles[0] && elapsed >= 0 && elapsed <= chiWindowMs;
        // A call plaque can obscure the river. A newly visible group contains
        // all four copies, so a matching witnessed discard cannot still exist
        // independently. Require a recent stable read and the claimant's turn.
        const coveredRiverTransfer = river == null && state.activeSeat === position &&
          meldTime - reading.stable?.lastSeenMs <= drawWindowMs;
        const riverConfirmsTransfer = matchingDiscard && Array.isArray(river) && river.at(-1) !== discard.tile;
        const kongKind = kind !== 'kong' || meldTime === null ? undefined :
          reading.stable.groups.some(group => classifyVisibleGroup(group) === 'pon' && group[0] === tiles[0]) ? 'added' :
            added.length === 1 && matchingDiscard && (riverConfirmsTransfer || coveredRiverTransfer) ? 'exposed' : undefined;
        const claimed = kind === 'chi' && meldTime !== null && added.length === 1 &&
          discard?.ordering === 'observed' && discard.position && nextSeatOf(discard.position, state.turnDirection) === position &&
          elapsed >= 0 && elapsed <= chiWindowMs && tiles.includes(discard.tile) ? discard.tile : null;
        const ordered = tiles.filter(tile => tile !== claimed);
        if (claimed) ordered.splice(1, 0, claimed);
        const claimedTile = claimed ?? (kongKind === 'exposed' || kind === 'peng' && riverConfirmsTransfer ? discard.tile : null);
        byId.set(id, { id, kind, position, tiles: ordered, roundId, timeMs: meldTime,
          ...(claimedTile && { claimedTile }), ...(kongKind && { kongKind }) });
      }
      reading.stable = { groups: current, signature, lastSeenMs: timeMs };
      reading.pending = null;
      reading.interrupted = false;
    }

    const lastDiscard = state.discardHistory?.at(-1);
    const previousSeat = previous?.activeSeat;
    const { activeSeat, turnDirection, remainingTiles } = state;
    if (previousSeat && activeSeat && nextSeatOf(previousSeat, turnDirection) === activeSeat &&
        frameIndex === previous.frameIndex + 1 && frame.geometry.version === previous.geometry &&
        timeMs - previous.timeMs <= drawWindowMs && Number.isInteger(remainingTiles) && previous.remainingTiles === remainingTiles + 1 &&
        lastDiscard?.position === previousSeat && lastDiscard.ordering === 'observed' && suitedTile.test(lastDiscard.tile ?? '') &&
        lastDiscard.source?.timeMs <= previous.timeMs && previous.timeMs - lastDiscard.source.timeMs <= drawWindowMs &&
        river?.at(-1) === lastDiscard.tile && JSON.stringify(river) === previous.river &&
        groups.every(([, melds]) => melds?.every(isGroup)) && JSON.stringify(groups) === previous.groups) {
      const id = 'pass/' + lastDiscard.id;
      byId.set(id, { id, kind: 'pass', position: activeSeat, tiles: [lastDiscard.tile], roundId, timeMs });
    }
    previous = { activeSeat, remainingTiles, frameIndex, geometry: frame.geometry.version, timeMs,
      river: JSON.stringify(river), groups: JSON.stringify(groups) };
  }

  function rows(position) {
    const activity = [...byId.values()].sort((left, right) => (left.timeMs ?? -Infinity) - (right.timeMs ?? -Infinity));
    let previousDiscard;
    let interveningMeld = false;
    const inferred = [];
    for (const item of activity) {
      if (['chi', 'peng', 'kong'].includes(item.kind) && item.timeMs !== null) interveningMeld = true;
      if (item.kind !== 'discard') continue;
      const prior = previousDiscard;
      if (prior && !interveningMeld && item.position === position && item.timeMs > prior.timeMs &&
          !unreadableMelds.get(position)?.some(gap => gap.start <= item.timeMs && gap.end >= prior.timeMs) &&
          nextSeatOf(prior.position, direction) === position && suitedTile.test(prior.tiles[0] ?? '') &&
          !byId.has('pass/' + prior.id.slice('discard/'.length))) {
        inferred.push({ id: 'pass/' + prior.id, kind: 'pass', position, tiles: prior.tiles,
          roundId: item.roundId, timeMs: item.timeMs });
      }
      interveningMeld = false;
      previousDiscard = item;
    }
    return [...activity.filter(item => item.position === position), ...inferred]
      .sort((left, right) => (left.timeMs ?? -Infinity) - (right.timeMs ?? -Infinity) ||
        (left.kind === 'pass' ? -1 : 0) - (right.kind === 'pass' ? -1 : 0));
  }

  return { observe, interrupt, rows };
}
