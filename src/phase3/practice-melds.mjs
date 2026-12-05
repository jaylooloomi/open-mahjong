import { classifyVisibleGroup } from '../shared/rules-tw16.mjs';
import { matchMajiangTaiwanTile } from '../phase1/majiang-taiwan-tiles.mjs';

const size = 784;
const rotations = { bottom: 0, right: 270, top: 180, left: 90 };
const rackColors = [[216, 217, 197], [207, 215, 230], [245, 240, 220], [248, 235, 144], [255, 215, 0]];
const compact = { width: 21.6875, height: 29.5625, top: 706.35 };
const full = { width: 27.59375, height: 37.828125, top: 710.75 };
const localFlowerRow = { ...compact, top: 752.99, end: 224 };
const scanStart = 35;
const scanEnd = 704;

function toBoard(u, v, rotation) {
  if (rotation === 90) return [size - v, u];
  if (rotation === 180) return [size - u, size - v];
  if (rotation === 270) return [v, size - u];
  return [u, v];
}

function rackPixel(frame, board, rotation, scale) {
  const pixels = frame.rgb ?? frame.data;
  return (u, v) => {
    const [x, y] = toBoard(u, v, rotation);
    const offset = (Math.floor(board.y + y * scale) * frame.width + Math.floor(board.x + x * scale)) * 3;
    return [pixels[offset], pixels[offset + 1], pixels[offset + 2]];
  };
}

function isRackColor([r, g, b]) {
  return rackColors.some(([red, green, blue]) => Math.abs(red - r) + Math.abs(green - g) + Math.abs(blue - b) < 51);
}

function isRed([r, g, b]) {
  return r >= 142 && r > g * 1.48 && r > b * 1.48;
}

function isTileBack([r, g, b]) {
  return r >= 42 && r <= 118 && g >= 105 && g <= 187 && b >= 8 && b <= 89 && g - r >= 44;
}

function isConcealedCap([r, g, b]) {
  return Math.abs(r - 50) <= 3 && Math.abs(g - 120) <= 3 && Math.abs(b - 50) <= 3;
}

function isTileBody(pixel) {
  return Math.min(...pixel) > 226 || isTileBack(pixel);
}

function rackIsVisible(pixel, allowLowerLip) {
  const minKnown = 65;
  const minAdjacent = 57;
  function countRackSamples(row) {
    let known = 0;
    for (let u = 92; u < 677; u += 8) {
      if (isRackColor(pixel(u, row))) known++;
    }
    return known;
  }
  if (countRackSamples(705.4) >= minKnown) return true;
  // Badges or tile glow can mask the usual band without hiding the rack.
  // Require both adjacent bands so a visible upper lip alone is insufficient.
  return countRackSamples(704.4) >= minAdjacent && countRackSamples(708.4) >= minAdjacent ||
    allowLowerLip && countRackSamples(744.4) >= minKnown && countRackSamples(746.4) >= minKnown;
}

const isDarkEdge = rgb => Math.max(...rgb) < 177 && !isRed(rgb);

function edgeRuns(pixel, geometry, predicate, offsets) {
  const runs = [];
  const end = geometry.end ?? scanEnd;
  for (const dy of offsets) {
    const row = geometry.top + dy;
    let start;
    for (let u = scanStart; u <= end; u += 0.5) {
      if (u < end && predicate(pixel(u, row))) {
        start ??= u;
        continue;
      }
      if (start === undefined) continue;
      const length = u - start;
      const center = (u + start) / 2;
      start = undefined;
      if (length < geometry.width - 6.5 || length > geometry.width + 0.5) continue;
      runs.push({ center, length });
    }
  }
  return runs;
}

function topEdges(pixel, geometry, flower) {
  const candidates = [];
  let lowerEdges;
  for (const edge of edgeRuns(pixel, geometry, flower ? isRed : isDarkEdge, [0.12, 0.53, 0.94, 1.35, 1.76])) {
    const { center, length } = edge;
    const sample = y => [-0.38, -0.24, 0, 0.24, 0.38].map(x => pixel(center + x * geometry.width, geometry.top + y));
    const lip = [2.9, 4.2].flatMap(sample);
    const interior = [...lip, ...[11.4, 18.4].flatMap(sample)];
    const bodies = interior.filter(isTileBody).length;
    // Dense ink or pixel rounding can leave few clear face samples. A matching
    // opposite rim establishes a physical tile where glyph or badge edges cannot.
    const lipSupported = bodies >= 5 && (flower || lip.some(isTileBody));
    let tileCenter = center;
    if (!lipSupported) {
      if (flower) continue;
      lowerEdges ??= edgeRuns(pixel, geometry, isDarkEdge,
        [0.35, 0.85, 1.35, 1.85].map(inset => geometry.height - inset));
      const opposite = lowerEdges.find(value => Math.abs(value.center - center) <= 1.5);
      const lowerBody = [geometry.height - 7, geometry.height - 3].flatMap(sample).filter(isTileBody).length;
      if (!opposite || bodies + lowerBody < 3) continue;
      tileCenter = (center + opposite.center) / 2;
    }
    const backing = interior.filter(isTileBack).length;
    // Concealed kongs in the practice game shift the artwork down over a
    // solid green band. The rest of the slot may still look like a tile face.
    const capped = !flower && geometry === compact && lip.every(isConcealedCap) &&
      sample(9.5).filter(pixel => Math.min(...pixel) > 226).length >= 3;
    const candidate = { center: tileCenter, flower, capped, backed: capped || backing >= 11 && bodies - backing <= 1,
      strength: length + bodies / 5 };
    const previous = candidates.findIndex(value => Math.abs(value.center - tileCenter) < 4);
    if (previous < 0) candidates.push(candidate);
    else if (candidate.strength > candidates[previous].strength) candidates[previous] = candidate;
  }
  return candidates.sort((a, b) => a.center - b.center);
}

function tileRect(board, scale, rotation, center, geometry, xOffset = 0, yOffset = 0) {
  const [x, y] = toBoard(center + xOffset, geometry.top + geometry.height / 2 + yOffset, rotation);
  const sideways = rotation === 90 || rotation === 270;
  const width = scale * (sideways ? geometry.height : geometry.width);
  const height = scale * (sideways ? geometry.width : geometry.height);
  return { x: board.x + x * scale - width / 2, y: board.y + y * scale - height / 2, width, height };
}

function readTile(frame, board, scale, rotation, candidate, geometry, matchTile) {
  const bounds = tileRect(board, scale, rotation, candidate.center, geometry);
  let tile = null;
  if (!candidate.backed) {
    for (const [u, v] of [[0, 0], [-0.55, 0], [0.55, 0], [0, -0.55], [0, 0.55]]) {
      const rect = tileRect(board, scale, rotation, candidate.center, geometry, u, v);
      const match = matchTile(frame, rect, { rotation, compact: geometry !== full });
      if (!match?.tile || match.tile.startsWith('flower-') !== candidate.flower) continue;
      tile = match.tile;
      break;
    }
  }
  return { tile, bounds, backed: candidate.backed, capped: candidate.capped, center: candidate.center };
}

function groupMelds(slots) {
  const groups = [];
  for (const slot of slots) {
    const current = groups.at(-1);
    if (!current || slot.center - current.at(-1).center > 24.6) groups.push([slot]);
    else current.push(slot);
  }
  return groups;
}

function splitTouchingMelds(slots) {
  if (slots.length <= 4) return [slots];
  // A compact kong and the next meld can touch. Keep the physical order
  // and split only when the read faces allow exactly one full partition.
  const partitions = [];
  function visit(rest, groups) {
    if (partitions.length > 1 || groups.length > 5) return;
    if (!rest.length) {
      partitions.push(groups);
      return;
    }
    for (const length of [3, 4]) {
      const group = rest.slice(0, length);
      if (group.length === length && classifyVisibleGroup(group.map(slot => slot.tile))) {
        visit(rest.slice(length), [...groups, group]);
      }
    }
  }
  visit(slots, []);
  return partitions.length === 1 ? partitions[0] : [slots];
}

function completeVisibleGroup(group) {
  const unlabeled = group.filter(slot => slot.tile === null);
  if (unlabeled.length !== 1 || unlabeled[0].backed) return;
  const target = unlabeled[0];
  const observed = group.flatMap((slot, index) => slot.tile ? [{ tile: slot.tile, index }] : []);
  const first = observed[0].tile;
  // A known 3/4-tile grouping can establish a single missing face when
  // two visible faces repeat, or when the chow uniquely fits both layouts.
  if (observed.every(slot => slot.tile === first)) target.tile = first;
  else if (group.length === 3 && /^[1-9][smp]$/u.test(first)) {
    const suit = first[1];
    const missingIndex = group.indexOf(target);
    const possible = new Set();
    for (let start = 1; start <= 7; start++) {
      for (const ranks of [[start, start + 1, start + 2], [start + 1, start, start + 2], [start, start + 2, start + 1]]) {
        if (observed.every(({ tile, index }) => tile === `${ranks[index]}${suit}`)) {
          possible.add(`${ranks[missingIndex]}${suit}`);
        }
      }
    }
    if (possible.size === 1) target.tile = [...possible][0];
  }
  if (target.tile) target.source = 'meld-shape';
}

const unknown = () => ({ melds: null, flowers: null, meldCountReliable: false, flowerCountReliable: false });

/** Read normal practice table racks in their physical seat order. A null
 * slot represents a detected tile with unresolved face; a null list means
 * even its complete count is unsafe. Tile codes follow the Phase Two atlas.
 * The scan covers face-up melds and physically presented backs only.
 */
export function readPracticeMelds(frame, board, { matchTile = matchMajiangTaiwanTile } = {}) {
  const seats = Object.entries(rotations);
  const scale = board?.width / size;
  const valid = [board?.x, board?.y, board?.width, board?.height].every(Number.isFinite) &&
    scale >= 0.68 && Math.abs(board.height - board.width) <= 2 && board.x >= 0 && board.y >= 0 &&
    board.x + board.width <= frame.width && board.y + board.height <= frame.height &&
    (frame.rgb ?? frame.data)?.length === frame.width * frame.height * 3;
  if (!valid) return Object.fromEntries(seats.map(([seat]) => [seat, unknown()]));

  return Object.fromEntries(seats.map(([seat, rotation]) => {
    const pixel = rackPixel(frame, board, rotation, scale);
    if (!rackIsVisible(pixel, seat === 'bottom')) return [seat, unknown()];
    const compactFlowers = topEdges(pixel, compact, true);
    const rowFlowers = seat === 'bottom' ? topEdges(pixel, localFlowerRow, true) : [];
    const overlapsFlower = tile => compactFlowers.some(flower => Math.abs(flower.center - tile.center) < 5);
    const flowerSlots = [
      ...compactFlowers.map(tile => ({ tile, geometry: compact })),
      ...topEdges(pixel, full, true).filter(tile => !overlapsFlower(tile))
        .map(tile => ({ tile, geometry: full })),
      ...rowFlowers.map(tile => ({ tile, geometry: localFlowerRow })),
    ].sort((a, b) => a.tile.center - b.tile.center)
      .map(({ tile, geometry }) => readTile(frame, board, scale, rotation, tile, geometry, matchTile));
    const meldSlots = topEdges(pixel, compact, false).filter(tile => !overlapsFlower(tile))
      .map(tile => readTile(frame, board, scale, rotation, tile, compact, matchTile));
    const groups = groupMelds(meldSlots).flatMap(splitTouchingMelds);
    const meldCountReliable = groups.length <= 5 && groups.every(group => group.length === 3 || group.length === 4);
    const flowerCountReliable = flowerSlots.length <= 8;
    if (meldCountReliable) {
      for (const group of groups) {
        if (seat === 'bottom' && group.length === 4 && group.every(slot => slot.capped)) {
          // The local player's concealed-kong faces are drawn below a green cap.
          // Require agreement across all four slots before using the shifted faces.
          const faces = group.map(({ bounds }) =>
            matchTile(frame, { ...bounds, y: bounds.y + 6 * scale }, { rotation, compact: true })?.tile);
          if (faces[0] && !faces[0].startsWith('flower-') && faces.every(face => face === faces[0])) {
            group.forEach(slot => { slot.tile = faces[0]; slot.source = 'own-concealed-atlas'; });
          }
        }
        completeVisibleGroup(group);
      }
    }
    return [seat, {
      melds: meldCountReliable ? groups.map(group => group.map(slot => slot.tile)) : null,
      flowers: flowerCountReliable ? flowerSlots.map(slot => slot.tile) : null,
      meldCountReliable, flowerCountReliable,
      meldSlots: groups.map(group => group.map(({ tile, bounds, backed, source }) => ({
        tile, bounds, backed, source: source ?? (backed ? 'back' : tile ? 'atlas' : 'unreadable'),
      }))),
      flowerSlots: flowerSlots.map(({ tile, bounds }) => ({ tile, bounds })),
    }];
  }));
}
