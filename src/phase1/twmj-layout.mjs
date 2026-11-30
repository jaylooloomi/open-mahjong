const WIDTH = 924;
const HEIGHT = 717;
const RACK_PITCH = 41.6;
const felt = (r, g, b) => g > r + 28 && g > b + 12 && g > 54;
const gold = (r, g, b) => r > 133 && g > 104 && r >= g && g > b + 39;
const face = (r, g, b) => Math.min(r, g, b) > 205;

function share(frame, [x, y, width, height], predicate) {
  let hits = 0;
  let count = 0;
  for (let j = y; j < y + height; j += 3) {
    for (let i = x; i < x + width; i += 3) {
      hits += Number(frame.pixel(i, j, predicate));
      count++;
    }
  }
  return hits / count;
}

function rackRuns(frame) {
  const runs = [];
  let start = null;
  let last = null;
  for (let x = 20; x < 880; x++) {
    const white = [632, 634, 636].filter(y => frame.pixel(x, y, face)).length >= 2;
    if (!white) continue;
    if (last === null || x - last > 4) {
      if (start !== null && last - start >= 34) runs.push([start, last]);
      start = x;
    }
    last = x;
  }
  if (start !== null && last - start >= 34) runs.push([start, last]);
  return runs.flatMap(([start, end]) => {
    const count = Math.round((end - start + 2) / RACK_PITCH);
    const pitch = (end - start + 2) / count;
    if (Math.abs(pitch - RACK_PITCH) > 4 ||
        share(frame, [start + 3, 627, end - start - 5, 2], gold) < 0.54 ||
        share(frame, [start + 3, 687, end - start - 5, 2], face) < 0.65) return [];
    return Array.from({ length: count }, (_, index) => Math.round(start - 1 + pitch * index));
  });
}

export function locateTwmjFrame({ width, height, rgb, data = rgb }) {
  if (width < 460 || !data) return null;
  const scale = width / WIDTH;
  const fullHeight = Math.round(HEIGHT * scale);
  const padding = height - fullHeight;
  if (padding < -2 || padding > 80) return null;
  const mapX = Int32Array.from({ length: WIDTH }, (_, x) => Math.min(width - 1, Math.round(x * scale)));
  let best = null;
  let bestScore = 0;
  for (let top = 0; top <= Math.max(0, padding); top++) {
    const mapY = y => Math.min(height - 1, top + Math.round(y * scale));
    const frame = {
      pixel(x, y, fn) {
        const i = (mapY(Math.round(y)) * width + mapX[Math.round(x)]) * 3;
        return fn(data[i], data[i + 1], data[i + 2]);
      },
      bounds(x, y, w, h) {
        const left = Math.round(x * scale);
        const topEdge = mapY(y);
        return [left, topEdge, Math.round((x + w) * scale) - left, mapY(y + h - 1) + 1 - topEdge];
      },
      tableBounds: [0, top, width, Math.min(height - top, fullHeight)],
    };
    const badgeGold = share(frame, [865, 6, 52, 46], gold);
    const badgeFace = share(frame, [880, 9, 30, 31], face);
    if (badgeGold < 0.21 || badgeFace < 0.20 ||
        share(frame, [10, 62, 94, 80], felt) < 0.78 ||
        share(frame, [695, 65, 82, 78], felt) < 0.78 ||
        share(frame, [22, 530, 70, 68], felt) < 0.78) continue;
    const slots = rackRuns(frame);
    if (!slots.length || slots.length > 17) continue;
    const rackX = slots[0] + 3;
    const score = badgeGold + badgeFace + share(frame, [rackX, 628, 36, 1], gold) +
      share(frame, [rackX, 688, 36, 1], face) + share(frame, [rackX, 691, 36, 1], felt);
    if (score > bestScore) { best = frame; bestScore = score; }
  }
  return best;
}

// Coarse occupancy fingerprints from labeled TWMJ rack and river samples.
// Some faces have separate fingerprints at the two rendering sizes.
const GLYPHS = [
  ['1m', '111111110100000000000000000022000222222002222020022222000222220002222222222220222202222200000220'],
  ['2m', '001111000001000011111011000000000000020002222222002222000222222000222222222222222222222200000222'],
  ['4m', '111111111111111001111100000000000022220002222220002222000222220000222220222222222202222200000220'],
  ['6m', '000111000011110000110011011000110000000002222220022220000222220002222200222222222222222200000220'],
  ['4p', '033001113333111133331111333311110330011000000000000000000110033011113333111133331111333311110333'],
  ['5p', '333001113333111133331111030000100002200000222200002222000002200001000030111103331111333311100333'],
  ['6p', '333333333333333333333333003003300000000002200222222222222222222222222222222222222222222222222222'],
  ['7p', '333000003333300033333300003333330003333300000333022222200222222002222220022222200222222002222220'],
  ['7p', '333300003333330003333330000333330000033300200333022222200222222002222220022222200222222002222220'],
  ['1s', '000333300033333000333333023333332233333322233333222333332222333322222233002220000111000011110000'],
  ['2s', '331313330013030001131333003313000133133300033300001111100111111100111110011111110011110001111111'],
  ['2s', '311133330011330033333330003333001333333000333300001111001111111000111100111111100011110011111111'],
  ['4s', '333003333330033333300333333000333330033303000030030000333330033333300333333003333330033333300333'],
  ['4s', '333001330330003313300133033000331330013303000030013000100330013303300033333001330330003313300333'],
  ['5s', '330000333300003333000033330020333302223333022030030220333300203333022033330000333300003333000033'],
  ['5s', '333000333300003333000033330220333322223300022200332222333332223333222233330000331300001333300033'],
  ['6s', '330330333303003333033033330330333303303333030030110110111101101111011011111110111101101111111011'],
  ['E', '000100000001100000111000001111000111110001111100011110000011100001111110110101111001001100010000'],
  ['9s', '332222333322223333022033030220101322223313222033330220331302211333222033332220333302203333222033'],
  ['1p', '003333000333333033333333333333333332233333222233332222333332233333333333333333300333333000333300'],
  ['W', '001111000011110000111000001010000011100000111111111110111110111111001111111111100111111001010010'],
  ['S', '000100000011100000111100011111000110000001111111111110111011101111111011111110110001111100011110'],
  ['C', '000220000002200000022212102222222222222222222200022220000002200000022000000220000002200000022000'],
  ['N', '001011000110110001111100011011100110111011101100111110000111100001101100011011111100111110000000'],
  ['9p', '333333333333333333333333000000002222222222222222222222220200202200000000111111111111111111111111'],
  ['F', '003333000013310000133100013033000133333001333330013013331331130303333300003333000133330003330330'],
  ['3m', '001111000011100000000110111000110000220002222220022220000222220002222220222222222222222200000220'],
  ['3p', '333000003333000033330000333300000022220000222200002222000022220000002111000011110000111100001111'],
  ['9p', '333333333333333333333333030030302222222222222222222222222222222201000010111111111111111111111111'],
  ['3s', '000220000002200000022000000220000022200000022000000000003300003333000033330001333300003333000133'],
  ['P', '111111111111111111000011110000111100001111000011110000111100001111000011110000111111111111111111'],
  ['E', '000100000001100000111000001111000111110001111100001111000011100000111100010101111001001100010000'],
  ['9s', '330220333302203333022033330220333302203333022033330220333302203333022033330220333302203333022033'],
  ['3m', '001110000000000011110011100000000000220002222220022222000222220002222222222222222222222200000220'],
  ['8s', '330000333303303333333333333333333330003333000030110000111110011111111111111111111101101111000011'],
];
const glyphWidth = 8;
const glyphHeight = 12;

function ink(r, g, b) {
  if (Math.min(r, g, b) > 165) return 0;
  if (r > g + 32 && r > b + 20) return 2;
  if (g > r + 22 && g > b + 17) return 3;
  return Math.max(r, g, b) < 155 ? 1 : 0;
}

function describeTwmjTile(frame, [x, y, width, height]) {
  const pixels = Array.from({ length: height }, (_, row) =>
    Array.from({ length: width }, (_, column) => frame.pixel(x + column, y + row, ink)));
  let left = width, right = -1, top = height, bottom = -1;
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) {
      if (pixels[j][i] === 0) continue;
      left = Math.min(left, i);
      right = Math.max(right, i);
      top = Math.min(top, j);
      bottom = Math.max(bottom, j);
    }
  }
  if (right - left < 5 || bottom - top < 7) return null;
  const rowWidth = right - left + 1;
  const rowHeight = bottom - top + 1;
  let shape = '';
  for (let j = 0; j < glyphHeight; j++) {
    for (let i = 0; i < glyphWidth; i++) {
      const votes = [0, 0, 0, 0];
      for (let cy = top + Math.floor(j * rowHeight / glyphHeight); cy < top + Math.ceil((j + 1) * rowHeight / glyphHeight); cy++) {
        for (let cx = left + Math.floor(i * rowWidth / glyphWidth); cx < left + Math.ceil((i + 1) * rowWidth / glyphWidth); cx++) {
          votes[pixels[cy][cx]]++;
        }
      }
      const painted = votes[1] + votes[2] + votes[3];
      const color = votes.indexOf(Math.max(...votes.slice(1)), 1);
      shape += painted * 3 >= votes[0] ? color : 0;
    }
  }
  return shape;
}

export function matchTwmjTile(frame, bounds) {
  const shape = describeTwmjTile(frame, bounds);
  if (shape === null) return null;
  const errors = new Map();
  for (const [label, template] of GLYPHS) {
    let error = 0;
    for (let i = 0; i < shape.length; i++) {
      if (shape[i] !== template[i]) error += shape[i] !== '0' && template[i] !== '0' ? 1 : 3;
    }
    errors.set(label, Math.min(error, errors.get(label) ?? Infinity));
  }
  const [best, second] = [...errors].sort((a, b) => a[1] - b[1]);
  return best && best[1] <= 45 && (!second || second[1] - best[1] >= 10) ? best[0] : null;
}

export function readTwmjHand(frame, matchTile = matchTwmjTile) {
  const starts = rackRuns(frame);
  if (!starts.length || starts.length > 17) return null;
  return starts.map((x, index) => ({ id: `hand-${index}`, tile: matchTile(frame, [x + 3, 633, 35, 53]),
    bounds: frame.bounds(x, 626, 41, 64) }));
}
