export const RULE_PROFILE = Object.freeze({
  id: 'cml-tw16',
  name: 'CML 台灣 16 張麻將',
  source: 'https://cml88.com/%E8%B3%BD%E4%BA%8B%E8%A6%8F%E5%89%87/',
  groups: 5,
});

const faces = [
  ...['m', 'p', 's'].flatMap(suit => Array.from({ length: 9 }, (_, index) => (index + 1) + suit)),
  'E', 'S', 'W', 'N', 'C', 'F', 'P',
];
const faceIndex = new Map(faces.map((face, index) => [face, index]));
const groupSizes = new Map([['chi', 3], ['pon', 3], ['kong', 4]]);

function result(status, reason, groups = null) {
  return { status, reason, groups };
}

export function classifyVisibleGroup(tiles) {
  if (!Array.isArray(tiles) || !tiles.every(tile => faceIndex.has(tile))) return null;
  const faces = tiles.map(tile => faceIndex.get(tile));
  for (const [type, size] of groupSizes) {
    if (size === tiles.length && compatibleMeld(type, faces)) return type;
  }
  return null;
}

function compatibleMeld(type, indices) {
  if (type !== 'chi') return new Set(indices).size <= 1;
  if (!indices.length) return true;
  const low = Math.min(...indices);
  const high = Math.max(...indices);
  return high < 27 && Math.floor(low / 9) === Math.floor(high / 9) &&
    high - low <= 2 && new Set(indices).size === indices.length;
}

function splitGroups(counts, left) {
  if (left === 0) return [];
  const first = counts.findIndex(count => count > 0);
  if (first === -1) return null;
  const sets = [];
  if (counts[first] >= 3) sets.push({ type: 'pon', indices: [first, first, first] });
  if (first < 27 && first % 9 <= 6 && counts[first + 1] && counts[first + 2]) {
    sets.push({ type: 'chi', indices: [first, first + 1, first + 2] });
  }
  for (const { type, indices } of sets) {
    for (const index of indices) counts[index]--;
    const rest = splitGroups(counts, left - 1);
    for (const index of indices) counts[index]++;
    if (rest) return [{ type, tiles: indices.map(index => faces[index]), source: 'concealed' }, ...rest];
  }
  return null;
}

// Evaluate the normal five-group-and-pair shape. The concealed list includes
// the tile that completes the hand. Each declared kong occupies one group.
export function evaluateHandShape(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return result('invalid', 'invalid-input');
  const { concealed = null, melds = null } = input;
  if ((concealed !== null && !Array.isArray(concealed)) || (melds !== null && !Array.isArray(melds))) {
    return result('invalid', 'invalid-input');
  }
  if (melds?.length > RULE_PROFILE.groups) return result('invalid', 'too-many-melds');
  const concealedGroups = melds === null ? null : RULE_PROFILE.groups - melds.length;
  if (concealed !== null && concealedGroups !== null && concealed.length !== concealedGroups * 3 + 2) {
    return result('invalid', 'concealed-count');
  }

  const knownConcealed = (concealed ?? []).filter(tile => tile !== null);
  const knownTiles = [...knownConcealed];
  let hasUnknown = concealed === null || melds === null || knownConcealed.length !== concealed.length;
  for (const meld of melds ?? []) {
    if (meld === null) {
      hasUnknown = true;
      continue;
    }
    if (!meld || typeof meld !== 'object' ||
      (meld.type !== null && !groupSizes.has(meld.type)) ||
      (meld.tiles !== null && !Array.isArray(meld.tiles))) {
      return result('invalid', 'invalid-meld');
    }
    if (meld.tiles === null) {
      hasUnknown = true;
      continue;
    }
    const tiles = meld.tiles.filter(tile => tile !== null);
    if (!tiles.every(tile => faceIndex.has(tile))) return result('invalid', 'invalid-tile');
    const indices = tiles.map(tile => faceIndex.get(tile));
    const possibleTypes = meld.type === null ? groupSizes.keys() : [meld.type];
    if (![...possibleTypes].some(type => meld.tiles.length === groupSizes.get(type) && compatibleMeld(type, indices))) {
      return result('invalid', 'invalid-meld-shape');
    }
    knownTiles.push(...tiles);
    if (meld.type === null || tiles.length !== meld.tiles.length) hasUnknown = true;
  }

  const counts = new Uint8Array(faces.length);
  for (const tile of knownTiles) {
    if (!faceIndex.has(tile)) return result('invalid', 'invalid-tile');
    if (++counts[faceIndex.get(tile)] > 4) return result('invalid', 'tile-copy-count');
  }
  if (hasUnknown) return result('unknown', 'unknown-tiles-or-melds');

  counts.fill(0);
  for (const tile of concealed) counts[faceIndex.get(tile)]++;
  for (let index = 0; index < counts.length; index++) {
    if (counts[index] < 2) continue;
    counts[index] -= 2;
    const groups = splitGroups(counts, concealedGroups);
    counts[index] += 2;
    if (groups) {
      return result('valid', 'normal-shape', [
        ...melds.map(({ type, tiles }) => ({ type, tiles: [...tiles], source: 'declared' })),
        ...groups,
        { type: 'pair', tiles: [faces[index], faces[index]], source: 'concealed' },
      ]);
    }
  }
  return result('invalid', 'no-normal-shape');
}
