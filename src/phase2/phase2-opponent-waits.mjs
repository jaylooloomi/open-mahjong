import { calibrationPublicState, compileRiskCalibration } from './phase2-calibration.mjs';
import { createHandAnalyzer, FACE_ORDER, knownMelds, knownVisibleCounts, tileCounts } from './phase2-hand-efficiency.mjs';

export const WAIT_SHAPE_MODEL = 'tw16-public-wait-shapes-v1';
const faceIndices = new Map(FACE_ORDER.map((tile, index) => [tile, index]));
const discardReductions = [[], [1], [1, 2], [1, 2, 3], [1, 2, 3, 4], [2, 5, 8],
  [6, 7, 8, 9], [7, 8, 9], [8, 9], [9]];
const sequenceFactor = 0.65;
const oneFace = value => faceIndices.has(value);
const knownGroupCount = seat => Number.isSafeInteger(seat.visibleMeldGroups) && seat.visibleMeldGroups >= 0 &&
  seat.visibleMeldGroups <= 5 ? seat.visibleMeldGroups : knownMelds(seat)?.length ?? null;

// Each family is normalized separately before being assigned the same prior mass.
// A hypothesis contributes to every face it waits on, including two-sided waits.
const single = FACE_ORDER.map((_, index) => ({ held: [index], waits: [index] }));
const sequences = [];
for (let suit = 0; suit < 27; suit += 9) {
  for (let rank = 0; rank <= 7; rank++) {
    const first = suit + rank;
    sequences.push({ held: [first, first + 1],
      waits: [rank > 0 ? first - 1 : null, rank < 7 ? first + 2 : null].filter(wait => wait !== null) });
    if (rank <= 6) sequences.push({ held: [first, first + 2], waits: [first + 1] });
  }
}
const pairs = FACE_ORDER.flatMap((_, first) => single.slice(first + 1).map(({ held: [second] }) =>
  ({ held: [first, second], waits: [first, second] })));
const chooseTwo = count => count * (count - 1) / 2;

function likelihood(family, available, open, weights, clues, kind) {
  const copiesInShape = kind === 'pairs' ? 2 : kind === 'single' ? 1 : 0;
  const feasible = family.map(shape => ({
    waits: shape.waits.filter(face => open[face] + copiesInShape < 4),
    weight: shape.held.reduce((weight, face) => weight * (kind === 'pairs' ? chooseTwo(available[face]) : available[face]), 1),
  })).filter(shape => shape.waits.length > 0 && shape.weight > 0);
  const total = feasible.reduce((sum, shape) => sum + shape.weight, 0);
  if (total === 0) return 0;
  let mass = 0;
  for (const { waits, weight } of feasible) {
    const adjustment = kind === 'sequence' && waits.some(face => clues.has(face)) ? sequenceFactor : 1;
    const contribution = weight * adjustment / total;
    mass += contribution;
    for (const face of waits) weights[face] += contribution;
  }
  return mass;
}

function knownFaces(values) {
  return Array.isArray(values) ? values.filter(oneFace) : [];
}

function evidenceSeats(state) {
  return state.seats.map((seat, index) => {
    const path = '/seats/' + index;
    const uncertain = field => state.issues.some(issue => {
      const checked = path + '/' + field;
      return issue.path === path || issue.path === checked || issue.path?.startsWith(checked + '/');
    });
    // An incomplete live river can contribute independently recognized faces
    // to the forecast without claiming a complete row or an event order.
    const discards = uncertain('discards') ? (
      Array.isArray(seat.visibleDiscards) && seat.visibleDiscards.every(oneFace) ? seat.visibleDiscards : null
    ) : seat.discards;
    return {
      ...seat, hand: uncertain('hand') ? null : seat.hand, discards,
      melds: uncertain('melds') ? null : seat.melds,
      visibleMeldGroups: uncertain('visibleMeldGroups') ? null : seat.visibleMeldGroups,
    };
  });
}

function publicWaitSeat(seat) {
  // Three-face melds are revealed chi/pon. A four-face observation does
  // not establish whether the other players saw the kong's faces.
  return {
    position: seat.position,
    hand: null,
    discards: seat.discards,
    melds: knownMelds(seat)?.filter(group => group.length === 3) ?? null,
    visibleMeldGroups: knownGroupCount(seat),
  };
}

function exactWaits(seat, analyzer) {
  const melds = knownMelds(seat);
  const hand = tileCounts(seat.hand);
  if (melds === null || hand === null || seat.hand.length !== 16 - melds.length * 3 ||
      knownGroupCount(seat) !== melds.length) return null;
  const owned = tileCounts([...seat.hand, ...melds.flat()]);
  if (owned === null) return null;
  if (analyzer.analyzeCounts(hand, melds.length).shanten !== 0) return [];
  const waits = [];
  for (const [index, tile] of FACE_ORDER.entries()) {
    if (owned[index] === 4) continue;
    hand[index]++;
    if (analyzer.analyzeCounts(hand, melds.length).shanten === -1) waits.push(tile);
    hand[index]--;
  }
  return waits;
}

function tileRow(tile, probability, probabilityKind, evidence = []) {
  return { tile, priority: probability, estimatedProbability: probability, probabilityKind, evidence };
}

function unknownWaits(position, evidenceCount = 0) {
  return { position, evidenceCount, tiles: FACE_ORDER.map(tile => tileRow(tile, null, null)) };
}

export function groupWaitCandidates(tiles) {
  if (!tiles.length || tiles.some(entry => !Number.isFinite(entry.estimatedProbability))) {
    return { basis: 'unknown', groups: [] };
  }
  const observed = tiles.every(entry => entry.probabilityKind === 'observed-shape');
  const support = new Map(tiles.map(entry => [entry.tile, entry.estimatedProbability]));
  const candidates = new Map();
  for (const tile of FACE_ORDER) {
    const probability = support.get(tile);
    if (!(probability > 0)) continue;
    const suit = tile[1];
    const family = ['147', '258', '369'][(Number(tile[0]) - 1) % 3];
    const id = suit ? suit + '-' + family : tile;
    const candidate = candidates.get(id) ?? { tiles: [], strongest: 0 };
    candidate.tiles.push(tile);
    candidate.strongest = Math.max(candidate.strongest, probability);
    candidates.set(id, candidate);
  }
  if (candidates.size === 0) return { basis: observed ? 'observed-waits' : 'unknown', groups: [] };
  // A per-face estimate can inform the order. Share is counted once per group.
  const share = observed ? null : 1 / candidates.size;
  const groups = [...candidates].sort(([, first], [, second]) => second.strongest - first.strongest)
    .map(([id, candidate]) => ({ id, tiles: candidate.tiles, share }));
  return { basis: observed ? 'observed-waits' : 'equal-candidates', groups };
}

function discardClues(discards) {
  const clues = new Map();
  for (const discard of new Set(discards)) {
    if (discard.length !== 2) continue;
    for (const rank of discardReductions[Number(discard[0])]) {
      const face = faceIndices.get(rank + discard[1]);
      const sources = clues.get(face) ?? [];
      sources.push(discard);
      clues.set(face, sources);
    }
  }
  return clues;
}

function pretty(tile) {
  return tile[0] + ({ m: '萬', p: '筒', s: '索' })[tile[1]];
}

function inferShapeWaits(seat, observed, counts) {
  const currentDiscards = knownFaces(seat.discards);
  const groups = knownGroupCount(seat);
  const evidenceCount = Math.max(observed.length, currentDiscards.length) + (groups ?? 0);
  const numbers = Array.from(new Set([...observed, ...currentDiscards]));
  const clues = discardClues(numbers);
  if (counts === null || evidenceCount === 0) return unknownWaits(seat.position, evidenceCount);
  const remaining = counts.map(count => 4 - count);
  const open = tileCounts((knownMelds(seat) ?? []).flat());
  const weights = Array(34).fill(0);
  let mass = likelihood(single, remaining, open, weights, clues, 'single');
  if (groups !== 5) {
    mass += likelihood(sequences, remaining, open, weights, clues, 'sequence');
    mass += likelihood(pairs, remaining, open, weights, clues, 'pairs');
  }
  return { position: seat.position, evidenceCount, tiles: FACE_ORDER.map((tile, index) => {
    if (mass === 0) return tileRow(tile, null, null);
    const evidence = [];
    const reductions = clues.get(index);
    if (reductions && groups !== 5) {
      evidence.push('該家捨' + reductions.map(pretty).join('、') + '，教材下調這張的順搭權重');
    }
    if (counts[index] > 0) evidence.push('畫面至少確認 ' + counts[index] + ' 張同牌');
    if (open[index] === 4) evidence.push('該家已亮出四張同牌');
    if (groups === 5) evidence.push('五組副露已確認，僅計單吊');
    return tileRow(tile, Math.min(1, weights[index] / mass), 'shape-model', evidence);
  }) };
}

function inferSeat(seat, observed, counts, publicState, calibration, analyzer) {
  const complete = exactWaits(seat, analyzer);
  const measured = complete === null && calibration &&
    FACE_ORDER.map(tile => calibration.estimate('wait', publicState, tile, seat.position));
  if (complete === null && (!measured || measured.some(value => value === null))) return inferShapeWaits(seat, observed, counts);
  const evidenceCount = Math.max(observed.length, knownFaces(seat.discards).length) + (knownGroupCount(seat) ?? 0);
  return { position: seat.position, evidenceCount, tiles: FACE_ORDER.map((tile, index) => complete === null
    ? tileRow(tile, measured[index], 'calibrated', ['已通過保留集驗證的觀測模型'])
    : tileRow(tile, Number(complete.includes(tile)), 'observed-shape', ['同一影格的完整手牌及牌組'])) };
}

export function createOpponentWaitTracker({ calibrationModel = null } = {}) {
  const calibration = compileRiskCalibration(calibrationModel);
  const analyzer = createHandAnalyzer();
  const knownDiscards = new Map();
  let round = null;
  let pending = [];
  let fingerprint = null;
  let lastGroups = null;
  let lastWall = null;
  let selfFingerprint = null;
  let selfRead = null;

  function observe(message) {
    const identity = JSON.stringify([message.runId, message.matchId, message.roundId]);
    if (round !== identity) {
      round = identity;
      knownDiscards.clear();
      pending = [];
      fingerprint = lastGroups = lastWall = null;
      selfFingerprint = selfRead = null;
    }
    if (message.type === 'discard') {
      const { id, tile, position } = message.discard;
      const previous = knownDiscards.get(id);
      if (oneFace(tile) && position && (previous?.tile !== tile || previous?.position !== position)) {
        knownDiscards.set(id, { tile, position });
        pending.push({ type: 'discard', position, tile, timeMs: message.source.timeMs, source: message.source });
      }
      return null;
    }
    if (message.type === 'gap' || message.type === 'settlement') {
      pending.push({ type: message.type, position: null, tile: null, timeMs: message.source.timeMs, source: message.source });
      return null;
    }
    if (message.type !== 'table') return null;
    const { state, runId, matchId, roundId, source, availableAtMs } = message;
    const blocked = state.observation !== 'table' || roundId === null;
    const seats = evidenceSeats(state);
    const self = message.turn.selfSeat;
    const opponents = seats.filter(seat => seat.position !== self);
    const publicState = calibrationPublicState(message);
    if (!blocked && lastWall !== null && publicState.remainingTiles !== null && lastWall !== publicState.remainingTiles) {
      pending.push({ type: 'wall-change', position: null, tile: null, timeMs: source.timeMs, source });
    }
    const groups = seats.map(knownGroupCount);
    if (!blocked && lastGroups !== null) {
      for (const [index, count] of groups.entries()) {
        if (count === null || lastGroups[index] === null || count <= lastGroups[index]) continue;
        pending.push({ type: 'meld', position: seats[index].position, tile: null, timeMs: source.timeMs, source });
      }
    }
    lastGroups = blocked ? null : groups;
    lastWall = blocked ? null : publicState.remainingTiles;
    const counts = blocked ? null : knownVisibleCounts(seats);
    const discardsBySeat = Object.fromEntries(seats.map(seat => [seat.position, []]));
    for (const discard of knownDiscards.values()) discardsBySeat[discard.position]?.push(discard.tile);
    const confirmed = opponents.map(seat => discardsBySeat[seat.position]);
    const shared = seats.map(publicWaitSeat);
    const ownPublic = shared.find(seat => seat.position === self);
    const publicCounts = blocked ? null : knownVisibleCounts(shared);
    const publicHistoryComplete = state.discardHistoryComplete === true && !blocked;
    const nextSelf = JSON.stringify([blocked, publicCounts, ownPublic, discardsBySeat[self], publicHistoryComplete]);
    const next = JSON.stringify([blocked, publicState.remainingTiles, counts, confirmed,
      opponents.map(seat => [seat.hand, seat.melds, seat.discards, seat.visibleMeldGroups]), nextSelf]);
    if (fingerprint === next && pending.length === 0) return null;
    fingerprint = next;
    const events = pending;
    pending = [];
    const event = events.findLast(item => item.type === 'discard' || item.type === 'meld') ?? events.at(-1) ?? null;
    if (selfFingerprint !== nextSelf || events.length > 0) {
      const forecast = blocked ? unknownWaits(self) : inferShapeWaits(ownPublic, discardsBySeat[self], publicCounts);
      selfRead = { target: self, visibility: 'public-only', observers: opponents.map(seat => seat.position),
        evidenceCount: forecast.evidenceCount, tiles: forecast.tiles, waitGroups: groupWaitCandidates(forecast.tiles),
        source, availableAtMs, event,
        historyComplete: publicHistoryComplete };
      selfFingerprint = nextSelf;
    }
    const evaluated = opponents.map((seat, index) => {
      const forecast = blocked ? unknownWaits(seat.position) :
        inferSeat(seat, confirmed[index], counts, publicState, calibration, analyzer);
      return { ...forecast, waitGroups: groupWaitCandidates(forecast.tiles) };
    });
    return { schemaVersion: 1, type: 'opponent-waits', model: WAIT_SHAPE_MODEL, runId, matchId, roundId, source, availableAtMs,
      historyComplete: publicHistoryComplete, event, events, seats: evaluated, selfRead };
  }
  return { observe };
}
