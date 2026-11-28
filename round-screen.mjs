// Coarse color-occupancy descriptors for the large confirmation overlays. They
// are anchored away from the action buttons and are not used on other layouts.
const selfDrawEarly = [
  '0000000000000000000000', '0000000000010101000000',
  '0001100000010111100000', '0001100000111111100010',
  '0011111001110111000110', '0111001000111101100110',
  '0111111000011111000110', '0011001000110111000110',
  '0011111001100111100110', '0011101000111111110100',
  '0011011000001101000000', '0011111000101001100100',
  '0000000000000000000100', '0000000000000000000000',
];
const selfDrawLate = [
  '0000000000000000000000', '0001100000000000000000',
  '0001110000000010000000', '0011111000101011000000',
  '0011001000111111000000', '0111111000111110000110',
  '0011001001111111000110', '0011111000111111000110',
  '0011001000101110000110', '0011111100100111100100',
  '0001011000111110000000', '0000000000111101000100',
  '0000000000101001000100', '0000000000000000000000',
];
const topWin = [
  '000000000000', '000000000000', '000000000000', '000000000000',
  '000000001000', '000000001100', '000000000110', '011111010110',
  '011011111110', '011011110110', '011111100110', '000001101110',
  '000000001100', '000000000000',
];
const drawText = [
  '000000000000000000000000', '001000110000000111111100',
  '001111111100000111111100', '000011111100000110001100',
  '000001001100000111111100', '011011111100000100000000',
  '001011100100000111111110', '000001111000000100000110',
  '001101111000001111111110', '001101111000001111011110',
  '011011111000001111111110', '011011111100001011001110',
  '000000000000000000000100', '000000000000000000000000',
];

const mint = (r, g, b) => g >= 181 && g - r >= 3 && b >= 80 && g >= b - 5;
const lime = (r, g, b) => g >= 156 && g - r >= 22 && r > b + 18 && g > b + 58;
const gold = (r, g, b) => r >= 169 && g >= 110 && r > g + 12 && g > b + 45;
const waveBlue = (r, g, b) => b >= 145 && b > g + 35 && g > r + 25;
const waveSamples = [[377, 355], [542, 287], [556, 445]];
const candidates = [
  { kind: 'self-draw-overlay', box: [690, 275, 355, 179], mask: selfDrawEarly, test: mint, minMatch: 0.72 },
  { kind: 'self-draw-overlay', box: [690, 303, 355, 183], mask: selfDrawLate, test: mint, minMatch: 0.72 },
  { kind: 'discard-win-overlay', box: [515, 165, 118, 119], mask: topWin, test: lime, minMatch: 0.75 },
  { kind: 'draw-overlay', outcome: 'draw', box: [451, 309, 253, 120], mask: drawText, test: gold, minMatch: 0.8 },
];

function match(frame, { box: [left, top, width, height], mask, test, minMatch }) {
  const stepX = width / mask[0].length;
  const stepY = height / mask.length;
  function read(column, row, dx, dy) {
    return frame.pixel(left + (column + dx) * stepX, top + (row + dy) * stepY, test);
  }
  // Reject ordinary game frames using only a handful of probes.
  let probes = 0;
  let marked = 0;
  for (let row = 4; row < 12; row += 2) {
    for (let col = 0; col < mask[row].length; col += 2) {
      if (mask[row][col] !== '1') continue;
      probes++;
      if (read(col, row, 0.5, 0.5)) marked++;
    }
  }
  if (marked < probes * 0.48) return false;

  let intersection = 0;
  let union = 0;
  const offsets = [0.25, 0.5, 0.75];
  for (let row = 0; row < mask.length; row++) {
    for (let col = 0; col < mask[row].length; col++) {
      let colorSamples = 0;
      for (const dy of offsets) {
        for (const dx of offsets) {
          if (read(col, row, dx, dy)) colorSamples++;
        }
      }
      const actual = colorSamples >= 4;
      const expected = mask[row][col] === '1';
      if (actual && expected) intersection++;
      if (actual || expected) union++;
    }
  }
  return intersection / union >= minMatch;
}

// The caller supplies the vision profile's normalized pixel and bounds accessors.
// Unrecognized overlays remain unknown.
export function classifyRoundScreen(frame) {
  if (!frame) return null;
  for (const candidate of candidates) {
    if (candidate.outcome === 'draw' && waveSamples.filter(([x, y]) => frame.pixel(x, y, waveBlue)).length < 2) continue;
    if (match(frame, candidate)) {
      return { outcome: candidate.outcome ?? 'win', badgeBounds: frame.bounds(...candidate.box), kind: candidate.kind };
    }
  }
  return null;
}
