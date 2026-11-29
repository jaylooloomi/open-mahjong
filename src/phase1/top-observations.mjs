const pale = (r, g, b) => Math.min(r, g, b) > 145 && Math.max(r, g, b) - Math.min(r, g, b) < 42;
const orange = (r, g, b) => r > 108 && r > g + 13 && g > b + 29 && g > 58;
const felt = (r, g, b) => g > r + 12 && g > b + 12;
const orangeSlot = [728, 654, 580, 506, 432];

function fraction(frame, box, predicate, step = 2) {
  const [x, y, width, height] = box;
  let samples = 0;
  let matches = 0;
  for (let row = y; row < y + height; row += step) {
    for (let col = x; col < x + width; col += step) {
      if (frame.pixel(col, row, predicate)) matches++;
      samples++;
    }
  }
  return matches / samples;
}

function groupBand(frame, left) {
  const middle = [0, 24, 47].map(offset => [left + offset, 193, 19, 19]);
  if (middle.every(box => fraction(frame, box, pale) >= 0.38 && fraction(frame, box, orange) <= 0.19)) {
    return 'face-up';
  }
  if (middle.filter(box => fraction(frame, box, orange) >= 0.75).length >= 2) return 'backed';
  return null;
}

function meldGroupObservations(frame) {
  const bands = orangeSlot.map(anchor => groupBand(frame, anchor));
  const visibleMeldGroupIndices = [];
  for (const [index, band] of bands.entries()) {
    if (band === 'face-up') visibleMeldGroupIndices.push(index);
  }
  const firstGap = bands.findIndex(band => band !== 'face-up');
  // A gap followed by another exposed group can be a stack or an obstruction.
  const visibleMeldGroups = firstGap === -1 ? bands.length
    : bands[firstGap] === 'backed' && visibleMeldGroupIndices.length === firstGap ? firstGap : null;
  return { visibleMeldGroups, visibleMeldGroupIndices };
}

function flowerPresence(frame) {
  // Top flowers are dealt into a row right to left. This band is above the
  // larger discard faces and below the upper melds. A marker may obscure it.
  const face = [746, 228, 11, 6];
  const lowerFace = [746, 233, 11, 4];
  if (fraction(frame, face, pale) >= 0.46 && fraction(frame, lowerFace, pale) >= 0.65) return true;
  if (fraction(frame, face, felt) >= 0.91 && fraction(frame, lowerFace, felt) >= 0.91) return false;
  return null;
}

// Only call this on the normalized, visible table profile. The narrow face
// groups can include stacked tiles and the flower strip can be partly covered.
export function readTopObservations(frame) {
  const { visibleMeldGroups, visibleMeldGroupIndices } = meldGroupObservations(frame);
  const flowerDisplay = flowerPresence(frame);
  return {
    visibleMeldGroups,
    visibleMeldGroupIndices,
    flowerDisplay,
    melds: visibleMeldGroups === 0 ? [] : null,
    flowers: flowerDisplay === false ? [] : null,
    bounds: frame.bounds(429, 189, 368, 57),
  };
}
