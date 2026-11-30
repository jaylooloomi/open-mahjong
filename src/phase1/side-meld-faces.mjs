import { readFileSync } from 'node:fs';
import { localProfileInput, visionProfileFiles } from '../shared/local-vision-profiles.mjs';

const WIDTH = 24;
const HEIGHT = 34;
const BLACK = 1;
const WHITE = 2;
const RED = 3;
const GREEN = 4;
const FACE_CACHE_LIMIT = 4096;

export const SIDE_MELD_PROFILE_VERSION = 'mahjong-side-meld-faces-v1';
export const SIDE_MELD_SOURCE_SHA256 = '3aa71c0ff7d279d2bc0eced365343a36bb7ec947ffb5d93e0dfd47f115c86450';

const locations = new Map([
  ['left', { centers: [203, 214, 225], centralX: y => 139 + (457 - y) * 0.67, sign: 1 }],
  ['right', { centers: [483, 467, 451], centralX: y => 860 + (y - 239) * 0.67, sign: -1 }],
]);

const faceCache = new Map();
let faceProfiles;

function loadFaceProfiles() {
  if (faceProfiles) return faceProfiles;
  const bySeat = new Map([...locations.keys()].map(position => [position, [[], [], []]]));
  let profile;
  try {
    profile = JSON.parse(readFileSync(localProfileInput(visionProfileFiles.sideMeldFaces), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') {
      faceProfiles = bySeat;
      return faceProfiles;
    }
    throw new Error('Could not load the side meld face profile. Rebuild it from the annotated recording.', { cause: error });
  }
  if (profile?.version !== SIDE_MELD_PROFILE_VERSION || profile.sourceSha256 !== SIDE_MELD_SOURCE_SHA256 ||
    !Array.isArray(profile.rows) || profile.rows.length === 0) {
    throw new Error('Unsupported side meld face profile. Rebuild it from the annotated recording.');
  }
  for (const row of profile.rows) {
    const { position, slot, label, mask } = row ?? {};
    const slots = bySeat.get(position);
    const decoded = typeof mask === 'string' ? Buffer.from(mask, 'base64') : null;
    if (!slots || !Number.isInteger(slot) || !slots[slot] || typeof label !== 'string' ||
      !/^(?:[1-9][mps]|[ESWNPCF])$/.test(label) || decoded?.length !== WIDTH * HEIGHT ||
      decoded.some(value => value > GREEN)) {
      throw new Error('Invalid side meld face profile entry. Rebuild it from the annotated recording.');
    }
    slots[slot].push({ label, mask: decoded });
  }
  faceProfiles = bySeat;
  return faceProfiles;
}

function pigment(r, g, b) {
  if (g > r + 22 && g > b + 18 && g > 60) return GREEN;
  if (r > g + 37 && r > b + 37 && r > 100) return RED;
  if (Math.min(r, g, b) > 139 && Math.max(r, g, b) - Math.min(r, g, b) < 34) return WHITE;
  if (Math.max(r, g, b) < 133) return BLACK;
  return 0;
}

function rectify(frame, location, center) {
  const left = location.sign === 1;
  const radius = (left ? 5.4 : 5.5) + (center - 204) * 0.011;
  const near = left ? -19 - (center - 200) * 0.046 : -19 + (center - 349) * 0.026;
  const far = left ? 11.3 + (center - 200) * 0.012 : 18 + (center - 349) * 0.07;
  const mask = new Uint8Array(WIDTH * HEIGHT);
  for (let x = 0; x < WIDTH; x++) {
    const along = center + (((x + 0.5) / WIDTH) * 2 - 1) * radius * location.sign;
    const axis = location.centralX(along) + near;
    for (let y = 0; y < HEIGHT; y++) {
      const down = (y + 0.5) / HEIGHT;
      const across = axis + (far - near) * (left ? 1 - down : down);
      mask[y * WIDTH + x] = frame.pixel(across, along, pigment);
    }
  }
  return mask;
}

function encodeMask(mask) {
  return Buffer.from(mask.buffer, mask.byteOffset, mask.byteLength).toString('base64');
}

export function makeSideFaceProfile(frame, position, slot) {
  const location = locations.get(position);
  if (!location || typeof frame?.pixel !== 'function' || !Number.isSafeInteger(slot) || !location.centers[slot]) return null;
  return encodeMask(rectify(frame, location, location.centers[slot]));
}

function rectangularRates(mask, kind) {
  const stride = WIDTH + 1;
  const sums = new Uint16Array(stride * (HEIGHT + 1));
  for (let y = 0; y < HEIGHT; y++) {
    let bucket = 0;
    for (let x = 0; x < WIDTH; x++) {
      bucket += Number(mask[y * WIDTH + x] === kind);
      sums[(y + 1) * stride + x + 1] = sums[y * stride + x + 1] + bucket;
    }
  }
  return (x0, y0, x1, y1) => (sums[y1 * stride + x1] - sums[y0 * stride + x1] -
    sums[y1 * stride + x0] + sums[y0 * stride + x0]) / ((x1 - x0) * (y1 - y0));
}

function whiteDragon(mask) {
  // This tile contains a dark, rectangular frame around a blank inset. Other
  // monochrome tiles have intersecting strokes rather than a full hollow rim.
  let color = 0;
  let ink = 0;
  for (let y = 6; y < HEIGHT; y++) {
    for (let x = 5; x < WIDTH; x++) {
      const m = mask[y * WIDTH + x];
      color += Number(m === RED || m === GREEN);
      ink += Number(m === BLACK);
    }
  }
  if (color > 15 || ink < 175) return false;
  const dark = rectangularRates(mask, BLACK);
  const pale = rectangularRates(mask, WHITE);
  for (let l = 4; l <= 10; l++) {
    for (let r = 19; r <= 24; r++) {
      if (r - l < 13) continue;
      for (let t = 8; t <= 13; t++) {
        if (dark(l, t, r, t + 2) < 0.72) continue;
        for (let b = 29; b <= 34; b++) {
          if (dark(l, b - 2, r, b) < 0.72) continue;
          if (dark(l, t + 2, l + 3, b - 2) < 0.70 || dark(r - 3, t + 2, r, b - 2) < 0.67) continue;
          if (pale(l + 5, t + 6, r - 5, b - 5) >= 0.88) return true;
        }
      }
    }
  }
  return false;
}

function circleOne(mask) {
  // One circle is a red center enclosed by a green rosette. A pixel count alone
  // would confuse it with tiles bearing rows of red and green circular pips.
  let red = 0;
  let green = 0;
  let xSum = 0;
  let ySum = 0;
  for (let y = 14; y < HEIGHT - 4; y++) {
    for (let x = 3; x < WIDTH - 1; x++) {
      const m = mask[y * WIDTH + x];
      green += Number(m === GREEN);
      if (m !== RED) continue;
      red++;
      xSum += x;
      ySum += y;
    }
  }
  if (red < 21 || red > 90 || green < red * 2.2) return false;
  const x0 = Math.round(xSum / red);
  const y0 = Math.round(ySum / red);
  if (x0 < 8 || x0 > 20 || y0 < 19 || y0 > 26) return false;
  const band = rectangularRates(mask, GREEN);
  const core = rectangularRates(mask, RED);
  if (core(x0 - 2, y0 - 2, x0 + 3, y0 + 3) < 0.68) return false;
  const top = band(x0 - 4, y0 - 9, x0 + 2, y0 - 4);
  const bottom = band(x0 - 3, y0 + 5, x0 + 3, Math.min(HEIGHT, y0 + 9));
  const left = band(x0 - 8, y0 - 2, x0 - 4, y0 + 4);
  const right = band(x0 + 3, y0 - 5, Math.min(WIDTH, x0 + 8), y0 + 1);
  return Math.min(top, bottom, left, right) >= 0.30 && top + bottom + left + right >= 2.5;
}

function weight(pixel) {
  if (pixel === BLACK) return 2;
  if (pixel === RED || pixel === GREEN) return 1;
  return 0;
}

function visibleFace(mask) {
  const pale = rectangularRates(mask, WHITE);
  return pale(5, 0, WIDTH - 2, 7) >= 0.65;
}

function faceDistance(mask, reference, xShift, yShift) {
  let union = 0;
  let wrong = 0;
  // Exclude the two outside columns where the projected bank may be visible.
  for (let y = 4; y < HEIGHT - 1; y++) {
    for (let x = 4; x < WIDTH - 1; x++) {
      const a = mask[y * WIDTH + x];
      const b = reference[(y + yShift) * WIDTH + x + xShift];
      const weightA = weight(a);
      const weightB = weight(b);
      union += weightA + weightB;
      if (a !== b) wrong += weightA + weightB;
    }
  }
  return union > 80 ? wrong / union : Infinity;
}

function profileFace(mask, references) {
  const nearest = new Map();
  for (const reference of references) {
    let distance = Infinity;
    for (const dx of [0, -1, 1]) {
      for (const dy of [0, -1, 1]) distance = Math.min(distance, faceDistance(mask, reference.mask, dx, dy));
    }
    if (distance < (nearest.get(reference.label) ?? Infinity)) nearest.set(reference.label, distance);
  }
  const [[best = null, distance = Infinity] = [], [, next = Infinity] = []] = [...nearest].sort((a, b) => a[1] - b[1]);
  return distance <= 0.15 && next - distance >= 0.10 ? best : null;
}

function classifyFace(mask, references) {
  if (!visibleFace(mask)) return null;
  const shape = whiteDragon(mask) ? 'P' : circleOne(mask) ? '1p' : null;
  const profile = profileFace(mask, references);
  if (shape && profile && shape !== profile) return null;
  return shape ?? profile;
}

// Coordinates are normalized to the profile layout; the caller confirms that
// the side display is on screen. Only the first displayed group is assessed.
// Three visible faces do not establish whether a fourth tile is stacked.
export function observeSideMeldFaces(frame, position, visibleMeldGroups) {
  const location = locations.get(position);
  if (!location || typeof frame?.pixel !== 'function' || !Number.isInteger(visibleMeldGroups) || visibleMeldGroups < 1) return [];
  const references = loadFaceProfiles().get(position);
  const faces = location.centers.map((center, slot) => {
    const mask = rectify(frame, location, center);
    const key = position + '/' + slot + '/' + encodeMask(mask);
    if (faceCache.has(key)) return faceCache.get(key);
    const label = classifyFace(mask, references[slot]);
    if (faceCache.size === FACE_CACHE_LIMIT) faceCache.clear();
    faceCache.set(key, label);
    return label;
  });
  return faces.some(Boolean) ? [{ groupIndex: 0, faces, sizeConfirmed: false }] : [];
}
