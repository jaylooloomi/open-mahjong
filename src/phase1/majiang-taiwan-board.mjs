// Matches the visible calibration marks rendered by majiang-taiwan-visual.css.
const directionByOriginColor = new Map([[0xaf19d3, 'counterclockwise'], [0xd319af, 'clockwise']]);
const cornerColor = 0x16be9f;
const readyColor = 0x3be6d2;
const partialSelectionColor = 0xf3be43;
const declaredTenpaiColor = 0xd1585e;
const promptColor = 0x9343f7;
const winColor = 0xf61e75;
const drawColor = 0xe3d429;
const seatByColor = new Map([
  [0x00dce8, 'bottom'], [0xfb4eab, 'right'], [0xb5ef23, 'top'], [0xfd9631, 'left'],
]);

function pixelColor(frame, x, y) {
  const data = frame.rgb ?? frame.data;
  const index = 3 * (y * frame.width + x);
  return (data[index] << 16) | (data[index + 1] << 8) | data[index + 2];
}

function findPatches(frame, area, palette) {
  const [xMin, yMin, xMax, yMax] = area;
  const found = new Map();
  for (let y = yMin; y < yMax; y += 2) {
    for (let x = xMin; x < xMax; x += 2) {
      const color = pixelColor(frame, x, y);
      if (!palette.has(color)) continue;
      let left = x;
      let top = y;
      while (left > xMin && pixelColor(frame, left - 1, y) === color) left--;
      while (top > yMin && pixelColor(frame, x, top - 1) === color) top--;
      const key = `${left},${top}`;
      if (found.has(key)) continue;
      let width = 0;
      let height = 0;
      while (left + width < xMax && pixelColor(frame, left + width, top) === color) width++;
      while (top + height < yMax && pixelColor(frame, left, top + height) === color) height++;
      if (width < 3 || height < 3 || width > 18 || height > 18) continue;
      if (pixelColor(frame, left + width - 1, top + height - 1) !== color) continue;
      found.set(key, { x: left, y: top, width, height, color });
    }
  }
  return [...found.values()];
}

const anchors = new Set([...directionByOriginColor.keys(), cornerColor]);

export function locateTaiwanWebBoard(frame) {
  if (frame.width < 400 || frame.height < 400) return null;
  // The isolated fixture can pass the exact board crop directly.
  if (frame.width === 784 && frame.height === 784) {
    const origin = pixelColor(frame, 7, 7);
    const turnDirection = directionByOriginColor.get(origin);
    if (turnDirection && pixelColor(frame, 4, 4) === origin && pixelColor(frame, 11, 11) === origin &&
        pixelColor(frame, 776, 776) === cornerColor && pixelColor(frame, 780, 780) === cornerColor) {
      return { x: 0, y: 0, width: 784, height: 784, turnDirection };
    }
  }
  const patches = findPatches(frame, [0, 0, frame.width, frame.height], anchors);
  const origins = patches.filter(patch => directionByOriginColor.has(patch.color));
  const corners = patches.filter(patch => patch.color === cornerColor);
  const matches = [];
  for (const origin of origins) {
    for (const corner of corners) {
      const scale = (corner.x - origin.x) / 772;
      if (scale < 0.6 || scale > 2 || Math.abs(corner.y - origin.y - 772 * scale) > 2) continue;
      if (Math.abs(origin.width - 8 * scale) > 1.3 || Math.abs(origin.height - 8 * scale) > 1.3 ||
          Math.abs(corner.width - 5 * scale) > 1.3 || Math.abs(corner.height - 5 * scale) > 1.3) continue;
      const x = Math.round(origin.x - 4 * scale);
      const y = Math.round(origin.y - 4 * scale);
      const size = Math.round(784 * scale);
      if (x < 0 || y < 0 || x + size > frame.width || y + size > frame.height) continue;
      matches.push({ x, y, width: size, height: size, turnDirection: directionByOriginColor.get(origin.color) });
    }
  }
  return matches.length === 1 ? matches[0] : null;
}

function readMark(frame, board, x, y) {
  const scale = board.width / 784;
  return pixelColor(frame, Math.round(board.x + x * scale), Math.round(board.y + y * scale));
}

// Bold Verdana digits as drawn by the local board wall counter at its default zoom.
const wallDigits = [
  '011111011000101100011110001111000111100011110001111000100111110',
  '000110011111000011100001110000111000011100001110000111001111111',
  '011110010001100000111000011000001100001110001110001100001111111',
  '111110010001100000111000011000111000000111000001110001101111100',
  '000111000111100110110010011010001101111111000011000001100000110',
  '111111111000001100000111111000001110000011000001110001101111100',
  '001111001100001100000111111011001111100011110001111001110111100',
  '111111100000110000111000011000011000011100001100001110001110000',
  '011111011001111100011110001001111101100111100001111000110111110',
  '011110011001101100011110001111000110111111000011000001101111000',
];

const goldWallInk = color => (color >>> 16) > 200 && ((color >>> 8) & 255) > 165 && (color & 255) < 80;

export function readTaiwanWallCount(frame, board, { isInk = goldWallInk } = {}) {
  const gold = Array.from({ length: 13 }, (_, y) => Array.from({ length: 22 }, (_, x) => {
    const color = readMark(frame, board, 635 + x, 96 + y);
    return isInk(color);
  }));
  const groups = [];
  let left = null;
  for (let x = 0; x <= gold[0].length; x++) {
    if (gold.some(row => row[x])) left ??= x;
    else if (left !== null) {
      groups.push({ left, right: x });
      left = null;
    }
  }
  if (!groups.length || groups.length > 2) return null;
  let count = 0;
  for (const { left, right } of groups) {
    const hasBits = row => row.slice(left, right).some(Boolean);
    const top = gold.findIndex(hasBits);
    const bottom = gold.findLastIndex(hasBits) + 1;
    const width = right - left;
    const height = bottom - top;
    if (width < 5 || width > 9 || height < 8 || height > 10) return null;
    const bits = Array.from({ length: 63 }, (_, index) => Number(gold[top + Math.floor((Math.floor(index / 7) + .5) * height / 9)]
      [left + Math.floor((index % 7 + .5) * width / 7)]));
    const guesses = wallDigits.map((digit, value) => ({ value,
      errors: bits.reduce((errors, bit, index) => errors + Number(bit !== Number(digit[index])), 0) }))
      .sort((a, b) => a.errors - b.errors);
    if (guesses[0].errors > 12 || guesses[1].errors - guesses[0].errors < 3) return null;
    count = count * 10 + guesses[0].value;
  }
  return count <= 80 ? count : null;
}

function readDiscards(frame, board, matchTile) {
  const scale = board.width / 784;
  const inset = Math.round(84 * scale);
  const markers = findPatches(frame, [board.x + inset, board.y + inset,
    board.x + board.width - inset, board.y + board.height - inset], seatByColor)
    .filter(({ width, height }) => Math.abs(width - 6 * scale) <= 1.3 && Math.abs(height - 4 * scale) <= 1.3)
    .sort((a, b) => Math.abs(a.y - b.y) < 6 * scale ? a.x - b.x : a.y - b.y);
  return markers.map(({ x, y, color }) => {
    const bounds = { x: Math.round(x - 2 * scale), y: Math.round(y - (37.83 - 6) * scale),
      width: Math.round(27.6 * scale), height: Math.round(37.83 * scale) };
    let match = matchTile(frame, bounds);
    if (!match) {
      const cropped = [-1, 0, 1].flatMap(offset => {
        const result = matchTile(frame, { x: bounds.x + offset, y: bounds.y + 1,
          width: bounds.width - 1, height: bounds.height - 1 });
        return result ? [result] : [];
      });
      if (cropped.every(result => result.tile === cropped[0]?.tile)) match = cropped[0];
    }
    return { position: seatByColor.get(color), tile: match?.tile ?? null };
  });
}

export function readTaiwanWebBoard(frame, board, matchTile) {
  const activeSeat = seatByColor.get(readMark(frame, board, 61, 624)) ?? null;
  const result = readMark(frame, board, 61, 635);
  const settlement = result === winColor ? { outcome: 'win' } : result === drawColor ? { outcome: 'draw' } : null;
  const prompt = result === promptColor;
  const observations = settlement || prompt ? [] : readDiscards(frame, board, matchTile);
  const rows = { bottom: [], left: [], top: [], right: [] };
  for (const { position, tile } of observations) rows[position].push(tile);
  const orderedDiscards = settlement || prompt || observations.some(item => item.tile === null) ? null : observations;
  const selection = readMark(frame, board, 61, 613);
  const ownDeclaredTenpai = readMark(frame, board, 61, 601) === declaredTenpaiColor;
  const ownEligibility = settlement || prompt || activeSeat !== 'bottom' ? 'unavailable'
    : selection === partialSelectionColor || ownDeclaredTenpai && selection === readyColor ? 'partial'
      : selection === readyColor ? 'ready' : 'waiting';
  return { activeSeat, ownEligibility, ownEligible: ownEligibility === 'ready', ownDeclaredTenpai,
    rows, orderedDiscards, remainingTiles: settlement || prompt ? null : readTaiwanWallCount(frame, board),
    observation: settlement ? 'settlement' : 'table', settlement, actionPrompts: prompt ? { visible: true } : null };
}
