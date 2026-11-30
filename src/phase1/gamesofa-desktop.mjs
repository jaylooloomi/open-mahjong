import { classifyVisibleGroup } from '../shared/rules-tw16.mjs';

const WIDTH = 956;
const HEIGHT = 640;
const HUD_EDGE = 526;
const PANEL_REGIONS = [[15, 15, 137, 80], [588, 15, 120, 80], [840, 18, 105, 70]];
const CONCEALED_RIMS = [536, 548, 12];
const EXPOSED_RIMS = [596, 611, -10];
const blue = (r, g, b) => b > r + 45 && g > r + 20 && b > g + 12 && b > 110;
const felt = (r, g, b) => r > 80 && g < r * 0.52 && b < r * 0.8 && r > b * 1.4;
const orangeRim = (r, g, b) => r > 190 && g > 105 && r > g + 28 && g > b + 40;
const face = (r, g, b) => Math.min(r, g, b) > 151 && Math.max(r, g, b) - Math.min(r, g, b) < 32;

function proportion(frame, [x, y, width, height], predicate, step = 1) {
  let matches = 0;
  let count = 0;
  for (let row = y; row < y + height; row += step) {
    for (let column = x; column < x + width; column += step) {
      matches += Number(frame.pixel(column, row, predicate));
      count++;
    }
  }
  return matches / count;
}

export function locateGamesofaDesktop(input) {
  const { width, height } = input;
  const data = input.rgb ?? input.data;
  const scale = width / WIDTH;
  if (width < 420 || height < Math.round(HEIGHT * scale) - 3) return null;
  const sample = (x, y, test) => {
    const index = (y * width + x) * 3;
    return test(data[index], data[index + 1], data[index + 2]);
  };
  const source = { pixel: sample };
  const edge = Math.round(HUD_EDGE * scale);
  const maxTop = height - Math.round(HEIGHT * scale) + 3;
  const range = [Math.round(width * 0.119), Math.round(width * 0.869)];
  const step = Math.max(2, Math.round(width / 45));
  const lineBlue = y => proportion(source, [range[0], y, range[1], 1], blue, step);
  const mapX = Int32Array.from({ length: WIDTH }, (_, x) => Math.min(width - 1, Math.round(x * scale)));

  for (let row = Math.max(1, edge - 2); row <= edge + maxTop; row++) {
    // The blue control bar spans the lower edge of the red play area.
    const back = row - Math.max(2, Math.round(4 * scale));
    if (back < 0 || lineBlue(row) < 0.79 || lineBlue(back) > 0.22) continue;
    const top = Math.max(0, row - edge);
    const py = y => Math.min(height - 1, Math.round(top + y * scale));
    const frame = {
      pixel(x, y, test) {
        return sample(mapX[Math.round(x)], py(y), test);
      },
      bounds(x, y, w, h) {
        const left = Math.round(x * scale);
        const topEdge = py(y);
        return [left, topEdge, Math.round((x + w) * scale) - left, py(y + h - 1) + 1 - topEdge];
      },
      geometry: { width: WIDTH, height: HEIGHT, scale, offsetX: 0, offsetY: top },
      tableBounds: [0, top, width, Math.min(height - top, Math.round(HEIGHT * scale))],
    };
    const panels = PANEL_REGIONS.filter(region => proportion(frame, region, blue, 8) > 0.28).length;
    const feltShare = proportion(frame, [350, 365, 255, 99], felt, 9);
    const hudShare = proportion(frame, [817, 534, 123, 90], blue, 8);
    if (panels === 3 && feltShare > 0.52 && hudShare > 0.47) return frame;
    // Gamesofa sometimes hides one player's panel during play. Require
    // stronger board colors and a physical rack before accepting that view.
    if (panels === 2 && feltShare > 0.62 && hudShare > 0.55 &&
        (rackRims(frame, ...CONCEALED_RIMS).length >= 2 ||
          rackRims(frame, ...EXPOSED_RIMS).length >= 3)) return frame;
  }
  return null;
}

function rackRims(frame, firstRow, lastRow, faceOffset) {
  let best = [];
  for (let row = firstRow; row <= lastRow; row++) {
    const spans = [];
    let start = null;
    for (let x = 100; x <= 786; x++) {
      if (x < 786 && frame.pixel(x, row, orangeRim)) {
        start ??= x;
      } else if (start !== null) {
        const width = x - start;
        if (width >= 26 && width <= 39 && proportion(frame, [start + 3, row + faceOffset, width - 6, 1], face) >= 0.68) {
          spans.push({ start, width, row });
        }
        start = null;
      }
    }
    if (spans.length > best.length) best = spans;
  }
  return best;
}

function readRackTile(frame, matchTile, [x, y, width, height]) {
  const direct = matchTile(frame, [x, y, width, height]);
  if (direct !== null) return direct;
  // A scaled glyph can land a pixel off its template. Accept a neighboring
  // crop only when it agrees with another crop and gives no competing label.
  const probes = [
    [x - 1, y - 1, width - 1, height],
    [x - 3, y, width + 1, height],
    [x - 1, y + 1, width - 1, height - 2],
    [x - 2, y + 2, width + 1, height - 2],
    [x, y + 2, width - 1, height],
  ];
  const matches = probes.map(bounds => matchTile(frame, bounds)).filter(tile => tile !== null);
  return matches.length >= 2 && matches.every(tile => tile === matches[0]) ? matches[0] : null;
}

function meldGroups(frame, spans, matchTile) {
  if (spans.length === 0) return null;
  const groups = [];
  let previous = null;
  for (const span of spans) {
    const center = span.start + span.width / 2;
    if (previous === null || center - previous > 40) groups.push([]);
    previous = center;
    const x = Math.round(center - 13);
    groups.at(-1).push(readRackTile(frame, matchTile, [x, span.row - 48, 27, 44]));
  }
  return groups.every(group => classifyVisibleGroup(group)) ? groups : null;
}

export function readGamesofaOwn(frame, matchTile) {
  const concealed = rackRims(frame, ...CONCEALED_RIMS);
  const exposed = rackRims(frame, ...EXPOSED_RIMS);
  const handSlots = concealed.length > 0 && concealed.length <= 17 ? concealed.map((span, index) => {
    const x = Math.round(span.start + span.width / 2 - 13);
    return { id: 'hand-' + index, tile: readRackTile(frame, matchTile, [x, span.row + 13, 27, 46]),
      bounds: frame.bounds(x - 5, span.row - 2, 37, 65) };
  }) : null;
  const melds = exposed.length === 0 && (handSlots?.length === 16 || handSlots?.length === 17)
    ? [] : meldGroups(frame, exposed, matchTile);
  return { handSlots, melds };
}
