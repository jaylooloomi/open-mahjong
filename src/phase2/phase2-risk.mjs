import { FACE_ORDER, knownMelds, knownVisibleCounts, tileCounts } from './phase2-hand-efficiency.mjs';
import { nextSeatOf } from './phase2-strategy-rules.mjs';
import { RISK_LEVELS } from './phase2-strategy-profile.mjs';

function chiPairs(tile) {
  if (tile.length === 1) return [];
  const rank = Number(tile[0]);
  const suit = tile[1];
  return [[rank - 2, rank - 1], [rank - 1, rank + 1], [rank + 1, rank + 2]]
    .filter(pair => pair.every(value => value >= 1 && value <= 9))
    .map(pair => pair.map(value => `${value}${suit}`));
}

function remainingFaces(counts, tile) {
  if (counts === null) return null;
  return 4 - counts[FACE_ORDER.indexOf(tile)];
}

function opponentReadiness(seat, analyzer) {
  const melds = knownMelds(seat);
  const concealed = tileCounts(seat.hand);
  if (melds === null || concealed === null || seat.hand.length !== 16 - 3 * melds.length) {
    return { state: seat.declaredTenpai === true ? 'declared' : null, waits: null, probability: null };
  }
  const owned = tileCounts([...seat.hand, ...melds.flat()]);
  if (owned === null) return { state: null, waits: null, probability: null };
  const waits = [];
  if (analyzer.analyzeCounts(concealed, melds.length).shanten === 0) {
    for (const [index, face] of FACE_ORDER.entries()) {
      if (owned[index] === 4) continue;
      ++concealed[index];
      if (analyzer.analyzeCounts(concealed, melds.length).shanten === -1) waits.push(face);
      --concealed[index];
    }
  }
  return { state: waits.length > 0 ? 'ready' : 'not-ready', waits, probability: null };
}

function riskForSeat(seat, tenpai, tile, visibleCounts, discardRead) {
  let level = null;
  const evidence = [];
  if (seat.passedWin === true) {
    level = 'low';
    evidence.push('passed-win');
  } else if (tenpai.waits !== null) {
    level = tenpai.waits.includes(tile) ? (seat.passedWin === false ? 'high' : 'medium') : 'low';
    evidence.push(tenpai.waits.includes(tile) ? 'visible-wait' : 'visible-non-wait');
  } else if (visibleCounts !== null) {
    const canBeSameFace = remainingFaces(visibleCounts, tile) > 0;
    const canBeSequence = chiPairs(tile).some(pair => pair.every(face => remainingFaces(visibleCounts, face) > 0));
    if (!canBeSameFace && !canBeSequence) {
      level = 'low';
      evidence.push('visible-blocked-shape');
    } else if (tenpai.state === 'declared') {
      level = 'medium';
      evidence.push('declared-and-compatible-shape');
    }
  }
  if (discardRead) evidence.push('reading-discard');
  return { position: seat.position, level, probability: null, tenpai, evidence };
}

function nextSeatImpact(seat, tile, table, visibleCounts) {
  const position = seat.position;
  const noCall = { position, level: 'low', possibleCalls: [], probability: null };
  if (Number.isSafeInteger(table.state.remainingTiles) && table.state.remainingTiles <= 3) return noCall;
  const melds = knownMelds(seat);
  const owned = tileCounts(seat.hand);
  const ownHandKnown = owned !== null && melds !== null && seat.hand.length === 16 - melds.length * 3;
  const faceCount = face => ownHandKnown ? owned[FACE_ORDER.indexOf(face)] : remainingFaces(visibleCounts, face);
  if (!ownHandKnown && visibleCounts === null) return { position, level: null, possibleCalls: null, probability: null };
  const possibleCalls = [];
  if (chiPairs(tile).some(pair => pair.every(face => faceCount(face) > 0))) possibleCalls.push('chi');
  if (faceCount(tile) >= 2 && seat.passedPung !== true) possibleCalls.push('pon');
  if (possibleCalls.length === 0) return noCall;
  return {
    position, possibleCalls, level: ownHandKnown ? 'high' : null, probability: null,
    evidence: ownHandKnown ? 'visible-call-shape' : 'not-excluded-by-visible-counts',
  };
}

export function createRiskEvaluator(table, analyzer, ruleIds) {
  // Drop uncertain recognized fields and count overlapping river/meld copies
  // only once when deriving a lower bound on known physical possession.
  const publicSeats = table.state.seats.map((seat, index) => {
    const doubtful = field => table.state.issues.some(issue =>
      ['uncertain', 'occluded'].includes(issue.reason) &&
      (issue.path === `/seats/${index}/${field}` || issue.path?.startsWith(`/seats/${index}/${field}/`)));
    return {
      ...seat, hand: doubtful('hand') ? null : seat.hand, discards: doubtful('discards') ? null : seat.discards,
      melds: doubtful('melds') ? null : seat.melds,
    };
  });
  const opponents = publicSeats.filter(seat => seat.position !== table.turn.selfSeat);
  const self = publicSeats.find(seat => seat.position === table.turn.selfSeat);
  const ownMelds = knownMelds(self);
  const ownedFaces = [...(self.hand ?? []), ...(ownMelds ?? []).flat()].filter(tile => FACE_ORDER.includes(tile));
  const deduplicatedCounts = knownVisibleCounts(publicSeats) ?? (ownedFaces.length > 0 ? tileCounts(ownedFaces) : null);
  const nextSeat = opponents.find(seat => seat.position === nextSeatOf(table.turn.selfSeat));
  const tenpai = opponents.map(seat => opponentReadiness(seat, analyzer));
  const useDiscardReading = ruleIds.includes('reading-discard');
  return tile => {
    if (!FACE_ORDER.includes(tile)) return { dealInRisk: null, nextSeatImpact: null };
    const bySeat = opponents.map((seat, index) => riskForSeat(seat, tenpai[index], tile, deduplicatedCounts,
      useDiscardReading && seat.discards?.includes(tile)));
    const maxRisk = Math.max(...bySeat.map(seat => RISK_LEVELS.indexOf(seat.level)));
    const level = maxRisk > 0 || bySeat.every(seat => seat.level === 'low') ? RISK_LEVELS[maxRisk] : null;
    return { dealInRisk: { level, probability: null, bySeat }, nextSeatImpact: nextSeatImpact(nextSeat, tile, table, deduplicatedCounts) };
  };
}
