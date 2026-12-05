import { PHASE_TWO_SCHEMA_VERSION, readPhaseTwoObservation } from './phase2-contract.mjs';
import { classifyVisibleGroup } from '../shared/rules-tw16.mjs';

const positions = ['bottom', 'left', 'top', 'right'];
const face = /^(?:[1-9][mps]|[ESWNCFP])$/u;
const riverHoldMs = 150;
const mergeWindowMs = 3000;
const animationBlinkMs = 180;
const directDrawEvidenceMs = 400;
const maxVisibleRiverIntervalMs = 650;
const practiceReentryWindowMs = 5000;
const openingConfirmationMs = 120;
const marker = value => typeof value === 'string' && face.test(value) ? value : null;

function validRect(bounds, geometry) {
  if (!Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(Number.isSafeInteger)) return false;
  const [x, y, width, height] = bounds;
  return x >= 0 && y >= 0 && width > 0 && height > 0 && x + width <= geometry.width && y + height <= geometry.height;
}

function riverAt(state, index) {
  const row = state.seats[index].discards;
  const path = `/seats/${index}/discards`;
  if (!Array.isArray(row) || row.some(tile => marker(tile) === null) ||
      state.issues.some(issue => issue.path === path || issue.path.startsWith(path + '/'))) return null;
  return row;
}

function meldCount(seat) {
  return Number.isSafeInteger(seat.visibleMeldGroups) ? seat.visibleMeldGroups : Array.isArray(seat.melds) ? seat.melds.length : null;
}

function hasOptionalReadyPrompt(prompt, call) {
  if (!Array.isArray(prompt.buttons) || !prompt.buttons.some(button =>
    button.kind === 'control' && button.label === '取消' && button.enabled === true)) return false;
  const actionButtons = prompt.buttons.filter(button => button.kind === 'action');
  if (prompt.layout === 'supplement') {
    const [ready, kong] = actionButtons;
    return actionButtons.length === 2 && ready.label === '補聽' && ready.enabled === true &&
      kong.label === '補槓' && kong.enabled === false;
  }
  if (prompt.layout !== 'ready' || actionButtons.length !== 5) return false;
  const [chi, pon, kong, ready, win] = actionButtons;
  // In this tray the fourth button is the ready option. A completed pon can
  // obscure its label while the known claim and win buttons remain disabled.
  return chi.label === '吃' && chi.enabled === false && pon.label === '碰' && pon.enabled === false &&
    kong.label === '槓' && kong.enabled === false && win.label === '胡' && win.enabled === false &&
    (ready.label === '聽' && ready.enabled === true || call?.result?.type === 'pon' &&
      (ready.label === '聽' || ready.label === null && ready.enabled === null));
}

function ownTurnSignal(state, observation, geometry, call) {
  if (state.observation !== 'table' || observation.signals?.gap) return { canDiscard: null, candidateSlots: null };
  if (positions.includes(state.activeSeat) && state.activeSeat !== 'bottom') return { canDiscard: false, candidateSlots: null };
  if (observation.signals?.discardEligibilityUnknown) return { canDiscard: null, candidateSlots: null };
  const advisoryOnly = state.actionPrompts?.visible === true;
  if (state.discardAnimation?.position === 'bottom' || advisoryOnly &&
      (!Number.isSafeInteger(state.countdownSeconds) || state.countdownSeconds <= 0 || !hasOptionalReadyPrompt(state.actionPrompts, call))) {
    return { canDiscard: false, candidateSlots: null };
  }
  const self = state.seats[0];
  const melds = meldCount(self) ?? 0;
  const slots = observation.handSlots;
  if (state.activeSeat !== 'bottom' || !Array.isArray(slots) || slots.length !== 17 - 3 * melds ||
      !Array.isArray(self.hand) || self.hand.length !== slots.length ||
      slots.some((slot, index) => marker(slot.tile) !== marker(self.hand[index]) || !validRect(slot.bounds, geometry) ||
        advisoryOnly && marker(slot.tile) === null)) {
    return { canDiscard: null, candidateSlots: null };
  }
  return { canDiscard: true, candidateSlots: slots.map(slot => ({ ...slot, tile: marker(slot.tile) })),
    ...(advisoryOnly ? { advisoryOnly: true } : {}) };
}

function createRound(number, discardHistoryComplete) {
  return {
    id: `round-${number}`, turnNumber: 0, turn: null, nextDiscard: 1, timeline: [],
    discardHistoryComplete,
    rivers: positions.map(() => ({ last: null, candidate: null, pending: [], melds: null, visible: null })),
    orderedRiver: { last: null, candidate: null, confirmedHistory: false },
    lastAnimation: null, lastClaim: null, wallAfterPlay: null, resetSinceMs: null,
    ownMeldCount: null, ownCall: null,
    result: null, settled: false, sawRoundStart: false,
    practiceReentryAtMs: null, practiceOpening: null, lastPracticeWall: null, lastPracticeRiverCount: null,
  };
}

function confirmPracticeOpening(round, practice, timeMs, geometryVersion, activeSeat) {
  const nearOpeningWall = Number.isSafeInteger(practice?.wall) && practice.wall >= 55 && practice.wall <= 64;
  const replenished = nearOpeningWall && round.lastPracticeWall !== null && practice.wall - round.lastPracticeWall >= 12;
  const clearedRiver = (nearOpeningWall || practice?.wall === null) && round.lastPracticeRiverCount >= 6 &&
    Number.isSafeInteger(practice?.riverCount) && practice.riverCount >= 0 && practice.riverCount <= 3;
  if (!positions.includes(activeSeat) || (!replenished && !clearedRiver)) {
    round.practiceOpening = null;
    return false;
  }

  const previous = round.practiceOpening;
  const continues = previous?.geometryVersion === geometryVersion && timeMs - previous.lastAtMs <= maxVisibleRiverIntervalMs;
  const sinceMs = continues ? previous.sinceMs : timeMs;
  round.practiceOpening = { sinceMs, lastAtMs: timeMs, geometryVersion };
  return timeMs - sinceMs >= openingConfirmationMs;
}

function isPrefix(before, after) {
  return before.length <= after.length && before.every((tile, index) => tile === after[index]);
}

function noteAnimation(round, observation, current, emit) {
  const animation = observation.signals?.discardAnimation ?? observation.state.discardAnimation;
  const seat = positions.indexOf(animation?.position);
  if (seat === -1) return;
  const tile = marker(animation.tile);
  const previous = round.lastAnimation;
  if (previous?.position === animation.position && current.source.timeMs - previous.lastSeenMs <= animationBlinkMs) {
    previous.lastSeenMs = current.source.timeMs;
    if (previous.tile === null && tile !== null) {
      previous.tile = tile;
      emit('discard', { turnId: previous.turnId, discard: { id: previous.id, position: previous.position, tile, evidence: 'animation' } });
    }
    return;
  }
  const action = {
    id: `${round.id}/discard-${round.nextDiscard++}`, position: animation.position, tile,
    source: current.source, lastSeenMs: current.source.timeMs, ordering: 'observed',
    turnId: animation.position === 'bottom' ? round.turn?.id ?? null : null,
  };
  round.timeline.push(action);
  round.rivers[seat].pending.push(action);
  round.lastAnimation = action;
  emit('discard', { turnId: action.turnId, discard: { id: action.id, position: action.position, tile, evidence: 'animation' } });
}

function precedingDiscard(round, position, now) {
  const latest = round.timeline.at(-1);
  return latest?.ordering === 'observed' && latest.position !== position &&
    now - latest.source.timeMs <= mergeWindowMs ? latest : null;
}

function noteClaim(round, state, now) {
  for (const [index, river] of round.rivers.entries()) {
    const seat = state.seats[index];
    const count = meldCount(seat);
    if (count === null) continue;
    const priorCount = river.melds ?? 0;
    river.melds = count;
    if (count <= priorCount || river.last === null) continue;
    const latest = precedingDiscard(round, seat.position, now);
    if (!latest?.tile) continue;
    const addedFaces = seat.melds?.slice(priorCount).flat() ?? seat.visibleMeldFaces?.slice(priorCount).flatMap(group => group.faces) ?? [];
    if (addedFaces.includes(latest.tile)) round.lastClaim = { position: latest.position, tile: latest.tile, timeMs: now };
  }
}

function confirmsDrawAfterUnseenMeld(call, state, own, handSlots, geometry, now) {
  if (call.unknownReason !== 'missing-prior-meld-count' || !own.melds?.length ||
      !own.melds.every(group => classifyVisibleGroup(group)) || !Number.isSafeInteger(state.remainingTiles) ||
      state.actionPrompts?.visible || !Array.isArray(handSlots) ||
      handSlots.some(slot => marker(slot.tile) === null || !validRect(slot.bounds, geometry))) return false;
  const waitingCount = 16 - 3 * own.melds.length;
  const melds = JSON.stringify(own.melds);
  if (state.activeSeat !== 'bottom' && handSlots.length === waitingCount) {
    call.beforeDraw = { handSlots: handSlots.map(({ id, tile }) => ({ id, tile })), melds,
      wall: state.remainingTiles, sourceTimeMs: now };
    return false;
  }
  const previous = call.beforeDraw;
  // A witnessed draw preserves the full concealed rack and all visible melds,
  // adds one separate tile slot and consumes one wall tile. A claim does not.
  return state.activeSeat === 'bottom' && handSlots.length === waitingCount + 1 && previous &&
    now - previous.sourceTimeMs <= directDrawEvidenceMs && previous.wall === state.remainingTiles + 1 && previous.melds === melds &&
    previous.handSlots.every((slot, index) => slot.id === handSlots[index].id && slot.tile === handSlots[index].tile) &&
    handSlots.at(-1).bounds[0] > handSlots.at(-2).bounds[0] + handSlots.at(-2).bounds[2];
}

function noteOwnCall(round, observation, geometry, now) {
  const { state, handSlots } = observation;
  const own = state.seats[0];
  const latest = round.timeline.at(-1);
  let call = round.ownCall;
  const nextSeat = positions.includes(state.activeSeat) && state.activeSeat !== 'bottom';
  const promptOpen = state.actionPrompts?.visible === true;
  if (promptOpen) {
    const offered = precedingDiscard(round, 'bottom', now);
    if (offered?.tile) round.ownClaimPrompt = { offered, timeMs: now };
    else if (round.ownClaimPrompt && round.ownClaimPrompt.offered.id === latest?.id) round.ownClaimPrompt.timeMs = now;
  }
  const promptSource = round.ownClaimPrompt && round.ownClaimPrompt.offered.id === latest?.id &&
    now - round.ownClaimPrompt.timeMs <= mergeWindowMs ? round.ownClaimPrompt.offered : null;
  if (round.ownClaimPrompt && round.ownClaimPrompt.offered.id !== latest?.id) round.ownClaimPrompt = null;
  if (call?.unknownReason === 'missing-preceding-discard' && call.groupIndex !== null &&
      state.activeSeat === 'bottom' && now - call.observedTimeMs <= mergeWindowMs) {
    const group = own.melds?.[call.groupIndex];
    const source = precedingDiscard(round, 'bottom', now) ?? promptSource;
    const type = classifyVisibleGroup(group);
    const upstream = state.turnDirection === 'clockwise' ? 'right' : 'left';
    if (source?.tile && group?.includes(source.tile) &&
        (type === 'pon' || type === 'chi' && source.position === upstream)) {
      call.source = source;
      call.observedTimeMs = Math.max(call.observedTimeMs, source.source.timeMs);
      call.unknownReason = null;
    }
  }
  if (call && (call.sawOwnActive && nextSeat || latest?.source.timeMs > call.observedTimeMs ||
      !call.sawOwnActive && now - call.observedTimeMs > mergeWindowMs)) call = null;

  const noOpenGroups = handSlots?.length >= 16 && handSlots.length === own.hand?.length &&
    handSlots.every(slot => validRect(slot.bounds, geometry));
  const visibleCount = meldCount(own) ?? (noOpenGroups ? 0 : null);
  const before = round.ownMeldCount;
  if (visibleCount !== null && (before === null || visibleCount > before)) {
    round.ownMeldCount = visibleCount;
    if (visibleCount > 0 && (before !== null || !nextSeat)) {
      const source = precedingDiscard(round, 'bottom', now) ?? promptSource;
      const reason = before === null || visibleCount !== before + 1 ? 'missing-prior-meld-count'
        : source === null ? 'missing-preceding-discard' : null;
      call = {
        observedTimeMs: now, sawOwnActive: false, source, groupIndex: reason === 'missing-prior-meld-count' ? null : before,
        result: null, unknownReason: reason,
      };
    }
  }
  if (state.discardAnimation?.position === 'bottom') call = null;
  if (observation.signals?.confirmedOwnKong && state.activeSeat === 'bottom') call = null;
  if (call) {
    call.sawOwnActive ||= state.activeSeat === 'bottom';
    if (call.groupIndex !== null && call.source !== null && call.result === null) {
      const group = own.melds?.[call.groupIndex];
      const type = classifyVisibleGroup(group);
      const tile = call.source.tile;
      if (type === 'kong') call = null;
      else if (type !== 'chi' && type !== 'pon') call.unknownReason = 'unknown-meld-shape';
      else if (tile === null) call.unknownReason = 'unknown-claimed-tile';
      else if (!group.includes(tile) || type === 'chi' && call.source.position !== (state.turnDirection === 'clockwise' ? 'right' : 'left')) {
        call.unknownReason = 'unconfirmed-claim-source';
      } else {
        const claimedIndex = group.indexOf(tile);
        call.result = { type, claimedTile: tile, handTiles: group.filter((_, index) => index !== claimedIndex) };
        call.unknownReason = null;
      }
    }
    if (call && confirmsDrawAfterUnseenMeld(call, state, own, handSlots, geometry, now)) call = null;
  }
  round.ownCall = call;
}

function updateRivers(round, state, current, emit) {
  const now = current.source.timeMs;
  noteClaim(round, state, now);
  const confirmed = [];
  for (const [index, river] of round.rivers.entries()) {
    const row = riverAt(state, index);
    river.pending = river.pending.filter(action => now - action.source.timeMs <= mergeWindowMs);
    if (row === null) { river.candidate = null; continue; }
    const key = row.join(',');
    if (river.last !== null && key === river.last.join(',')) { river.candidate = null; continue; }
    if (river.candidate?.key !== key) {
      river.candidate = { key, source: current.source, observedAtMs: current.observedAtMs };
    }
    if (now - river.candidate.source.timeMs < riverHoldMs) continue;
    if (river.last === null) {
      // A cold join shows what is in the river, but earlier global order is unavailable.
      river.last = row;
      for (const action of river.pending) {
        if (action.tile !== null && row.includes(action.tile)) action.corroborated = true;
      }
      river.pending = river.pending.filter(action => !action.corroborated);
      continue;
    }
    if (isPrefix(river.last, row)) {
      confirmed.push({ river, position: positions[index], additions: row.slice(river.last.length), root: river.candidate });
      river.last = row;
      river.candidate = null;
    } else if (row.length === river.last.length - 1 && isPrefix(row, river.last) &&
        round.lastClaim?.position === positions[index] && round.lastClaim.tile === river.last.at(-1) &&
        now - round.lastClaim.timeMs <= 1200) {
      // A claimed tile leaves the river without deleting the historical discard.
      river.last = row;
      river.candidate = null;
      round.lastClaim = null;
    }
  }

  const ordered = confirmed.length === 1 && confirmed[0].additions.length === 1;
  for (const { river, position, additions, root } of confirmed) for (const tile of additions) {
    const match = river.pending.findIndex(action => action.tile === tile || action.tile === null);
    if (match !== -1) {
      const [action] = river.pending.splice(match, 1);
      action.tile = tile;
      action.corroborated = true;
      emit('discard', { turnId: action.turnId, discard: { id: action.id, position, tile, evidence: 'river' } }, root);
    } else {
      const id = `${round.id}/discard-${round.nextDiscard++}`;
      const latest = round.timeline.at(-1);
      const ordering = ordered && (!latest || latest.source.timeMs < root.source.timeMs) ? 'observed' : 'unknown';
      if (ordering === 'unknown') round.discardHistoryComplete = false;
      round.timeline.push({ id, position, tile, source: root.source, ordering, turnId: null });
      emit('discard', { discard: { id, position, tile, evidence: 'river', ordering } }, root);
    }
  }
}

function updateVisibleRivers(round, lanes, current, geometryVersion, emit) {
  const now = current.source.timeMs;
  const additions = [];
  for (const [index, position] of positions.entries()) {
    const river = round.rivers[index];
    const lane = lanes[position];
    if (!Array.isArray(lane)) { river.visible = null; continue; }
    let previous = river.visible;
    if (!previous || previous.version !== geometryVersion || now - previous.timeMs > maxVisibleRiverIntervalMs ||
        previous.slots.length !== lane.length) {
      previous = { version: geometryVersion, timeMs: now, slots: lane.map(() => ({ stable: null, lastSeenMs: null,
        pending: null, everOccupied: false })) };
    }
    const stablePrefix = lane.map((slot, slotIndex) => !slot.empty && (slot.present === true || marker(slot.tile) !== null) &&
      ![null, 'empty'].includes(previous.slots[slotIndex].stable));
    for (const [slotIndex, slot] of lane.entries()) {
      const tile = marker(slot.tile);
      const value = slot.empty ? 'empty' : tile ?? (slot.present === true ? 'present' : null);
      const entry = previous.slots[slotIndex];
      if (value === null) { entry.pending = null; continue; }
      if (entry.stable === value) {
        entry.lastSeenMs = now;
        entry.pending = null;
        continue;
      }
      if (entry.pending?.value !== value) {
        entry.pending = { value, root: current };
        continue;
      }
      if (now - entry.pending.root.source.timeMs < riverHoldMs) continue;
      const root = entry.pending.root;
      if (tile !== null && !entry.everOccupied && entry.stable === 'empty' &&
          root.source.timeMs - entry.lastSeenMs <= maxVisibleRiverIntervalMs &&
          stablePrefix.slice(0, slotIndex).every(Boolean)) {
        additions.push({ position, tile, root });
      }
      entry.everOccupied ||= value !== 'empty';
      entry.stable = value;
      entry.lastSeenMs = now;
      entry.pending = null;
    }
    previous.timeMs = now;
    river.visible = previous;
  }
  additions.sort((left, right) => left.root.source.timeMs - right.root.source.timeMs);
  for (const { position, tile, root } of additions) {
    const id = `${round.id}/discard-${round.nextDiscard++}`;
    const latest = round.timeline.at(-1);
    const ordering = additions.length === 1 && (!latest || latest.source.timeMs < root.source.timeMs) ? 'observed' : 'unknown';
    round.timeline.push({ id, position, tile, source: root.source, ordering, turnId: null });
    emit('discard', { discard: { id, position, tile, evidence: 'river', ordering } }, root);
  }
}

function updateOrderedRiver(round, sequence, current, emit, confirmedHistory = false) {
  const river = round.orderedRiver;
  if (!Array.isArray(sequence) || sequence.some(entry => !positions.includes(entry?.position) || !marker(entry?.tile))) {
    river.candidate = null;
    return;
  }
  river.confirmedHistory = confirmedHistory;
  const key = sequence.map(({ position, tile }) => `${position}/${tile}`);
  if (river.last === null && key.length === 0) {
    river.last = [];
    river.candidate = null;
    return;
  }
  if (river.last?.every((entry, i) => entry === key[i]) && river.last.length === key.length) {
    river.candidate = null;
    return;
  }
  if (!confirmedHistory && river.candidate?.signature !== key.join(',')) {
    river.candidate = { signature: key.join(','), root: current };
    return;
  }
  const root = confirmedHistory ? current : river.candidate.root;
  if (!confirmedHistory && current.source.timeMs - root.source.timeMs < riverHoldMs) return;

  const before = river.last;
  river.last = key;
  river.candidate = null;
  if (before === null) {
    if (sequence.length > 0) round.discardHistoryComplete = false;
    return;
  }
  let common = 0;
  while (common < before.length && common < key.length && before[common] === key[common]) common++;
  if (common !== before.length) {
    // The game removes the newest visible discard when it is claimed.
    // Replacing anything else could merge two different histories.
    if (common !== key.length || before.length - common !== 1) round.discardHistoryComplete = false;
    return;
  }
  for (const { position, tile } of sequence.slice(common)) {
    const id = `${round.id}/discard-${round.nextDiscard++}`;
    const turnId = position === 'bottom' ? round.turn?.id ?? null : null;
    round.timeline.push({ id, position, tile, source: root.source, ordering: 'observed', turnId });
    emit('discard', { turnId, discard: { id, position, tile, evidence: 'river', ordering: 'observed' } }, root);
    if (position === 'bottom') round.turn = null;
  }
}

function settlementIn(round, state) {
  const outcome = ['win', 'draw'].includes(state.settlement?.outcome) ? state.settlement.outcome : null;
  if (!outcome) return null;
  const role = state.settlement.roles?.bottom?.label;
  const selfResult = outcome !== 'win' ? null : role === '自摸' || role === '胡牌' ? 'win' : role === '放槍' ? 'loss' : null;
  const net = state.settlement.currencyDeltas?.bottom?.value;
  return {
    id: `${round.id}/settlement`, outcome,
    selfResult: selfResult ?? round.result?.selfResult ?? null,
    netDelta: Number.isSafeInteger(net) ? net : round.result?.netDelta ?? null,
  };
}

export function createPhaseTwoVision({ runId, matchId, mediaId, originalOffsetMs = 0, originalOffsetFrame = null, evidenceGapGraceMs = 0 }) {
  if (![runId, matchId, mediaId].every(value => typeof value === 'string' && value.trim()) ||
      !Number.isFinite(originalOffsetMs) || originalOffsetMs < 0 ||
      !(originalOffsetFrame === null || Number.isSafeInteger(originalOffsetFrame) && originalOffsetFrame >= 0)) {
    throw new TypeError('Provide run, match and media identifiers with valid original offsets.');
  }
  let previous = null;
  let round = null;
  let roundNumber = 0;
  let gap = null;
  let practiceGapSince = null;

  function push({ source: locator, observedAtMs, availableAtMs, geometry, observation }) {
    const source = {
      mediaId, timeMs: locator.timeMs, frameIndex: locator.frameIndex ?? null,
      originalTimeMs: locator.timeMs + originalOffsetMs,
      originalFrameIndex: locator.frameIndex == null || originalOffsetFrame === null ? null : locator.frameIndex + originalOffsetFrame,
      snapshotSequence: locator.snapshotSequence ?? null,
    };
    if (!observation?.state || !Array.isArray(observation.state.seats) || observation.state.seats.length !== positions.length ||
        !Array.isArray(observation.state.issues) || !(geometry && Number.isSafeInteger(geometry.width) &&
        Number.isSafeInteger(geometry.height) && geometry.width > 0 && geometry.height > 0 &&
        typeof geometry.version === 'string' && geometry.version.trim()) ||
        !Number.isFinite(source.timeMs) || source.timeMs < 0 ||
        !(source.frameIndex === null || Number.isSafeInteger(source.frameIndex) && source.frameIndex >= 0) ||
        !Number.isFinite(observedAtMs) || observedAtMs < 0 || !Number.isFinite(availableAtMs) || availableAtMs < observedAtMs) {
      throw new Error('Invalid live frame, source or presentation time.');
    }
    if (previous && (source.timeMs <= previous.source.timeMs || observedAtMs < previous.observedAtMs ||
        availableAtMs < previous.availableAtMs || source.frameIndex !== null && previous.source.frameIndex !== null &&
        source.frameIndex <= previous.source.frameIndex)) {
      throw new Error('Live frames must advance in presented source order. Restart the tracker after a seek.');
    }
    const state = observation.state;
    const current = { source, observedAtMs, availableAtMs };
    previous = current;
    const board = state.observation === 'table' && observation.signals?.gap !== true;
    const resultVisible = state.observation === 'settlement' && ['win', 'draw'].includes(state.settlement?.outcome);
    const confirmedHistory = observation.signals?.confirmedVisibleDiscards;
    const completeHistory = board && Array.isArray(confirmedHistory) && observation.signals.discardHistoryComplete === true;
    const wall = state.remainingTiles;
    const rows = state.seats.map((_, index) => riverAt(state, index));
    const empty = board && rows.every(row => row !== null && row.length === 0);
    const landed = rows.reduce((sum, row) => sum + (row?.length ?? 0), 0);
    const practice = board ? observation.signals?.practiceTable : null;
    if (round && observation.signals?.roundStartVisible === true) round.sawRoundStart = true;
    if (round?.settled && practice?.resumedAfterSettlement === true) round.practiceReentryAtMs = source.timeMs;
    const practiceReentry = round?.settled && round.practiceReentryAtMs !== null &&
      source.timeMs - round.practiceReentryAtMs <= practiceReentryWindowMs;
    // An interrupted view may miss both the start button and the empty river.
    // A recognized settlement followed by renewed public play still anchors a new round.
    const practiceFresh = practiceReentry &&
      confirmPracticeOpening(round, practice, source.timeMs, geometry.version, state.activeSeat);
    // A visible start prompt after settlement can corroborate a visibly empty
    // table even when the practice client's wall digits are unreadable.
    const explicitPracticeOpening = round?.sawRoundStart && practice && positions.includes(state.activeSeat) &&
      (empty || practice.riverCount === 0);
    const fresh = round && empty && (!practice || positions.includes(state.activeSeat)) &&
      ((Number.isSafeInteger(wall) && wall >= 55 &&
      (round.settled || round.wallAfterPlay !== null && wall - round.wallAfterPlay >= 12)) ||
      (wall === null && round.sawRoundStart));
    if (fresh) round.resetSinceMs ??= source.timeMs;
    else if (round) round.resetSinceMs = null;
    const firstFrameAlreadyHasDiscard = completeHistory && confirmedHistory.length > 0 && round?.settled &&
      (round.sawRoundStart || (practice && practiceReentry));
    if ((!round && (board || resultVisible)) || explicitPracticeOpening || firstFrameAlreadyHasDiscard || practiceFresh ||
        round && empty && practice?.openingAfterGap === true ||
        fresh && source.timeMs - round.resetSinceMs >= openingConfirmationMs) {
      const completeOpening = empty || explicitPracticeOpening || (completeHistory && (!practiceFresh || confirmedHistory.length > 0));
      round = createRound(++roundNumber, completeOpening);
      // The practice reader can witness an empty starting table and the
      // first flight even when no empty interactive frame was captured.
      if (completeHistory && completeOpening) round.orderedRiver.last = [];
    }
    if (round && board && landed >= 6 && Number.isSafeInteger(wall)) round.wallAfterPlay = wall;
    if (round && !round.settled && practice) {
      if (Number.isSafeInteger(practice.wall)) round.lastPracticeWall = practice.wall;
      if (Number.isSafeInteger(practice.riverCount)) round.lastPracticeRiverCount = practice.riverCount;
    }

    const output = [];
    function emit(type, payload, root = current) {
      output.push(readPhaseTwoObservation({
        schemaVersion: PHASE_TWO_SCHEMA_VERSION, type, runId, matchId,
        roundId: round?.id ?? null, turnId: type === 'table' ? round?.turn?.id ?? null : null,
        source: root.source, observedAtMs: root.observedAtMs, availableAtMs, geometry, ...payload,
      }));
    }

    const blocked = !board && !resultVisible;
    const transientPracticeGap = blocked && gap === false && evidenceGapGraceMs > 0;
    if (transientPracticeGap) practiceGapSince ??= source.timeMs;
    else practiceGapSince = null;
    const reportedGap = blocked && (!transientPracticeGap || source.timeMs - practiceGapSince >= evidenceGapGraceMs);
    if (gap !== reportedGap && (gap !== null || reportedGap)) emit('gap', { gap: { status: reportedGap ? 'open' : 'close' } });
    gap = reportedGap;
    if (round && blocked && !round.settled) {
      round.discardHistoryComplete = false;
      for (const river of round.rivers) {
        river.candidate = null;
        river.visible = null;
      }
      if (!round.orderedRiver.confirmedHistory) round.orderedRiver.last = null;
      round.orderedRiver.candidate = null;
      if (reportedGap) {
        round.ownMeldCount = null;
        round.ownCall = null;
      }
    }
    if (round && resultVisible) {
      round.practiceReentryAtMs = null;
      round.practiceOpening = null;
      if (!round.settled && Array.isArray(confirmedHistory)) {
        if (observation.signals.discardHistoryComplete === false) round.discardHistoryComplete = false;
        updateOrderedRiver(round, confirmedHistory, current, emit, true);
      }
      const result = settlementIn(round, state);
      if (result && JSON.stringify(result) !== JSON.stringify(round.result)) {
        emit('settlement', { settlement: result });
        round.result = result;
      }
      round.turn = null;
      round.settled = true;
    }
    if (round && board && !round.settled && !fresh) {
      if (Array.isArray(confirmedHistory)) {
        if (observation.signals.discardHistoryComplete === false) round.discardHistoryComplete = false;
        // The practice reader already reconciles the flight and landing.
        // Consuming its history and the raw flight detector would count twice.
        updateOrderedRiver(round, confirmedHistory, current, emit, true);
      } else {
        noteAnimation(round, observation, current, emit);
        if (observation.signals?.orderedVisibleDiscards !== undefined) {
          updateOrderedRiver(round, observation.signals.orderedVisibleDiscards, current, emit);
        } else {
          updateRivers(round, state, current, emit);
          if (observation.signals?.visibleRiverSlots) updateVisibleRivers(round, observation.signals.visibleRiverSlots,
            current, geometry.version, emit);
        }
      }
      noteOwnCall(round, observation, geometry, source.timeMs);
    }

    const visibleCall = board && !round?.settled && state.activeSeat === 'bottom' ? round?.ownCall : null;
    const turnSignal = round?.settled || fresh && round?.resetSinceMs !== null
      ? { canDiscard: null, candidateSlots: null }
      : ownTurnSignal(state, observation, geometry, visibleCall);
    if (round && !round.settled) {
      const activeChanged = positions.includes(state.activeSeat) && state.activeSeat !== 'bottom';
      if (activeChanged || state.discardAnimation?.position === 'bottom') round.turn = null;
      if (turnSignal.canDiscard === true && !round.turn) {
        // A source can prove current discard controls without a displayed clock.
        const deadlineAtMs = observation.signals?.observedLocalDiscardWindow === true ? observedAtMs + 5000 : null;
        round.turn = { id: `${round.id}/turn-${++round.turnNumber}`, eligibleSinceMs: observedAtMs, deadlineAtMs };
      }
      if (turnSignal.canDiscard === true && Number.isSafeInteger(state.countdownSeconds) && state.countdownSeconds >= 0) {
        // A whole displayed second may already be partly consumed. Use its lower bound.
        const lowerBound = observedAtMs + Math.max(0, state.countdownSeconds - 1) * 1000;
        round.turn.deadlineAtMs = Math.min(round.turn.deadlineAtMs ?? Infinity, lowerBound);
      }
    }
    const declaredTenpai = state.seats?.find(seat => seat.position === 'bottom')?.declaredTenpai ?? null;
    const turn = {
      selfSeat: 'bottom', activeSeat: board && positions.includes(state.activeSeat) ? state.activeSeat : null,
      ...turnSignal, eligibleSinceMs: round?.turn?.eligibleSinceMs ?? null,
      deadlineAtMs: round?.turn?.deadlineAtMs ?? null,
      countdownSeconds: board && Number.isSafeInteger(state.countdownSeconds) && state.countdownSeconds >= 0 ? state.countdownSeconds : null,
      precedingCall: visibleCall?.result ?? null,
      precedingCallUnknownReason: visibleCall?.unknownReason ?? null,
      declaredTenpai,
      declaredTenpaiUnknownReason: declaredTenpai === null ? 'no-confirmed-declaration-marker' : null,
    };
    const discardHistory = (round?.timeline ?? []).map(action => ({
      id: action.id, position: action.position, tile: action.tile, source: action.source,
      ordering: action.ordering, turnId: action.turnId,
    }));
    emit('table', { state: { ...state, discardHistory, discardHistoryComplete: round?.discardHistoryComplete ?? false }, turn });
    return output;
  }

  return { push };
}
