import { locateTaiwanWebBoard, readTaiwanWebBoard } from './majiang-taiwan-board.mjs';
import { matchMajiangTaiwanTile, readMajiangTaiwanRack } from './majiang-taiwan-tiles.mjs';

const positions = ['bottom', 'left', 'top', 'right'];

export function recognizeMajiangTaiwanFrame(frame) {
  const geometry = locateTaiwanWebBoard(frame);
  if (!geometry) return null;
  const table = readTaiwanWebBoard(frame, geometry, matchMajiangTaiwanTile);
  const rack = table.observation === 'table' ? readMajiangTaiwanRack(frame, geometry) : null;
  const handSlots = rack?.slots ?? null;
  const hand = handSlots?.map(slot => slot.tile) ?? null;
  const eligible = table.observation === 'table' && table.ownEligible === true && table.activeSeat === 'bottom';
  const issues = [];
  const seats = positions.map((position, index) => {
    const own = position === 'bottom';
    const discards = table.rows?.[position] ?? null;
    const prefix = `/seats/${index}`;
    const completeRiver = Array.isArray(discards) && discards.every(tile => tile !== null);
    if (!completeRiver) issues.push({ path: `${prefix}/discards`, reason: 'unknown' });
    if (!own || hand === null) issues.push({ path: `${prefix}/hand`, reason: own ? 'unknown' : 'hidden' });
    if (own) hand?.forEach((tile, slot) => {
      if (tile === null) issues.push({ path: `${prefix}/hand/${slot}`, reason: 'unknown' });
    });
    return { position, hand: own ? hand : null, concealedCount: own ? hand?.length ?? null : null,
      flowers: own ? rack?.flowers ?? null : null, melds: own ? rack?.melds ?? (hand?.length === 17 ? [] : null) : null,
      ...(own && table.ownDeclaredTenpai && { declaredTenpai: true }),
      discards, ...(!completeRiver && Array.isArray(discards) && { visibleDiscards: discards.filter(Boolean) }) };
  });
  const { x, y, width, height } = geometry;
  const state = { observation: table.observation, activeSeat: table.activeSeat ?? null, countdownSeconds: null,
    turnDirection: geometry.turnDirection,
    remainingTiles: table.remainingTiles ?? null, actionPrompts: table.actionPrompts ?? null,
    settlement: table.settlement ?? null, seats, issues };
  return { state, handSlots, signals: { boardVisible: state.observation === 'table',
    gap: state.observation === 'unknown', discardEligibilityUnknown: !eligible, observedLocalDiscardWindow: eligible,
    discardEligibilityPartial: table.ownEligibility === 'partial',
    orderedVisibleDiscards: table.orderedDiscards ?? null },
  evidence: { profile: 'majiang-taiwan-fixture-v1', recognitionRevision: 1, tableBounds: [x, y, width, height] } };
}
