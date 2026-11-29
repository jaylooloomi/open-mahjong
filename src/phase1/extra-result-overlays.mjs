// Additional appearance variants of the large in-play result glyphs.
// The masks describe color occupancy at the profile's normalized dimensions.
const greenGlyph = (r, g, b) => r >= 100 && g >= 145 && g >= r - 3 && r - b >= 18 && g - b >= 45;
const greenCrescent = (r, g, b) => r < 95 && g >= 145 && g - r >= 75 && b >= 62 && b <= g + 5;
const goldGlyph = (r, g, b) => r >= 175 && g >= 125 && r >= g && r - b >= 30 && g - b >= 22;

const candidates = [
  {
    kind: 'discard-win-overlay',
    box: [778, 272, 148, 145],
    arc: [[5, 0], [1, 2], [14, 5], [0, 11], [3, 14]],
    minMatch: 0.74,
    mask: [
      '0000000000000000', '0000000000000000', '0000000000000000', '0000010000000000',
      '0011111010010000', '0000100011110000', '0000100010010000', '0011111010110000',
      '0011011011110000', '0011011110010000', '0011111110010000', '0000001101110000',
      '0000000000100000', '0000000000000000', '0000000000000000', '0000000000000000',
    ],
  },
  {
    kind: 'discard-win-overlay',
    box: [493, 420, 180, 198],
    arc: [[8, 1], [13, 4], [0, 6], [14, 8], [2, 10]],
    minMatch: 0.74,
    mask: [
      '0000000000000000', '0000000000000000', '0000000000000000', '0000100000000000',
      '0000110011100000', '0000110010100000', '0001111011100000', '0001001111100000',
      '0001111100100000', '0000000101100000', '0000000000000000', '0000000000000000',
      '0000000000000000', '0000000000000000', '0000000000000000', '0000000000000000',
    ],
  },
  {
    kind: 'discard-win-overlay',
    box: [231, 249, 168, 172],
    arc: [[7, 2], [13, 5], [0, 7], [14, 10], [2, 13]],
    minMatch: 0.74,
    mask: [
      '0000000000000000', '0000000000000000', '0000000000000000', '0000000000000000',
      '0000000000000000', '0001111110100000', '0000110011100000', '0000100010100000',
      '0001111110100000', '0001011111100000', '0001111100100000', '0001111100100000',
      '0000000001100000', '0000000000000000', '0000000000000000', '0000000000000000',
    ],
  },
  {
    kind: 'self-draw-overlay',
    box: [483, 142, 170, 160],
    arc: [[12, 3], [2, 6], [15, 7], [1, 10], [4, 13]],
    firstGlyphRow: 3,
    minMatch: 0.73,
    mask: [
      '000000000000000000', '000000000000000000', '000000000000000000', '000000000000000000',
      '000010000100000000', '000011111000000000', '000010001000000000', '000011111000000000',
      '000011111000000000', '000000000110101000', '000000000010111000', '000000000110111000',
      '000000000011111100', '000000000110101100', '000000000000000000', '000000000000000000',
    ],
  },
  {
    kind: 'self-draw-overlay',
    box: [675, 275, 395, 220],
    gold: true,
    minMatch: 0.80,
    mask: [
      '0000000000000000000000', '0000000000000000000000', '0011000000000000000000', '0011111000000000000000',
      '0011111000000000000000', '0011111010000000000000', '0011111001001000000000', '0011011011111000000000',
      '0001111001110000000000', '0000000101111000000000', '0000000111111000000000', '0000000101010000000000',
      '0000000000011000000000', '0000000000000000000000', '0000000000000000000000', '0000000000000000000000',
    ],
  },
  {
    kind: 'self-draw-overlay',
    box: [675, 275, 395, 220],
    gold: true,
    minMatch: 0.78,
    mask: [
      '0000000000000000000000', '0000000000000000000000', '0000000000000000000000', '0000000000000000000000',
      '0000000000000000000000', '0000000000000000000000', '0011001001111110000000', '0011111001111110000000',
      '0001001000101110001100', '0001111001101101001000', '0001001101111111000000', '0001111100101010001000',
      '0000000000111011001000', '0000000000000000000000', '0000000000000000000000', '0000000000000000000000',
    ],
  },
];

function glyphMatches(frame, candidate) {
  const { box: [x, y, width, height], mask, arc, gold, minMatch, firstGlyphRow = 0 } = candidate;
  const stepX = width / mask[0].length;
  const stepY = height / mask.length;
  const glyph = gold ? goldGlyph : greenGlyph;
  const pixel = (col, row, dx, dy, predicate) =>
    frame.pixel(x + (col + dx) * stepX, y + (row + dy) * stepY, predicate);

  if (arc) {
    const arcVisible = arc.filter(([col, row]) => pixel(col, row, 0.5, 0.5, greenCrescent)).length;
    if (arcVisible < 4) return false;
  } else {
    let marked = 0;
    let count = 0;
    for (let row = 2; row < 13; row += 2) {
      for (let col = 2; col < mask[row].length; col += 2) {
        if (mask[row][col] !== '1') continue;
        count++;
        if (pixel(col, row, 0.5, 0.5, glyph)) marked++;
      }
    }
    if (marked < count * 0.6) return false;
  }

  let intersection = 0;
  let union = 0;
  const offsets = [0.25, 0.5, 0.75];
  for (let row = firstGlyphRow; row < mask.length; row++) {
    for (let col = 0; col < mask[row].length; col++) {
      let hits = 0;
      for (const dy of offsets) {
        for (const dx of offsets) {
          if (pixel(col, row, dx, dy, glyph)) hits++;
        }
      }
      const expected = mask[row][col] === '1';
      if (hits >= 4 && expected) intersection++;
      if (hits >= 4 || expected) union++;
    }
  }
  return intersection / union >= minMatch;
}

export function classifyExtraResultOverlay(frame) {
  if (!frame) return null;
  for (const candidate of candidates) {
    if (glyphMatches(frame, candidate)) {
      return { outcome: 'win', kind: candidate.kind, badgeBounds: frame.bounds(...candidate.box) };
    }
  }
  return null;
}
