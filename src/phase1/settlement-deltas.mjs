import { readFileSync } from 'node:fs';

export const SETTLEMENT_DELTA_VERSION = 'settlement-currency-deltas-v1';
export const SETTLEMENT_DELTA_SOURCE_SHA256 = '3aa71c0ff7d279d2bc0eced365343a36bb7ec947ffb5d93e0dfd47f115c86450';
export const settlementDeltaProfileUrl = new URL('../../.tmp/settlement-delta-profile.local.json', import.meta.url);

const laneLeft = { bottom: 76, left: 383, top: 642, right: 900 };
const positions = Object.keys(laneLeft);
const digitLabels = [...'0123456789'];
const laneTop = 470;
const laneWidth = 132;
const laneHeight = 26;
const panelLabel = [386, 509, 104, 27];
const signedAmount = /^[+-](?:0|[1-9]\d{0,2}(?:,\d{3}){0,2})$/u;
const pink = (r, g, b) => r >= 165 && g >= 92 && b >= 80 && Math.abs(g - b) <= 72;
const dimPink = (r, g, b) => r >= 159 && g >= 88 && b >= 76 && Math.abs(g - b) <= 74;
const darkerPink = (r, g, b) => r >= 155 && g >= 86 && b >= 74 && Math.abs(g - b) <= 74;
const panelRed = (r, g, b) => r >= 135 && r > g + 90 && g < 60 && b < 37;
const panelDark = (r, g, b) => r >= 36 && r < 100 && g < 38 && b < 28;
const panelInk = (r, g, b) => r >= 171 && g >= 137 && b <= 130 && r - b >= 72 && g - b >= 48;
const popcounts = Array.from({ length: 256 }, (_, value) => {
  let count = 0;
  for (let remaining = value; remaining; remaining &= remaining - 1) count++;
  return count;
});
const compiledProfiles = new WeakMap();
const cacheLimit = 4096;
let localProfile;

function normalize(input) {
  if (typeof input?.pixel === 'function' && typeof input?.bounds === 'function') return input;
  const data = input?.data ?? input?.rgb;
  const width = input?.width;
  const height = input?.height;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 900 || height < 550 ||
      Math.abs(width / height - 1150 / 720) > 0.015 || data?.length !== width * height * 3) return null;
  const sx = width / 1150;
  const sy = height / 720;
  return {
    pixel(x, y, test) {
      const i = (Math.floor(y * sy) * width + Math.floor(x * sx)) * 3;
      return test(data[i], data[i + 1], data[i + 2]);
    },
    bounds(x, y, w, h) {
      const left = Math.round(x * sx);
      const top = Math.round(y * sy);
      return [left, top, Math.round((x + w) * sx) - left, Math.round((y + h) * sy) - top];
    },
  };
}

function shape(frame, [left, top, width, height], columns, rows, ink) {
  const bytes = Buffer.alloc(Math.ceil(columns * rows / 8));
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++) {
      const targetX = left + Math.floor((x + 0.5) * width / columns);
      const targetY = top + Math.floor((y + 0.5) * height / rows);
      if (!frame.pixel(targetX, targetY, ink)) continue;
      const bit = y * columns + x;
      bytes[bit >> 3] |= 1 << (bit & 7);
    }
  }
  return bytes;
}

function distance(a, b) {
  let mismatch = 0;
  let union = 0;
  for (let i = 0; i < a.length; i++) {
    mismatch += popcounts[a[i] ^ b[i]];
    union += popcounts[a[i] | b[i]];
  }
  return union ? mismatch / union : 1;
}

function panelShape(frame) {
  return [[21, 231], [343, 270], [1119, 276], [21, 518]]
    .filter(([x, y]) => frame.pixel(x, y, panelRed)).length >= 3 &&
    frame.pixel(420, 600, panelDark) && frame.pixel(445, 588, panelDark);
}

function panelMask(frame) {
  return shape(frame, panelLabel, 48, 16, panelInk);
}

function glyphs(frame, position) {
  const left = laneLeft[position];
  const groups = [];
  for (let x = left; x < left + laneWidth; x++) {
    let top = laneTop + laneHeight;
    let bottom = laneTop - 1;
    for (let y = laneTop; y < laneTop + laneHeight; y++) {
      if (!frame.pixel(x, y, pink)) continue;
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
    if (top > bottom) continue;
    const group = groups.at(-1);
    if (group && group.right === x - 1) {
      group.right = x;
      group.top = Math.min(group.top, top);
      group.bottom = Math.max(group.bottom, bottom);
    } else {
      groups.push({ left: x, top, right: x, bottom });
    }
  }
  return groups.map(({ left: x, top, right, bottom }) => [x, top, right - x + 1, bottom - top + 1]);
}

function glyphKind([, y, width, height]) {
  const offset = y - laneTop;
  if (width >= 12 && width <= 15 && height >= 12 && height <= 16 && offset >= 6 && offset <= 9) return '+';
  if (width >= 6 && width <= 10 && height >= 2 && height <= 5 && offset >= 14 && offset <= 16) return '-';
  if (width >= 3 && width <= 7 && height >= 5 && height <= 8 && offset >= 18 && offset <= 21) return ',';
  if (width >= 9 && width <= 16 && height >= 18 && height <= 22 && offset >= 2 && offset <= 5) return 'digit';
  return null;
}

function digitShape(frame, box, ink = pink) {
  return shape(frame, box, 13, 20, ink);
}

export function createSettlementDeltaProfile(development) {
  const digits = Object.fromEntries(digitLabels.map(digit => [digit, new Set()]));
  let anchor;
  for (const { frame: input, expected } of development) {
    const frame = normalize(input);
    if (!frame || !panelShape(frame) || !Array.isArray(expected) || expected.length !== positions.length) {
      throw new Error('Settlement delta reference must show the score panel and four audited lanes.');
    }
    const stable = panelMask(frame);
    anchor ??= stable;
    if (distance(anchor, stable) > 0.25) throw new Error('Settlement delta reference lacks the winner information label.');
    for (const [index, position] of positions.entries()) {
      const text = expected[index];
      if (typeof text !== 'string' || !signedAmount.test(text)) throw new Error('Invalid signed training amount.');
      const characters = glyphs(frame, position);
      if (characters.length !== text.length) throw new Error('Printed character count differs from the settlement delta reference.');
      for (const [column, box] of characters.entries()) {
        const label = text[column];
        const isDigit = Object.hasOwn(digits, label);
        if (glyphKind(box) !== (isDigit ? 'digit' : label)) throw new Error('Settlement delta glyph shape is outside calibration.');
        if (isDigit) digits[label].add(digitShape(frame, box).toString('hex'));
      }
    }
  }
  if (!anchor || digitLabels.some(digit => !digits[digit].size)) {
    throw new Error('Settlement delta calibration must cover all ten digits.');
  }
  return {
    version: SETTLEMENT_DELTA_VERSION,
    sourceSha256: SETTLEMENT_DELTA_SOURCE_SHA256,
    anchor: anchor.toString('hex'),
    digits: Object.fromEntries(digitLabels.map(digit => [digit, [...digits[digit]]])),
  };
}

function decodeMask(value, bytes) {
  if (typeof value !== 'string' || value.length !== bytes * 2 || !/^[0-9a-f]+$/u.test(value)) {
    throw new Error('Invalid local settlement delta mask.');
  }
  return Buffer.from(value, 'hex');
}

function compile(profile) {
  if (profile?.version !== SETTLEMENT_DELTA_VERSION || profile.sourceSha256 !== SETTLEMENT_DELTA_SOURCE_SHA256) {
    throw new Error('Unsupported local settlement delta profile.');
  }
  return {
    anchor: decodeMask(profile.anchor, 96),
    digits: digitLabels.map(digit => {
      const masks = profile.digits?.[digit];
      if (!Array.isArray(masks) || masks.length === 0 || masks.length > 64) throw new Error('Missing local settlement delta digit.');
      return [digit, masks.map(mask => decodeMask(mask, 33))];
    }),
    cache: new Map(),
  };
}

function readProfile() {
  if (localProfile !== undefined) return localProfile;
  try {
    localProfile = JSON.parse(readFileSync(settlementDeltaProfileUrl, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    localProfile = null;
  }
  return localProfile;
}

function classifyDigitMask(mask, profile) {
  const key = mask.toString('hex');
  if (profile.cache.has(key)) return profile.cache.get(key);
  const closest = profile.digits.map(([digit, examples]) => ({
    digit, score: Math.min(...examples.map(example => distance(mask, example))),
  })).sort((a, b) => a.score - b.score);
  const [best, next] = closest;
  const result = best.score <= 0.22 && next.score - best.score >= 0.10 ? best.digit : null;
  if (profile.cache.size >= cacheLimit) profile.cache.delete(profile.cache.keys().next().value);
  profile.cache.set(key, result);
  return result;
}

function classifyDigit(frame, box, profile) {
  const normal = classifyDigitMask(digitShape(frame, box), profile);
  if (normal !== null) return normal;
  // Canvas composition can darken antialiased edges. Keep the original glyph box and require both masks to agree.
  const adjusted = classifyDigitMask(digitShape(frame, box, dimPink), profile);
  return adjusted !== null && adjusted === classifyDigitMask(digitShape(frame, box, darkerPink), profile) ? adjusted : null;
}

function readLane(frame, position, profile) {
  const characters = glyphs(frame, position);
  if (characters.length < 2 || characters.length > 12) return null;
  const symbols = characters.map(box => {
    const kind = glyphKind(box);
    return kind === 'digit' ? classifyDigit(frame, box, profile) : kind;
  });
  if (symbols.includes(null)) return null;
  const text = symbols.join('');
  if (!signedAmount.test(text)) return null;
  const left = characters[0][0];
  const top = Math.min(...characters.map(([, y]) => y));
  const right = Math.max(...characters.map(([x, , width]) => x + width));
  const bottom = Math.max(...characters.map(([, y, , height]) => y + height));
  return { position, text, value: Number(text.replaceAll(',', '')), bounds: frame.bounds(left, top, right - left, bottom - top) };
}

// Blank and partly rendered lanes are both unknown. Amounts are never derived
// from a player's final balance, role, or a different seat's amount.
export function readSettlementDeltas(input, profile = readProfile()) {
  const frame = normalize(input);
  if (!frame || !profile || !panelShape(frame)) return null;
  let prepared = compiledProfiles.get(profile);
  if (!prepared) {
    prepared = compile(profile);
    compiledProfiles.set(profile, prepared);
  }
  if (distance(panelMask(frame), prepared.anchor) > 0.25) return null;
  return Object.fromEntries(positions.map(position => [position, readLane(frame, position, prepared)]));
}
