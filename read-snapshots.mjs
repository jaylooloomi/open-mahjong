import { reviewedRoundResults } from './reviewed-result.mjs';

const settlementLabels = Object.freeze([
  ['handWinnings', '當手贏得', /^(?:0|[1-9]\d{0,2}(?:,\d{3}){0,2})$/u],
  ['totalReceived', '共得神幣', /^(?:0|[1-9]\d{0,2}(?:,\d{3}){0,2})$/u],
  ['totalTai', '總台數', /^\d{1,2}$/u],
]);
const settlementBadgeLabels = new Set(['胡牌', '自摸', '放槍']);
const signedCurrency = /^[+-](?:0|[1-9]\d{0,2}(?:,\d{3}){0,2})$/u;
const flowerLabels = new Set('春夏秋冬梅蘭菊竹');

export function snapshotAtAnchor(snapshots, targetFrame, targetTimeMs) {
  let low = 0;
  let high = snapshots.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (!Number.isSafeInteger(snapshots[middle]?.source?.frameIndex)) return null;
    if (snapshots[middle].source.frameIndex <= targetFrame) low = middle + 1;
    else high = middle;
  }
  const snapshot = snapshots[low - 1];
  if (!snapshot || !Number.isFinite(snapshot.source.timeMs)) return null;
  if (snapshot.source.frameIndex === targetFrame) {
    return Math.abs(snapshot.source.timeMs - targetTimeMs) <= 0.02 ? snapshot : null;
  }
  // An unchanged state holds until the next saved source observation.
  const next = snapshots[low];
  return snapshot.source.timeMs <= targetTimeMs && next?.source?.timeMs > targetTimeMs ? snapshot : null;
}

export function readSnapshotDocument(input) {
  const data = typeof input === 'string' ? JSON.parse(input) : input;
  function check(condition, message) {
    if (!condition) throw new Error(message);
  }
  const positions = ['bottom', 'left', 'top', 'right'];
  const bounds = value => Array.isArray(value) && value.length === 4 &&
    value.every(Number.isSafeInteger) && value[0] >= 0 && value[1] >= 0 &&
    value[2] > 0 && value[3] > 0;
  check(data?.schemaVersion === 1, 'Unsupported snapshot schema version.');
  check(['image', 'video'].includes(data.source?.kind) && typeof data.source.name === 'string' &&
    data.source.name.length > 0 && /^[a-f0-9]{64}$/u.test(data.source.sha256),
    'Missing media source or source hash.');
  const { snapshots, rounds, revisions } = data;
  check(Array.isArray(snapshots) && snapshots.length > 0 &&
    Array.isArray(rounds) && Array.isArray(revisions), 'Invalid document collections.');
  check(data.source.kind === 'video' || (snapshots.length === 1 && rounds.length === 0),
    'An image must have one snapshot and no rounds.');
  let previous = null;
  const bySequence = new Map();
  for (const item of snapshots) {
    const { state, source, sequence } = item;
    check(Number.isInteger(sequence) && sequence >= 0 &&
      (!previous || sequence === previous.sequence + 1), 'Invalid snapshot sequence.');
    check(Number.isFinite(source?.timeMs) && source.timeMs >= 0 &&
      (source.frameIndex == null || (Number.isInteger(source.frameIndex) && source.frameIndex >= 0)),
      'Invalid source locator.');
    if (previous) {
      check(source.timeMs >= previous.source.timeMs, 'Snapshot times are out of order.');
      if (source.frameIndex != null && previous.source.frameIndex != null) {
        check(source.frameIndex > previous.source.frameIndex, 'Source frame order is invalid.');
      }
    }
    check(Array.isArray(state?.seats) && state.seats.length === 4 &&
      state.seats.every((seat, i) => seat?.position === positions[i] &&
        ['hand', 'discards', 'melds', 'flowers'].every(key => seat[key] === null || Array.isArray(seat[key])) &&
        (seat.concealedCount === null || (Number.isInteger(seat.concealedCount) && seat.concealedCount >= 0)) &&
        (seat.visibleMeldGroups == null || (Number.isInteger(seat.visibleMeldGroups) &&
          seat.visibleMeldGroups >= 0 && seat.visibleMeldGroups <= 5)) &&
        (seat.flowerDisplay == null || typeof seat.flowerDisplay === 'boolean') &&
        (seat.visibleFlowerCount == null || (Number.isSafeInteger(seat.visibleFlowerCount) &&
          seat.visibleFlowerCount >= 0 && seat.visibleFlowerCount <= 8 && seat.flowers?.length === seat.visibleFlowerCount)) &&
        (seat.flowerSlots == null || (Array.isArray(seat.flowerSlots) && seat.flowerSlots.every(slot =>
          Number.isSafeInteger(slot?.slot) && slot.slot >= 0 && slot.slot < 8 && bounds(slot.bounds) &&
          (slot.tile === null || flowerLabels.has(slot.tile))))) &&
        (seat.panelBounds == null || bounds(seat.panelBounds)) &&
        (seat.raisedMeldTiles == null || (seat.position === 'bottom' && Array.isArray(seat.raisedMeldTiles) &&
          new Set(seat.raisedMeldTiles.map(tile => tile?.groupIndex)).size === seat.raisedMeldTiles.length && seat.raisedMeldTiles.every(tile =>
          Number.isSafeInteger(tile?.groupIndex) && tile.groupIndex >= 0 && tile.groupIndex < 5 &&
          Array.isArray(seat.melds?.[tile.groupIndex]) && seat.melds[tile.groupIndex].length === 4 &&
          bounds(tile.raisedBounds) && bounds(tile.lowerFootBounds)))) &&
        (seat.visibleMeldFaces == null || (Array.isArray(seat.visibleMeldFaces) &&
          seat.visibleMeldFaces.every(group => Number.isInteger(group?.groupIndex) && group.groupIndex >= 0 &&
            group.groupIndex < 5 && typeof group.sizeConfirmed === 'boolean' &&
            Array.isArray(group.faces) && group.faces.length >= 1 && group.faces.length <= 4 &&
            (group.faceBounds == null || (Array.isArray(group.faceBounds) && group.faceBounds.length === group.faces.length &&
              group.faceBounds.every(bounds))) &&
            group.faces.every(face => face === null || typeof face === 'string'))))) &&
      Array.isArray(state.issues) && state.issues.every(issue => typeof issue?.path === 'string' &&
        ['unknown', 'hidden', 'occluded', 'unsupported', 'uncertain'].includes(issue.reason)),
      'Invalid seat state or issue marker.');
    const animation = state.discardAnimation;
    check(animation == null || (positions.includes(animation.position) &&
      (animation.tile == null || typeof animation.tile === 'string') &&
      (animation.bounds == null || bounds(animation.bounds))), 'Invalid discard animation.');
    const display = state.settlement?.display;
    check(display == null || (display.kind === 'winner-score-display-v1' && bounds(display.bounds) &&
      settlementLabels.every(([key, label, pattern]) => {
        const field = display.fields?.[key];
        return field?.label === label && bounds(field.bounds) && bounds(field.labelBounds) &&
          (field.text === null ? field.value === null : typeof field.text === 'string' &&
            pattern.test(field.text) && field.value === Number(field.text.replaceAll(',', '')));
      })), 'Invalid displayed settlement observation.');
    const roles = state.settlement?.roles;
    check(roles == null || (typeof roles === 'object' && Object.keys(roles).length === positions.length &&
      positions.every(position => {
        const role = roles[position];
        return role === null || (role?.position === position && settlementBadgeLabels.has(role.label) && bounds(role.bounds));
      })), 'Invalid displayed settlement badges.');
    const deltas = state.settlement?.currencyDeltas;
    check(deltas == null || (typeof deltas === 'object' && Object.keys(deltas).length === positions.length &&
      positions.every(position => {
        const delta = deltas[position];
        return delta === null || (delta?.position === position && typeof delta.text === 'string' &&
          signedCurrency.test(delta.text) && delta.value === Number(delta.text.replaceAll(',', '')) && bounds(delta.bounds));
      })), 'Invalid displayed signed currency delta.');
    const lineItems = state.settlement?.visibleLineItems;
    check(lineItems == null || (Array.isArray(lineItems) && new Set(lineItems.map(row => row?.slot)).size === lineItems.length &&
      lineItems.every(row => Number.isSafeInteger(row?.slot) && row.slot >= 0 && row.slot < 4 &&
        (row.label === null ? row.labelBounds === null || bounds(row.labelBounds)
          : typeof row.label === 'string' && row.label.length > 0 && bounds(row.labelBounds)) &&
        (row.tai === null ? row.taiBounds === null || bounds(row.taiBounds)
          : Number.isSafeInteger(row.tai) && row.tai >= 0 && bounds(row.taiBounds)) &&
        (row.labelBounds !== null || row.taiBounds !== null))), 'Invalid displayed settlement line item.');
    const prompts = state.actionPrompts;
    check(prompts == null || (typeof prompts.visible === 'boolean' &&
      (prompts.labels == null || (Array.isArray(prompts.labels) && prompts.labels.every(label => typeof label === 'string'))) &&
      (prompts.bounds == null || bounds(prompts.bounds)) &&
      (prompts.buttons == null || (Array.isArray(prompts.buttons) && prompts.buttons.every(button =>
        ['action', 'control'].includes(button?.kind) && (button.label === null || typeof button.label === 'string') &&
        (button.enabled === null || typeof button.enabled === 'boolean') && bounds(button.bounds))))),
    'Invalid action prompt.');
    bySequence.set(sequence, item);
    previous = item;
  }
  const byRound = new Map();
  let priorRound = null;
  for (const round of rounds) {
    check(round.id != null && !byRound.has(round.id) &&
      ['win', 'draw', 'unknown'].includes(round.outcome) && ['complete', 'partial'].includes(round.status),
      'Invalid round identity, status or outcome.');
    check(bySequence.has(round.firstSnapshot) && bySequence.has(round.lastSnapshot) &&
      round.firstSnapshot <= round.lastSnapshot &&
      (!priorRound || priorRound.lastSnapshot < round.firstSnapshot),
      'Round snapshot ranges overlap or do not exist.');
    const first = bySequence.get(round.firstSnapshot);
    const last = bySequence.get(round.lastSnapshot);
    for (let sequence = round.firstSnapshot; sequence <= round.lastSnapshot; sequence++) {
      check(bySequence.get(sequence)?.roundId === round.id, 'Round snapshot reference mismatch.');
    }
    for (const [boundary, item] of [[round.start, first], [round.end, last]]) {
      if (boundary !== null) {
        check(boundary.timeMs === item.source.timeMs && boundary.frameIndex === item.source.frameIndex,
          'Round boundary does not match its source frame.');
      }
    }
    if (round.status === 'complete') {
      check(round.start !== null && round.end !== null && round.outcome !== 'unknown',
        'Complete round lacks an observed boundary or outcome.');
    }
    byRound.set(round.id, round);
    priorRound = round;
  }
  for (const item of snapshots) {
    if (item.roundId != null) {
      const round = byRound.get(item.roundId);
      check(round && item.sequence >= round.firstSnapshot && item.sequence <= round.lastSnapshot,
        'Snapshot is assigned to an invalid round.');
    }
  }
  for (const revision of revisions) {
    check(bySequence.has(revision.sequence) && typeof revision.path === 'string' &&
      typeof revision.reason === 'string' && revision.reason.length > 0 &&
      Object.hasOwn(revision, 'before') && Object.hasOwn(revision, 'after'), 'Invalid revision entry.');
  }
  reviewedRoundResults(data);
  return data;
}
