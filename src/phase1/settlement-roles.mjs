import { readFileSync } from 'node:fs';

export const SETTLEMENT_ROLE_VERSION = 'settlement-seat-badges-v1';
export const SETTLEMENT_ROLE_SOURCE_SHA256 = '3aa71c0ff7d279d2bc0eced365343a36bb7ec947ffb5d93e0dfd47f115c86450';
export const settlementRoleProfileUrl = new URL('../../.tmp/settlement-role-profile.local.json', import.meta.url);

const cardLeft = { bottom: 25, left: 354, top: 612, right: 870 };
const positions = Object.keys(cardLeft);
const labels = ['胡牌', '自摸', '放槍'];
const inkRectangle = [386, 509, 104, 27];
const panelRed = (r, g, b) => r >= 135 && r > g + 90 && g < 60 && b < 37;
const panelDark = (r, g, b) => r >= 36 && r < 100 && g < 38 && b < 28;
const panelInk = (r, g, b) => r >= 171 && g >= 137 && b <= 130 && r - b >= 72 && g - b >= 48;
const gold = (r, g, b) => r >= 188 && g >= 150 && g > b + 38;
const jade = (r, g, b) => g >= 140 && g >= r + 10 && g >= b + 22;
const inks = { 胡牌: gold, 自摸: gold, 放槍: jade };
const popcounts = Array.from({ length: 256 }, (_, value) => {
  let count = 0;
  for (let remaining = value; remaining; remaining &= remaining - 1) count++;
  return count;
});
const compiledProfiles = new WeakMap();
let localProfile;

function normalize(input) {
  if (typeof input?.pixel === 'function' && typeof input?.bounds === 'function') return input;
  const data = input?.data ?? input?.rgb;
  const width = input?.width;
  const height = input?.height;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 900 || height < 550 ||
      Math.abs(width / height - 1150 / 720) > 0.015 || data?.length !== width * height * 3) return null;
  const scaleX = width / 1150;
  const scaleY = height / 720;
  return {
    pixel(x, y, test) {
      const i = (Math.floor(y * scaleY) * width + Math.floor(x * scaleX)) * 3;
      return test(data[i], data[i + 1], data[i + 2]);
    },
    bounds(x, y, w, h) {
      const left = Math.round(x * scaleX);
      const top = Math.round(y * scaleY);
      return [left, top, Math.round((x + w) * scaleX) - left, Math.round((y + h) * scaleY) - top];
    },
  };
}

function badgeRect(position) {
  return [cardLeft[position], 107, 62, 51];
}

function mask(frame, [left, top, width, height], columns, rows, select) {
  const bytes = Buffer.alloc(Math.ceil(columns * rows / 8));
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++) {
      const sourceX = left + Math.floor((x + 0.5) * width / columns);
      const sourceY = top + Math.floor((y + 0.5) * height / rows);
      if (!frame.pixel(sourceX, sourceY, select)) continue;
      const bit = y * columns + x;
      bytes[bit >> 3] |= 1 << (bit & 7);
    }
  }
  return bytes;
}

function difference(a, b) {
  let changed = 0;
  let occupied = 0;
  for (let index = 0; index < a.length; index++) {
    changed += popcounts[a[index] ^ b[index]];
    occupied += popcounts[a[index] | b[index]];
  }
  return occupied ? changed / occupied : 1;
}

function panelShape(frame) {
  return [[21, 231], [343, 270], [1119, 276], [21, 518]]
    .filter(([x, y]) => frame.pixel(x, y, panelRed)).length >= 3 &&
    frame.pixel(420, 600, panelDark) && frame.pixel(445, 588, panelDark);
}

function panelMask(frame) {
  return mask(frame, inkRectangle, 48, 16, panelInk);
}

export function createSettlementRoleProfile(development) {
  const templates = Object.fromEntries(positions.map(position => [position, {}]));
  let anchor;
  for (const { frame: input, expected } of development) {
    const frame = normalize(input);
    if (!frame || !panelShape(frame) || !Array.isArray(expected) || expected.length !== positions.length) {
      throw new Error('Settlement badge reference must show the red score panel and four audited seats.');
    }
    const observedAnchor = panelMask(frame);
    anchor ??= observedAnchor;
    if (difference(anchor, observedAnchor) > 0.25) throw new Error('Settlement reference lacks the winner information label.');
    for (const [index, label] of expected.entries()) {
      if (label === null) continue;
      if (!labels.includes(label)) throw new Error('Unknown settlement badge reference label.');
      const position = positions[index];
      if (templates[position][label]) throw new Error('Each settlement role needs one reference per seat.');
      templates[position][label] = mask(frame, badgeRect(position), 32, 26, inks[label]).toString('hex');
    }
  }
  if (!anchor || positions.some(position => labels.some(label => !templates[position][label]))) {
    throw new Error('Settlement references must cover all three badges at each of the four seats.');
  }
  return { version: SETTLEMENT_ROLE_VERSION, sourceSha256: SETTLEMENT_ROLE_SOURCE_SHA256, anchor: anchor.toString('hex'), templates };
}

function decodeMask(value, bytes) {
  if (typeof value !== 'string' || value.length !== bytes * 2 || !/^[0-9a-f]+$/u.test(value)) {
    throw new Error('Invalid local settlement badge mask.');
  }
  return Buffer.from(value, 'hex');
}

function compile(profile) {
  if (profile?.version !== SETTLEMENT_ROLE_VERSION || profile.sourceSha256 !== SETTLEMENT_ROLE_SOURCE_SHA256) {
    throw new Error('Unsupported local settlement badge profile.');
  }
  return {
    anchor: decodeMask(profile.anchor, 96),
    templates: Object.fromEntries(positions.map(position => [position, labels.map(label => ({
      label, shape: decodeMask(profile.templates?.[position]?.[label], 104),
    }))])),
  };
}

function readProfile() {
  if (localProfile !== undefined) return localProfile;
  try {
    localProfile = JSON.parse(readFileSync(settlementRoleProfileUrl, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    localProfile = null;
  }
  return localProfile;
}

export function readSettlementRoles(input, profile = readProfile()) {
  const frame = normalize(input);
  if (!frame || !profile || !panelShape(frame)) return null;
  let prepared = compiledProfiles.get(profile);
  if (!prepared) {
    prepared = compile(profile);
    compiledProfiles.set(profile, prepared);
  }
  if (difference(panelMask(frame), prepared.anchor) > 0.25) return null;
  return Object.fromEntries(positions.map(position => {
    const box = badgeRect(position);
    const goldShape = mask(frame, box, 32, 26, gold);
    const jadeShape = mask(frame, box, 32, 26, jade);
    const ranked = prepared.templates[position].map(({ label, shape }) => ({
      label, error: difference(label === '放槍' ? jadeShape : goldShape, shape),
    })).sort((a, b) => a.error - b.error);
    const [best, next] = ranked;
    const role = best.error <= 0.33 && next.error - best.error >= 0.08
      ? { position, label: best.label, bounds: frame.bounds(...box) } : null;
    return [position, role];
  }));
}
