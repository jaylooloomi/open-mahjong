import { readFileSync } from 'node:fs';
import { localProfileInput, visionProfileFiles } from '../shared/local-vision-profiles.mjs';

const width = 1150;
const height = 720;
const maxVariants = 8;
const maxCachedDigits = 2048;

export const SETTLEMENT_PROFILE_VERSION = 'winner-score-display-v1';
export const SETTLEMENT_PROFILE_SOURCE_SHA256 = '3aa71c0ff7d279d2bc0eced365343a36bb7ec947ffb5d93e0dfd47f115c86450';

let currentProfile;
const digitCache = new Map();

function isMask(value, size) {
  return typeof value === 'string' && value.length === size * 2 && /^[a-f0-9]+$/u.test(value);
}

function availableProfile() {
  if (currentProfile !== undefined) return currentProfile;
  let candidate;
  try {
    candidate = JSON.parse(readFileSync(localProfileInput(visionProfileFiles.settlementDisplay), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return (currentProfile = null);
    throw new Error('Could not read the local settlement display profile.', { cause: error });
  }
  const maskLists = Object.entries(candidate?.digits ?? {});
  if (candidate?.version !== SETTLEMENT_PROFILE_VERSION || candidate.sourceSha256 !== SETTLEMENT_PROFILE_SOURCE_SHA256 ||
      !Array.isArray(candidate.anchors) || candidate.anchors.length !== labelRects.length ||
      !candidate.anchors.every(mask => isMask(mask, 96)) ||
      maskLists.length !== 10 || maskLists.some(([digit, masks]) => !/^[0-9]$/u.test(digit) || !Array.isArray(masks) ||
        !masks.length || masks.length > maxVariants || !masks.every(mask => isMask(mask, 27)))) {
    throw new Error('Unsupported local settlement display profile.');
  }
  currentProfile = {
    anchors: candidate.anchors.map(mask => Buffer.from(mask, 'hex')),
    digits: new Map(maskLists.map(([digit, masks]) => [digit, masks.map(mask => Buffer.from(mask, 'hex'))])),
  };
  return currentProfile;
}

const yellow = (r, g, b) => r >= 171 && g >= 137 && b <= 130 && r - b >= 72 && g - b >= 48;
const white = (r, g, b) => Math.min(r, g, b) >= 165 && Math.max(r, g, b) - Math.min(r, g, b) <= 70;
const darkRed = (r, g, b) => r >= 31 && r <= 110 && g <= 26 && b <= 32 && r - g >= 22 && r - b >= 22;
const borderRed = (r, g, b) => r >= 110 && r - g >= 90 && r - b >= 90;
const labelRects = [[386, 509, 104, 27], [381, 541, 121, 27], [381, 636, 121, 28], [639, 636, 94, 27]];
const anchorColors = [yellow, white, white, yellow];
const bitCounts = Array.from({ length: 256 }, (_, number) => {
  let count = 0;
  for (; number; number &= number - 1) count++;
  return count;
});

function normalize(input) {
  if (typeof input?.pixel === 'function' && typeof input?.bounds === 'function') return input;
  const data = input?.data ?? input?.rgb;
  const frameWidth = input?.width;
  const frameHeight = input?.height;
  if (!Number.isSafeInteger(frameWidth) || !Number.isSafeInteger(frameHeight) ||
      frameWidth < 900 || frameHeight < 550 || Math.abs(frameWidth / frameHeight - width / height) > 0.015 ||
      data?.length !== frameWidth * frameHeight * 3) return null;
  const sx = frameWidth / width;
  const sy = frameHeight / height;
  return {
    pixel(x, y, test) {
      const i = (Math.floor(y * sy) * frameWidth + Math.floor(x * sx)) * 3;
      return test(data[i], data[i + 1], data[i + 2]);
    },
    bounds(x, y, w, h) {
      const left = Math.round(x * sx);
      const top = Math.round(y * sy);
      return [left, top, Math.round((x + w) * sx) - left, Math.round((y + h) * sy) - top];
    },
  };
}

function occupancy(frame, [left, top, w, h], ink, step) {
  let hit = 0;
  let count = 0;
  for (let y = top; y < top + h; y += step) {
    for (let x = left; x < left + w; x += step) {
      if (frame.pixel(x, y, ink)) hit++;
      count++;
    }
  }
  return hit / count;
}

function describe(frame, [x, y, w, h], columns, rows, ink) {
  const mask = Buffer.alloc(Math.ceil(columns * rows / 8));
  for (let row = 0; row < rows; row++) {
    const py = y + Math.floor(h * (row + 0.5) / rows);
    for (let col = 0; col < columns; col++) {
      const px = x + Math.floor(w * (col + 0.5) / columns);
      if (!frame.pixel(px, py, ink)) continue;
      const bit = row * columns + col;
      mask[bit >> 3] |= 1 << (7 - (bit & 7));
    }
  }
  return mask;
}

function distance(a, b) {
  let disagreement = 0;
  let union = 0;
  for (let i = 0; i < a.length; i++) {
    disagreement += bitCounts[a[i] ^ b[i]];
    union += bitCounts[a[i] | b[i]];
  }
  return union ? disagreement / union : 1;
}

function stablePanel(frame, anchorMasks) {
  if (occupancy(frame, [20, 104, 25, 528], borderRed, 6) < 0.82 ||
      occupancy(frame, [441, 575, 168, 53], darkRed, 5) < 0.94 ||
      occupancy(frame, [925, 557, 132, 90], darkRed, 5) < 0.77) return false;
  return labelRects.every((rect, i) =>
    distance(describe(frame, rect, 48, 16, anchorColors[i]), anchorMasks[i]) < 0.25);
}

function yellowComponents(frame, [left, top, w, h]) {
  const components = [];
  for (let x = left; x < left + w; x++) {
    let high = top + h;
    let low = top - 1;
    for (let y = top; y < top + h; y++) {
      if (!frame.pixel(x, y, yellow)) continue;
      high = Math.min(high, y);
      low = Math.max(low, y);
    }
    if (high > low) continue;
    const prior = components.at(-1);
    if (prior && x === prior.right + 1) {
      prior.right = x;
      prior.top = Math.min(prior.top, high);
      prior.bottom = Math.max(prior.bottom, low);
    } else {
      components.push({ left: x, top: high, right: x, bottom: low });
    }
  }
  return components.map(({ left, top, right, bottom }) => [left, top, right - left + 1, bottom - top + 1]);
}

function matchDigit(frame, rect, rowTop, profile) {
  const [, y, w, h] = rect;
  if (h <= 9 && w <= 7 && y - rowTop >= 23) return ',';
  if (w < 7 || w > 16 || h < 15 || h > 23 || y - rowTop > 14) return null;
  const shape = describe(frame, rect, 12, 18, yellow);
  const signature = shape.toString('hex');
  if (digitCache.has(signature)) return digitCache.get(signature);
  const results = [...profile.digits].map(([digit, masks]) => ({
    digit, error: Math.min(...masks.map(mask => distance(shape, mask))),
  })).sort((a, b) => a.error - b.error);
  const digit = results[0].error <= 0.25 && results[1].error - results[0].error >= 0.13 ? results[0].digit : null;
  if (digitCache.size >= maxCachedDigits) digitCache.delete(digitCache.keys().next().value);
  digitCache.set(signature, digit);
  return digit;
}

function readNumber(frame, { label, labelRect, rect, pattern }, profile) {
  const result = { label, text: null, value: null, bounds: frame.bounds(...rect), labelBounds: frame.bounds(...labelRect) };
  const blobs = yellowComponents(frame, rect);
  if (!blobs.length || blobs.length > 10 || blobs[0][0] <= rect[0] ||
      blobs.at(-1)[0] + blobs.at(-1)[2] >= rect[0] + rect[2]) return result;
  const pieces = blobs.map(blob => matchDigit(frame, blob, rect[1], profile));
  const text = pieces.includes(null) ? null : pieces.join('');
  if (!text || !pattern.test(text)) return result;
  const left = blobs[0][0];
  const top = Math.min(...blobs.map(blob => blob[1]));
  const right = blobs.at(-1)[0] + blobs.at(-1)[2];
  const bottom = Math.max(...blobs.map(blob => blob[1] + blob[3]));
  return { ...result, text, value: Number(text.replaceAll(',', '')), bounds: frame.bounds(left, top, right - left, bottom - top) };
}

const currency = /^(?:0|[1-9]\d{0,2}(?:,\d{3}){0,2})$/u;
const tai = /^\d{1,2}$/u;
const fields = [
  { key: 'handWinnings', label: '當手贏得', labelRect: labelRects[1], rect: [500, 538, 111, 35], pattern: currency },
  { key: 'totalReceived', label: '共得神幣', labelRect: labelRects[2], rect: [500, 631, 111, 34], pattern: currency },
  { key: 'totalTai', label: '總台數', labelRect: labelRects[3], rect: [797, 631, 45, 34], pattern: tai },
];

export function createSettlementProfile(development) {
  const variants = Array.from({ length: 10 }, () => new Set());
  let anchors;
  for (const { frame: source, expected } of development) {
    const frame = normalize(source);
    if (!frame || !Array.isArray(expected) || expected.length !== fields.length) {
      throw new Error('Invalid settlement development frame.');
    }
    anchors ??= labelRects.map((rect, i) => describe(frame, rect, 48, 16, anchorColors[i]));
    if (!stablePanel(frame, anchors)) throw new Error('Development frame does not show the confirmed panel.');
    for (const [i, field] of fields.entries()) {
      const text = expected[i];
      const blobs = yellowComponents(frame, field.rect);
      if (typeof text !== 'string' || !field.pattern.test(text) || blobs.length !== text.length) {
        throw new Error('Development glyph count does not match the source label: ' + field.key);
      }
      for (const [index, blob] of blobs.entries()) {
        if (text[index] === ',') continue;
        const digit = variants[Number(text[index])];
        if (digit.size < maxVariants) digit.add(describe(frame, blob, 12, 18, yellow).toString('hex'));
      }
    }
  }
  if (!anchors || variants.some(masks => !masks.size)) throw new Error('Development frames do not cover all digits.');
  return {
    version: SETTLEMENT_PROFILE_VERSION, sourceSha256: SETTLEMENT_PROFILE_SOURCE_SHA256,
    anchors: anchors.map(mask => mask.toString('hex')),
    digits: Object.fromEntries(variants.map((masks, digit) => [digit, [...masks]])),
  };
}

// The observer transcribes explicitly labeled UI fields on this panel only.
// Callers attach the original time/frame locator and keep the game's round interval.
export function observeSettlementDisplay(input) {
  const frame = normalize(input);
  const profile = frame && availableProfile();
  if (!profile || !stablePanel(frame, profile.anchors)) return null;
  return {
    kind: SETTLEMENT_PROFILE_VERSION,
    bounds: frame.bounds(15, 99, 1120, 579),
    fields: Object.fromEntries(fields.map(field => [field.key, readNumber(frame, field, profile)])),
  };
}
