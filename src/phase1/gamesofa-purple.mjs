import { classifyVisibleGroup } from '../shared/rules-tw16.mjs';

const WIDTH = 948;
const HEIGHT = 542;
const red = (r, g, b) => r > 145 && r > g + 70 && g < 122 && r > b + 100;
const purpleFelt = (r, g, b) => r > 125 && g > 90 && b > r + 15 && r > g + 15 && b > g + 40;
const badgeDark = (r, g, b) => r < 62 && g < 65 && b < 80;
const badgeCyan = (r, g, b) => r < 128 && g > 156 && b > 153 && g > r + 55 && b > r + 55;
const footerBlack = (r, g, b) => Math.max(r, g, b) < 30;
const tileBlue = (r, g, b) => r < 173 && b > 125 && b > r + 42 && b > g + 23;
const tileFace = (r, g, b) => Math.min(r, g, b) > 155 && Math.max(r, g, b) - Math.min(r, g, b) < 40;

function share(frame, x, y, width, height, predicate) {
  let hits = 0;
  let count = 0;
  for (let dx = 0; dx < width; dx += 3) {
    for (let dy = 0; dy < height; dy += 3) {
      hits += Number(frame.pixel(x + dx, y + dy, predicate));
      count++;
    }
  }
  return hits / count;
}

export function locateGamesofaPurple(input) {
  const { width, height } = input;
  const data = input.rgb ?? input.data;
  const scale = width / WIDTH;
  const layoutHeight = Math.round(HEIGHT * scale);
  if (width < 420 || height < layoutHeight - 3) return null;
  const indexX = Int32Array.from({ length: WIDTH }, (_, x) => Math.min(width - 1, Math.round(x * scale)));
  const padding = Math.max(0, height - layoutHeight);
  let best = null;
  let bestScore = -Infinity;
  for (let top = 0; top <= padding; top++) {
    const py = y => Math.min(height - 1, top + Math.round(y * scale));
    const frame = {
      pixel(x, y, predicate) {
        const index = (py(Math.round(y)) * width + indexX[Math.round(x)]) * 3;
        return predicate(data[index], data[index + 1], data[index + 2]);
      },
      bounds(x, y, w, h) {
        const left = Math.round(x * scale);
        return [left, py(y), Math.round((x + w) * scale) - left, py(y + h - 1) + 1 - py(y)];
      },
      tableBounds: [0, top, width, Math.min(height - top, layoutHeight)],
    };
    // The table needs both controls, the wall count badge, felt and the fixed
    // footer. Purple graphics alone give no evidence of a Mahjong layout.
    if (share(frame, 50, 12, 70, 31, red) <= 0.58 ||
        share(frame, 131, 12, 70, 31, red) <= 0.58 ||
        share(frame, 625, 8, 71, 36, badgeDark) <= 0.42 ||
        share(frame, 653, 11, 37, 31, badgeCyan) <= 0.03 ||
        share(frame, 390, 244, 166, 97, purpleFelt) <= 0.54 ||
        share(frame, 3, 503, 945, 31, footerBlack) <= 0.68) continue;
    if (padding === 0) return frame;

    // When the crop includes letterboxing, refine the coarse HUD anchors with
    // the narrow band of blue tile rims and the black footer transition.
    const rim = share(frame, 332, 400, 542, 8, tileBlue) -
      share(frame, 332, 394, 542, 4, tileBlue) / 2 -
      share(frame, 332, 410, 542, 4, tileBlue) / 2;
    const footerEdge = share(frame, 3, 498, 945, 1, footerBlack) - share(frame, 3, 494, 945, 1, footerBlack);
    const score = rim + footerEdge / 4;
    if (score > bestScore) {
      best = frame;
      bestScore = score;
    }
  }
  return best;
}

function agreeOnGlyph(frame, matchTile, x, samples) {
  const guesses = samples.map(([dx, y, width, height]) => matchTile(frame, [x + dx, y, width, height]))
    .filter(tile => tile !== null);
  return guesses.length >= 2 && guesses.every(tile => guesses[0] === tile) ? guesses[0] : null;
}

export function readGamesofaPurpleOwn(frame, matchTile) {
  const handSlots = [];
  for (let slot = 0; slot < 17; slot++) {
    const x = Math.round(4 + 54.4 * slot);
    if (share(frame, x + 5, 400, 44, 8, tileBlue) < 0.72 ||
        share(frame, x + 5, 413, 44, 9, tileFace) < 0.72) continue;
    const tile = agreeOnGlyph(frame, matchTile, x, [
      [5, 422, 45, 70], [6, 423, 43, 69], [4, 426, 46, 67], [5, 420, 44, 73], [8, 423, 39, 70],
    ]);
    handSlots.push({ id: 'hand-' + slot, tile, bounds: frame.bounds(x, 398, 55, 99) });
  }

  const groups = [];
  for (let group = 0; group < 5; group++) {
    const tiles = [];
    for (let slot = 0; slot < 3; slot++) {
      const x = 7 + 160 * group + 48 * slot;
      if (share(frame, x + 4, 424, 38, 5, tileFace) < 0.58 ||
          share(frame, x + 4, 489, 38, 5, tileBlue) < 0.65) continue;
      tiles.push(agreeOnGlyph(frame, matchTile, x, [[3, 426, 41, 59], [5, 427, 38, 57], [4, 426, 40, 60]]));
    }
    if (tiles.length) groups.push(tiles);
  }
  const melds = groups.length ? (groups.every(group => classifyVisibleGroup(group)) ? groups : null)
    : handSlots.length >= 16 ? [] : null;
  return { handSlots: handSlots.length ? handSlots : null, melds };
}
