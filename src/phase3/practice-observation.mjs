import { readTaiwanWallCount } from '../phase1/majiang-taiwan-board.mjs';
import { readPracticeActiveSeat, readPracticeRack, readPracticeSettlement } from './practice-board.mjs';
import { createPracticeRiverTracker } from './practice-river.mjs';
import { readPracticeWallCount } from './practice-wall.mjs';
import { locateSimulatorControls } from './simulator-controls.mjs';

const seats = ['bottom', 'left', 'top', 'right'];
const interactiveTable = new Set(['table', 'claim', 'variants', 'win-choice']);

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
  let settled = false;

  return frame => {
    const pixels = { width: frame.width, height: frame.height, rgb: frame.rgb ?? frame.data,
      observedAtMs: frame.observedAtMs };
    const view = locateSimulatorControls(pixels);
    const table = interactiveTable.has(view.family);
    const board = view.board;
    const settlement = view.family === 'settlement' ? readPracticeSettlement(pixels, board, view.controls) : null;
    const drawOverlay = settlement?.outcome === 'draw';
    const activeSeat = table || drawOverlay ? readPracticeActiveSeat(pixels, board) : null;
    const roundStartVisible = view.family === 'start' && view.controls.some(control =>
      control.action === 'start' && control.state === 'enabled');
    if (roundStartVisible || settled && table) river.reset();
    if (settlement) settled = true;
    else if (table) settled = false;

    const visibleMelds = table ? readMelds?.(pixels, board) : null;
    const ownMelds = visibleMelds?.bottom?.melds;
    const ownRack = table ? readPracticeRack(pixels, board, { meldCount: ownMelds?.length ?? 0 }) : null;
    const observedWall = table ? readPracticeWallCount(pixels, board) : null;
    const observedRiver = table || drawOverlay ? river.observe(pixels, board, activeSeat, { drawOverlay, observedWall }) : null;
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
    const geometry = board ? [board.x, board.y, board.width, board.height] : null;
    return {
      view,
      river: observedRiver?.faces ?? null,
      observation: {
        state: { observation: settlement ? 'settlement' : table ? 'table' : 'unknown', activeSeat,
          turnDirection, countdownSeconds: null, remainingTiles: wall, settlement,
          actionPrompts: prompt ? { visible: true } : null, seats: hands, issues: hands.flatMap(noteIssues) },
        handSlots: ownRack?.slots ?? null,
        signals: { boardVisible: table, gap: !table && !settlement, discardEligibilityUnknown: !ready,
          observedLocalDiscardWindow: ready, roundStartVisible, orderedVisibleDiscards: observedRiver?.ordered ?? null,
          ...(Array.isArray(observedRiver?.history) && { confirmedVisibleDiscards: observedRiver.history,
            discardHistoryComplete: observedRiver.historyComplete === true }),
          ...(observedRiver?.animation && { discardAnimation: observedRiver.animation }) },
        evidence: { profile: 'majiang-taiwan-practice', recognitionRevision: 1, tableBounds: geometry },
      },
    };
  };
}
