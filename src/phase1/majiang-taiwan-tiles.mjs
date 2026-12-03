import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const majiangTaiwanAtlasPath = fileURLToPath(new URL('../../.tmp/majiang-taiwan-tile-signatures.local.json', import.meta.url));
export const majiangTaiwanSignatureSize = Object.freeze({ width: 8, height: 11 });
const { width: sampleWidth, height: sampleHeight } = majiangTaiwanSignatureSize;
const sampleLength = sampleWidth * sampleHeight * 3;
const boardSize = 784;
const rackCenterY = 729.67;
const rackTileWidth = 27.59;
const rackTileHeight = 37.83;
const rotationAxes = { 0: [1, 0, 0, 1], 90: [0, -1, 1, 0], 180: [-1, 0, 0, -1], 270: [0, 1, -1, 0] };
const upperGlyphSamples = Math.floor(sampleHeight * 0.45) * sampleWidth * 3;
const upperGlyphWeight = 1.7;
const weightedSampleLength = sampleLength + upperGlyphSamples * (upperGlyphWeight - 1);

function difference(expected, observed, ceiling = Infinity) {
  let error = 0;
  for (let sample = 0; sample < observed.length; sample++) {
    const weight = sample < upperGlyphSamples ? upperGlyphWeight : 1;
    error += Math.abs(expected[sample] - observed[sample]) * weight;
    if ((sample & 15) === 15 && error / weightedSampleLength >= ceiling) return ceiling;
  }
  return error / weightedSampleLength;
}

function signature(frame, rect, rotation, inset, horizontalOffset, verticalOffset) {
  const pixels = frame.rgb ?? frame.data;
  const portraitWidth = rotation % 180 ? rect.height : rect.width;
  const paintWidth = portraitWidth * (1 - 2 * inset);
  const paintHeight = paintWidth * 50 / 36;
  const centerX = rect.x + rect.width / 2;
  const centerY = rect.y + rect.height / 2;
  const [xx, xy, yx, yy] = rotationAxes[rotation];
  const result = new Float32Array(sampleLength);
  let out = 0;
  for (let row = 0; row < sampleHeight; row++) {
    for (let column = 0; column < sampleWidth; column++) {
      let red = 0;
      let green = 0;
      let blue = 0;
      for (const offsetY of [0.25, 0.75]) {
        for (const offsetX of [0.25, 0.75]) {
          const u = ((column + offsetX) / sampleWidth - 0.5) * paintWidth + horizontalOffset;
          const v = ((row + offsetY) / sampleHeight - 0.5) * paintHeight + verticalOffset;
          const x = centerX + xx * u + xy * v - 0.5;
          const y = centerY + yx * u + yy * v - 0.5;
          const ix = Math.floor(x), iy = Math.floor(y);
          const dx = x - ix, dy = y - iy;
          const pixel = (iy * frame.width + ix) * 3;
          const below = pixel + frame.width * 3;
          const topLeft = (1 - dx) * (1 - dy), topRight = dx * (1 - dy);
          const bottomLeft = (1 - dx) * dy, bottomRight = dx * dy;
          red += topLeft * pixels[pixel] + topRight * pixels[pixel + 3] + bottomLeft * pixels[below] + bottomRight * pixels[below + 3];
          green += topLeft * pixels[pixel + 1] + topRight * pixels[pixel + 4] + bottomLeft * pixels[below + 1] + bottomRight * pixels[below + 4];
          blue += topLeft * pixels[pixel + 2] + topRight * pixels[pixel + 5] + bottomLeft * pixels[below + 2] + bottomRight * pixels[below + 5];
        }
      }
      result[out++] = red / 4;
      result[out++] = green / 4;
      result[out++] = blue / 4;
    }
  }
  return result;
}

export function sampleRenderedMajiangTaiwanTile(frame, rect) {
  return Buffer.from(signature(frame, rect, 0, 0.037, 0, 0).map(value => Math.round(value))).toString('base64');
}

function compareTile(frame, rect, rotation, signatures, renderedSignatures, compactSignatures) {
  if (![0, 90, 180, 270].includes(rotation) || rect.width < 13 || rect.height < 13 ||
      rect.x < 0 || rect.y < 0 || rect.x + rect.width > frame.width || rect.y + rect.height > frame.height) return null;
  const portraitWidth = rotation % 180 ? rect.height : rect.width;
  const ratio = (rotation % 180 ? rect.width : rect.height) / portraitWidth;
  if (ratio < 1.2 || ratio > 1.7) return null;
  const best = new Float64Array(signatures.length).fill(Infinity);
  const step = portraitWidth * 0.027;
  const observations = [];
  for (const inset of [0.037, 0.055]) {
    for (const [shiftX, shiftY] of [[0, 0], [0, -step], [0, step], [-step, 0], [step, 0]]) {
      const observed = signature(frame, rect, rotation, inset, shiftX, shiftY);
      observations.push(observed);
      for (let index = 0; index < signatures.length; index++) {
        best[index] = Math.min(best[index], difference(signatures[index][1], observed, best[index]));
      }
    }
  }
  const ordered = [...best.entries()].sort(([, a], [, b]) => a - b);
  const [index, error] = ordered[0];
  const margin = ordered[1][1] - error;
  if (error <= 21 && margin >= 2.6) return { tile: signatures[index][0], error, margin };
  if (compactSignatures?.some(variants => variants.length)) {
    const compactStep = portraitWidth * 0.046;
    const compactObservations = [...observations];
    for (const inset of [0.037, 0.055]) {
      for (const x of [-compactStep, 0, compactStep]) {
        for (const y of [-compactStep, 0, compactStep]) {
          if (x || y) compactObservations.push(signature(frame, rect, rotation, inset, x, y));
        }
      }
    }
    // Only the two nearest faces affect the decision. Once two faces are
    // ranked, a worse partial distance cannot change either face or margin.
    let compactIndex = 0;
    let compactError = Infinity;
    let runnerUp = Infinity;
    for (let candidate = 0; candidate < compactSignatures.length; candidate++) {
      const distance = closestDifference(compactSignatures[candidate], compactObservations, runnerUp);
      if (distance < compactError) {
        runnerUp = compactError;
        compactError = distance;
        compactIndex = candidate;
      } else if (distance < runnerUp) runnerUp = distance;
    }
    const compactMargin = runnerUp - compactError;
    if (compactError <= 14 && compactMargin >= 2.6 || compactError <= 8 && compactMargin >= 1.25) {
      return { tile: signatures[compactIndex][0], error: compactError, margin: compactMargin };
    }
  }
  if (error > 21) return null;
  // Some character faces share most of their ink. Compare the plausible
  // candidates against genuine browser renderings at different pixel phases.
  const compared = ordered.slice(0, 4).map(([candidate]) =>
    [candidate, closestDifference(renderedSignatures[candidate], observations)]).sort(([, a], [, b]) => a - b);
  const [candidate, renderedError] = compared[0];
  const renderedMargin = compared[1][1] - renderedError;
  const agrees = candidate === index && error <= 8 && renderedError <= 8 && margin >= 1.25 && renderedMargin >= 1.25;
  return renderedError <= 14 && (renderedMargin >= 2.6 || agrees) ?
    { tile: signatures[candidate][0], error: renderedError, margin: renderedMargin } : null;
}

function closestDifference(variants, observations, closest = Infinity) {
  for (const expected of variants) {
    for (const observed of observations) closest = Math.min(closest, difference(expected, observed, closest));
  }
  return closest;
}

export function createMajiangTaiwanTileMatcher(atlas) {
  if (atlas.width !== sampleWidth || atlas.height !== sampleHeight) throw new Error('Invalid majiang-taiwan tile atlas dimensions.');
  const signatures = Object.entries(atlas.signatures).map(([tile, value]) => [tile, Buffer.from(value, 'base64')]);
  const rendered = signatures.map(([tile]) => (atlas.renderedSignatures?.[tile] ?? []).map(value => Buffer.from(value, 'base64')));
  const compact = signatures.map(([tile]) => (atlas.compactSignatures?.[tile] ?? []).map(value => Buffer.from(value, 'base64')));
  if (signatures.length < 2 || signatures.some(([, bytes]) => bytes.length !== sampleLength) ||
      [...rendered, ...compact].some(variants => variants.some(bytes => bytes.length !== sampleLength))) {
    throw new Error('Invalid majiang-taiwan tile atlas samples.');
  }
  return (frame, rect, { rotation = 0, compact: useCompact = false } = {}) =>
    compareTile(frame, rect, rotation, signatures, rendered, useCompact ? compact : null);
}

let localMatcher;

export function matchMajiangTaiwanTile(frame, rect, options) {
  if (localMatcher === undefined) {
    try {
      localMatcher = createMajiangTaiwanTileMatcher(JSON.parse(readFileSync(majiangTaiwanAtlasPath, 'utf8')));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      localMatcher = null;
    }
  }
  return localMatcher?.(frame, rect, options) ?? null;
}

function pixelRatio(frame, x, y0, y1, predicate) {
  const data = frame.rgb ?? frame.data;
  let hits = 0;
  for (let y = y0; y <= y1; y++) {
    const i = (y * frame.width + x) * 3;
    hits += Number(predicate(data[i], data[i + 1], data[i + 2]));
  }
  return hits / (y1 - y0 + 1);
}

export function readMajiangTaiwanRack(frame, board, matchTile = matchMajiangTaiwanTile) {
  const scale = board.width / boardSize;
  const center = board.y + rackCenterY * scale;
  const y0 = Math.round(center - 12 * scale);
  const y1 = Math.round(center + 12 * scale);
  const start = Math.max(0, Math.round(board.x + 35 * scale));
  const end = Math.min(frame.width - 1, Math.round(board.x + 697 * scale));
  if (scale < 0.65 || y0 < 0 || y1 >= frame.height || start >= end) return { slots: [], melds: null };
  const width = rackTileWidth * scale;
  const height = rackTileHeight * scale;
  const dark = (r, g, b) => Math.max(r, g, b) < 68;
  const light = (r, g, b) => Math.min(r, g, b) > 212;
  const edge = new Float64Array(frame.width);
  for (let x = start; x <= end; x++) edge[x] = pixelRatio(frame, x, y0, y1, dark);
  const slots = [];
  for (let left = start; left <= end - width; left++) {
    if (edge[left] < 0.72 || edge[left - 1] >= 0.72 ||
        pixelRatio(frame, left + Math.max(1, Math.round(2.4 * scale)), y0, y1, light) < 0.55) continue;
    const expectedRight = Math.round(left + width - 1);
    const visibleRight = [expectedRight, expectedRight - 1, expectedRight + 1].find(x => edge[x] >= 0.72);
    const right = visibleRight ?? expectedRight;
    const rect = { x: left, y: center - height / 2, width: right - left + 1, height };
    const match = matchTile(frame, { ...rect, width }) ?? matchTile(frame, rect);
    // Neighboring active-tile glow can cover one border. Only accept a slot
    // with one missing edge when its full face still matches tightly.
    if (visibleRight === undefined ? !match || match.error > 19 :
      pixelRatio(frame, right - Math.max(1, Math.round(2.4 * scale)), y0, y1, light) < 0.4 && !match) continue;
    slots.push({ id: `web-tile-${slots.length + 1}`, tile: match?.tile ?? null,
      bounds: [left, Math.round(rect.y), Math.round(rect.width), Math.round(height)] });
    left = Math.min(right, expectedRight);
  }
  return { slots, melds: slots.length === 16 || slots.length === 17 ? [] : null };
}
