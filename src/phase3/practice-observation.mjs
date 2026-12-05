import { readTaiwanWallCount } from '../phase1/majiang-taiwan-board.mjs';
import { nextSeatOf } from '../phase2/phase2-strategy-rules.mjs';
import { readPracticeActiveSeat, readPracticeRack, readPracticeRiver, readPracticeSettlement,
  readPracticeWinnerRack } from './practice-board.mjs';
import { createPracticeRiverTracker } from './practice-river.mjs';
import { readPracticeWallCount } from './practice-wall.mjs';
import { confirmsSimulatorBoardRim, locateSimulatorControls } from './simulator-controls.mjs';
import { classifyVisibleGroup } from '../shared/rules-tw16.mjs';

const seats = ['bottom', 'left', 'top', 'right'];
const interactiveTable = new Set(['table', 'claim', 'variants', 'win-choice']);
const adjacentRackLimitMs = 1250;
const pendingDiscardLimitMs = 1000;
const isBackedKong = group => group?.length === 4 && group.every(slot => slot.backed);

export function observedOwnKong(before, hand, groups) {
  if (!before || !hand?.every(Boolean) || !Array.isArray(groups) ||
      hand.length + 3 * groups.length !== 17) return null;
  const changed = groups.flatMap((group, index) =>
    group.length === 4 && before.groups[index]?.length !== 4 ? [index] : []);
  if (changed.length !== 1) return null;
  const index = changed[0];
  const previous = before.groups[index];
  if (groups.length !== before.groups.length + Number(!previous) ||
      previous && (previous.length !== 3 || !previous[0] || !previous.every(tile => tile === previous[0]))) return null;
  if (!before.groups.every((group, i) => i === index || group.length === groups[i]?.length &&
      group.every((tile, slot) => tile === groups[i][slot] || groups[i][slot] === null))) return null;
  const removed = before.hand.slice();
  let drawn = 0;
  for (const tile of hand) {
    const slot = removed.indexOf(tile);
    if (slot < 0) drawn++;
    else removed.splice(slot, 1);
  }
  const tile = removed[0];
  if (drawn !== 1 || removed.length !== (previous ? 1 : 4) || !tile ||
      !removed.every(face => face === tile) || (previous && previous[0] !== tile) ||
      !groups[index].every(face => face === null || face === tile)) return null;
  return { index, tile, kongKind: previous ? 'added' : 'concealed' };
}

export function observedAutomaticOwnKong(before, hand, groups, slots) {
  if (!before || !hand?.every(Boolean) || !Array.isArray(groups) ||
      before.hand.length + 3 * before.groups.length !== 16 ||
      hand.length + 3 * groups.length !== 16 || groups.length !== before.groups.length + 1) return null;
  const indices = slots?.flatMap((group, index) => isBackedKong(group) ? [index] : []) ?? [];
  const changed = indices.filter(index =>
    before.groups.every((group, previousIndex) =>
      group.join() === groups[previousIndex + Number(previousIndex >= index)]?.join()));
  if (changed.length !== 1) return null;

  const removed = before.hand.slice();
  for (const tile of hand) {
    const index = removed.indexOf(tile);
    if (index >= 0) removed.splice(index, 1);
  }
  const tile = removed.find(face => removed.filter(other => other === face).length >= 3);
  if (!tile || removed.length > 5 || removed.filter(face => face !== tile).length > 1) return null;
  return { index: changed[0], tile, kongKind: 'concealed' };
}

export function resolveOwnKongControl(view, activeSeat, own) {
  if (view.family !== 'variants' || activeSeat !== 'bottom' || !Array.isArray(own?.melds) ||
      own.hand?.length + 3 * own.melds.length !== 17 || own.hand.some(tile => !tile)) return view;
  const controls = view.controls.filter(control => control.action === 'claim-variant');
  if (controls.length !== 1 || !/^(暗槓|補槓) /u.test(controls[0].label ?? '')) return view;
  const suits = { m: '萬', p: '筒', s: '條' };
  const honors = { E: '東', S: '南', W: '西', N: '北', C: '中', F: '發', P: '白' };
  const options = [...new Set(own.hand)].flatMap(tile => {
    const copies = own.hand.filter(face => face === tile).length;
    const added = copies === 1 && own.melds.some(group => group.length === 3 && group.every(face => face === tile));
    const name = honors[tile] ?? (suits[tile[1]] && tile[0] + suits[tile[1]]);
    return name && (copies === 4 || added) ? [`${added ? '補槓' : '暗槓'} ${name}`] : [];
  });
  if (options.length !== 1) return view;
  return { ...view, controls: view.controls.map(control => control === controls[0] ? { ...control, label: options[0] } : control) };
}

function knownPublicGroups(exposure) {
  return Array.isArray(exposure?.melds) && exposure.melds.every(group => Array.isArray(group) && group.every(Boolean)) &&
    Array.isArray(exposure.flowers) && exposure.flowers.every(Boolean);
}

function addedTile(smaller, larger) {
  if (larger.length !== smaller.length + 1) return null;
  const firstDifference = smaller.findIndex((tile, index) => tile !== larger[index]);
  if (firstDifference === -1) return larger.at(-1);
  return smaller.slice(firstDifference).every((tile, index) => tile === larger[firstDifference + index + 1])
    ? larger[firstDifference] : null;
}

function createRackChangeReader(turnDirection) {
  const precedingSeat = turnDirection === 'clockwise' ? 'right' : 'left';
  let previous = null;
  let pendingDiscard = null;

  return ({ observedAtMs, geometry, layout, activeSeat, rack, exposed }) => {
    const tiles = rack?.slots.map(slot => slot.tile).sort();
    const melds = exposed?.melds;
    const flowers = exposed?.flowers;
    // Rack size and a single tile change are evidence only when the entire
    // rack and its unchanged public groups are readable.
    const known = geometry && Number.isFinite(observedAtMs) && tiles?.length && tiles.every(Boolean) &&
      knownPublicGroups(exposed);
    const current = known ? { observedAtMs, activeSeat, geometry: JSON.stringify([geometry, layout]),
      exposures: JSON.stringify([melds, flowers]), tiles } : null;
    const prior = previous;
    previous = current;
    if (!current || !prior || current.geometry !== prior.geometry || current.exposures !== prior.exposures ||
        observedAtMs <= prior.observedAtMs || observedAtMs - prior.observedAtMs > adjacentRackLimitMs) {
      pendingDiscard = null;
      return null;
    }
    const drawnSize = 17 - melds.length * 3;
    const staysLocal = activeSeat === 'bottom' || activeSeat === null;
    if (!staysLocal || observedAtMs - (pendingDiscard?.observedAtMs ?? observedAtMs) > pendingDiscardLimitMs ||
        tiles.length !== prior.tiles.length || tiles.some((tile, index) => tile !== prior.tiles[index])) pendingDiscard = null;
    if (staysLocal && prior.activeSeat === 'bottom' && prior.tiles.length === drawnSize) {
      const tile = addedTile(tiles, prior.tiles);
      if (tile) pendingDiscard = { kind: 'discard', tile, observedAtMs };
    }
    if (prior.activeSeat === precedingSeat && activeSeat === 'bottom' && tiles.length === drawnSize && addedTile(prior.tiles, tiles))
      return { kind: 'draw' };
    return pendingDiscard;
  };
}

function noteIssues(seat, index) {
  const issues = [];
  for (const field of ['hand', 'discards', 'melds']) {
    if (seat[field] === null) issues.push({ path: `/seats/${index}/${field}`, reason: seat.position !== 'bottom' && field === 'hand'
      ? 'hidden' : 'unknown' });
  }
  seat.hand?.forEach((tile, slot) => {
    if (tile === null) issues.push({ path: `/seats/${index}/hand/${slot}`, reason: 'unknown' });
  });
  return issues;
}

export function createPracticeObservationReader({ turnDirection = 'counterclockwise', readMelds, discardConfirmationFrames = 3 } = {}) {
  const river = createPracticeRiverTracker(undefined, turnDirection, discardConfirmationFrames);
  const readRackChange = createRackChangeReader(turnDirection);
  let afterSettlement = null;
  let showingStart = false;
  let lastPublicGroups = null;
  let lastPublicShapes = null;
  let priorMelds = new Map();
  let priorRiver;
  let lastFrameTime;
  let lastVisibleRiverSize = 0;
  let interruptedOpening;
  const resolvedPungs = new Map();
  const resolvedChows = new Map();
  const resolvedOwnKongs = new Map();
  let ownKongOffer;
  let ownKongRack;
  let lastBoard;
  let lastGeometry;

  return frame => {
    const pixels = { width: frame.width, height: frame.height, rgb: frame.rgb ?? frame.data,
      observedAtMs: frame.observedAtMs };
    const version = frame.geometry?.version;
    if (lastGeometry !== version) lastBoard = undefined;
    lastGeometry = version;
    const expected = lastBoard ?? { x: 0, y: 0, width: frame.width, height: frame.height };
    let view = locateSimulatorControls(pixels);
    if (!view.board && confirmsSimulatorBoardRim(pixels, expected)) {
      view = locateSimulatorControls(pixels, { board: expected });
    }
    if (view.board) lastBoard = view.board;
    const table = interactiveTable.has(view.family);
    const board = view.board;
    const winnerReveal = table && readPracticeWinnerRack(pixels, board) !== null;
    const geometry = board ? [board.x, board.y, board.width, board.height] : null;
    const settlement = view.family === 'settlement' ? readPracticeSettlement(pixels, board, view.controls) : null;
    const drawOverlay = settlement?.outcome === 'draw';
    const activeSeat = table || drawOverlay ? readPracticeActiveSeat(pixels, board) : null;
    const time = frame.observedAtMs;
    if (time - lastFrameTime >= 1500 && lastVisibleRiverSize >= 6) {
      interruptedOpening = { until: time + 1500, emptyFrames: 0 };
    }
    lastFrameTime = time;
    const roundStartVisible = view.family === 'start' && view.controls.some(control =>
      control.action === 'start' && control.state === 'enabled');
    const resumedAfterSettlement = table && afterSettlement !== null;
    if (roundStartVisible && !showingStart) {
      const visibleEmptyRiver = readPracticeRiver(pixels, board).settled?.length === 0;
      river.reset({ visibleEmptyRiver });
      if (afterSettlement) afterSettlement.riverReset = true;
    } else if (resumedAfterSettlement && !afterSettlement.riverReset) river.reset();
    if (roundStartVisible || resumedAfterSettlement || settlement) {
      lastPublicShapes = null;
      priorRiver = undefined;
      interruptedOpening = null;
      lastVisibleRiverSize = 0;
      resolvedPungs.clear();
      resolvedChows.clear();
      resolvedOwnKongs.clear();
      ownKongOffer = null;
      ownKongRack = null;
      priorMelds = new Map();
    }
    showingStart = roundStartVisible;
    if (settlement) afterSettlement = { riverReset: false };
    else if (table) afterSettlement = null;

    const visibleMelds = table ? readMelds?.(pixels, board) : null;
    let openingAfterGap = false;
    if (interruptedOpening) {
      if (time > interruptedOpening.until || activeSeat) interruptedOpening = null;
      else if (!table) interruptedOpening.emptyFrames = 0;
      else {
        const clear = seats.every(position => visibleMelds?.[position]?.melds?.length === 0) &&
          readPracticeRiver(pixels, board).settled?.length === 0;
        interruptedOpening.emptyFrames = clear ? interruptedOpening.emptyFrames + 1 : 0;
        if (interruptedOpening.emptyFrames >= 2) {
          openingAfterGap = true;
          interruptedOpening = null;
          river.reset({ visibleEmptyRiver: true });
          priorRiver = undefined;
          priorMelds.clear();
          resolvedPungs.clear();
          resolvedChows.clear();
          resolvedOwnKongs.clear();
          ownKongOffer = null;
          ownKongRack = null;
        }
      }
    }
    const newClaims = [];
    for (const position of seats) {
      const current = visibleMelds?.[position]?.melds;
      if (!visibleMelds?.[position]?.meldCountReliable || !Array.isArray(current)) continue;
      const previous = priorMelds.get(position);
      if (previous && current.length === previous.length + 1 && current.at(-1).every(Boolean) &&
          previous.every((group, index) => group.join() === current[index].join())) {
        newClaims.push({ position, tiles: current.at(-1) });
      }
      priorMelds.set(position, current);
    }
    const currentPublicGroups = seats.every(position => knownPublicGroups(visibleMelds?.[position]))
      ? seats.map(position => [visibleMelds[position].melds, visibleMelds[position].flowers]) : null;
    const sameVisiblePublicGroups = currentPublicGroups !== null &&
      JSON.stringify(currentPublicGroups) === JSON.stringify(lastPublicGroups);
    const publicShapes = seats.every(position => visibleMelds?.[position]?.meldCountReliable &&
      visibleMelds[position].flowerCountReliable) ? JSON.stringify(seats.map(position => {
      const exposure = visibleMelds[position];
      return [exposure.melds, exposure.flowers, exposure.meldSlots?.map(group => group.map(slot => slot.backed))];
    })) : null;
    const samePublicShapes = publicShapes !== null && publicShapes === lastPublicShapes;
    lastPublicShapes = publicShapes;
    const actor = seats.indexOf(activeSeat);
    const onlyActorAddedFlowers = actor >= 0 && currentPublicGroups && lastPublicGroups &&
      currentPublicGroups.every(([melds, flowers], index) => {
        const [beforeMelds, beforeFlowers] = lastPublicGroups[index];
        return JSON.stringify(melds) === JSON.stringify(beforeMelds) &&
          (index === actor ? beforeFlowers.every(tile => flowers.includes(tile))
            : JSON.stringify(flowers) === JSON.stringify(beforeFlowers));
      });
    const addedFlowers = onlyActorAddedFlowers
      ? currentPublicGroups[actor][1].length - lastPublicGroups[actor][1].length : 0;
    lastPublicGroups = currentPublicGroups;
    const ownMelds = visibleMelds?.bottom?.melds;
    const ownRack = table ? readPracticeRack(pixels, board, { meldCount: ownMelds?.length ?? 0 }) : null;
    const ownRackChange = readRackChange({ observedAtMs: frame.observedAtMs, geometry, layout: frame.geometry?.version,
      activeSeat, rack: ownRack, exposed: visibleMelds?.bottom });
    const observedWall = table ? readPracticeWallCount(pixels, board) : null;
    const claimPrompt = view.family === 'claim' && view.controls.some(control =>
      control.state === 'enabled' && ['chi', 'peng', 'kong'].includes(control.action));
    const observedRiver = table || drawOverlay
      ? river.observe(pixels, board, activeSeat, { drawOverlay, observedWall, ownRackChange, sameVisiblePublicGroups,
        samePublicShapes, addedFlowers, newClaims, claimPrompt,
        ownDiscardPrompt: ownRack?.ready === true })
      : settlement?.outcome === 'win' ? river.finishWin(frame.observedAtMs, settlement.winner) : null;
    const riverFaces = observedRiver?.fullyObserved ? observedRiver.faces : null;
    const lastDiscard = observedRiver?.history.at(-1);
    const activeGroups = visibleMelds?.[activeSeat]?.melds;
    const activeGroup = activeGroups?.at(-1);
    if (table && activeSeat && lastDiscard?.position && priorRiver?.faces.at(-1) === lastDiscard.tile &&
        Number.isInteger(observedWall) && observedWall === priorRiver.wall &&
        frame.observedAtMs - priorRiver.time <= adjacentRackLimitMs &&
        nextSeatOf(lastDiscard.position, turnDirection) === activeSeat &&
        priorRiver.counts[activeSeat] === activeGroups?.length - 1 &&
        activeGroup?.length === 3 && activeGroup[1] === null && activeGroup[0] && activeGroup[2]) {
      const group = [activeGroup[0], lastDiscard.tile, activeGroup[2]];
      if (classifyVisibleGroup(group) === 'chi') {
        resolvedChows.set(activeSeat + '/' + (activeGroups.length - 1), group);
      }
    }
    if (table && riverFaces && priorRiver && priorRiver.faces.length === riverFaces.length + 1 &&
        riverFaces.every((tile, index) => tile === priorRiver.faces[index])) {
      const claimed = priorRiver.faces.at(-1);
      const discard = observedRiver.history.at(-1);
      const groups = visibleMelds?.[activeSeat]?.melds;
      const last = groups?.at(-1);
      if (claimed && discard?.tile === claimed && discard.position !== activeSeat &&
          activeSeat && priorRiver.counts[activeSeat] === groups?.length - 1 &&
          last?.length === 3 && last.includes(null) && last.every(tile => tile === null || tile === claimed) &&
          (last.includes(claimed) || nextSeatOf(discard.position, turnDirection) !== activeSeat)) {
        resolvedPungs.set(activeSeat, { index: groups.length - 1, tile: claimed });
      }
    }
    if (table && riverFaces) {
      priorRiver = { faces: riverFaces, wall: observedWall, time: frame.observedAtMs, counts: Object.fromEntries(seats.map(position =>
        [position, visibleMelds?.[position]?.melds?.length])) };
    }
    const visibleRiverFaces = table && observedRiver?.fullyObserved ? observedRiver.faces : null;
    if (visibleRiverFaces) lastVisibleRiverSize = visibleRiverFaces.length;
    const wall = table ? observedWall ?? readTaiwanWallCount(pixels, board) : null;
    let confirmedOwnKong = null;
    const observedOpponentMelds = {};
    const hands = seats.map(position => {
      const isOwn = position === 'bottom';
      const hand = isOwn && ownRack?.slots.length ? ownRack.slots.map(slot => slot.tile) : null;
      if (isOwn && activeSeat === 'bottom') {
        const timeSinceOffer = time - (ownKongOffer?.time ?? -Infinity);
        const offeredKong = ownKongOffer?.layout === frame.geometry?.version && timeSinceOffer <= 6000
          ? observedOwnKong(ownKongOffer, hand, ownMelds) : null;
        // The autoplay turn can draw, kong and discard between captures. A
        // newly concealed group and the two complete racks still prove the
        // kong when three or four equal faces disappeared, plus at most
        // one distinct face discarded on that turn.
        const adjacentRack = ownKongRack?.layout === frame.geometry?.version &&
          time - ownKongRack?.time <= adjacentRackLimitMs;
        const kong = offeredKong ?? (adjacentRack ?
          observedAutomaticOwnKong(ownKongRack, hand, ownMelds, visibleMelds?.bottom?.meldSlots) : null);
        if (kong) {
          confirmedOwnKong = kong;
          resolvedOwnKongs.set(kong.index, kong.tile);
          ownKongOffer = null;
          ownKongRack = null;
        }
        if (hand?.every(Boolean) && ownMelds?.every(group => group.every(Boolean)) &&
            hand.length + 3 * ownMelds.length === 17 &&
            view.controls.some(control => control.state === 'enabled' &&
              (control.action === 'kong' || /^(暗槓|補槓) /u.test(control.label ?? '') ||
                view.family === 'variants' && control.action === 'back'))) {
          ownKongOffer = { hand, groups: ownMelds, time, layout: frame.geometry?.version };
        }
      } else if (isOwn && activeSeat) ownKongOffer = null;
      const resolved = resolvedPungs.get(position);
      const decodedMelds = visibleMelds?.[position]?.melds?.map((group, index) => {
        const kong = isOwn && resolvedOwnKongs.get(index);
        if (kong && group.length === 4 && group.every(tile => tile === null || tile === kong)) return Array(4).fill(kong);
        const chow = resolvedChows.get(position + '/' + index);
        if (chow && group.length === 3 && group.every((tile, slot) => tile === null || tile === chow[slot])) return chow;
        return resolved?.index === index && group.length === 3 && group.every(tile => tile === null || tile === resolved.tile)
          ? Array(3).fill(resolved.tile) : group;
      });
      const melds = Array.isArray(decodedMelds) && decodedMelds.every(group => Array.isArray(group) && group.every(Boolean))
        ? decodedMelds : hand?.length >= 16 ? [] : null;
      if (isOwn && hand?.every(Boolean) && decodedMelds?.every(group => group.every(Boolean)) &&
          hand.length + 3 * decodedMelds.length === 16) {
        ownKongRack = { hand, groups: decodedMelds, time, layout: frame.geometry?.version };
      }
      if (!isOwn && decodedMelds) {
        const visibleGroups = decodedMelds.filter((_, index) => !isBackedKong(visibleMelds[position].meldSlots?.[index]));
        if (visibleMelds[position].meldCountReliable) observedOpponentMelds[position] = visibleGroups;
      }
      const seenDiscards = observedRiver?.ordered?.filter(entry => entry.position === position).map(entry => entry.tile) ?? null;
      return { position, hand, concealedCount: hand?.length ?? null,
        discards: seenDiscards, melds, flowers: visibleMelds?.[position]?.flowers ?? (isOwn ? ownRack?.flowers : null) ?? null };
    });
    const prompt = table && view.family !== 'table';
    const slots = ownRack?.slots;
    const last = slots?.at(-1);
    const previous = slots?.at(-2);
    const selfDrawPrompt = view.controls.some(control => control.label === '自摸' && control.state === 'enabled');
    // The win prompt replaces the normal discard prompt.
    const completeWinRack = selfDrawPrompt && Array.isArray(ownMelds) &&
      slots?.length + 3 * ownMelds.length === 17 && slots.every(slot => slot.tile !== null);
    const ownDraw = (ownRack?.ready || completeWinRack) && previous &&
      last.bounds[0] > previous.bounds[0] + previous.bounds[2]
      ? last.tile : null;
    const ready = ownRack?.ready === true && !prompt && observedRiver?.animation?.position !== 'bottom';
    return {
      view: resolveOwnKongControl(view, activeSeat, hands.find(seat => seat.position === 'bottom')),
      river: observedRiver?.faces ?? null, ownDraw, confirmedOwnKong, observedOpponentMelds, winnerReveal,
      concealedOpponentKongs: Object.fromEntries(seats.filter(position => position !== 'bottom').map(position => [
        position, visibleMelds?.[position]?.meldCountReliable
          ? visibleMelds[position].meldSlots.flatMap((group, index) =>
            isBackedKong(group) ? [index] : []) : null,
      ])),
      observation: {
        state: { observation: settlement ? 'settlement' : table ? 'table' : 'unknown', activeSeat,
          turnDirection, countdownSeconds: null, remainingTiles: wall, settlement, visibleRiverFaces,
          actionPrompts: prompt ? { visible: true } : null, seats: hands, issues: hands.flatMap(noteIssues) },
        handSlots: ownRack?.slots ?? null,
        signals: { boardVisible: table, gap: !table && !settlement, discardEligibilityUnknown: !ready,
          confirmedOwnKong,
          observedLocalDiscardWindow: ready, roundStartVisible, orderedVisibleDiscards: observedRiver?.ordered ?? null,
          ...(table && { practiceTable: { resumedAfterSettlement, openingAfterGap, wall: observedWall,
            riverCount: observedRiver?.faces?.length ?? null } }),
          ...(Array.isArray(observedRiver?.history) && { confirmedVisibleDiscards: observedRiver.history,
            discardHistoryComplete: observedRiver.historyComplete === true }),
          ...(observedRiver?.animation && { discardAnimation: observedRiver.animation }) },
        evidence: { profile: 'majiang-taiwan-practice', recognitionRevision: 1, tableBounds: geometry },
      },
    };
  };
}
