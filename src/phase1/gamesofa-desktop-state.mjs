import { locateGamesofaDesktop, readGamesofaOwn } from './gamesofa-desktop.mjs';
import { readGamesofaRivers } from './gamesofa-desktop-rivers.mjs';
import { locateGamesofaPurple, readGamesofaPurpleOwn } from './gamesofa-purple.mjs';
import { readGamesofaPurpleClock, readGamesofaPurpleWall } from './gamesofa-purple-hud.mjs';
import { readGamesofaPurpleRivers } from './gamesofa-purple-rivers.mjs';

const seats = ['bottom', 'left', 'top', 'right'];
const windBadges = [[478, 418], [399, 386], [478, 354], [560, 386]];
const gold = (r, g, b) => r > 180 && g > 122 && g < 245 && r > g + 12 && g > b + 64;
const pink = (r, g, b) => r > 205 && g > 70 && g < 145 && b > 70 && b < 155 && r > g + 75;
const dark = (r, g, b) => Math.max(r, g, b) < 85;
const yellowDigit = (r, g, b) => r > 190 && g > 145 && r >= g && g > b + 85;

function colorShare(frame, x, y, color) {
  let total = 0;
  for (let dy = -10; dy <= 10; dy += 2) {
    for (let dx = -10; dx <= 10; dx += 2) total += Number(frame.pixel(x + dx, y + dy, color));
  }
  return total / 121;
}

export function readGamesofaActiveSeat(frame) {
  const badges = windBadges.map(([x, y]) => ({ gold: colorShare(frame, x, y, gold),
    pink: colorShare(frame, x, y, pink), ink: colorShare(frame, x, y, dark) }));
  if (badges.some(badge => badge.ink < 0.08 || badge.ink > 0.65)) return null;
  const highlighted = badges.flatMap((badge, index) => badge.gold > 0.3 && badge.pink < 0.18 ? [index] : []);
  if (highlighted.length !== 1 || badges.some((badge, index) => index !== highlighted[0] && badge.pink < 0.22)) return null;
  return seats[highlighted[0]];
}

export function readGamesofaWall(frame, matchDigit) {
  // The wall counter has its own yellow digits, beside the white caption.
  const white = (r, g, b) => Math.min(r, g, b) > 185 && Math.max(r, g, b) - Math.min(r, g, b) < 45;
  if (colorShare(frame, 402, 421, white) < 0.1) return null;
  const runs = [];
  let run = null;
  for (let x = 422; x <= 448; x++) {
    let hits = 0;
    for (let y = 414; y <= 428; y++) hits += Number(frame.pixel(x, y, yellowDigit));
    if (x < 448 && hits > 0) run ??= x;
    else if (run !== null) {
      if (x - run < 3 || x - run > 11) return null;
      runs.push([run, 414, x - run, 15]);
      run = null;
    }
  }
  if (runs.length < 1 || runs.length > 2) return null;
  const digits = runs.map(bounds => matchDigit(frame, bounds));
  if (digits.some(digit => typeof digit !== 'string' || !/^\d$/u.test(digit))) return null;
  const count = Number(digits.join(''));
  return count <= 80 ? count : null;
}

export function recognizeGamesofaDesktop(input, { matchTile, matchDigit, calibrated }) {
  const desktop = locateGamesofaDesktop(input);
  const frame = desktop ?? locateGamesofaPurple(input);
  if (!frame) return null;

  const { handSlots, melds } = desktop ? readGamesofaOwn(frame, matchTile) : readGamesofaPurpleOwn(frame, matchTile);
  const rivers = desktop ? readGamesofaRivers(frame, matchTile) : readGamesofaPurpleRivers(frame, matchTile);
  const issues = [];
  const seatStates = seats.map((position, index) => {
    const bottom = position === 'bottom';
    const seat = { position, hand: bottom ? handSlots?.map(slot => slot.tile) ?? null : null,
      concealedCount: bottom ? handSlots?.length ?? null : null, melds: bottom ? melds : null,
      discards: rivers[position].discards, flowers: null };
    const prefix = `/seats/${index}/`;
    for (const [key, value] of Object.entries(seat)) {
      if (value === null || key === 'discards' && rivers[position].issue) {
        issues.push({ path: prefix + key, reason: key === 'hand' && !bottom ? 'hidden' : 'unknown' });
      }
    }
    seat.hand?.forEach((tile, i) => {
      if (tile === null) issues.push({ path: `${prefix}hand/${i}`, reason: 'unknown' });
    });
    if (rivers[position].issue && Array.isArray(seat.discards)) {
      seat.visibleDiscards = seat.discards.filter(tile => tile !== null);
    }
    return seat;
  });
  const { activeSeat, countdownSeconds } = desktop ? { activeSeat: readGamesofaActiveSeat(frame), countdownSeconds: null } :
    readGamesofaPurpleClock(frame, matchDigit);
  const remainingTiles = desktop ? readGamesofaWall(frame, matchDigit) : readGamesofaPurpleWall(frame, matchDigit);
  const state = { observation: 'table', activeSeat, remainingTiles, countdownSeconds,
    roundWind: null, roundDealerWind: null, seatWind: null, discardAnimation: null, discardMarker: null,
    actionPrompts: null, settlement: null, seats: seatStates, issues };
  for (const [key, value] of Object.entries(state)) if (value === null) issues.push({ path: `/${key}`, reason: 'unknown' });
  const discardCounts = seats.map(position => rivers[position].issue ? null : rivers[position].discards?.length ?? null);
  return { state, handSlots, signals: { boardVisible: true, gap: false, discardCounts,
    discardCount: discardCounts.every(count => count === null) ? null : discardCounts.reduce((sum, count) => sum + (count ?? 0), 0),
    discardEligibilityUnknown: true, countdownVisible: !desktop && activeSeat !== null, discardAnimation: null, roundResult: null,
    visibleRiverSlots: Object.fromEntries(seats.map(position => [position, rivers[position].slots])),
  }, evidence: { profile: desktop ? 'gamesofa-desktop-v1' : 'gamesofa-purple-v1', recognitionRevision: 1,
    calibrated, tableBounds: frame.tableBounds } };
}
