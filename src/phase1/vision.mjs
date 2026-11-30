import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { localProfileInput, visionProfileFiles } from '../shared/local-vision-profiles.mjs';
import { classifyRoundScreen } from './round-screen.mjs';
import { classifyExtraResultOverlay } from './extra-result-overlays.mjs';
import { findDiscardAnimation } from './discard-animation.mjs';
import { observeSidePanels } from './side-observations.mjs';
import { observeSideMeldFaces } from './side-meld-faces.mjs';
import { readTopObservations } from './top-observations.mjs';
import { readTopMeldFaces } from './top-meld-faces.mjs';
import { observeActionPrompts } from './action-prompts.mjs';
import { observeSettlementDisplay } from './settlement-display.mjs';
import { BOTTOM_MELD_STARTS, observeRaisedBottomMeld } from './raised-bottom-meld.mjs';
import { observeTopFlowers } from './top-flowers.mjs';
import { observeLeftFlowers } from './left-flowers.mjs';
import { observeRightFlowers } from './right-flowers.mjs';
import { readSettlementRoles } from './settlement-roles.mjs';
import { readSettlementDeltas } from './settlement-deltas.mjs';
import { readSettlementLineItems } from './settlement-line-items.mjs';
import { observeLeftSecondMeldFaces } from './left-second-meld.mjs';
import { observeRightSecondMeldFaces } from './right-second-meld.mjs';

const WIDTH = 1150;
const HEIGHT = 720;
const POSITIONS = ['bottom', 'left', 'top', 'right'];
const PROFILE = 'mahjong-table-1150-v1';
function readTemplates() {
  try {
    return JSON.parse(readFileSync(localProfileInput(visionProfileFiles.templates), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return { tiles: [], digits: [], winds: [], terminal: [] };
  }
}

const TEMPLATES = readTemplates();
const unpack = entries => entries.map(([label, bytes]) => [label, Buffer.from(bytes, 'base64')]);
const tiles = unpack(TEMPLATES.tiles);
// Preserve compatibility with earlier local profiles in exact hand recognition.
// The 40-second calibration frame's four of bamboo was once labeled three.
const oldFourBamboo = 'b350f08bd85fe464a456c66fa0a8753580613b8d8ac2045bb5a55b83207a329c';
const liveHandTiles = tiles
  .filter(([label, shape]) => label !== 'C' || !shape.includes(3) || shape.includes(2))
  .map(([label, shape]) => [label === '3s' && createHash('sha256').update(shape).digest('hex') === oldFourBamboo
    ? '4s' : label, shape]);
const digits = unpack(TEMPLATES.digits);
const winds = unpack(TEMPLATES.winds);
const terminalGlyphs = unpack(TEMPLATES.terminal);
const flowers = unpack(TEMPLATES.flowers ?? []);
const tileCache = new Map();

const orange = (r, g, b) => r > 115 && r > g + 12 && g > b + 22 && g > 55;
const red = (r, g, b) => r > 120 && r > g * 1.65 && r > b * 1.65;
const yellow = (r, g, b) => r > 170 && g > 110 && r >= g && g > b + 50;
const cyan = (r, g, b) => g > 120 && b > 120 && r < Math.min(g, b) * 0.74;
const white = (r, g, b) => Math.min(r, g, b) > 155 && Math.max(r, g, b) - Math.min(r, g, b) < 40;
const dimWhite = (r, g, b) => Math.min(r, g, b) > 85 && Math.max(r, g, b) - Math.min(r, g, b) < 30;
const dimOrange = (r, g, b) => r > 72 && r > g + 9 && g > b + 14 && g > 40;
const tileFace = (r, g, b) => Math.min(r, g, b) > 106 && Math.max(r, g, b) - Math.min(r, g, b) < 50;
const light = (r, g, b) => (r + g + b) / 3;

function viewFrame(frame, offsetY, scale) {
  const data = frame.rgb ?? frame.data;
  if (scale === 1 && offsetY === 0) {
    return {
      pixel(x, y, fn) {
        const index = (Math.round(y) * WIDTH + Math.round(x)) * 3;
        return fn(data[index], data[index + 1], data[index + 2]);
      },
      bounds(x, y, width, height) { return [Math.round(x), Math.round(y), Math.round(width), Math.round(height)]; },
    };
  }
  const mapX = Int32Array.from({ length: WIDTH }, (_, x) => Math.min(frame.width - 1, Math.round(scale * x)));
  const mapY = Int32Array.from({ length: HEIGHT }, (_, y) => Math.min(frame.height - 1, Math.round(offsetY + scale * y)) * frame.width);
  return {
    pixel(x, y, fn) {
      const index = (mapY[Math.round(y)] + mapX[Math.round(x)]) * 3;
      return fn(data[index], data[index + 1], data[index + 2]);
    },
    bounds(x, y, width, height) {
      return [Math.round(x * scale), Math.round(offsetY + y * scale), Math.round(width * scale), Math.round(height * scale)];
    },
  };
}

function colored(frame, x, y, w, h, fn, step = 3) {
  let count = 0;
  let size = 0;
  for (let j = y; j < y + h; j += step) {
    for (let i = x; i < x + w; i += step) {
      count += frame.pixel(i, j, fn) ? 1 : 0;
      size++;
    }
  }
  return count / size;
}

function layout(frame) {
  const scale = frame.width / WIDTH;
  const maxOffset = Math.floor(frame.height - HEIGHT * scale) + 2;
  if (maxOffset < 0) return null;
  let best = null;
  if (maxOffset <= 4) return viewFrame(frame, 0, scale);
  const data = frame.rgb ?? frame.data;
  const x = Math.round(75 * scale);
  // The left red control and blue header appear together just below the recording border.
  for (let row = 0; row <= maxOffset; row += 2) {
    let headerStrength = 0;
    for (let j = 0; j < 10; j++) {
      const y = Math.round(row + (11 + j * 3) * scale);
      const i = (y * frame.width + x) * 3;
      const c = (y * frame.width + Math.round(330 * scale)) * 3;
      if (red(data[i], data[i + 1], data[i + 2])) headerStrength++;
      if (data[c + 2] > data[c + 1] + 27 && data[c + 1] > data[c] + 30) headerStrength++;
    }
    if (headerStrength < 17) continue;
    const v = viewFrame(frame, row, scale);
    const strength = headerStrength + colored(v, 10, 12, 43, 39, (r, g, b) => g > 150 && r > 55 && r < g && b < 80);
    if (!best || strength > best.strength) best = { row, strength };
  }
  return best ? viewFrame(frame, best.row, scale) : null;
}

function median(samples) {
  const sorted = samples.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function ink(r, g, b, background) {
  const gray = light(r, g, b);
  if (r > g + 33 && r > b + 25 && gray < background * 0.9) return 2;
  if (g > r + 18 && g > b + 12 && gray < background * 0.93) return 3;
  if (gray < background * 0.64) return 1;
  return 0;
}

function raster(frame, x, y, width, height, predicate) {
  const values = [];
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) values.push(frame.pixel(x + i, y + j, predicate));
  }
  return values;
}

function compressInk(values, width, height, gx, gy) {
  let left = width, top = height, right = -1, bottom = -1;
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) {
      if (!values[j * width + i]) continue;
      left = Math.min(left, i);
      top = Math.min(top, j);
      right = Math.max(right, i);
      bottom = Math.max(bottom, j);
    }
  }
  if (right - left < 2 || bottom - top < 2) return null;
  const out = Buffer.alloc(gx * gy);
  const sw = right - left + 1;
  const sh = bottom - top + 1;
  for (let j = 0; j < gy; j++) {
    for (let i = 0; i < gx; i++) {
      const votes = [0, 0, 0, 0];
      const x0 = left + Math.floor(i * sw / gx);
      const x1 = left + Math.ceil((i + 1) * sw / gx);
      const y0 = top + Math.floor(j * sh / gy);
      const y1 = top + Math.ceil((j + 1) * sh / gy);
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) votes[values[y * width + x]]++;
      }
      const max = Math.max(votes[1], votes[2], votes[3]);
      out[j * gx + i] = max * 1.7 >= votes[0] ? votes.indexOf(max, 1) : 0;
    }
  }
  return out;
}

function describe(frame, bounds, mode) {
  const [x, y, w, h] = bounds;
  if (mode === 'tile-adaptive') {
    const values = [];
    for (let j = 0; j < h; j++) {
      const samples = [0, 2, 4, w - 5, w - 3, w - 1].map(i => frame.pixel(x + i, y + j, light));
      const background = Math.max(44, median(samples));
      for (let i = 0; i < w; i++) values.push(frame.pixel(x + i, y + j, (r, g, b) => ink(r, g, b, background)));
    }
    return compressInk(values, w, h, 16, 20);
  }
  if (mode === 'tile') {
    const background = median(raster(frame, x, y, w, 2, light));
    if (background < 78) return null;
    return compressInk(raster(frame, x, y, w, h, (r, g, b) => ink(r, g, b, background)), w, h, 16, 20);
  }
  const test = mode === 'cyan' ? cyan : mode === 'yellow' ? yellow : mode === 'dim-white' ? dimWhite : white;
  return compressInk(raster(frame, x, y, w, h, (r, g, b) => test(r, g, b) ? 1 : 0), w, h, 14, 20);
}

function match(shape, templates, threshold, minGap) {
  if (!shape) return null;
  let best = null;
  let second = Infinity;
  for (const [label, reference] of templates) {
    if (reference.length !== shape.length) continue;
    let distance = 0;
    for (let k = 0; k < shape.length; k++) {
      if (shape[k] !== reference[k]) distance += shape[k] && reference[k] ? 0.45 : 1;
    }
    const error = distance / shape.length;
    if (!best) best = { label, error };
    else if (error < best.error) {
      if (label !== best.label) second = best.error;
      best = { label, error };
    } else if (label !== best.label && error < second) second = error;
  }
  return best && best.error <= threshold && second - best.error >= minGap ? best.label : null;
}

export function matchGamesofaDesktopTile(frame, glyphBounds) {
  return match(describe(frame, glyphBounds, 'tile'), liveHandTiles, 0.2, 0.035);
}

export function matchGamesofaDesktopDigit(frame, glyphBounds, mode = 'yellow') {
  return match(describe(frame, glyphBounds, mode), digits, mode === 'white' ? 0.21 : 0.18, 0.035);
}

export const hasGamesofaDesktopTileTemplates = () => liveHandTiles.length > 0;

function tileGlyph(frame, x, y, width, height, exact = false) {
  if (!tiles.length) return null;
  const xMargin = Math.round(width * 0.09);
  const left = x + xMargin;
  const span = width - xMargin * 2;
  if (exact) {
    const shape = describe(frame, [left, y, span, height], 'tile');
    if (!shape) return null;
    const key = 'exact:' + Buffer.from(shape).toString('base64');
    if (tileCache.has(key)) return tileCache.get(key);
    const result = match(shape, liveHandTiles, 0.22, 0.025);
    if (tileCache.size === 16000) tileCache.clear();
    tileCache.set(key, result);
    return result;
  }
  const background = median([frame.pixel(left, y, light), frame.pixel(left + span / 2, y, light), frame.pixel(left + span - 1, y, light)]);
  let key = `${width}/${height}/`;
  for (let j = 0; j < 15; j++) {
    const py = y + (j + 0.25) * height / 15;
    for (let i = 0; i < 11; i++) {
      const px = left + (i + 0.25) * span / 11;
      key += frame.pixel(px, py, (r, g, b) => ink(r, g, b, background));
    }
  }
  if (tileCache.has(key)) return tileCache.get(key);
  const result = match(describe(frame, [left, y, span, height], 'tile'), tiles, 0.22, 0.025);
  if (tileCache.size === 16000) tileCache.clear();
  tileCache.set(key, result);
  return result;
}

function present(frame, x, y, width) {
  if (colored(frame, x + 3, y, width - 6, 3, tileFace, 2) >= 0.59) return true;
  const left = colored(frame, x + 1, y + 4, 3, 22, tileFace, 2);
  const right = colored(frame, x + width - 4, y + 4, 3, 22, tileFace, 2);
  return Math.min(left, right) >= 0.46 && (left + right) / 2 >= 0.68;
}

function recordTile(frame, x, y, w, h, adaptive = false, exact = false) {
  if (!present(frame, x, y, w) && (!adaptive || colored(frame, x + 3, y, w - 6, 3, dimWhite, 2) < 0.59)) return undefined;
  if (adaptive) {
    const margin = Math.round(w * 0.09);
    return match(describe(frame, [x + margin, y, w - 2 * margin, h], 'tile-adaptive'), tiles, 0.24, 0.035);
  }
  return tileGlyph(frame, x, y, w, h, exact);
}

function hand(frame, screenHasChrome, includeHandSlots) {
  const found = [];
  const starts = [...Array.from({ length: 16 }, (_, i) => Math.round(7 + 65.625 * i)), 1076];
  for (const [index, x] of starts.entries()) {
    const rim = colored(frame, x + 4, 556, 57, 7, (r, g, b) => orange(r, g, b) || yellow(r, g, b));
    const tile = rim >= 0.34 ? recordTile(frame, x, 575, 65, 91, screenHasChrome, includeHandSlots) : undefined;
    if (tile !== undefined) {
      // The player's white text overlaid across the bottom is not part of the tile.
      const glare = screenHasChrome ? colored(frame, x + 4, 625, 57, 33, (r, g, b) => Math.min(r, g, b) > 185 && Math.max(r, g, b) - Math.min(r, g, b) < 22, 2) : 0;
      const covered = glare > 0.035 && glare < 0.48;
      const face = covered ? null : tile;
      found.push(includeHandSlots ? { id: `hand-${index}`, tile: face, bounds: frame.bounds(x, 568, 65, 101) } : face);
    }
  }
  return found.length ? found : null;
}

const grids = {
  bottom: { x: 251, y: 441, dx: 36, dy: 40, rows: 2, columns: 10 },
  left: { x: 312, y: 317, dx: 36, dy: 40, rows: 2, columns: 7 },
  top: { x: 721, y: 236, dx: -36, dy: 40, rows: 2, columns: 7 },
  right: { x: 804, y: 317, dx: -36, dy: 40, rows: 2, columns: 7 },
};

function timerVisual(frame) {
  const candidates = [
    ['left', 298, 327], ['top', 575, 259], ['right', 855, 327],
    ['bottom', 575, 376], ['bottom', 575, 470],
  ];
  for (const [seat, x, y] of candidates) {
    const diameter = 35;
    if (colored(frame, x - diameter / 2, y - diameter / 2, diameter, diameter, red) < 0.59) continue;
    const rim = [[0, 36], [0, -36], [36, 0], [-36, 0]];
    if (rim.filter(([dx, dy]) => colored(frame, x + dx - 4, y + dy - 4, 8, 8, yellow, 2) > 0.35).length < 2) continue;
    return { seat, x, y, digit: match(describe(frame, [x - 16, y - 19, 32, 38], 'white'), digits, 0.21, 0.03) };
  }
  return null;
}

function discardRow(frame, position, timer, covered) {
  const { x, y, dx, dy, rows, columns } = grids[position];
  const out = [];
  let occluded = false;
  const felt = (r, g, b) => g > r + 12 && g > b + 12;
  // Later positions do not have meaning while the first seat position is bare.
  // This keeps a timer at another point on the river from hiding an empty row.
  if (!(covered && position === 'bottom') && colored(frame, x + 4, y + 13, 27, 33, felt, 3) > 0.83) return { out, occluded };
  for (let j = 0; j < rows; j++) {
    // A later discard row is populated only after the first row was filled.
    // Flowers use a different, offset grid and can sit beside a mostly empty river.
    if (j > 0 && out.length < columns - (occluded ? 2 : 0)) break;
    for (let i = 0; i < columns; i++) {
      const tx = x + i * dx;
      const ty = y + j * dy;
      if (covered && position === 'bottom') { occluded = true; continue; }
      if (timer && Math.hypot(tx + 18 - timer.x, ty + 18 - timer.y) < 51) {
        const away = tx + 18 < timer.x ? tx + 3 : tx + 28;
        const clearEdge = Math.abs(away + 3 - timer.x) > 39;
        const stillGreen = colored(frame, away, ty + 5, 5, 32, felt, 2) > 0.7;
        if (!clearEdge || !stillGreen) occluded = true;
        continue;
      }
      const tileRim = colored(frame, tx + 4, ty + 46, 28, 8, orange, 2);
      // A second row can overlap the first row's rim. Its face still exposes the first row at the top.
      const below = j === 0 && colored(frame, tx + 4, ty + dy + 46, 28, 8, orange, 2) >= 0.55 && present(frame, tx, ty + dy + 2, 35);
      if (tileRim < 0.34 && !below) continue;
      const tile = recordTile(frame, tx, ty + 3, 35, below ? 30 : 35);
      if (tile !== undefined) out.push(tile);
    }
  }
  return { out, occluded };
}

function bottomFlowers(frame) {
  const out = [];
  for (let i = 0; i < 8; i++) {
    const x = 232 + i * 36;
    if (colored(frame, x + 4, 526, 26, 7, orange, 2) < 0.6 || !present(frame, x, 484, 35)) break;
    const shape = describe(frame, [x + 3, 484, 29, 35], 'tile');
    out.push(match(shape, flowers, 0.18, 0.03));
  }
  return out;
}

function remaining(frame) {
  const digitsFound = [];
  let left = null;
  for (let x = 792; x <= 833; x++) {
    let hasInk = false;
    for (let y = 16; y < 45; y++) if (frame.pixel(x, y, cyan)) { hasInk = true; break; }
    if (hasInk && left === null) left = x;
    if ((x === 833 || !hasInk) && left !== null) {
      if (x - left >= 3) {
        const label = match(describe(frame, [left, 15, x - left, 30], 'cyan'), digits, 0.18, 0.035);
        if (label === null) return null;
        digitsFound.push(label);
      }
      left = null;
    }
  }
  if (digitsFound.length < 1 || digitsFound.length > 2) return null;
  const number = Number(digitsFound.join(''));
  return number <= 80 ? number : null;
}

function topBacks(frame) {
  let count = 0;
  for (let i = 0; i < 17; i++) {
    const x = Math.round(396 + i * 24.75);
    if (colored(frame, x + 3, 181, 19, 23, orange, 4) > 0.47) count++;
  }
  if (!count) return null;
  if (colored(frame, 352, 181, 14, 22, orange, 4) > 0.53) count++;
  return count <= 17 ? count : null;
}

function bottomMelds(frame, screenHasChrome) {
  const found = [];
  const raisedTiles = [];
  const rimColor = screenHasChrome ? dimOrange : orange;
  for (const [groupIndex, start] of BOTTOM_MELD_STARTS.entries()) {
    if (colored(frame, start + 4, 658, 49, 8, rimColor, 3) < 0.4) break;
    const raised = screenHasChrome ? null : observeRaisedBottomMeld(frame, start);
    const group = [];
    for (let i = 0; i < 3; i++) {
      const x = start + i * 57;
      if (raised?.coveredCenterSlot === i) {
        group.push(null);
        continue;
      }
      if (colored(frame, x + 4, 658, 49, 8, rimColor, 3) < 0.4) continue;
      const symbol = recordTile(frame, x, 587, 56, 67, screenHasChrome);
      if (symbol !== undefined) group.push(symbol);
    }
    if (group.length !== 3) break;
    if (raised) {
      group.push(tileGlyph(frame, ...raised.raisedGlyphRect));
      raisedTiles.push({ groupIndex, raisedBounds: raised.raisedBounds, lowerFootBounds: raised.lowerFootBounds });
    }
    found.push(group);
  }
  return { groups: found.length ? found : null, raisedTiles };
}

function result(frame) {
  const confirmed = classifyRoundScreen(frame) ?? classifyExtraResultOverlay(frame);
  if (confirmed) return confirmed;
  const scorePanel = colored(frame, 40, 106, 1075, 24, red, 7) > 0.6 && colored(frame, 15, 105, 11, 554, red, 7) > 0.52 && colored(frame, 45, 440, 1050, 15, red, 7) > 0.58;
  if (scorePanel) return { outcome: null, badgeBounds: null, kind: 'score-panel', bounds: frame.bounds(15, 98, 1120, 581) };
  const reveal = colored(frame, 13, 12, 93, 40, yellow) > 0.45 && colored(frame, 380, 500, 390, 40, (r, g, b) => r > 55 && g >= r && g > b + 46, 8) > 0.65;
  if (!reveal) return null;
  // A reveal can be opened after any result. Only a recognized outcome badge is evidence.
  const badges = [[272, 1, 69, 63], [10, 10, 110, 90], [1015, 0, 105, 92], [500, 570, 125, 94], [18, 498, 88, 115], [1000, 495, 110, 105]];
  for (const bounds of badges) {
    const label = match(describe(frame, bounds, 'yellow'), terminalGlyphs, 0.12, 0.035);
    if (label) return { outcome: label, badgeBounds: frame.bounds(...bounds) };
  }
  return { outcome: null, badgeBounds: null };
}

function marker(frame, timer) {
  for (const position of POSITIONS) {
    const g = grids[position];
    for (let j = 0; j < g.rows; j++) {
      for (let i = 0; i < g.columns; i++) {
        const x = g.x + i * g.dx + 18;
        const y = g.y + j * g.dy;
        if (timer && Math.hypot(x - timer.x, y - timer.y) < 48) continue;
        if (colored(frame, x - 5, y - 14, 11, 13, red, 2) >= 0.31 && colored(frame, x - 12, y - 20, 24, 9, yellow, 2) >= 0.21) {
          return { position, row: j, column: i, bounds: frame.bounds(x - 14, y - 22, 28, 28) };
        }
      }
    }
  }
  return null;
}

function actionOverlay(frame) {
  return colored(frame, 994, 475, 83, 31, red) > 0.65 && colored(frame, 87, 427, 920, 3, (r, g, b) => r > g && r > b * 1.2, 15) > 0.47;
}

function badgeArt(frame, overlay, terminal) {
  const [x, y, w, h] = overlay ? [85, 439, 980, 111] : terminal ? [230, 90, 760, 490] : [249, 226, 655, 296];
  const bytes = [];
  for (let i = y; i < y + h; i += 19) {
    for (let j = x; j < x + w; j += 20) {
      bytes.push(frame.pixel(j, i, (r, g, b) => yellow(r, g, b) ? 1 : red(r, g, b) ? 2 : cyan(r, g, b) ? 3 : 0));
    }
  }
  return createHash('sha256').update(Buffer.from(bytes)).digest('hex').slice(0, 12);
}

export function recognizeFrame(input) {
  const data = input.rgb ?? input.data;
  if (!Number.isInteger(input.width) || !Number.isInteger(input.height) || input.width < 1 || input.height < 1 || data?.length !== input.width * input.height * 3) {
    throw new TypeError('Expected packed RGB24 pixels with valid frame dimensions');
  }
  const frame = layout(input);
  const settlement = frame ? result(frame) : null;
  if (settlement && (settlement.kind === 'score-panel' || settlement.kind === 'winner-badge')) {
    const display = observeSettlementDisplay(input);
    if (display) settlement.display = display;
    const roles = readSettlementRoles(input);
    if (roles) settlement.roles = roles;
    const currencyDeltas = readSettlementDeltas(input);
    if (currencyDeltas) settlement.currencyDeltas = currencyDeltas;
    const visibleLineItems = readSettlementLineItems(input);
    if (visibleLineItems) settlement.visibleLineItems = visibleLineItems;
  }
  const boardVisible = Boolean(frame && !settlement && colored(frame, 62, 14, 84, 39, red) > 0.47 && colored(frame, 765, 16, 19, 28, orange) > 0.35);
  const nativeTable = boardVisible && input.width === WIDTH && input.height === HEIGHT;
  const flowerObservations = nativeTable ? {
    left: observeLeftFlowers(input), top: observeTopFlowers(frame), right: observeRightFlowers(input),
  } : {};
  const secondMelds = nativeTable ? {
    left: observeLeftSecondMeldFaces(input), right: observeRightSecondMeldFaces(input),
  } : {};
  const timer = boardVisible ? timerVisual(frame) : null;
  const prompts = boardVisible ? observeActionPrompts(frame) : null;
  const overlay = Boolean(prompts) || (boardVisible && actionOverlay(frame));
  const screenHasChrome = input.height - HEIGHT * input.width / WIDTH > 4;
  const raised = boardVisible && findDiscardAnimation(frame);
  const discardAnimation = raised ? {
    position: raised.position,
    tile: tileGlyph(frame, ...raised.tileRect),
    bounds: raised.positionInFrame,
  } : null;
  const issues = [];
  let handSlots = null;
  if (discardAnimation && discardAnimation.tile === null) {
    issues.push({ path: '/discardAnimation/tile', reason: 'unknown' });
  }
  const seats = POSITIONS.map((position, index) => {
    const bottom = position === 'bottom';
    const display = !boardVisible || bottom ? null : position === 'top' ? readTopObservations(frame)
      : observeSidePanels(frame, position);
    const recognizedHand = boardVisible && bottom ? hand(frame, screenHasChrome, input.includeHandSlots === true) : null;
    if (bottom && input.includeHandSlots === true) handSlots = recognizedHand;
    const observedHand = input.includeHandSlots === true ? recognizedHand?.map(slot => slot.tile) ?? null : recognizedHand;
    const concealedCount = bottom ? observedHand?.length ?? null
      : position === 'top' && boardVisible ? topBacks(frame) : display?.concealedCount ?? null;
    const faces = !display ? [] : position === 'top'
      ? readTopMeldFaces(frame, display.visibleMeldGroupIndices)
      : observeSideMeldFaces(frame, position, display.visibleMeldGroups);
    const secondMeld = secondMelds[position];
    if (secondMeld) faces.push(secondMeld);
    const visibleMeldGroups = secondMeld && !(display.visibleMeldGroups >= 2) ? null : display?.visibleMeldGroups;
    const prefix = `/seats/${index}`;
    if (observedHand === null) issues.push({ path: `${prefix}/hand`, reason: boardVisible && !bottom ? 'hidden' : 'unknown' });
    observedHand?.forEach((tile, i) => {
      if (tile === null) issues.push({ path: `${prefix}/hand/${i}`, reason: 'unknown' });
    });
    const row = boardVisible ? discardRow(frame, position, timer, overlay) : null;
    if (!row || row.occluded) issues.push({ path: `${prefix}/discards`, reason: 'unknown' });
    row?.out.forEach((tile, i) => {
      if (tile === null) issues.push({ path: `${prefix}/discards/${i}`, reason: 'unknown' });
    });
    const bottomDisplay = bottom && boardVisible ? bottomMelds(frame, screenHasChrome) : null;
    const melds = secondMeld ? null : bottomDisplay?.groups ?? display?.melds ?? null;
    if (concealedCount === null) issues.push({ path: `${prefix}/concealedCount`, reason: 'unknown' });
    if (melds === null) issues.push({ path: `${prefix}/melds`, reason: 'unknown' });
    for (const { groupIndex } of bottomDisplay?.raisedTiles ?? []) {
      issues.push({ path: `${prefix}/melds/${groupIndex}/1`, reason: 'occluded' });
      if (melds[groupIndex][3] === null) issues.push({ path: `${prefix}/melds/${groupIndex}/3`, reason: 'unknown' });
    }
    const flowerStrip = flowerObservations[position];
    const observedFlowers = boardVisible && bottom && !overlay ? bottomFlowers(frame)
      : flowerStrip ? flowerStrip.flowers : display?.flowers ?? null;
    if (observedFlowers === null) issues.push({ path: `${prefix}/flowers`, reason: 'unknown' });
    observedFlowers?.forEach((tile, i) => {
      if (tile === null) issues.push({ path: `${prefix}/flowers/${i}`, reason: 'unknown' });
    });
    return {
      position,
      concealedCount,
      hand: observedHand,
      discards: row?.out ?? null,
      melds,
      flowers: observedFlowers,
      ...(flowerStrip ? { visibleFlowerCount: flowerStrip.visibleCount, flowerSlots: flowerStrip.slots } : {}),
      ...(bottomDisplay?.raisedTiles.length ? { raisedMeldTiles: bottomDisplay.raisedTiles } : {}),
      ...(display ? {
        visibleMeldGroups,
        flowerDisplay: flowerStrip ? flowerStrip.flowerDisplay : display.flowerDisplay,
        panelBounds: display.bounds,
        visibleMeldFaces: faces.length ? faces : visibleMeldGroups === 0 ? [] : null,
      } : {}),
    };
  });
  const discardCounts = seats.map(({ discards }, index) => issues.some(issue => issue.path === `/seats/${index}/discards`) ? null : discards?.length ?? null);
  const windMode = screenHasChrome ? 'dim-white' : 'white';
  const seatWind = boardVisible ? match(describe(frame, [1112, 678, 25, 23], windMode), winds, 0.2, 0.03) : null;
  const roundWind = boardVisible ? match(describe(frame, [22, 679, 25, 23], windMode), winds, 0.2, 0.03) : null;
  const roundDealerWind = boardVisible ? match(describe(frame, [69, 679, 25, 23], windMode), winds, 0.2, 0.03) : null;
  const remainingTiles = boardVisible ? remaining(frame) : null;
  const state = {
    observation: settlement ? 'settlement' : boardVisible ? 'table' : 'unknown',
    roundWind,
    roundDealerWind,
    seatWind,
    activeSeat: timer?.seat ?? null,
    remainingTiles,
    countdownSeconds: timer?.digit != null ? Number(timer.digit) : null,
    actionPrompts: prompts ?? (overlay ? {
      visible: true, bounds: frame.bounds(85, 427, 1000, 123), labels: null,
    } : null),
    discardMarker: boardVisible ? marker(frame, timer) : null,
    discardAnimation,
    settlement,
    seats,
    issues,
  };
  for (const [index, button] of (prompts?.buttons ?? []).entries()) {
    if (button.label === null) issues.push({ path: '/actionPrompts/buttons/' + index + '/label', reason: 'unknown' });
    if (button.enabled === null) issues.push({ path: '/actionPrompts/buttons/' + index + '/enabled', reason: 'unknown' });
  }
  for (const key of ['roundWind', 'roundDealerWind', 'seatWind', 'activeSeat', 'remainingTiles', 'countdownSeconds', 'actionPrompts', 'discardMarker', 'settlement']) {
    if (state[key] === null) issues.push({ path: `/${key}`, reason: 'unknown' });
  }
  return {
    state,
    signals: {
      boardVisible,
      gap: !boardVisible && !settlement?.outcome,
      discardCounts,
      discardCount: discardCounts.every(value => value === null) ? null : discardCounts.reduce((sum, value) => sum + (value ?? 0), 0),
      countdownVisible: timer !== null,
      discardAnimation,
      roundResult: settlement?.outcome ?? null,
      visualChangeKey: boardVisible || settlement ? badgeArt(frame, overlay, settlement) : null,
    },
    evidence: frame ? { profile: PROFILE, recognitionRevision: 4, calibrated: tiles.length > 0, tableBounds: frame.bounds(0, 0, WIDTH, HEIGHT) } : null,
    ...(input.includeHandSlots === true ? { handSlots } : {}),
  };
}

// Descriptors are non-image templates. This keeps local recognizer data small and inspectable.
export function makeVisionDescriptor(frame, bounds, mode) {
  return describe(layout(frame) ?? viewFrame(frame, 0, frame.width / WIDTH), bounds, mode)?.toString('base64') ?? null;
}
