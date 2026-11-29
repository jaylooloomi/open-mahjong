export const BOTTOM_MELD_STARTS = Object.freeze([12, 204, 396, 588, 780]);
const orange = (r, g, b) => r >= 125 && r > g + 13 && g > b + 24;
const pale = (r, g, b) => Math.min(r, g, b) > 150 && Math.max(r, g, b) - Math.min(r, g, b) < 50;

function fraction(frame, [left, top, width, height], predicate) {
  let hits = 0;
  let samples = 0;
  for (let y = top; y < top + height; y += 2) {
    for (let x = left; x < left + width; x += 2) {
      hits += Number(frame.pixel(x, y, predicate));
      samples++;
    }
  }
  return hits / samples;
}

// Coordinates are relative to the verified in-game board. Three base rims
// plus a second distinct central rim and pale strip establish a stacked tile.
export function observeRaisedBottomMeld(frame, start) {
  if (!BOTTOM_MELD_STARTS.includes(start) || typeof frame?.pixel !== 'function' || typeof frame?.bounds !== 'function') return null;
  const center = start + 57;
  const right = start + 114;
  for (const x of [start, center, right]) {
    if (fraction(frame, [x + 5, 659, 44, 7], orange) < 0.72) return null;
  }
  const raisedRim = [center + 5, 631, 46, 11];
  if (fraction(frame, raisedRim, orange) < 0.76) return null;
  if (fraction(frame, [start + 5, 631, 46, 11], orange) > 0.24 ||
      fraction(frame, [right + 5, 631, 46, 11], orange) > 0.24) return null;
  if (fraction(frame, [center + 5, 557, 47, 14], pale) < 0.42) return null;
  if (fraction(frame, [center + 4, 643, 48, 12], pale) < 0.75) return null;
  return {
    groupStart: start,
    coveredCenterSlot: 1,
    raisedBounds: frame.bounds(center, 556, 57, 86),
    lowerFootBounds: frame.bounds(center, 642, 57, 26),
    raisedGlyphRect: [center, 559, 56, 68],
  };
}
