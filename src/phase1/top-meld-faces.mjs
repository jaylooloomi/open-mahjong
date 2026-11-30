import { readFileSync } from 'node:fs';
import { localProfileInput, visionProfileFiles } from '../shared/local-vision-profiles.mjs';

export const TOP_MELD_PROFILE_VERSION = 'mahjong-top-meld-faces-v2';
export const TOP_MELD_SOURCE_SHA256 = '3aa71c0ff7d279d2bc0eced365343a36bb7ec947ffb5d93e0dfd47f115c86450';

const columns = 16;
const rows = 20;
const tileCenters = [784, 761, 738];
const labelPattern = /^(?:[1-9][mps]|[ESWNPCF])$/u;
const cacheLimit = 4096;
const profileData = new WeakMap();
let runtimeProfile;

function validGroup(index) {
  return Number.isSafeInteger(index) && index >= 0 && index < 5;
}

function pale(r, g, b) {
  return Math.min(r, g, b) > 148 && Math.max(r, g, b) - Math.min(r, g, b) < 43;
}

function ink(r, g, b) {
  if (r > 105 && r > g + 35 && r > b + 34) return 2;
  if (g > 57 && g > r + 17 && g > b + 16) return 3;
  if (Math.max(r, g, b) < 131 && Math.max(r, g, b) - Math.min(r, g, b) < 43) return 1;
  return 0;
}

function depict(frame, groupIndex, slot) {
  const center = tileCenters[slot] - groupIndex * 74;
  // These horizontal face margins belong to an ordinary, flat tile in this
  // row. A raised middle tile or an orange card back fails the margins.
  let border = 0;
  for (const y of [194, 214, 216]) {
    if (frame.pixel(center - 9, y, pale)) border++;
    if (frame.pixel(center + 9, y, pale)) border++;
  }
  if (border < 5) return null;
  const mask = Buffer.alloc(columns * rows);
  let marks = 0;
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const x = center + 8 - column;
      const y = 215 - row;
      const value = frame.pixel(x, y, ink);
      mask[row * columns + column] = value;
      if (value) marks++;
    }
  }
  // Dense circles in the calibration set occupy over half the raster.
  return marks >= 18 && marks <= 240 ? mask : null;
}

export function describeTopMeldFace(frame, groupIndex, slot) {
  if (typeof frame?.pixel !== 'function' || !validGroup(groupIndex) || !Number.isInteger(slot) || !tileCenters[slot]) {
    return null;
  }
  return depict(frame, groupIndex, slot)?.toString('base64') ?? null;
}

function compile(profile) {
  if (profile?.version !== TOP_MELD_PROFILE_VERSION || profile.sourceSha256 !== TOP_MELD_SOURCE_SHA256 ||
      !Array.isArray(profile.rows) || profile.rows.length === 0) {
    throw new Error('Unsupported top meld face profile. Rebuild it from the annotated recording.');
  }
  const examples = profile.rows.map(({ label, signature } = {}) => {
    const mask = typeof signature === 'string' ? Buffer.from(signature, 'base64') : null;
    if (typeof label !== 'string' || !labelPattern.test(label) ||
        mask?.length !== columns * rows || mask.some(value => value > 3)) {
      throw new Error('Invalid top meld face profile entry.');
    }
    return { label, mask };
  });
  return { examples, cache: new Map() };
}

function loadRuntimeProfile() {
  if (runtimeProfile !== undefined) return runtimeProfile;
  try {
    runtimeProfile = JSON.parse(readFileSync(localProfileInput(visionProfileFiles.topMeldFaces), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    runtimeProfile = null;
  }
  return runtimeProfile;
}

function score(sample, example, dx = 0, dy = 0) {
  let distance = 0;
  let union = 0;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++) {
      const ix = x + dx;
      const iy = y + dy;
      const a = sample[y * columns + x];
      const b = ix >= 0 && ix < columns && iy >= 0 && iy < rows ? example[iy * columns + ix] : 0;
      if (a || b) union++;
      if (a !== b) distance += a && b ? 0.68 : 1;
    }
  }
  return distance / union;
}

function match(mask, { examples, cache }) {
  const key = mask.toString('base64');
  if (cache.has(key)) return cache.get(key);
  const distances = new Map();
  for (const { label, mask: reference } of examples) {
    let distance = score(mask, reference);
    // A single-pixel registration discrepancy can come from source scaling.
    // Keep the same match cutoff and require a distinct winning glyph.
    if (distance > 0.08 && distance < 0.55) {
      for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [-1, 1], [1, -1], [1, 1]]) {
        distance = Math.min(distance, score(mask, reference, dx, dy) + 0.015);
      }
    }
    if (distance < (distances.get(label) ?? Infinity)) distances.set(label, distance);
  }
  const ordered = [...distances].sort((a, b) => a[1] - b[1]);
  const [label, nearest] = ordered[0];
  const second = ordered[1]?.[1] ?? 0;
  const result = nearest <= 0.17 && second - nearest >= 0.065 ? label : null;
  if (cache.size >= cacheLimit) cache.clear();
  cache.set(key, result);
  return result;
}

function clearestDivider(from, to, count) {
  let index = from;
  let marks = Infinity;
  for (let i = from; i <= to; i++) {
    const next = count(i);
    if (next < marks) {
      marks = next;
      index = i;
    }
  }
  return { index, marks };
}

function roundPip(mask, left, top, right, bottom, color) {
  let inkCount = 0;
  let ofColor = 0;
  let minX = columns, maxX = -1, minY = rows, maxY = -1;
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      const value = mask[y * columns + x];
      if (value) inkCount++;
      if (value !== color) continue;
      ofColor++;
      minX = Math.min(x, minX);
      maxX = Math.max(x, maxX);
      minY = Math.min(y, minY);
      maxY = Math.max(y, maxY);
    }
  }
  const width = maxX - minX + 1;
  const height = maxY - minY + 1;
  return ofColor >= 17 && ofColor / inkCount >= 0.79 && width >= 5 && height >= 4 &&
    width / height >= 0.65 && width / height <= 1.7;
}

function fourCircleShape(mask) {
  if (mask.reduce((count, value) => count + Number(value === 2), 0) > 1) return false;
  const vertical = clearestDivider(6, 9, x => {
    let marks = 0;
    for (let y = 0; y < rows; y++) marks += Number(mask[y * columns + x] !== 0);
    return marks;
  });
  const horizontal = clearestDivider(8, 12, y => {
    let marks = 0;
    for (let x = 0; x < columns; x++) marks += Number(mask[y * columns + x] !== 0);
    return marks;
  });
  if (vertical.marks > 6 || horizontal.marks > 4) return false;
  const x = vertical.index;
  const y = horizontal.index;
  return roundPip(mask, 0, 0, x, y, 1) && roundPip(mask, x + 1, 0, columns, y, 3) &&
    roundPip(mask, 0, y + 1, x, rows, 3) && roundPip(mask, x + 1, y + 1, columns, rows, 1);
}

// Indices describe groups whose presence was established by the table reader.
// This identifies only three visible face positions and does not infer size or type.
export function readTopMeldFaces(frame, groupIndices, profile = loadRuntimeProfile()) {
  const indices = [...new Set(groupIndices)].filter(validGroup).sort((a, b) => a - b);
  let prepared = null;
  if (indices.length && profile) {
    prepared = profileData.get(profile);
    if (!prepared) {
      prepared = compile(profile);
      profileData.set(profile, prepared);
    }
  }
  const sourceWidth = frame?.bounds?.(0, 0, 1150, 720)?.[2] ?? 1150;
  const scaled = sourceWidth >= 1173 && sourceWidth <= 1265 &&
    prepared?.examples.some(example => example.label === '4p');
  return indices.map(groupIndex => ({
    groupIndex,
    faces: tileCenters.map((_, slot) => {
      const sample = prepared && depict(frame, groupIndex, slot);
      if (!sample) return null;
      const face = match(sample, prepared);
      if (face || !scaled) return face;
      // In a scaled capture, the four crossed-color pips survive rounding that
      // can defeat mask registration. This fallback does not run on native video.
      return fourCircleShape(sample) ? '4p' : null;
    }),
    sizeConfirmed: false,
  }));
}
