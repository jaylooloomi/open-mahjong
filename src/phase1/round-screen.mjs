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
const rightWin = [
  '000000000000', '000000000000', '000000000000', '000000000000',
  '000000001100', '000100001100', '001111000000', '001011111100',
  '001011111100', '001111100100', '001111100100', '000001101100',
  '000000000000', '000000000000',
];
const leftWin = [
  '000000000000', '000000000000', '000000000000', '000000000000',
  '000000000000', '000000001000', '000110000110', '001111010110',
  '001001011110', '001001110010', '001111110010', '000001101110',
  '000000101100', '000000000000',
];
const rightSelfDraw = [
  '0000000000000000', '0000000000000000', '0000000000000000', '0011111000000000',
  '0100001000000000', '0111111000000000', '0100001000000000', '0111110000000000',
  '0000000100001100', '0000000000011000', '0000000110111100', '0000000011111100',
  '0000000010111100', '0000000100000100', '0000000000000000', '0000000000000000',
];
const leftSelfDraw = [
  '0000000000000000', '0000000000000000', '0000000000000000', '0001111000000000',
  '0000001100000000', '0001111100000000', '0000001100000000', '0001111000000000',
  '0000000000010000', '0000000010111000', '0000000011111100', '0000000010111100',
  '0000000000000000', '0000000000000000', '0000000000000000', '0000000000000000',
];
const winBadge = [
  '0000001001111000', '0010000001110100', '0111111000111100', '0010111000011110',
  '0011101000001100', '0101111000000000', '0111101011111100', '0100101011111100',
  '0011000010111100', '0110000011010000', '0011000011111100', '0011000011000000',
  '0000000000011011', '0000000001111111',
];
const selfDrawBadge = [
  '0000000000110000', '0001111001110000', '0111111000111100', '0110011000011100',
  '0111111000001100', '0111111000000000', '0100001011111100', '0111111011111100',
  '0000000011111100', '0111000001011100', '0011000010111100', '0000000010111100',
  '0000000000001001', '0000000001111111',
];
const bottomSelfDrawBadge = [
  '0000010000111000', '0000111101110000', '0011111000111100', '0010001000001110',
  '0011111000000100', '0011111000000100', '0010001001111100', '0011111011011100',
  '0000000001011101', '0001100011011101', '0011000001111111', '0001000011111101',
  '0000000000000001', '0000000000010011',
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
const badgeGold = (r, g, b) => r >= 188 && g >= 150 && g > b + 38;
const panelRed = (r, g, b) => r >= 135 && r > g + 90 && g < 60 && b < 37;
const panelDark = (r, g, b) => r >= 36 && r < 100 && g < 38 && b < 28;
const waveSamples = [[377, 355], [542, 287], [556, 445]];
const panelSamples = [[21, 231], [343, 270], [1119, 276], [21, 518]];
const panelBadges = [25, 354, 612, 870].flatMap(left => {
  const box = [left, 107, 62, 51];
  const patterns = [winBadge, left === 25 ? bottomSelfDrawBadge : selfDrawBadge];
  return patterns.map(mask => ({ box, mask, test: badgeGold, minMatch: 0.68 }));
});
const candidates = [
  { kind: 'self-draw-overlay', box: [690, 275, 355, 179], mask: selfDrawEarly, test: mint, minMatch: 0.72 },
  { kind: 'self-draw-overlay', box: [690, 303, 355, 183], mask: selfDrawLate, test: mint, minMatch: 0.72 },
  { kind: 'discard-win-overlay', box: [515, 165, 118, 119], mask: topWin, test: lime, minMatch: 0.75 },
  { kind: 'discard-win-overlay', box: [785, 281, 118, 119], mask: rightWin, test: lime, minMatch: 0.77 },
  { kind: 'discard-win-overlay', box: [243, 277, 118, 119], mask: leftWin, test: lime, minMatch: 0.77 },
  { kind: 'self-draw-overlay', box: [782, 276, 133, 142], mask: rightSelfDraw, test: lime, minMatch: 0.77 },
  { kind: 'self-draw-overlay', box: [238, 276, 133, 142], mask: leftSelfDraw, test: lime, minMatch: 0.77 },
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
  // The red panel alone is not enough: require the gold 胡牌 or 自摸 badge
  // in one of the four winner card positions.
  if (panelSamples.filter(([x, y]) => frame.pixel(x, y, panelRed)).length >= 3 && frame.pixel(420, 600, panelDark)) {
    for (const badge of panelBadges) {
      if (match(frame, badge)) return { outcome: 'win', badgeBounds: frame.bounds(...badge.box), kind: 'winner-badge' };
    }
  }
  return null;
}
