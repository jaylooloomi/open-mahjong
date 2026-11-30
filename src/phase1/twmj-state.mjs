import { locateTwmjFrame, matchTwmjTile, readTwmjHand } from './twmj-layout.mjs';
import { readTwmjRivers } from './twmj-rivers.mjs';

const positions = ['bottom', 'left', 'top', 'right'];

function readActionPrompt(frame) {
  const luminousGreen = (r, g, b) => g > 170 && g > r + 45 && g > b + 45;
  const white = (r, g, b) => Math.min(r, g, b) > 190;
  let greenCount = 0;
  let whiteCount = 0;
  for (let y = 554; y < 602; y += 3) {
    for (let x = 781; x < 862; x += 3) {
      greenCount += Number(frame.pixel(x, y, luminousGreen));
      whiteCount += Number(frame.pixel(x, y, white));
    }
  }
  if (greenCount < 28 || whiteCount < 32 || whiteCount > 180) return null;
  return { visible: true, labels: null, bounds: frame.bounds(767, 545, 109, 70) };
}

export function recognizeTwmjFrame(input) {
  const frame = locateTwmjFrame(input);
  if (!frame) return null;
  const handSlots = readTwmjHand(frame);
  const rivers = readTwmjRivers(frame, matchTwmjTile);
  const issues = [];
  const seats = positions.map((position, index) => {
    const bottom = position === 'bottom';
    const { discards } = rivers[position];
    const hand = bottom ? handSlots?.map(slot => slot.tile) ?? null : null;
    const prefix = `/seats/${index}`;
    if (hand === null) issues.push({ path: `${prefix}/hand`, reason: bottom ? 'unknown' : 'hidden' });
    hand?.forEach((tile, slot) => {
      if (tile === null) issues.push({ path: `${prefix}/hand/${slot}`, reason: 'unknown' });
    });
    for (const key of ['discards', 'melds', 'flowers']) issues.push({ path: `${prefix}/${key}`, reason: 'unknown' });
    return { position, hand, concealedCount: hand?.length ?? null, discards, melds: null, flowers: null,
      ...(discards && { visibleDiscards: discards.filter(tile => tile !== null) }) };
  });
  const state = { observation: 'table', seats, issues, activeSeat: null, countdownSeconds: null,
    remainingTiles: null, actionPrompts: readActionPrompt(frame), settlement: null };
  return { state, handSlots, signals: { boardVisible: true, gap: false, discardEligibilityUnknown: true,
    visibleRiverSlots: Object.fromEntries(positions.map(position => [position, rivers[position].slots])) },
  evidence: { profile: 'twmj-desktop-v1', recognitionRevision: 1, tableBounds: frame.tableBounds } };
}
