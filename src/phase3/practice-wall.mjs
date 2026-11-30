// The normal practice table uses a cream wall label, aligned by its right edge.
// The opening character moves left by one digit when a tens place is present.
const tilesText = [659, 97, 13, 11];
const singleDigitLabel = [616, 97, 12, 11];
const doubleDigitLabel = [607, 97, 12, 11];
const tensDigit = [637, 98, 10, 9];
const onesDigit = [646, 98, 10, 9];
const sampleOffsets = [
  [0, 0], [-0.5, 0], [0.5, 0], [0, -0.5], [0, 0.5], [-0.5, -0.5],
  [-0.5, 0.5], [0.5, -0.5], [0.5, 0.5], [-0.8, -0.8], [-0.8, 0], [0, -0.8],
];

// Raster references from the calibration table, one mask per position variant.
const toBits = rows => Uint8Array.from(rows.replaceAll('/', ''), Number);
const remainingReference = toBits(
  '011111110001/000010000101/011111111101/001011100101/011011111101/001111100101/010011111101/000111000101/001010100101/010010010000/000010000110',
);
const tilesReference = toBits(
  '0111100111110/0000100000000/0000100111110/0011100000000/0000000111110/0000000000000/0011111111110/0000100001010/0000100001100/0000100110100/0011001100010',
);
const digitReferences = [
  ['0011111000/0110001100/0110001100/0110001100/0110001100/0110001100/0110001100/0110001100/0011111000'],
  ['0000110000/0011110000/0000110000/0000110000/0000110000/0000110000/0000110000/0000110000/0011111100',
    '0000100000/0111100000/0001100000/0001100000/0001100000/0001100000/0001100000/0001100000/0111111100'],
  ['0011110000/0000011000/0000001100/0000001100/0000011000/0000111000/0001110000/0011100000/0111111100',
    '0011110000/0100011000/0000011000/0000011000/0000011000/0000110000/0001100000/0011000000/0111111100'],
  ['0011111000/0100001100/0100001100/0000011000/0001110000/0000001100/0000001100/0100001100/0111110000',
    '0111110000/0100011000/0000011000/0000011000/0001110000/0000011000/0000001100/0100011000/0111110000'],
  ['0000111000/0000111000/0001111000/0010011000/0100011000/0111111110/0000011000/0000011000/0000011000',
    '0000111000/0001111000/0011111000/0010011000/0100011000/1111111100/0000011000/0000011000/0000011000'],
  ['0011111100/0010000000/0010000000/0011111000/0000011100/0000001100/0000001100/0100011000/0111110000',
    '0111111100/0110000000/0110000000/0111110000/0000011000/0000001100/0000001100/0100011000/0111110000'],
  ['0001111100/0011000000/0110000000/0111111000/0110001100/0110001100/0110001100/0010001100/0001111000'],
  ['0111111100/0000001100/0000001100/0000011000/0000110000/0000110000/0001100000/0011100000/0011000000'],
  ['0011111000/0110001100/0110001100/0110001000/0011111000/0110011100/0110001100/0110001100/0011111000'],
  ['0011110000/0110011000/0110001100/0110001100/0110001100/0011111100/0000001000/0000011000/0011110000'],
].map(variants => variants.map(toBits));

function searchInk(frame, board, referenceBox) {
  const rgb = frame.rgb ?? frame.data;
  const scaleX = board.width / 784;
  const scaleY = board.height / 784;
  const cellArea = scaleX * scaleY;
  const [left, top, columns, rows] = referenceBox;
  const offsets = scaleX === 1 && scaleY === 1 ? [[0, 0]] : sampleOffsets;
  return offsets.map(([shiftX, shiftY]) => {
    const sample = new Float32Array(columns * rows);
    for (let row = 0; row < rows; row++) {
      const topEdge = board.y + (top + row + shiftY) * scaleY;
      const bottomEdge = topEdge + scaleY;
      for (let column = 0; column < columns; column++) {
        const leftEdge = board.x + (left + column + shiftX) * scaleX;
        const rightEdge = leftEdge + scaleX;
        let inkArea = 0;
        for (let y = Math.floor(topEdge); y < Math.ceil(bottomEdge); y++) {
          const pixelHeight = Math.min(y + 1, bottomEdge) - Math.max(y, topEdge);
          for (let x = Math.floor(leftEdge); x < Math.ceil(rightEdge); x++) {
            const offset = (y * frame.width + x) * 3;
            const [red, green, blue] = [rgb[offset], rgb[offset + 1], rgb[offset + 2]];
            if (red > 190 && green > 150 && blue > 95 && blue < 190) {
              const pixelWidth = Math.min(x + 1, rightEdge) - Math.max(x, leftEdge);
              inkArea += pixelWidth * pixelHeight;
            }
          }
        }
        sample[row * columns + column] = inkArea / cellArea;
      }
    }
    return sample;
  });
}

function closest(samples, reference) {
  let best = Infinity;
  for (const sample of samples) {
    let distance = 0;
    for (let index = 0; index < reference.length; index++) distance += Math.abs(sample[index] - reference[index]);
    best = Math.min(best, distance);
  }
  return best;
}

function readDigit(samples, first, last) {
  const guesses = digitReferences.slice(first, last + 1).map((variants, offset) => ({
    digit: first + offset, distance: Math.min(...variants.map(reference => closest(samples, reference))),
  })).sort((a, b) => a.distance - b.distance);
  const [best, next] = guesses;
  return best.distance <= 17 && next.distance - best.distance >= 1.5 ? best.digit : null;
}

export function readPracticeWallCount(frame, board) {
  if (!board || board.width < 392 || board.height < 392 || board.x < 0 || board.y < 0 ||
      board.x + board.width > frame.width || board.y + board.height > frame.height) return null;
  if (closest(searchInk(frame, board, tilesText), tilesReference) > 46) return null;

  const singleDistance = closest(searchInk(frame, board, singleDigitLabel), remainingReference);
  const doubleDistance = closest(searchInk(frame, board, doubleDigitLabel), remainingReference);
  if (Math.min(singleDistance, doubleDistance) > 46 || Math.abs(singleDistance - doubleDistance) < 8) return null;

  const ones = readDigit(searchInk(frame, board, onesDigit), 0, 9);
  if (ones === null || singleDistance < doubleDistance) return ones;
  const tens = readDigit(searchInk(frame, board, tensDigit), 1, 8);
  if (tens === null) return null;
  const total = tens * 10 + ones;
  return total <= 80 ? total : null;
}
