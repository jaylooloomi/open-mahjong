import { readFileSync } from 'node:fs';
import { majiangTaiwanAtlasPath, majiangTaiwanSignatureSize, matchMajiangTaiwanTile, readMajiangTaiwanRack,
  sampleRenderedMajiangTaiwanTile } from '../phase1/majiang-taiwan-tiles.mjs';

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

const rackLime = (r, g, b) => g > 125 && g - r > 55 && g - b > 55;
const rackLight = (r, g, b) => Math.min(r, g, b) > 212;
const rackDark = (r, g, b) => Math.max(r, g, b) < 68;

function recoverFocusedRackGap(frame, board, slots, missing, matchTile) {
  if (!slots.length) return null;
  const [, top, , height] = slots[0].bounds;
  const scale = board.width / tableSize;
  const width = 27.59 * scale;
  const pitch = width + scale;
  const fringe = Math.max(1, Math.round(2 * scale));
  const centerY = top + Math.round(height / 2);
  const radius = Math.round(11 * scale);
  const nearby = x => [x - 1, x, x + 1];
  function columnShows(x, color, coverage = 0.72) {
    if (x < board.x || x >= board.x + board.width) return false;
    let hits = 0;
    for (let y = centerY - radius; y <= centerY + radius; y++) {
      const at = byteIndex(frame, x, y);
      if (color(frame.rgb[at], frame.rgb[at + 1], frame.rgb[at + 2])) hits++;
    }
    return hits >= (radius * 2 + 1) * coverage;
  }
  function tileRightEdges(left) {
    return nearby(Math.round(left + width - 1)).filter(x => columnShows(x, rackDark));
  }
  function showsFocusedTile(left) {
    return columnShows(left, rackDark) && columnShows(left - fringe, rackLime) &&
      tileRightEdges(left).some(right => columnShows(right + fringe, rackLime));
  }
  function readNeighbor(left) {
    const shoulderShows = (edge, offsets) => offsets.some(offset => columnShows(edge + Math.round(offset * scale), rackLight));
    const right = tileRightEdges(left)[0];
    // A wide glyph can cover one column of a shoulder while both sides of
    // the physical tile remain visible.
    if (right === undefined || !nearby(left).some(x => columnShows(x, rackLime)) || !shoulderShows(left, [4, 5, 6]) ||
        !shoulderShows(right, [-4, -3, -2, -1])) return null;
    // The lime glow can cover one dark edge, but the tile's unoccluded face
    // must still give two independently positioned, agreeing matches.
    const readFaces = (cropWidth, maximumError) => nearby(left)
      .flatMap(x => [0, 1, 2].map(dy => matchTile(frame, { x, y: top + dy, width: cropWidth, height })))
      .filter(match => match?.tile && match.error <= maximumError && match.margin >= 2.6);
    const nominalFaces = readFaces(width, 20);
    let faces = nominalFaces;
    const faceWidth = right - left;
    if (faces.length < 2 && faceWidth !== width && Math.abs(faceWidth - width) <= Math.max(1, scale)) {
      // Match a second fit measured up to the detected raster border.
      faces = readFaces(faceWidth, 14);
      if (nominalFaces.length && faces.some(match => match.tile !== nominalFaces[0].tile)) return null;
    }
    if (faces.length < 2 || !faces.every(match => match.tile === faces[0].tile) ||
        faces[0].tile.startsWith('flower-')) return null;
    return { tile: faces[0].tile, bounds: [left, top, Math.round(width), height] };
  }

  function readBeforeFocusedTile(left, next) {
    if (!showsFocusedTile(next) || !nearby(left).some(x => columnShows(x, rackDark)) ||
        ![2, 3, 4].some(offset => columnShows(left + Math.round(offset * scale), rackLight)) ||
        ![1, 2, 3].some(offset => columnShows(next - Math.round(offset * scale), rackLime))) return null;
    const cropWidth = Math.round(width);
    const matches = nearby(left).map(x => matchTile(frame, { x, y: top, width: cropWidth, height }))
      .filter(match => match?.tile && match.error <= 20 && match.margin >= 5);
    if (matches.length < 2 || matches.some(match => match.tile !== matches[0].tile) ||
        matches[0].tile.startsWith('flower-')) return null;
    return { tile: matches[0].tile, bounds: [left, top, cropWidth, height] };
  }

  function readInteriorFace(left) {
    if (![3, 4, 5].some(offset => columnShows(left + Math.round(offset * scale), rackLight, 0.5)) ||
        ![2, 3, 4, 5].some(offset => columnShows(left + Math.round(width - offset * scale), rackLight))) return null;
    const cropWidth = Math.round(width);
    const matches = nearby(left).flatMap(x => [-1, 0, 1].map(dy =>
      matchTile(frame, { x, y: top + dy, width: cropWidth, height })))
      .filter(match => match?.tile && match.error <= 12 && match.margin >= 6);
    if (matches.length < 2 || matches.some(match => match.tile !== matches[0].tile) ||
        matches[0].tile.startsWith('flower-')) return null;
    return { tile: matches[0].tile, bounds: [left, top, cropWidth, height] };
  }

  if (missing === 2) {
    // A pointer may obscure the first face. Its physical edges still count
    // as evidence for an unknown slot when the adjacent face is legible.
    const [anchor] = slots[0].bounds;
    const leading = nearby(Math.round(anchor - 2 * pitch)).filter(showsFocusedTile);
    if (leading.length !== 1) return null;
    const neighbor = readNeighbor(Math.round(anchor - pitch));
    return neighbor ? { at: 0, slots: [{ tile: null, bounds: [leading[0], top, Math.round(width), height] }, neighbor] } : null;
  }

  const gaps = [];
  for (let at = 1; at <= slots.length; at++) {
    const [previous] = slots[at - 1].bounds;
    const next = slots[at]?.bounds[0];
    if (next !== undefined && Math.abs(next - previous - 2 * pitch) > Math.max(2, Math.ceil(scale))) continue;
    const left = Math.round(next === undefined ? previous + pitch : next - pitch);
    // Focus can obscure a neighbor on either side of the highlighted tile.
    const tile = (showsFocusedTile(previous) ? readNeighbor(left) : null) ??
      (next === undefined ? null : readBeforeFocusedTile(left, next) ?? readInteriorFace(left));
    if (tile) gaps.push({ at, slots: [tile] });
  }
  return gaps.length === 1 ? gaps[0] : null;
}

function recoverHighlightedDraw(frame, board, slots, matchTile) {
  const last = slots.at(-1)?.bounds;
  if (!last) return null;
  const [previousX, top, previousWidth, height] = last;
  const scale = board.width / tableSize;
  const width = Math.round(27.6 * scale);
  const end = Math.min(board.x + Math.round(697 * scale) - width, previousX + previousWidth + Math.ceil(26 * scale));
  const margin = Math.max(2, Math.round(2 * scale));
  const sampleY = top + Math.round(height / 2);
  const halfHeight = Math.round(11 * scale);
  const column = (x, color) => {
    if (x < 0 || x >= frame.width) return 0;
    let hits = 0;
    for (let y = sampleY - halfHeight; y <= sampleY + halfHeight; y++) {
      const at = byteIndex(frame, x, y);
      if (color(frame.rgb[at], frame.rgb[at + 1], frame.rgb[at + 2])) hits++;
    }
    return hits / (2 * halfHeight + 1);
  };
  const shadedEdge = (r, g, b) => Math.max(r, g, b) < 160 && Math.max(r, g, b) - Math.min(r, g, b) < 23;
  const candidates = [];
  for (let left = previousX + previousWidth; left <= end; left++) {
    // At fractional display scale the glow can antialias the black left
    // border to gray. Require the actual tile shoulders, edges and glow.
    if (column(left, shadedEdge) < 0.72 || column(left - margin, rackLime) < 0.65 ||
        column(left + 1, rackLight) < 0.72 || column(left + width - 3, rackLight) < 0.72) continue;
    const right = [left + width - 1, left + width - 2, left + width].find(edge =>
      column(edge, rackDark) >= 0.72 && column(edge + 1, rackLime) >= 0.65);
    if (right === undefined) continue;
    const bounds = { x: left, y: top, width: right - left + 1, height };
    const samples = [bounds, { ...bounds, x: left - 1 }, { ...bounds, x: left + 1 }].map(rect => matchTile(frame, rect))
      .filter(match => match?.tile && match.error <= 12 && match.margin >= 2);
    if (samples.length < 2 || !samples.every(match => match.tile === samples[0].tile)) continue;
    candidates.push({ id: 'web-tile-' + (slots.length + 1), tile: samples[0].tile,
      bounds: [left, top, bounds.width, height] });
  }
  return candidates.length === 1 ? candidates[0] : null;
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
      { ...bounds, y: bounds.y + 1 },
      { ...bounds, y: bounds.y + 2 },
    ].map(box => matchTile(pixels, box)).filter(candidate => candidate?.error <= 10);
    if (candidates.length >= 2) {
      return candidates.every(candidate => candidate.tile === candidates[0].tile) ? candidates[0] : null;
    }
    // Chrome can rasterize a fractional CSS box onto whole-pixel boundaries.
    // Re-test an unresolved face at those boundaries using tight agreement.
    const raster = Object.fromEntries(Object.entries(bounds).map(([key, value]) => [key, Math.round(value)]));
    const rasterMatches = [-1, 0, 1, 2].map(offset => matchTile(pixels, { ...raster, y: raster.y + offset }))
      .filter(candidate => candidate?.error <= 8 && candidate.margin >= 1.25);
    const combined = [...candidates, ...rasterMatches];
    return rasterMatches.length >= 2 && combined.every(candidate => candidate.tile === rasterMatches[0].tile)
      ? rasterMatches[0] : null;
  }
  const rack = readMajiangTaiwanRack(frame, board, matchRackTile);
  const flowers = rack.slots.filter(slot => slot.tile?.startsWith('flower-')).map(slot => slot.tile);
  const hand = rack.slots.filter(slot => !slot.tile?.startsWith('flower-'));
  const ownTurn = readPracticeActiveSeat(frame, board) === 'bottom' && hasNaturalDiscardPrompt(frame, board);
  const expectedCount = Number.isSafeInteger(meldCount) ? 17 - 3 * meldCount : null;
  const missing = expectedCount === null ? 0 : expectedCount - hand.length;
  if (ownTurn && (missing === 1 || missing === 2)) {
    const gap = recoverFocusedRackGap(frame, board, hand, missing, matchTile);
    if (gap) {
      hand.splice(gap.at, 0, ...gap.slots);
      hand.forEach((slot, index) => { slot.id = `web-tile-${index + 1}`; });
    } else if (missing === 1) {
      const draw = recoverHighlightedDraw(frame, board, rack.slots, matchTile);
      if (draw && !draw.tile.startsWith('flower-')) hand.push(draw);
    }
  }
  const ready = ownTurn && hand.length === expectedCount && hand.every(slot => slot.tile !== null);
  return { slots: hand, flowers, ready };
}

export function readPracticeWinnerRack(frame, board) {
  const rackColor = (r, g, b) => r === 255 && g === 215 && b === 0;
  const winnerRack = {
    bottom: [100, 707, 685, 748], right: [706, 170, 747, 690],
    top: [100, 35, 685, 77], left: [36, 170, 76, 690],
  };
  const winners = Object.entries(winnerRack).filter(([, area]) => colorCount(frame, board, area, rackColor) >= 0.12);
  return winners.length === 1 ? winners[0][0] : null;
}

export function readPracticeSettlement(frame, board, controls) {
  const button = controls.find(control => control.action === 'next-round' && control.state === 'enabled');
  if (!button) return null;
  const relativeWidth = button.bounds.width / board.width;
  if (relativeWidth >= 0.08 && relativeWidth <= 0.17) return { outcome: 'draw', winner: null };
  if (relativeWidth < 0.49) return null;
  return { outcome: 'win', winner: readPracticeWinnerRack(frame, board) };
}

const riverWidth = 27.59375;
const riverHeight = 37.828125;
const riverPitch = riverWidth + 1;
const riverFirstColumns = 21;
const riverOtherColumns = 20;
const riverRowArea = 599.59375;
// In the compact layout each flex line adds the tile's 2 px bottom margin
// and the 6 px row gap. Archived captures still use the stretched layout.
const compactRiverRowPitch = riverHeight + 2 + 6;
const riverMiddleX = 391.984375;
const riverMiddleY = 372.0625;

export function restorePracticeDrawRiver(frame, board) {
  // The exhausted table draws a fixed translucent slate over the felt.
  // Undo its visible color blend locally; opaque text still covers its pixels.
  const alpha = 0.9 * 0.78;
  const shade = [14, 23, 27];
  const scale = board.width / tableSize;
  const rgb = Uint8Array.from(frame.rgb);
  for (let y = Math.ceil(board.y + 90 * scale); y < Math.floor(board.y + 695 * scale); y++) {
    let offset = byteIndex(frame, Math.ceil(board.x + 89 * scale), y);
    const end = byteIndex(frame, Math.floor(board.x + 695 * scale), y);
    for (; offset < end; offset += 3) {
      for (let color = 0; color < 3; color++) {
        const restored = Math.round((rgb[offset + color] - shade[color] * alpha) / (1 - alpha));
        rgb[offset + color] = Math.min(255, Math.max(0, restored));
      }
    }
  }
  return { ...frame, rgb };
}

export function practiceRiverLayouts(count) {
  return count > riverFirstColumns ? ['compact', 'legacy'] : ['legacy'];
}

export function practiceRiverSlots(board, count, layout = 'legacy') {
  const scale = board.width / tableSize;
  const rows = 1 + Math.ceil(Math.max(0, count - riverFirstColumns) / riverOtherColumns);
  const rowPitch = layout === 'compact' ? compactRiverRowPitch : riverRowArea / rows;
  return Array.from({ length: count }, (_, index) => {
    const row = index < riverFirstColumns ? 0 : 1 + Math.floor((index - riverFirstColumns) / riverOtherColumns);
    const offset = row ? riverFirstColumns + (row - 1) * riverOtherColumns : 0;
    const length = Math.min(row ? riverOtherColumns : riverFirstColumns, count - offset);
    const column = index - offset;
    // Every tile after the first has a one-pixel leading margin, including
    // the first tile after a line wrap in the simulator's centered flex area.
    const firstX = riverMiddleX + (row ? 0.5 : 0) - (riverWidth + (length - 1) * riverPitch) / 2;
    return {
      x: board.x + (firstX + column * riverPitch) * scale,
      y: board.y + (riverMiddleY + (row - (rows - 1) / 2) * rowPitch) * scale,
      width: riverWidth * scale,
      height: riverHeight * scale,
    };
  });
}

function riverTileBody(frame, rect) {
  const pixel = (u, v) => byteIndex(frame, Math.floor(rect.x + u * rect.width), Math.floor(rect.y + v * rect.height));
  const hasLight = (u, v) => {
    const i = pixel(u, v);
    return Math.min(frame.rgb[i], frame.rgb[i + 1], frame.rgb[i + 2]) > 202;
  };
  const hasBorder = (u, v) => {
    const i = pixel(u, v);
    const r = frame.rgb[i], g = frame.rgb[i + 1], b = frame.rgb[i + 2];
    return Math.max(r, g, b) < 143 || (g >= 144 && g > r * 2 && g > b * 2);
  };
  const heights = [0.20, 0.36, 0.54, 0.70, 0.83];
  const across = [0.18, 0.35, 0.50, 0.65, 0.82];
  const left = heights.filter(v => hasLight(0.075, v) || hasLight(0.105, v)).length;
  const right = heights.filter(v => hasLight(0.90, v) || hasLight(0.93, v)).length;
  if (left + right < 6 || Math.min(left, right) < 2 ||
      ![0.078, 0.92].some(v => across.filter(u => hasLight(u, v)).length >= 4)) return false;
  if ([0.007, 0.027, 0.97, 0.985].some(v => across.filter(u => hasBorder(u, v)).length >= 4)) return true;
  return [[0.01, 0.035], [0.96, 0.987]].every(edges => edges.some(u => heights.filter(v => hasBorder(u, v)).length >= 4));
}

function riverTileSurface(frame, rect, heights = [0.075, 0.92]) {
  return heights.some(v => [0.22, 0.36, 0.5, 0.64, 0.78].filter(u => {
    const at = byteIndex(frame, Math.floor(rect.x + u * rect.width), Math.floor(rect.y + v * rect.height));
    return Math.min(frame.rgb[at], frame.rgb[at + 1], frame.rgb[at + 2]) > 198;
  }).length >= 4);
}

function visibleWhiteDragon(frame, rect) {
  // A passing call announcement can cover the lower half while both thick
  // blue rails and the top join of this tile's unique outline remain visible.
  const rgb = (u, v) => {
    const i = byteIndex(frame, Math.floor(rect.x + u * rect.width), Math.floor(rect.y + v * rect.height));
    return [frame.rgb[i], frame.rgb[i + 1], frame.rgb[i + 2]];
  };
  const blue = (u, v) => {
    const [r, g, b] = rgb(u, v);
    return b >= 81 && b - r >= 34 && b - g >= 23;
  };
  const bridge = [0.158, 0.181, 0.207].some(v => [0.25, 0.32, 0.4, 0.48, 0.56, 0.64, 0.72, 0.79, 0.83]
    .filter(u => blue(u, v)).length >= 8);
  const rails = [0.271, 0.323, 0.373, 0.423, 0.459].filter(v =>
    blue(0.265, v) && blue(0.845, v) && [0.46, 0.56, 0.66].every(u => Math.min(...rgb(u, v)) >= 215)).length;
  return bridge && rails >= 4;
}

function showsCallPlaque(frame, rect) {
  const x0 = Math.ceil(rect.x), right = Math.floor(rect.x + rect.width);
  const y0 = Math.ceil(rect.y + rect.height * 0.48), bottom = Math.floor(rect.y + rect.height * 0.68);
  if (x0 < 0 || right >= frame.width || y0 < 0 || bottom + 2 >= frame.height) return false;
  for (let y = y0; y <= bottom; y++) {
    let run = 0;
    for (let x = x0; x <= right; x++) {
      const i = byteIndex(frame, x, y), fill = i + frame.width * 6;
      const r = frame.rgb[i], g = frame.rgb[i + 1], b = frame.rgb[i + 2];
      const purple = r >= 43 && g <= 40 && r - g >= 20 && b - g >= 20 && Math.abs(r - b) <= 35;
      const white = Math.min(frame.rgb[fill], frame.rgb[fill + 1], frame.rgb[fill + 2]) >= 242;
      run = purple && white ? run + 1 : 0;
      if (run >= rect.width * 0.45) return true;
    }
  }
  return false;
}

function callCoversRiverTile(frame, bounds) {
  return riverTileSurface(frame, bounds, [0.075]) && showsCallPlaque(frame, bounds);
}

function approachingTailBounds(frame, bounds, scale) {
  const left = Math.ceil(bounds.x + 0.09 * bounds.width);
  const right = Math.floor(bounds.x + 0.91 * bounds.width);
  const light = (r, g, b) => Math.min(r, g, b) > 210;
  const dark = (r, g, b) => Math.max(r, g, b) < 143;
  function ratio(y, matches) {
    let count = 0;
    for (let x = left; x <= right; x++) {
      const index = byteIndex(frame, x, y);
      count += Number(matches(frame.rgb[index], frame.rgb[index + 1], frame.rgb[index + 2]));
    }
    return count / (right - left + 1);
  }
  if (ratio(Math.round(bounds.y), light) < 0.85) return null;
  const lowest = Math.round(bounds.y - 2.5 * scale);
  for (let y = lowest; y >= Math.round(bounds.y - 4.25 * scale); y--) {
    if (ratio(y, dark) >= 0.9 && ratio(y + Math.ceil(1.4 * scale), light) >= 0.8) return { ...bounds, y };
  }
  return null;
}

export function createPracticeRiverUpperFaceMatcher(atlas) {
  const { width, height } = majiangTaiwanSignatureSize;
  if (atlas.width !== width || atlas.height !== height) return () => null;
  const cutoffs = [width * 4 * 3, width * 5 * 3];
  const signatures = Object.entries(atlas.signatures).map(([tile, base]) => ({ tile, samples:
    [base, ...(atlas.renderedSignatures?.[tile] ?? [])].map(value => Buffer.from(value, 'base64')) }));
  if (signatures.length < 2 || signatures.some(item => item.samples.some(value => value.length !== width * height * 3))) return () => null;
  function identify(observed, end) {
    function difference(sample) {
      let difference = 0;
      for (let i = 0; i < end; i++) difference += Math.abs(sample[i] - observed[i]);
      return difference / end;
    }
    const [first, second] = signatures.map(({ tile, samples }) => ({ tile, error: Math.min(...samples.map(difference)) }))
      .sort((a, b) => a.error - b.error);
    const margin = second.error - first.error;
    const distinctive = first.error <= 10.5 && margin >= 4 || first.error <= 16.5 && margin >= 4.5;
    return distinctive && !first.tile.startsWith('flower-') ? first.tile : null;
  }
  return (frame, rect) => {
    if (!showsCallPlaque(frame, rect)) return null;
    // Only the atlas rows safely above the visible plaque are evidence.
    // Require the same high-margin face with both prefix lengths and over
    // at least two measured subpixel phases before using the partial read.
    const scale = rect.width / riverWidth;
    const votes = [-0.4, 0, 0.4].flatMap(dy => {
      const observed = Buffer.from(sampleRenderedMajiangTaiwanTile(frame, { ...rect, y: rect.y + dy * scale }), 'base64');
      const [short, long] = cutoffs.map(end => identify(observed, end));
      return short && short === long ? [short] : [];
    });
    return votes.length >= 2 && votes.every(tile => tile === votes[0]) ? votes[0] : null;
  };
}

let upperFaceMatcher;
function matchCoveredRiverFace(frame, rect) {
  if (upperFaceMatcher === undefined) {
    if (!showsCallPlaque(frame, rect)) return null;
    try {
      upperFaceMatcher = createPracticeRiverUpperFaceMatcher(JSON.parse(readFileSync(majiangTaiwanAtlasPath, 'utf8')));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      upperFaceMatcher = null;
    }
  }
  return upperFaceMatcher?.(frame, rect) ?? null;
}

function riverFace(frame, bounds, matchTile, stable = false) {
  const direct = matchTile(frame, bounds);
  if (direct?.tile) return direct.tile;
  const scale = bounds.width / riverWidth;
  const alternatives = [[-0.45, 0], [0.45, 0], [0, -0.45], [0, 0.45]].flatMap(([dx, dy]) => {
    const match = matchTile(frame, { ...bounds, x: bounds.x + dx * scale, y: bounds.y + dy * scale });
    return match?.tile ? [match] : [];
  });
  if (alternatives.length && alternatives.every(match => match.tile === alternatives[0].tile)) return alternatives[0].tile;
  if (!stable || alternatives.length) return null;
  const precise = [[-1.1, 0.55, 0], [-0.55, 1.1, 0.60], [0.55, 0, -1.10], [-0.55, 0.55, -1.10]]
    .flatMap(([dx, dy, dw]) => {
      const match = matchTile(frame, { x: bounds.x + (dx - dw / 2) * scale, y: bounds.y + (dy - dw / 2) * scale,
        width: bounds.width + dw * scale, height: bounds.height + dw * scale });
      return match?.tile && match.error <= 12 ? [match.tile] : [];
    });
  if (precise.length >= 2 && precise.every(tile => tile === precise[0])) return precise[0];
  return visibleWhiteDragon(frame, bounds) ? 'P' : matchCoveredRiverFace(frame, bounds);
}

let cachedRiverGrid;

function riverGrids(board) {
  const key = [board.x, board.y, board.width, board.height].join(',');
  if (cachedRiverGrid?.key !== key) {
    const layouts = [];
    for (let count = 75; count > 0; count--) {
      for (const layout of practiceRiverLayouts(count)) layouts.push(practiceRiverSlots(board, count, layout));
    }
    cachedRiverGrid = { key, layouts };
  }
  return cachedRiverGrid.layouts;
}

function locateRiverGrid(frame, board, detections, readFace) {
  const scale = board.width / tableSize;
  const bodyCache = new Map();
  const bodyAt = bounds => {
    const key = `${bounds.x},${bounds.y}`;
    if (!bodyCache.has(key)) bodyCache.set(key, riverTileBody(frame, bounds) ||
      riverTileSurface(frame, bounds) && readFace(bounds, true) !== null ||
      callCoversRiverTile(frame, bounds));
    return bodyCache.get(key);
  };
  // A visually valid river includes every slot. A centered subset of an
  // overlapping flight cannot be promoted to a newly settled grid.
  for (const slots of riverGrids(board)) if (isGrid(slots)) return slots;
  return null;

  function isGrid(slots) {
    if (!bodyAt(slots[0]) || !bodyAt(slots.at(-1)) || !slots.every(bodyAt)) return false;
    if (detections.some(detection => !slots.some(bounds =>
      Math.abs(bounds.x - detection.x) < 3 * scale && Math.abs(bounds.y - detection.y) < 4 * scale) &&
      readFace(detection))) return false;
    const hasExtra = slots.some((slot, index) => {
      const before = index === 0 || slot.y !== slots[index - 1].y;
      const after = index === slots.length - 1 || slot.y !== slots[index + 1].y;
      const adjacent = (before ? [-1] : []).concat(after ? [1] : []);
      return adjacent.some(direction => {
        const x = slot.x + direction * riverPitch * scale;
        const bounds = { ...slot, x };
        return x > board.x + 87 * scale && x + slot.width < board.x + 698 * scale &&
          riverTileSurface(frame, bounds) && readFace(bounds);
      });
    });
    return !hasExtra;
  }
}

function findRiverFlight(frame, board, position, counts, prior, detections, matchTile) {
  const scale = board.width / tableSize;
  const vertical = position === 'top' || position === 'bottom';
  const sign = position === 'top' || position === 'left' ? -1 : 1;
  const all = [];
  for (const count of counts) {
    for (const layout of practiceRiverLayouts(count)) {
      const candidate = findForLayout(count, layout);
      if (candidate) all.push(candidate);
    }
  }
  all.sort((a, b) => b.aligned - a.aligned);
  return all.length && all[0].aligned !== all[1]?.aligned ? all[0] : null;

  function findForLayout(count, layout) {
    const preceding = practiceRiverSlots(board, count, layout);
    const last = preceding.pop();
    const aligned = preceding.filter((slot, index) => riverTileBody(frame, slot) ||
      prior[index]?.tile && riverTileSurface(frame, slot) && riverFace(frame, slot, matchTile, true) === prior[index].tile).length;
    if (preceding.length && aligned < Math.ceil(preceding.length * (position === 'left' ? 0.62 : 0.80))) return null;
    const previousTail = prior[preceding.length - 1]?.tile;
    const tailAnchored = Boolean(previousTail && riverFace(frame, preceding.at(-1), matchTile, true) === previousTail);
    const alreadyPlaced = bounds => preceding.some(slot =>
      Math.abs(slot.x - bounds.x) < 5 * scale && Math.abs(slot.y - bounds.y) < 5 * scale);
    const contours = detections.filter(({ bounds, tile }) => {
      const along = (vertical ? bounds.y - last.y : bounds.x - last.x) * sign;
      const across = vertical ? bounds.x - last.x : bounds.y - last.y;
      return tile && along > 7 * scale && Math.abs(across) < 5 * scale && !alreadyPlaced(bounds);
    });
    if (contours.length === 1) {
      return { tile: contours[0].tile, bounds: contours[0].bounds, position, count, aligned, tailAnchored, layout };
    }
    if (contours.length > 1) return null;
    const fits = [];
    for (let distance = 7; distance < 321; distance += 0.75) {
      const delta = distance * sign * scale;
      const bounds = { ...last, x: last.x + (vertical ? 0 : delta), y: last.y + (vertical ? delta : 0) };
      if (bounds.x < board.x + 90 * scale || bounds.x + bounds.width > board.x + 694 * scale ||
          bounds.y < board.y + 91 * scale || bounds.y + bounds.height > board.y + 694 * scale) break;
      if (alreadyPlaced(bounds) || !riverTileBody(frame, bounds)) continue;
      const tile = riverFace(frame, bounds, matchTile);
      if (tile) fits.push({ tile, distance, bounds });
    }
    if (fits.length && fits.every(fit => fit.tile === fits[0].tile && Math.abs(fit.distance - fits[0].distance) <= 8)) {
      const match = fits[Math.floor(fits.length / 2)];
      // A ray-based crop may include the ink of an older crossed tile.
      // A nearby readable contour takes precedence over that synthetic crop.
      if (detections.some(({ tile, bounds }) => tile && tile !== match.tile &&
          Math.abs(bounds.x - match.bounds.x) <= 3.5 * scale &&
          Math.abs(bounds.y - match.bounds.y) <= 3.5 * scale)) return null;
      return { tile: match.tile, bounds: match.bounds, position, count, aligned, tailAnchored, layout };
    }
    return null;
  }
}

function readRasterRiverTail(frame, bounds, matchTile) {
  const pixels = Object.fromEntries(Object.entries(bounds).map(([key, value]) => [key, Math.round(value)]));
  const matches = [0, 1].flatMap(dx => [0, 1, 2].flatMap(dy => [-1, -2].flatMap(dw => {
    const match = matchTile(frame, { ...pixels, x: pixels.x + dx, y: pixels.y + dy, width: pixels.width + dw });
    return match?.tile && match.error <= 8 && match.margin >= 1.75 ? [match.tile] : [];
  })));
  return matches.length >= 2 && matches.every(tile => tile === matches[0]) ? matches[0] : null;
}

export function readPracticeRiver(frame, board, matchTile = matchMajiangTaiwanTile) {
  const faces = new Map();
  function readFace(bounds, stable = false) {
    const key = [bounds.x, bounds.y, bounds.width, bounds.height, stable].join(',');
    if (!faces.has(key)) faces.set(key, riverFace(frame, bounds, matchTile, stable));
    return faces.get(key);
  }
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
  const tileWidth = riverWidth * scale;
  const tileHeight = riverHeight * scale;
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
  const grid = locateRiverGrid(frame, board, leftEdges, readFace);
  const tail = grid?.at(-1);
  const offsetTail = tail && approachingTailBounds(frame, tail, scale);
  // A flying tail can clear the grid's loose body checks just before landing.
  // Require the actual contour's crop to corroborate the grid's face.
  const tailFace = offsetTail ? readFace(tail, true) : null;
  if (!grid || offsetTail && (!tailFace || readFace(offsetTail, true) !== tailFace)) {
    const tiles = leftEdges.map(bounds => ({ bounds, tile: readFace(bounds) }));
    return { tiles, settled: tiles.length ? null : [],
      findFlight: (position, counts, prior) => findRiverFlight(frame, board, position, counts, prior, tiles, matchTile) };
  }
  const tiles = grid.map(bounds => {
    const tile = bounds === tail
      ? (offsetTail ? tailFace : readFace(bounds, true) ?? readRasterRiverTail(frame, bounds, matchTile))
      : readFace(bounds, true);
    return { bounds, tile, ...(tile === null && callCoversRiverTile(frame, bounds) && { covered: true }) };
  });
  return { tiles, settled: tiles.every(entry => entry.tile !== null) ? tiles.map(entry => entry.tile) : null,
    aligned: true };
}
