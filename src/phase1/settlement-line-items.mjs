import { readFileSync } from 'node:fs';

export const SETTLEMENT_LINE_ITEM_VERSION = 'settlement-visible-line-items-v1';
export const SETTLEMENT_LINE_ITEM_SOURCE_SHA256 = '3aa71c0ff7d279d2bc0eced365343a36bb7ec947ffb5d93e0dfd47f115c86450';
export const settlementLineItemProfileUrl = new URL('../../.tmp/settlement-line-item-profile.local.json', import.meta.url);

const rowTops = [504, 536, 567, 599];
const panelRed = (r, g, b) => r >= 135 && r > g + 90 && g < 60 && b < 37;
const panelDark = (r, g, b) => r >= 36 && r < 100 && g < 38 && b < 28;
const yellow = (r, g, b) => r >= 171 && g >= 137 && b <= 130 && r - b >= 72 && g - b >= 48;
const white = (r, g, b) => Math.min(r, g, b) >= 165 && Math.max(r, g, b) - Math.min(r, g, b) <= 70;
const popcounts = Array.from({ length: 256 }, (_, value) => {
  let count = 0;
  for (let remaining = value; remaining; remaining &= remaining - 1) count++;
  return count;
});
const compiledProfiles = new WeakMap();
const cacheLimit = 2048;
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

function describe(frame, [x, y, width, height], columns, rows, ink, trim = true) {
  let left = x + width;
  let right = x - 1;
  let top = y + height;
  let bottom = y - 1;
  let occupied = 0;
  for (let row = y; row < y + height; row++) {
    for (let col = x; col < x + width; col++) {
      if (!frame.pixel(col, row, ink)) continue;
      occupied++;
      left = Math.min(left, col);
      right = Math.max(right, col);
      top = Math.min(top, row);
      bottom = Math.max(bottom, row);
    }
  }
  if (occupied < 20) return null;
  if (!trim) {
    left = x;
    right = x + width - 1;
    top = y;
    bottom = y + height - 1;
  }
  const inkWidth = right - left + 1;
  const inkHeight = bottom - top + 1;
  const mask = Buffer.alloc(Math.ceil(columns * rows / 8));
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < columns; col++) {
      const sourceX = left + Math.floor((col + 0.5) * inkWidth / columns);
      const sourceY = top + Math.floor((row + 0.5) * inkHeight / rows);
      if (!frame.pixel(sourceX, sourceY, ink)) continue;
      const bit = row * columns + col;
      mask[bit >> 3] |= 1 << (bit & 7);
    }
  }
  return { rect: [left, top, inkWidth, inkHeight], width: inkWidth, height: inkHeight, mask };
}

function distance(a, b) {
  if (!a || !b || Math.abs(a.width - b.width) > 2 || Math.abs(a.height - b.height) > 2) return 1;
  let mismatch = 0;
  let union = 0;
  for (let i = 0; i < a.mask.length; i++) {
    mismatch += popcounts[a.mask[i] ^ b.mask[i]];
    union += popcounts[a.mask[i] | b.mask[i]];
  }
  return union ? mismatch / union : 1;
}

function panelShape(frame) {
  return [[21, 231], [343, 270], [1119, 276], [21, 518]]
    .filter(([x, y]) => frame.pixel(x, y, panelRed)).length >= 3 &&
    frame.pixel(420, 600, panelDark) && frame.pixel(445, 588, panelDark);
}

function describePanel(frame) {
  return describe(frame, [386, 509, 104, 27], 48, 16, yellow, false);
}

function describeRow(frame, top) {
  return {
    label: describe(frame, [638, top, 161, 27], 50, 20, white),
    number: describe(frame, [807, top, 33, 27], 11, 20, yellow),
    unit: describe(frame, [841, top, 26, 27], 22, 20, yellow),
  };
}

function pack({ width, height, mask }) {
  return { width, height, mask: mask.toString('hex') };
}

function insert(bank, key, feature) {
  const variant = pack(feature);
  if (!bank.has(key)) bank.set(key, []);
  const list = bank.get(key);
  if (!list.some(item => item.width === variant.width && item.height === variant.height && item.mask === variant.mask)) {
    list.push(variant);
  }
}

export function createSettlementLineItemProfile(development) {
  const labels = new Map();
  const numbers = new Map();
  const units = new Map();
  let panel;
  for (const { frame: source, expected } of development) {
    const frame = normalize(source);
    if (!frame || !panelShape(frame) || !Array.isArray(expected) || !expected.length || expected.length > rowTops.length) {
      throw new Error('Line-item calibration must show visible rows of the settlement panel.');
    }
    const anchor = describePanel(frame);
    panel ??= anchor;
    if (distance(panel, anchor) > 0.25) throw new Error('Line-item calibration lacks the winner information label.');
    for (const [slot, [label, tai]] of expected.entries()) {
      const row = describeRow(frame, rowTops[slot]);
      if (typeof label !== 'string' || !label || !Number.isSafeInteger(tai) || tai < 1 ||
          !row.label || !row.number || !row.unit) throw new Error('Line-item calibration lacks a label, number, or printed 台 unit.');
      insert(labels, label, row.label);
      insert(numbers, tai, row.number);
      insert(units, '台', row.unit);
    }
  }
  if (!panel || labels.size < 2 || numbers.size < 2) throw new Error('Line-item references need multiple labels and numbers.');
  return {
    version: SETTLEMENT_LINE_ITEM_VERSION,
    sourceSha256: SETTLEMENT_LINE_ITEM_SOURCE_SHA256,
    anchor: pack(panel), labels: Object.fromEntries(labels), numbers: Object.fromEntries(numbers), units: units.get('台'),
  };
}

function unpack(shape, bytes) {
  if (!(Number.isSafeInteger(shape?.width) && shape.width > 0 && Number.isSafeInteger(shape.height) && shape.height > 0 &&
      typeof shape.mask === 'string' && shape.mask.length === bytes * 2 && /^[0-9a-f]+$/u.test(shape.mask))) {
    throw new Error('Invalid local settlement line-item mask.');
  }
  return { width: shape.width, height: shape.height, mask: Buffer.from(shape.mask, 'hex') };
}

function variants(array, bytes) {
  if (!Array.isArray(array) || !array.length || array.length > 64) throw new Error('Missing settlement line-item variants.');
  return array.map(item => unpack(item, bytes));
}

function compile(profile) {
  if (profile?.version !== SETTLEMENT_LINE_ITEM_VERSION || profile.sourceSha256 !== SETTLEMENT_LINE_ITEM_SOURCE_SHA256) {
    throw new Error('Unsupported local settlement line-item profile.');
  }
  const labels = Object.entries(profile.labels ?? {}).map(([label, shapes]) => [label, variants(shapes, 125)]);
  const numbers = Object.entries(profile.numbers ?? {}).map(([text, shapes]) => [Number(text), variants(shapes, 28)]);
  if (labels.length < 2 || numbers.length < 2 || numbers.some(([n]) => !Number.isSafeInteger(n) || n < 1)) {
    throw new Error('Incomplete local settlement line-item profile.');
  }
  return {
    anchor: unpack(profile.anchor, 96), labels, numbers, units: variants(profile.units, 55),
    labelCache: new Map(), numberCache: new Map(),
  };
}

function readProfile() {
  if (localProfile !== undefined) return localProfile;
  try {
    localProfile = JSON.parse(readFileSync(settlementLineItemProfileUrl, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    localProfile = null;
  }
  return localProfile;
}

function recognize(shape, bank, cache) {
  if (!shape) return null;
  const key = `${shape.width}/${shape.height}/${shape.mask.toString('hex')}`;
  if (cache.has(key)) return cache.get(key);
  const scores = bank.map(([label, examples]) => ({
    label, score: Math.min(...examples.map(example => distance(shape, example))),
  })).sort((a, b) => a.score - b.score);
  const [best, next] = scores;
  const label = best.score <= 0.22 && next.score - best.score >= 0.08 ? best.label : null;
  if (cache.size >= cacheLimit) cache.delete(cache.keys().next().value);
  cache.set(key, label);
  return label;
}

function unionBounds(frame, features) {
  const boxes = features.filter(Boolean).map(feature => feature.rect);
  if (!boxes.length) return null;
  const left = Math.min(...boxes.map(([x]) => x));
  const top = Math.min(...boxes.map(([, y]) => y));
  const right = Math.max(...boxes.map(([x, , width]) => x + width));
  const bottom = Math.max(...boxes.map(([, y, , height]) => y + height));
  return frame.bounds(left, top, right - left, bottom - top);
}

// Only the four printed slots inside the viewport are read. The visible total
// and previously seen results cannot establish omitted or unreadable rows.
export function readSettlementLineItems(input, profile = readProfile()) {
  const frame = normalize(input);
  if (!frame || !profile || !panelShape(frame)) return null;
  let prepared = compiledProfiles.get(profile);
  if (!prepared) {
    prepared = compile(profile);
    compiledProfiles.set(profile, prepared);
  }
  if (distance(describePanel(frame), prepared.anchor) >= 0.25) return null;
  const rows = [];
  for (const [slot, top] of rowTops.entries()) {
    const { label, number, unit } = describeRow(frame, top);
    if (!label && !number && !unit) continue;
    rows.push({
      slot, label: recognize(label, prepared.labels, prepared.labelCache),
      tai: prepared.units.some(example => distance(unit, example) <= 0.25)
        ? recognize(number, prepared.numbers, prepared.numberCache) : null,
      labelBounds: unionBounds(frame, [label]), taiBounds: unionBounds(frame, [number, unit]),
    });
  }
  return rows;
}
