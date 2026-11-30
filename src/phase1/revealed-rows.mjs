import { readFileSync } from 'node:fs';
import { localProfileInput, visionProfileFiles } from '../shared/local-vision-profiles.mjs';

const WIDTH = 1150;
const HEIGHT = 720;
const WIDTH_OF_FACE = 31.5;
const SHAPE_WIDTH = 24;
const SHAPE_HEIGHT = 34;
const FACE_CACHE_LIMIT = 4096;
const COLOR_WEIGHTS = [0, 2, 0, 1, 1];
const faceCache = new Map();

export const REVEALED_FACE_PROFILE_VERSION = 'mahjong-revealed-faces-v1';
export const REVEALED_FACE_SOURCE_SHA256 = '3aa71c0ff7d279d2bc0eced365343a36bb7ec947ffb5d93e0dfd47f115c86450';

const lanes = [
  { position: 'bottom', horizontal: true, from: 68, to: 1080, face: [668, 715],
    light: [668, 671, 676, 683, 691, 700], rim: [708, 710, 711, 712, 713, 714] },
  { position: 'left', horizontal: false, from: 80, to: 633, face: [6, 52],
    light: [12, 15, 21, 30, 37, 46, 49], rim: [6, 7, 8, 9, 10, 11] },
  { position: 'top', horizontal: true, from: 175, to: 1110, face: [17, 64],
    light: [20, 23, 27, 32, 39, 50], rim: [44, 46, 48, 59, 61, 63] },
  { position: 'right', horizontal: false, from: 100, to: 687, face: [1098, 1144],
    light: [1100, 1104, 1111, 1120, 1127, 1134, 1138], rim: [1139, 1140, 1141, 1142, 1143, 1144] },
];

const white = (r, g, b) => Math.min(r, g, b) > 138 && Math.max(r, g, b) - Math.min(r, g, b) < 63;
const orange = (r, g, b) => r > 150 && r > g + 14 && g > b + 35 && g > 77;
const gold = (r, g, b) => r > 165 && g > 110 && r >= g && g > b + 45;
const greenReview = (r, g, b) => r > 66 && g >= r && g > b + 49 && b < 69;

let faceProfiles;
function loadProfiles() {
  if (faceProfiles) return faceProfiles;
  let stored;
  try {
    stored = JSON.parse(readFileSync(localProfileInput(visionProfileFiles.revealedFaces), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') {
      faceProfiles = [];
      return faceProfiles;
    }
    throw new Error('Could not read the local revealed face profile. Rebuild it from the annotated recording.', { cause: error });
  }
  if (stored?.version !== REVEALED_FACE_PROFILE_VERSION || stored.sourceSha256 !== REVEALED_FACE_SOURCE_SHA256 ||
    !Array.isArray(stored.rows) || !stored.rows.length) {
    throw new Error('Unsupported revealed face profile. Rebuild it from the annotated recording.');
  }
  faceProfiles = stored.rows.map(row => {
    const { tile, mask } = row ?? {};
    const decoded = typeof mask === 'string' ? Buffer.from(mask, 'base64') : null;
    if (typeof tile !== 'string' || !/^(?:[1-9][mps]|[ESWNPCF])$/.test(tile) ||
      decoded?.length !== SHAPE_WIDTH * SHAPE_HEIGHT || decoded.some(value => value > 4)) {
      throw new Error('Invalid revealed face profile entry. Rebuild it from the annotated recording.');
    }
    return { tile, mask: decoded };
  });
  return faceProfiles;
}

function normalize(input) {
  if (typeof input?.pixel === 'function' && typeof input?.bounds === 'function') return input;
  const data = input?.data ?? input?.rgb;
  const width = input?.width;
  const height = input?.height;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 850 || height < 520 ||
    data?.length !== width * height * 3 || Math.abs(width / height - WIDTH / HEIGHT) > 0.02) return null;
  const sx = width / WIDTH;
  const sy = height / HEIGHT;
  return {
    pixel(x, y, fn) {
      const index = (Math.round(y * sy) * width + Math.round(x * sx)) * 3;
      return fn(data[index], data[index + 1], data[index + 2]);
    },
    bounds(x, y, width, height) {
      return [Math.round(x * sx), Math.round(y * sy), Math.round(width * sx), Math.round(height * sy)];
    },
  };
}

function occupancy(frame, [left, top, width, height], step, test) {
  let count = 0;
  let total = 0;
  for (let y = top; y < top + height; y += step) {
    for (let x = left; x < left + width; x += step) {
      count += Number(frame.pixel(x, y, test));
      total++;
    }
  }
  return count / total;
}

function reviewControls(frame) {
  const hasBack = occupancy(frame, [13, 10, 43, 42], 5, gold) >= 0.43;
  const hasCamera = occupancy(frame, [64, 10, 42, 42], 5, gold) >= 0.43;
  if (!hasBack || !hasCamera) return false;
  if (occupancy(frame, [360, 502, 475, 53], 11, greenReview) >= 0.68) return true;

  // The review view overlays discards on its green panels. A populated bottom
  // panel can be covered, while independent top and side margins stay visible.
  const alternateMargins = [[310, 153, 470, 20], [189, 83, 67, 53], [896, 154, 64, 39]];
  return alternateMargins.filter(bounds => occupancy(frame, bounds, 5, greenReview) >= 0.82).length >= 2;
}

function readLane(frame, lane) {
  const spans = [];
  let first = null;
  let last = null;
  function close() {
    if (first === null) return;
    const size = last - first + 1;
    if (size >= 20) spans.push({ first, last, size });
    first = null;
  }

  for (let along = lane.from; along <= lane.to; along++) {
    const test = (depth, color) => lane.horizontal
      ? frame.pixel(along, depth, color)
      : frame.pixel(depth, along, color);
    let brightness = 0;
    for (const depth of lane.light) {
      brightness += Number(test(depth, white));
      if (brightness === 2) break;
    }
    if (brightness < 2 || !lane.rim.some(depth => test(depth, orange))) continue;
    if (first !== null && along - last > 4) close();
    if (first === null) first = along;
    last = along;
  }
  close();
  return spans;
}

function faceRect(lane, along, width) {
  const [from, to] = lane.face;
  return lane.horizontal ? [along, from, width, to - from] : [from, along, to - from, width];
}

function upperFaceRect(frame, rect) {
  const [x, , width] = rect;
  const exposedTop = occupancy(frame, [x + 4, 3, width - 8, 9], 2, white);
  const highRim = occupancy(frame, [x + 3, 43, width - 6, 7], 2, orange);
  if (highRim >= 0.28 && exposedTop >= 0.57) return [x, 0, width, 48];
  return rect;
}

function pigment(r, g, b) {
  if (r > 125 && r > g + 49 && r > b + 45) return 3;
  if (g > r + 26 && g > b + 17 && g > 80) return 4;
  if (Math.max(r, g, b) < 138) return 1;
  if (white(r, g, b)) return 2;
  return 0;
}

function faceMask(frame, lane, rect) {
  const [x, y, width, height] = rect;
  const mask = new Uint8Array(SHAPE_WIDTH * SHAPE_HEIGHT);
  for (let row = 0; row < SHAPE_HEIGHT; row++) {
    const down = 0.04 + 0.82 * (row + 0.5) / SHAPE_HEIGHT;
    for (let col = 0; col < SHAPE_WIDTH; col++) {
      const across = 0.06 + 0.88 * (col + 0.5) / SHAPE_WIDTH;
      let sx, sy;
      if (lane.position === 'left') {
        sx = x + (1 - down) * width;
        sy = y + across * height;
      } else if (lane.position === 'right') {
        sx = x + down * width;
        sy = y + (1 - across) * height;
      } else {
        sx = x + across * width;
        sy = y + down * height;
      }
      mask[row * SHAPE_WIDTH + col] = frame.pixel(sx, sy, pigment);
    }
  }
  return mask;
}

export function makeRevealedFaceProfile(input, position, rect) {
  const frame = normalize(input);
  const lane = lanes.find(candidate => candidate.position === position);
  if (!frame || !lane || !Array.isArray(rect) || rect.length !== 4 || !rect.every(Number.isFinite)) return null;
  return encodeMask(faceMask(frame, lane, rect));
}

function rates(mask, color) {
  const stride = SHAPE_WIDTH + 1;
  const sums = new Uint16Array(stride * (SHAPE_HEIGHT + 1));
  for (let y = 0; y < SHAPE_HEIGHT; y++) {
    let row = 0;
    for (let x = 0; x < SHAPE_WIDTH; x++) {
      row += Number(mask[y * SHAPE_WIDTH + x] === color);
      sums[(y + 1) * stride + x + 1] = sums[y * stride + x + 1] + row;
    }
  }
  return (l, t, r, b) => (sums[b * stride + r] - sums[t * stride + r] -
    sums[b * stride + l] + sums[t * stride + l]) / ((r - l) * (b - t));
}

function whiteDragon(mask) {
  let nDark = 0;
  let nColor = 0;
  for (const color of mask) {
    nDark += Number(color === 1);
    nColor += Number(color === 3 || color === 4);
  }
  if (nDark < 150 || nColor > 18) return false;
  const dark = rates(mask, 1);
  const pale = rates(mask, 2);
  for (let l = 1; l <= 7; l++) {
    for (let r = 17; r <= 23; r++) {
      if (r - l < 14) continue;
      for (let t = 2; t <= 10; t++) {
        if (dark(l, t, r, t + 2) < 0.67) continue;
        for (let b = 22; b <= 33; b++) {
          if (dark(l, b - 2, r, b) < 0.67) continue;
          if (dark(l, t + 2, l + 3, b - 2) < 0.64 || dark(r - 3, t + 2, r, b - 2) < 0.64) continue;
          if (pale(l + 5, t + 4, r - 5, b - 4) >= 0.91) return true;
        }
      }
    }
  }
  return false;
}

function encodeMask(mask) {
  return Buffer.from(mask.buffer, mask.byteOffset, mask.byteLength).toString('base64');
}

function compare(mask, reference, xShift, yShift) {
  let difference = 0;
  let total = 0;
  for (let y = 3; y < SHAPE_HEIGHT - 1; y++) {
    for (let x = 2; x < SHAPE_WIDTH - 2; x++) {
      const a = mask[y * SHAPE_WIDTH + x];
      const b = reference[(y + yShift) * SHAPE_WIDTH + x + xShift];
      const mass = COLOR_WEIGHTS[a] + COLOR_WEIGHTS[b];
      total += mass;
      if (a !== b) difference += mass;
    }
  }
  return total >= 90 ? difference / total : Infinity;
}

function matchProfile(mask) {
  const pale = rates(mask, 2);
  const topBlank = pale(2, 0, SHAPE_WIDTH - 2, 5) >= 0.61;
  // Some pips reach the upper crop. Require two separate tile margins when
  // the upper patch does not establish a visible face.
  const tileEdges = pale(0, 5, 4, 29) >= 0.75 && pale(SHAPE_WIDTH - 4, 5, SHAPE_WIDTH, 29) >= 0.75;
  if (!topBlank && !tileEdges) return null;
  const nearest = new Map();
  for (const { tile, mask: reference } of loadProfiles()) {
    let distance = Infinity;
    for (const dx of [0, -1, 1]) {
      for (const dy of [0, -1, 1]) distance = Math.min(distance, compare(mask, reference, dx, dy));
    }
    if (distance < (nearest.get(tile) ?? Infinity)) nearest.set(tile, distance);
  }
  const [[tile = null, distance = Infinity] = [], [, next = Infinity] = []] = [...nearest].sort((a, b) => a[1] - b[1]);
  return distance <= 0.15 && next - distance >= 0.08 ? tile : null;
}

function readFace(frame, lane, rect) {
  const mask = faceMask(frame, lane, rect);
  const key = (lane.horizontal ? 'horizontal/' : 'vertical/') + encodeMask(mask);
  if (faceCache.has(key)) return faceCache.get(key);
  const shape = whiteDragon(mask) ? 'P' : null;
  const profile = lane.horizontal ? matchProfile(mask) : null;
  const tile = shape && profile && shape !== profile ? null : shape ?? profile;
  if (faceCache.size === FACE_CACHE_LIMIT) faceCache.clear();
  faceCache.set(key, tile);
  return tile;
}

function recognizedWidth(span) {
  const tiles = Math.round(span.size / WIDTH_OF_FACE);
  return tiles >= 1 && span.size / tiles >= 29 && span.size / tiles <= 34 ? tiles : 0;
}

function makeSeat(frame, lane, spans, readLabels) {
  const rows = [];
  const unresolvedSpans = [];
  let earlierEnd = null;
  for (const span of spans) {
    if (earlierEnd != null && span.first - earlierEnd > 17) {
      unresolvedSpans.push(frame.bounds(...faceRect(lane, earlierEnd + 1, span.first - earlierEnd - 1)));
    }
    earlierEnd = span.last;
    const number = recognizedWidth(span);
    const regularBounds = faceRect(lane, span.first, span.size);
    const bounds = frame.bounds(...regularBounds);
    if (!number) { unresolvedSpans.push(bounds); continue; }
    const width = span.size / number;
    const faces = [];
    let raised = false;
    for (let i = 0; i < number; i++) {
      const start = Math.round(span.first + i * width);
      const end = Math.round(span.first + (i + 1) * width);
      const regular = faceRect(lane, start, end - start);
      const rect = lane.position === 'top' ? upperFaceRect(frame, regular) : regular;
      if (lane.position === 'top' && rect[1] === 0) raised = true;
      faces.push({ tile: readLabels ? readFace(frame, lane, rect) : null, bounds: frame.bounds(...rect) });
    }
    const topBounds = raised ? frame.bounds(regularBounds[0], 0, regularBounds[2], lane.face[1]) : bounds;
    rows.push({ bounds: topBounds, faces });
  }
  return { position: lane.position, rows, unresolvedSpans };
}

// Read only outer face-up lanes in the explicit result review table. The caller
// associates this post-result evidence with its round and source locator.
export function observeRevealedHands(input, { readLabels = true } = {}) {
  const frame = normalize(input);
  if (!frame || !reviewControls(frame)) return null;
  const seatSpans = lanes.map(lane => readLane(frame, lane));
  if (!seatSpans.every(spans => spans.reduce((sum, span) => sum + recognizedWidth(span), 0) >= 6)) return null;
  return {
    layout: 'settlement-table-v1',
    seats: lanes.map((lane, i) => makeSeat(frame, lane, seatSpans[i], readLabels)),
  };
}
