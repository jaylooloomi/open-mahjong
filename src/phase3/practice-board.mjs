import { matchMajiangTaiwanTile, readMajiangTaiwanRack } from '../phase1/majiang-taiwan-tiles.mjs';

const tableSize = 784;
const seatNameplates = {
  bottom: [36, 703, 91, 751],
  right: [699, 691, 747, 749],
  top: [689, 32, 746, 82],
  left: [36, 34, 84, 94],
};

function byteIndex(frame, x, y) {
  return (y * frame.width + x) * 3;
}

function colorCount(frame, board, area, matches) {
  const scale = board.width / tableSize;
  const left = board.x + Math.ceil(area[0] * scale);
  const top = board.y + Math.ceil(area[1] * scale);
  const right = board.x + Math.floor(area[2] * scale);
  const bottom = board.y + Math.floor(area[3] * scale);
  let count = 0;
  for (let y = top; y < bottom; y += 2) {
    for (let x = left; x < right; x += 2) {
      const index = byteIndex(frame, x, y);
      count += Number(matches(frame.rgb[index], frame.rgb[index + 1], frame.rgb[index + 2]));
    }
  }
  return count / (((right - left) * (bottom - top)) / 4);
}

export function readPracticeActiveSeat(frame, board) {
  const blueNameplate = (r, g, b) => Math.abs(r - 20) <= 2 && Math.abs(g - 50) <= 2 && Math.abs(b - 180) <= 2;
  const seats = Object.entries(seatNameplates).filter(([, area]) => colorCount(frame, board, area, blueNameplate) >= 0.08);
  return seats.length === 1 ? seats[0][0] : null;
}

function hasNaturalDiscardPrompt(frame, board) {
  // The normal table shows its own instruction in this centered dark tray.
  // Requiring this and the active nameplate avoids treating an animation as a turn.
  const instructionBackground = (r, g, b) => r === 48 && g === 35 && b === 43;
  return colorCount(frame, board, [264, 602, 520, 609], instructionBackground) > 0.5 ||
    colorCount(frame, board, [264, 624, 520, 628], instructionBackground) > 0.75;
}

export function readPracticeRack(frame, board, { matchTile = matchMajiangTaiwanTile, meldCount = 0 } = {}) {
  function matchRackTile(pixels, bounds) {
    const direct = matchTile(pixels, bounds);
    if (direct) return direct;
    // A highlighted border can move the estimated glyph center by one pixel.
    // Only recover a face when independent small crop corrections agree.
    const candidates = [
      { ...bounds, y: bounds.y - 1, width: bounds.width + 1 },
      { ...bounds, x: bounds.x - 1, y: bounds.y - 1 },
      { ...bounds, width: bounds.width - 1 },
    ].map(box => matchTile(pixels, box)).filter(candidate => candidate?.error <= 10);
    return candidates.length >= 2 && candidates.every(candidate => candidate.tile === candidates[0].tile)
      ? candidates[0] : null;
  }
  const rack = readMajiangTaiwanRack(frame, board, matchRackTile);
  const flowers = rack.slots.filter(slot => slot.tile?.startsWith('flower-')).map(slot => slot.tile);
  const hand = rack.slots.filter(slot => !slot.tile?.startsWith('flower-'));
  const ready = readPracticeActiveSeat(frame, board) === 'bottom' && hasNaturalDiscardPrompt(frame, board) &&
    Number.isSafeInteger(meldCount) && hand.length === 17 - 3 * meldCount && hand.every(slot => slot.tile !== null);
  return { slots: hand, flowers, ready };
}

export function readPracticeSettlement(frame, board, controls) {
  const button = controls.find(control => control.action === 'next-round' && control.state === 'enabled');
  if (!button) return null;
  const relativeWidth = button.bounds.width / board.width;
  if (relativeWidth >= 0.08 && relativeWidth <= 0.17) return { outcome: 'draw', winner: null };
  if (relativeWidth < 0.49) return null;
  const rackColor = (r, g, b) => r === 255 && g === 215 && b === 0;
  const winnerRack = {
    bottom: [100, 707, 685, 748], right: [706, 170, 747, 690],
    top: [100, 35, 685, 77], left: [36, 170, 76, 690],
  };
  const winners = Object.entries(winnerRack).filter(([, area]) => colorCount(frame, board, area, rackColor) >= 0.12);
  return { outcome: 'win', winner: winners.length === 1 ? winners[0][0] : null };
}

export function readPracticeRiver(frame, board, matchTile = matchMajiangTaiwanTile) {
  const scale = board.width / tableSize;
  const left = board.x + Math.round(89 * scale);
  const right = board.x + Math.round(695 * scale);
  const top = board.y + Math.round(91 * scale);
  const bottom = board.y + Math.round(695 * scale);
  const dark = (x, y) => {
    const i = byteIndex(frame, x, y);
    return Math.max(frame.rgb[i], frame.rgb[i + 1], frame.rgb[i + 2]) < 60;
  };
  const light = (x, y) => {
    const i = byteIndex(frame, x, y);
    return Math.min(frame.rgb[i], frame.rgb[i + 1], frame.rgb[i + 2]) > 210;
  };
  const tileWidth = 27.6 * scale;
  const tileHeight = 37.83 * scale;
  const inset = Math.round(4 * scale);
  const lowSample = Math.round(12 * scale);
  const leftEdges = [];
  for (let x = left; x + Math.ceil(tileWidth) <= right; x++) {
    for (let y = top; y < bottom; y++) {
      if (!dark(x, y) || dark(x, y - 1)) continue;
      let end = y + 1;
      while (end < bottom && dark(x, end)) end++;
      const height = end - y + 2;
      if (height < 31 * scale || height > 43 * scale) continue;
      const mid = Math.round((y + end) / 2);
      if (light(x - Math.round(2 * scale), mid) || !light(x + inset, mid + lowSample) ||
          !light(x + Math.floor(tileWidth) - inset, mid + lowSample)) continue;
      const edge = x + Math.floor(tileWidth - 1);
      if (![edge - 1, edge, edge + 1].some(column => dark(column, mid))) continue;
      if (leftEdges.some(other => Math.abs(other.x - x) < inset && Math.abs(other.y - y) < 6 * scale)) continue;
      leftEdges.push({ x, y: y - 1, width: tileWidth, height: tileHeight });
    }
  }
  const tiles = leftEdges.sort((a, b) => a.y - b.y || a.x - b.x).map(bounds => ({
    bounds, tile: matchTile(frame, bounds)?.tile ?? null,
  }));

  // The river is centered in its own flex area. Discard flight positions can
  // look like tiles, but they are not safe to use as the settled river order.
  const rows = [];
  for (const tile of tiles) {
    const row = rows.at(-1);
    if (row && Math.abs(row[0].bounds.y - tile.bounds.y) < 4 * scale) row.push(tile);
    else rows.push([tile]);
  }
  const center = board.x + 392 * scale;
  const settled = rows.every((row, index) => {
    row.sort((a, b) => a.bounds.x - b.bounds.x);
    const expectedY = board.y + (84 + (index + 0.5) * 616 / rows.length) * scale;
    const rowCenter = (row[0].bounds.x + row.at(-1).bounds.x + tileWidth) / 2;
    return Math.abs(rowCenter - center) < 4 * scale && row.every(({ bounds, tile }, column) =>
      tile !== null && Math.abs(bounds.y + tileHeight / 2 - expectedY) < 4 * scale &&
      (column === 0 || Math.abs(bounds.x - row[column - 1].bounds.x - 28.6 * scale) < 3 * scale));
  });
  return { tiles, settled: settled ? rows.flat().map(tile => tile.tile) : null };
}
