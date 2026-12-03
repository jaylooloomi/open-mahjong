import { readTaiwanWallCount } from '../phase1/majiang-taiwan-board.mjs';
import { readPracticeActiveSeat, readPracticeRack, readPracticeRiver, readPracticeSettlement } from './practice-board.mjs';
import { createPracticeRiverTracker } from './practice-river.mjs';
import { readPracticeWallCount } from './practice-wall.mjs';
import { locateSimulatorControls } from './simulator-controls.mjs';

const seats = ['bottom', 'left', 'top', 'right'];
const interactiveTable = new Set(['table', 'claim', 'variants', 'win-choice']);
const adjacentRackLimitMs = 1250;
const pendingDiscardLimitMs = 1000;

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

export function createPracticeObservationReader({ turnDirection = 'counterclockwise', readMelds } = {}) {
  const river = createPracticeRiverTracker(undefined, turnDirection);
  const readRackChange = createRackChangeReader(turnDirection);
  let afterSettlement = null;
  let lastFrameTime;
  let lastVisibleRiverSize = 0;
  let interruptedOpening;
  let showingStart = false;
  let lastPublicGroups = null;

  return frame => {
    const pixels = { width: frame.width, height: frame.height, rgb: frame.rgb ?? frame.data,
      observedAtMs: frame.observedAtMs };
    const view = locateSimulatorControls(pixels);
    const table = interactiveTable.has(view.family);
    const board = view.board;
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
    showingStart = roundStartVisible;
    if (roundStartVisible || resumedAfterSettlement || settlement) {
      interruptedOpening = null;
      lastVisibleRiverSize = 0;
    }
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
        }
      }
    }
    const currentPublicGroups = seats.every(position => knownPublicGroups(visibleMelds?.[position]))
      ? JSON.stringify(seats.map(position => [visibleMelds[position].melds, visibleMelds[position].flowers])) : null;
    const sameVisiblePublicGroups = currentPublicGroups !== null && currentPublicGroups === lastPublicGroups;
    lastPublicGroups = currentPublicGroups;
    const ownMelds = visibleMelds?.bottom?.melds;
    const ownRack = table ? readPracticeRack(pixels, board, { meldCount: ownMelds?.length ?? 0 }) : null;
    const ownRackChange = readRackChange({ observedAtMs: frame.observedAtMs, geometry, layout: frame.geometry?.version,
      activeSeat, rack: ownRack, exposed: visibleMelds?.bottom });
    const observedWall = table ? readPracticeWallCount(pixels, board) : null;
    const observedRiver = table || drawOverlay
      ? river.observe(pixels, board, activeSeat, { drawOverlay, observedWall, ownRackChange, sameVisiblePublicGroups,
        ownDiscardPrompt: ownRack?.ready === true }) : null;
    const visibleRiverFaces = table && observedRiver?.fullyObserved ? observedRiver.faces : null;
    if (visibleRiverFaces) lastVisibleRiverSize = visibleRiverFaces.length;
    const wall = table ? observedWall ?? readTaiwanWallCount(pixels, board) : null;
    const hands = seats.map(position => {
      const isOwn = position === 'bottom';
      const hand = isOwn && ownRack?.slots.length ? ownRack.slots.map(slot => slot.tile) : null;
      const decodedMelds = visibleMelds?.[position]?.melds;
      const melds = Array.isArray(decodedMelds) && decodedMelds.every(group => Array.isArray(group) && group.every(Boolean))
        ? decodedMelds : hand?.length >= 16 ? [] : null;
      const seenDiscards = observedRiver?.ordered?.filter(entry => entry.position === position).map(entry => entry.tile) ?? null;
      return { position, hand, concealedCount: hand?.length ?? null,
        discards: seenDiscards, melds, flowers: visibleMelds?.[position]?.flowers ?? (isOwn ? ownRack?.flowers : null) ?? null };
    });
    const prompt = table && view.family !== 'table';
    const ready = ownRack?.ready === true && !prompt && observedRiver?.animation?.position !== 'bottom';
    return {
      view,
      river: observedRiver?.faces ?? null,
      observation: {
        state: { observation: settlement ? 'settlement' : table ? 'table' : 'unknown', activeSeat,
          turnDirection, countdownSeconds: null, remainingTiles: wall, settlement, visibleRiverFaces,
          actionPrompts: prompt ? { visible: true } : null, seats: hands, issues: hands.flatMap(noteIssues) },
        handSlots: ownRack?.slots ?? null,
        signals: { boardVisible: table, gap: !table && !settlement, discardEligibilityUnknown: !ready,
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
