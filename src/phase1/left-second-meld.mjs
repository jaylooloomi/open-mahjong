import { readFileSync } from 'node:fs';

export const LEFT_SECOND_MELD_PROFILE = 'mahjong-left-second-meld-v1';
export const LEFT_SECOND_MELD_SOURCE_SHA256 = '3aa71c0ff7d279d2bc0eced365343a36bb7ec947ffb5d93e0dfd47f115c86450';
export const leftSecondMeldProfilePath = new URL('../../.tmp/left-second-meld-face-profile.json', import.meta.url);

const FRAME_WIDTH = 1150;
const FRAME_HEIGHT = 720;
const MASK_WIDTH = 24;
const MASK_HEIGHT = 34;
const BLACK = 1;
const WHITE = 2;
const RED = 3;
const GREEN = 4;
const FACE_CACHE_LIMIT = 4096;
const centers = [241, 255, 269];
const axis = y => 139 + (457 - y) * 0.67;
const faceCache = new Map();
let faceProfiles;

function pixelOffset(x, y) {
  return (Math.round(y) * FRAME_WIDTH + Math.round(x)) * 3;
}

function makePlateGeometry(center) {
  const radius = 5.4 + (center - 204) * 0.011;
  const near = -19 - (center - 200) * 0.046;
  const far = 11.3 + (center - 200) * 0.012;
  const mask = new Uint32Array(MASK_WIDTH * MASK_HEIGHT);
  for (let x = 0; x < MASK_WIDTH; x++) {
    const along = center + (((x + 0.5) / MASK_WIDTH) * 2 - 1) * radius;
    for (let y = 0; y < MASK_HEIGHT; y++) {
      const across = axis(along) + near + (far - near) * (1 - (y + 0.5) / MASK_HEIGHT);
      mask[y * MASK_WIDTH + x] = pixelOffset(across, along);
    }
  }

  const outside = [];
  for (let y = center - 5; y <= center + 5; y += 2) {
    for (const offset of [24, 27, 30]) outside.push(pixelOffset(axis(y) + offset, y));
  }

  const top = Math.floor(center - radius);
  const bottom = Math.ceil(center + radius);
  const left = Math.floor(axis(bottom) + near);
  const right = Math.ceil(axis(top) + far);
  return { mask, outside, bounds: [left, top, right - left, bottom - top] };
}

const plates = centers.map(makePlateGeometry);

function nativePixels(input) {
  const data = input?.data ?? input?.rgb;
  return input?.width === FRAME_WIDTH && input?.height === FRAME_HEIGHT &&
    data instanceof Uint8Array && data.length === FRAME_WIDTH * FRAME_HEIGHT * 3 ? data : null;
}

function pale(r, g, b) {
  return Math.min(r, g, b) > 139 && Math.max(r, g, b) - Math.min(r, g, b) < 34;
}

function pigment(data, offset) {
  const r = data[offset];
  const g = data[offset + 1];
  const b = data[offset + 2];
  if (g > r + 22 && g > b + 18 && g > 60) return GREEN;
  if (r > g + 37 && r > b + 37 && r > 100) return RED;
  if (pale(r, g, b)) return WHITE;
  if (Math.max(r, g, b) < 133) return BLACK;
  return 0;
}

function plateMask(data, plate) {
  if (plate.outside.filter(i => pale(data[i], data[i + 1], data[i + 2])).length / plate.outside.length > 0.20) return null;
  let borderWhite = 0;
  for (let y = 0; y < 7; y++) {
    for (let x = 5; x < 22; x++) borderWhite += Number(pigment(data, plate.mask[y * MASK_WIDTH + x]) === WHITE);
  }
  if (borderWhite / (17 * 7) < 0.74) return null;

  const mask = Buffer.allocUnsafe(plate.mask.length);
  for (let i = 0; i < mask.length; i++) mask[i] = pigment(data, plate.mask[i]);
  let bodyWhite = 0;
  for (let i = 3 * MASK_WIDTH; i < 31 * MASK_WIDTH; i++) bodyWhite += Number(mask[i] === WHITE);
  return bodyWhite / (28 * MASK_WIDTH) >= 0.32 ? mask : null;
}

function coveredGlyph(data, plate) {
  // Orange backs can cross the face area even while the sides of the plate
  // remain visible. Only sample the interior, which excludes the normal rim.
  let orange = 0;
  for (let y = 5; y < 32; y++) {
    for (let x = 3; x < 22; x++) {
      const offset = plate.mask[y * MASK_WIDTH + x];
      const r = data[offset];
      const g = data[offset + 1];
      const b = data[offset + 2];
      if (r >= 144 && g >= 68 && r >= g + 22 && g >= b + 36 && b < g * 0.62) orange++;
    }
  }
  return orange >= 62;
}

function observeMasks(input) {
  const data = nativePixels(input);
  if (!data) return null;
  const masks = [];
  for (const plate of plates) {
    const mask = plateMask(data, plate);
    if (!mask) return null;
    masks.push(coveredGlyph(data, plate) ? null : mask);
  }
  return masks;
}

export function makeLeftSecondMeldProfile(input) {
  return observeMasks(input)?.map(mask => mask?.toString('base64') ?? null) ?? null;
}

function loadFaceProfiles() {
  if (faceProfiles) return faceProfiles;
  const slots = [[], [], []];
  let profile;
  try {
    profile = JSON.parse(readFileSync(leftSecondMeldProfilePath, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') {
      faceProfiles = slots;
      return slots;
    }
    throw new Error('Could not read the left second meld face profile.', { cause: error });
  }
  if (profile?.version !== LEFT_SECOND_MELD_PROFILE || profile.sourceSha256 !== LEFT_SECOND_MELD_SOURCE_SHA256 ||
    !Array.isArray(profile.rows) || profile.rows.length === 0) {
    throw new Error('Unsupported left second meld face profile. Rebuild it from the annotated recording.');
  }

  for (const row of profile.rows) {
    const { slot, label, mask } = row ?? {};
    const decoded = typeof mask === 'string' ? Buffer.from(mask, 'base64') : null;
    if (!Number.isInteger(slot) || !slots[slot] || typeof label !== 'string' || !/^(?:[1-9][mps]|[ESWNPCF])$/.test(label) ||
      decoded?.length !== MASK_WIDTH * MASK_HEIGHT || decoded.some(pixel => pixel > GREEN)) {
      throw new Error('Invalid left second meld face profile. Rebuild it from the annotated recording.');
    }
    slots[slot].push({ label, mask: decoded });
  }
  faceProfiles = slots;
  return slots;
}

function inkWeight(pixel) {
  if (pixel === BLACK) return 2;
  return pixel === RED || pixel === GREEN ? 1 : 0;
}

function distanceAtOffset(mask, reference, dx, dy) {
  let ink = 0;
  let difference = 0;
  for (let y = 4; y < MASK_HEIGHT - 1; y++) {
    for (let x = 4; x < MASK_WIDTH - 1; x++) {
      const current = mask[y * MASK_WIDTH + x];
      const known = reference[(y + dy) * MASK_WIDTH + x + dx];
      const total = inkWeight(current) + inkWeight(known);
      ink += total;
      if (current !== known) difference += total;
    }
  }
  return ink > 80 ? difference / ink : Infinity;
}

function matchFace(mask, references) {
  const nearest = new Map();
  for (const reference of references) {
    let distance = Infinity;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) distance = Math.min(distance, distanceAtOffset(mask, reference.mask, dx, dy));
    }
    if (distance < (nearest.get(reference.label) ?? Infinity)) nearest.set(reference.label, distance);
  }
  const [[best = null, distance = Infinity] = [], [, next = Infinity] = []] = [...nearest].sort((a, b) => a[1] - b[1]);
  return distance <= 0.15 && next - distance >= 0.10 ? best : null;
}

function observeFace(mask, slot, references) {
  if (!mask || references.length === 0) return null;
  const key = slot + '/' + mask.toString('base64');
  if (faceCache.has(key)) return faceCache.get(key);
  const label = matchFace(mask, references);
  if (faceCache.size === FACE_CACHE_LIMIT) faceCache.clear();
  faceCache.set(key, label);
  return label;
}

// Three separate face plates in the native left-side panel can be observed
// without establishing the total meld count or any additional stacked tile.
export function observeLeftSecondMeldFaces(input) {
  const masks = observeMasks(input);
  if (!masks) return null;
  const profiles = loadFaceProfiles();
  return {
    groupIndex: 1,
    faces: masks.map((mask, slot) => observeFace(mask, slot, profiles[slot])),
    faceBounds: plates.map(plate => [...plate.bounds]),
    sizeConfirmed: false,
  };
}
