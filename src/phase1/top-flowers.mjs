import { readFileSync } from 'node:fs';

export const TOP_FLOWER_PROFILE_SOURCE_SHA256 = '3aa71c0ff7d279d2bc0eced365343a36bb7ec947ffb5d93e0dfd47f115c86450';
export const TOP_FLOWER_PROFILE_VERSION = 'top-flowers-v1';
export const TOP_FLOWER_PROFILE_URL = new URL('../../.tmp/top-flower-profile.local.json', import.meta.url);

const flowerNames = [...'春夏秋冬梅蘭菊竹'];
const tableWidth = 1150;
const tableHeight = 720;
const supportedCount = 3;
const checkedCells = 8;
const maskSide = 16;
const maxMaskCache = 2048;
const glyphCache = new Map();
const shifts = [-1, 0, 1].flatMap(dx => [-1, 0, 1].map(dy => [dx, dy]));
let loadedProfile;

const pale = (r, g, b) => Math.min(r, g, b) > 145 && Math.max(r, g, b) - Math.min(r, g, b) < 42;
const felt = (r, g, b) => g > r + 12 && g > b + 12;

function pigment(r, g, b) {
  if (r >= 84 && r > g + 39 && r > b + 30) return 1;
  if (Math.max(r, g, b) < 135 && Math.max(r, g, b) - Math.min(r, g, b) < 55) return 2;
  return 0;
}

function normalize(input) {
  if (typeof input?.pixel === 'function' && typeof input?.bounds === 'function') return input;
  const data = input?.data ?? input?.rgb;
  const width = input?.width;
  const height = input?.height;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1000 || height < 600 ||
      Math.abs(width / height - tableWidth / tableHeight) > 0.015 || data?.length !== width * height * 3) return null;
  const sx = width / tableWidth;
  const sy = height / tableHeight;
  return {
    pixel(x, y, read) {
      const index = (Math.floor(y * sy) * width + Math.floor(x * sx)) * 3;
      return read(data[index], data[index + 1], data[index + 2]);
    },
    bounds(x, y, w, h) {
      const left = Math.round(x * sx);
      const top = Math.round(y * sy);
      return [left, top, Math.round((x + w) * sx) - left, Math.round((y + h) * sy) - top];
    },
  };
}

function slotStates(frame) {
  return Array.from({ length: checkedCells }, (_, slot) => {
    let whitePixels = 0;
    let clothPixels = 0;
    const left = 745 - 20 * slot;
    for (let y = 228; y < 235; y++) {
      for (let x = left; x < left + 14; x++) {
        // This band lies between the upper meld divider and lower ordinary discard faces.
        const value = frame.pixel(x, y, (r, g, b) => pale(r, g, b) ? 1 : felt(r, g, b) ? 2 : 0);
        if (value === 1) whitePixels++;
        if (value === 2) clothPixels++;
      }
    }
    if (whitePixels / 98 >= 0.65) return 'present';
    if (clothPixels / 98 >= 0.95) return 'empty';
    return 'unknown';
  });
}

function exactCount(states) {
  const extent = states.findIndex(state => state !== 'present');
  if (extent < 0 || extent > supportedCount || states[extent] !== 'empty' ||
      states.slice(extent + 1).includes('present')) return null;
  return extent;
}

function describe(frame, slot, margin = 0) {
  const size = maskSide + margin * 2;
  const mask = Buffer.alloc(size * size);
  const left = 744 - 20 * slot - margin;
  const top = 219 - margin;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) mask[y * size + x] = frame.pixel(left + x, top + y, pigment);
  }
  return mask;
}

function shiftedMask(padded, dx, dy) {
  const stride = maskSide + 2;
  const output = Buffer.alloc(maskSide * maskSide);
  for (let y = 0; y < maskSide; y++) {
    const start = (y + dy + 1) * stride + dx + 1;
    padded.copy(output, y * maskSide, start, start + maskSide);
  }
  return output;
}

function difference(left, right) {
  let union = 0;
  let mismatch = 0;
  for (let i = 0; i < left.length; i++) {
    if (left[i] || right[i]) union++;
    if (left[i] !== right[i]) mismatch++;
  }
  return union ? mismatch / union : 1;
}

function profileMasks() {
  if (loadedProfile !== undefined) return loadedProfile;
  let local;
  try {
    local = JSON.parse(readFileSync(TOP_FLOWER_PROFILE_URL, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return (loadedProfile = null);
    throw new Error('Could not read the local top flower profile.', { cause: error });
  }
  const entries = Object.entries(local?.masks ?? {});
  if (local?.version !== TOP_FLOWER_PROFILE_VERSION || local.sourceSha256 !== TOP_FLOWER_PROFILE_SOURCE_SHA256 ||
      entries.length !== flowerNames.length || entries.some(([flower, masks]) =>
        !flowerNames.includes(flower) || !Array.isArray(masks) || !masks.length || masks.length > 32 ||
        masks.some(mask => typeof mask !== 'string' || !/^(?:0[012]){256}$/u.test(mask)))) {
    throw new Error('Unsupported local top flower profile.');
  }
  loadedProfile = entries.map(([flower, masks]) => [flower, masks.map(mask => Buffer.from(mask, 'hex'))]);
  return loadedProfile;
}

function classifyGlyph(frame, slot) {
  const profile = profileMasks();
  if (!profile) return null;
  // Include the shifted margins in the cache key. Two identical central glyphs
  // can still have different readings if one is clipped by a nearby discard.
  const padded = describe(frame, slot, 1);
  const signature = padded.toString('latin1');
  if (glyphCache.has(signature)) return glyphCache.get(signature);
  const candidates = shifts.map(([dx, dy]) => shiftedMask(padded, dx, dy));
  const flower = classifyMasks(profile, candidates);
  if (glyphCache.size >= maxMaskCache) glyphCache.delete(glyphCache.keys().next().value);
  glyphCache.set(signature, flower);
  return flower;
}

function classifyMasks(profile, candidates) {
  const order = profile.map(([flower, masks]) => ({
    flower, distance: Math.min(...candidates.flatMap(candidate => masks.map(mask => difference(candidate, mask)))),
  })).sort((a, b) => a.distance - b.distance);
  const [best, other] = order;
  return best.distance <= 0.35 && other.distance - best.distance >= 0.11 ? best.flower : null;
}

export function createTopFlowerProfile(development) {
  const masks = Object.fromEntries(flowerNames.map(name => [name, new Set()]));
  for (const { frame: source, flowers } of development) {
    const frame = normalize(source);
    if (!frame || !Array.isArray(flowers) || flowers.length !== exactCount(slotStates(frame)) ||
        flowers.some(flower => !flowerNames.includes(flower))) {
      throw new Error('The top flower development frames do not match their annotated layout.');
    }
    for (const [slot, flower] of flowers.entries()) masks[flower].add(describe(frame, slot).toString('hex'));
  }
  if (flowerNames.some(flower => masks[flower].size < 1)) throw new Error('Top flower development frames do not cover all labels.');
  return { version: TOP_FLOWER_PROFILE_VERSION, sourceSha256: TOP_FLOWER_PROFILE_SOURCE_SHA256,
    masks: Object.fromEntries(flowerNames.map(name => [name, [...masks[name]]])) };
}

// The caller must first confirm that this is a table frame of the calibrated
// layout. Post-result reveal lanes have separate positions and are not inputs.
export function observeTopFlowers(input) {
  const frame = normalize(input);
  if (!frame) return null;
  const states = slotStates(frame);
  const visibleCount = exactCount(states);
  const slots = states.slice(0, supportedCount).flatMap((state, slot) => state === 'present' ? [{
    slot, bounds: frame.bounds(742 - 20 * slot, 217, 20, 19),
    tile: visibleCount === null ? null : classifyGlyph(frame, slot),
  }] : []);
  return {
    visibleCount,
    flowerDisplay: visibleCount === 0 ? false : slots.length ? true : null,
    flowers: visibleCount === null ? null : slots.map(slot => slot.tile),
    slots,
  };
}
