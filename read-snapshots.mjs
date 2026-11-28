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
        (seat.panelBounds == null || bounds(seat.panelBounds)) &&
        (seat.visibleMeldFaces == null || (Array.isArray(seat.visibleMeldFaces) &&
          seat.visibleMeldFaces.every(group => Number.isInteger(group?.groupIndex) && group.groupIndex >= 0 &&
            group.groupIndex < 5 && typeof group.sizeConfirmed === 'boolean' &&
            Array.isArray(group.faces) && group.faces.length >= 1 && group.faces.length <= 4 &&
            group.faces.every(face => face === null || typeof face === 'string'))))) &&
      Array.isArray(state.issues) && state.issues.every(issue => typeof issue?.path === 'string' &&
        ['unknown', 'hidden', 'occluded', 'unsupported', 'uncertain'].includes(issue.reason)),
      'Invalid seat state or issue marker.');
    const animation = state.discardAnimation;
    check(animation == null || (positions.includes(animation.position) &&
      (animation.tile == null || typeof animation.tile === 'string') &&
      (animation.bounds == null || bounds(animation.bounds))), 'Invalid discard animation.');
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
  return data;
}
