import { nextSeatOf } from '../phase2/phase2-strategy-rules.mjs';
import { classifyVisibleGroup } from '../shared/rules-tw16.mjs';

const groupHoldMs = 120;
const drawWindowMs = 550;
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
  let scope;
  let previous;
  let serial = 0;

  function interrupt() {
    previous = null;
    for (const groups of seen.values()) {
      groups.pending = null;
      groups.interrupted = true;
    }
  }

  function observe({ table, frame, river, events }) {
    const { state, source, roundId } = table;
    const currentScope = JSON.stringify([table.runId, table.matchId, roundId]);
    if (currentScope !== scope) {
      byId.clear();
      seen.clear();
      previous = null;
      scope = currentScope;
    }
    if (!roundId || frame.geometry.foreground !== true) return interrupt();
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
    if (state.observation !== 'table') return interrupt();

    const { timeMs, frameIndex } = source;
    const groups = state.seats.map(seat => [seat.position, groupsAt(state, seat.position)]);
    for (const [position, current] of groups) {
      if (!seen.has(position)) seen.set(position, { stable: null, pending: null, interrupted: false });
      const reading = seen.get(position);
      if (!current) { reading.pending = null; continue; }
      const signature = JSON.stringify(current);
      if (signature === reading.stable?.signature) { reading.pending = null; reading.interrupted = false; continue; }
      if (signature !== reading.pending?.signature) { reading.pending = { signature, timeMs }; continue; }
      if (timeMs - reading.pending.timeMs < groupHoldMs) continue;
      const added = reading.stable ? groupChanges(reading.stable.groups, current) : current;
      if (added === null) continue;
      const continuous = Boolean(reading.stable && !reading.interrupted);
      for (const tiles of added) {
        const type = classifyVisibleGroup(tiles);
        const kind = continuous ? type === 'pon' ? 'peng' : type : 'meld';
        const id = 'meld/' + ++serial;
        byId.set(id, { id, kind, position, tiles, roundId, timeMs: continuous ? reading.pending.timeMs : null });
      }
      reading.stable = { groups: current, signature };
      reading.pending = null;
      reading.interrupted = false;
    }

    const lastDiscard = state.discardHistory?.at(-1);
    const previousSeat = previous?.activeSeat;
    const { activeSeat, turnDirection, remainingTiles } = state;
    if (previousSeat && activeSeat && nextSeatOf(previousSeat, turnDirection) === activeSeat &&
        nextSeatOf(activeSeat, turnDirection) === 'bottom' &&
        frameIndex === previous.frameIndex + 1 && frame.geometry.version === previous.geometry &&
        timeMs - previous.timeMs <= drawWindowMs && Number.isInteger(remainingTiles) && previous.remainingTiles === remainingTiles + 1 &&
        lastDiscard?.position === previousSeat && lastDiscard.ordering === 'observed' && suitedTile.test(lastDiscard.tile ?? '') &&
        lastDiscard.source?.timeMs <= previous.timeMs && previous.timeMs - lastDiscard.source.timeMs <= drawWindowMs &&
        river?.at(-1) === lastDiscard.tile && JSON.stringify(river) === previous.river &&
        groups.every(([, melds]) => melds !== null) && JSON.stringify(groups) === previous.groups) {
      const id = 'pass/' + lastDiscard.id;
      byId.set(id, { id, kind: 'pass', position: activeSeat, tiles: [lastDiscard.tile], roundId, timeMs });
    }
    previous = { activeSeat, remainingTiles, frameIndex, geometry: frame.geometry.version, timeMs,
      river: JSON.stringify(river), groups: JSON.stringify(groups) };
  }

  return { observe, interrupt, rows: position => [...byId.values()].filter(item => item.position === position)
    .sort((left, right) => (left.timeMs ?? -Infinity) - (right.timeMs ?? -Infinity)) };
}
