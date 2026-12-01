export const PHASE_TWO_SCHEMA_VERSION = 1;

const positions = ['bottom', 'left', 'top', 'right'];
const tileFace = /^(?:[1-9][mps]|[ESWNCFP])$/u;

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isId = value => typeof value === 'string' && value.trim().length > 0;
const isTime = value => Number.isFinite(value) && value >= 0;
const isIndex = value => Number.isSafeInteger(value) && value >= 0;
const isPosition = value => positions.includes(value);
const isFace = value => typeof value === 'string' && tileFace.test(value);
const nullable = (value, validate) => value === null || validate(value);

function requireField(condition, message) {
  if (!condition) throw new Error(message);
}

function validLocator(source) {
  return isObject(source) && isId(source.mediaId) && isTime(source.timeMs) &&
    nullable(source.frameIndex, isIndex) && nullable(source.originalTimeMs, isTime) &&
    nullable(source.originalFrameIndex, isIndex) && nullable(source.snapshotSequence, isIndex);
}

function validGeometry(geometry) {
  return isObject(geometry) && isId(geometry.version) && isIndex(geometry.width) &&
    geometry.width > 0 && isIndex(geometry.height) && geometry.height > 0;
}

function validBounds(bounds, geometry) {
  if (!geometry || !Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(isIndex)) return false;
  const [x, y, width, height] = bounds;
  return width > 0 && height > 0 && x + width <= geometry.width && y + height <= geometry.height;
}

function validateTable(message) {
  const { state, turn, geometry, observedAtMs, roundId, turnId } = message;
  requireField(isObject(state) && Array.isArray(state.seats) && state.seats.length === positions.length &&
    state.seats.every((seat, index) => seat?.position === positions[index] &&
      ['hand', 'discards', 'melds', 'flowers'].every(key => nullable(seat[key], Array.isArray))) &&
    Array.isArray(state.issues), 'Table must include the four Phase 1 seat observations and issues.');
  requireField(isObject(turn) && isPosition(turn.selfSeat) && nullable(turn.activeSeat, isPosition) &&
    nullable(turn.canDiscard, value => typeof value === 'boolean') &&
    nullable(turn.eligibleSinceMs, value => isTime(value) && value <= observedAtMs) &&
    nullable(turn.deadlineAtMs, value => isTime(value) &&
      (turn.eligibleSinceMs === null || value >= turn.eligibleSinceMs)) &&
    nullable(turn.countdownSeconds, isIndex), 'Invalid turn observations or timing.');
  requireField(turn.advisoryOnly === undefined || typeof turn.advisoryOnly === 'boolean' &&
    (turn.advisoryOnly === false || turn.canDiscard === true), 'Only observed discard opportunities may be advisory-only.');
  requireField(turn.canDiscard !== true || (roundId !== null && turnId !== null &&
    turn.selfSeat === turn.activeSeat && turn.eligibleSinceMs !== null),
  'A visible discard opportunity needs its round, turn, self seat, and first eligible time.');
  if (turn.candidateSlots === null) return;
  requireField(Array.isArray(turn.candidateSlots) && turn.candidateSlots.every(slot =>
    isObject(slot) && isId(slot.id) && nullable(slot.tile, isFace) &&
    nullable(slot.bounds, value => validBounds(value, geometry))) &&
    new Set(turn.candidateSlots.map(slot => slot.id)).size === turn.candidateSlots.length,
  'Candidate slots must be distinct and use image bounds inside the current geometry.');
}

// Media locators identify source pixels. The *AtMs fields use elapsed time
// on one presentation clock per run, including any processing delay.
export function readPhaseTwoObservation(message) {
  requireField(isObject(message) && message.schemaVersion === PHASE_TWO_SCHEMA_VERSION,
    'Unsupported Phase 2 observation schema.');
  requireField(isId(message.runId) && isId(message.matchId) && nullable(message.roundId, isId) &&
    nullable(message.turnId, isId) && (message.turnId === null || message.roundId !== null), 'Invalid run or game identity.');
  requireField(validLocator(message.source) && nullable(message.geometry, validGeometry) &&
    isTime(message.observedAtMs) && isTime(message.availableAtMs) && message.availableAtMs >= message.observedAtMs,
  'Invalid media locator, image geometry, or availability time.');

  switch (message.type) {
    case 'table':
      validateTable(message);
      break;
    case 'discard':
      requireField(message.roundId !== null && isId(message.discard?.id) &&
        nullable(message.discard.position, isPosition) && nullable(message.discard.tile, isFace), 'Invalid discard identity or evidence.');
      break;
    case 'gap':
      requireField(['open', 'close'].includes(message.gap?.status), 'Invalid observation gap.');
      break;
    case 'settlement': {
      const result = message.settlement;
      requireField(message.roundId !== null && isId(result?.id) && ['win', 'draw', null].includes(result.outcome) &&
        ['win', 'loss', null].includes(result.selfResult) && nullable(result.netDelta, Number.isSafeInteger) &&
        (result.selfResult === null || result.outcome === 'win'), 'Invalid settlement identity or evidence.');
      break;
    }
    default:
      throw new Error('Unsupported Phase 2 observation type.');
  }
  return message;
}

export function phaseTwoAdviceDeadline(table) {
  const { turn } = readPhaseTwoObservation(table);
  if (turn?.canDiscard !== true) return null;
  return Math.min(turn.eligibleSinceMs + 5000, turn.deadlineAtMs ?? Infinity);
}

function validRecommendationGroups(decision, slots) {
  const groups = decision.recommendationGroups;
  const primaries = {
    overall: decision.recommendedSlotId,
    balanced: decision.recommendations?.balanced ?? null,
    attack: decision.recommendations?.attack ?? null,
    defense: decision.recommendations?.defense ?? null,
  };
  const legalSlots = new Set(slots.filter((slot, index) =>
    slot.tile !== null && decision.candidates[index].legal === 'valid').map(slot => slot.id));
  return isObject(groups) && Object.keys(groups).length === Object.keys(primaries).length &&
    Object.entries(primaries).every(([kind, primary]) => {
      const ids = groups[kind];
      return Object.hasOwn(groups, kind) && Array.isArray(ids) &&
        (primary === null ? ids.length === 0 : ids[0] === primary) &&
        new Set(ids).size === ids.length && [...ids].every(id => legalSlots.has(id));
    });
}

export function readPhaseTwoDecision(decision, table) {
  const cutoff = phaseTwoAdviceDeadline(table);
  requireField(isObject(decision) && decision.schemaVersion === PHASE_TWO_SCHEMA_VERSION && cutoff !== null &&
    decision.runId === table.runId && decision.matchId === table.matchId &&
    decision.roundId === table.roundId && decision.turnId === table.turnId &&
    decision.geometryVersion === (table.geometry?.version ?? null) &&
    decision.mediaId === table.source.mediaId && decision.sourceFrameIndex === table.source.frameIndex &&
    decision.sourceTimeMs === table.source.timeMs &&
    decision.basedOnAvailableAtMs === table.availableAtMs && isTime(decision.computedAtMs) &&
    decision.computedAtMs >= table.availableAtMs && decision.computedAtMs <= cutoff &&
    (table.turn.deadlineAtMs === null || decision.computedAtMs < table.turn.deadlineAtMs) &&
    isId(decision.strategyVersion), 'Decision is stale, unsupported, or missing its source or strategy version.');
  const slots = table.turn.candidateSlots;
  requireField(slots !== null && Array.isArray(decision.candidates) &&
    decision.candidates.length === slots.length &&
    decision.candidates.every((candidate, index) => candidate?.slotId === slots[index].id &&
      ['offense', 'dealInRisk', 'nextSeatImpact'].every(field => nullable(candidate[field], isObject)) &&
      Array.isArray(candidate.reasons) && candidate.reasons.every(isId)) &&
    nullable(decision.recommendedSlotId, value => slots.some((slot, index) => slot.id === value && slot.tile !== null &&
      !['invalid', 'unknown'].includes(decision.candidates[index].legal))),
  'Decision must describe every candidate slot and can recommend only a known face.');
  requireField(decision.recommendationGroups === undefined || validRecommendationGroups(decision, slots),
    'Recommendation groups must start with their primary slot and contain distinct legal slots.');
  return decision;
}
