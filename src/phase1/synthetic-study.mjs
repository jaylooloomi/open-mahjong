import { evaluateHandShape } from '../shared/rules-tw16.mjs';

const suits = ['m', 'p', 's'];
const tiles = [...suits.flatMap(suit => Array.from({ length: 9 }, (_, i) => (i + 1) + suit)),
  'E', 'S', 'W', 'N', 'C', 'F', 'P'];

function randomSource(seed) {
  let state = (seed ^ 0x9e3779b9) >>> 0;
  if (state === 0) state = 1;
  return limit => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state % limit;
  };
}

function supply(tiles) {
  const counts = new Map();
  for (const tile of tiles) {
    if (tile === null) continue;
    counts.set(tile, (counts.get(tile) ?? 0) + 1);
    if (counts.get(tile) > 4) return false;
  }
  return true;
}

function chooseGroup(random) {
  if (random(3) !== 0) {
    const suit = suits[random(suits.length)];
    const start = random(7) + 1;
    return [start + suit, (start + 1) + suit, (start + 2) + suit];
  }
  return Array(3).fill(tiles[random(tiles.length)]);
}

function shuffled(values, random) {
  for (let index = values.length - 1; index > 0; index--) {
    const swap = random(index + 1);
    [values[index], values[swap]] = [values[swap], values[index]];
  }
  return values;
}

const titles = {
  valid: '找出五組面子和一對將',
  invalid: '檢查這 17 張能否組成一般胡牌牌型',
  unknown: '判斷缺少一張牌面時，能確認什麼',
};

export function generateSyntheticExercises({ seed, count }) {
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff ||
      !Number.isSafeInteger(count) || count < 1 || count > 100) {
    throw new Error('Seed must be an unsigned 32-bit integer and count must be 1–100.');
  }
  const random = randomSource(seed);
  const used = new Set();
  const result = [];
  const statuses = ['valid', 'invalid', 'unknown'];

  while (result.length < count) {
    const expected = statuses[result.length % statuses.length];
    let accepted;
    for (let attempt = 0; attempt < 256; attempt++) {
      const concealed = Array.from({ length: 5 }, () => chooseGroup(random)).flat();
      const pair = tiles[random(tiles.length)];
      concealed.push(pair, pair);
      if (!supply(concealed)) continue;
      if (expected === 'invalid') {
        const index = random(concealed.length);
        concealed[index] = tiles[random(tiles.length)];
        if (!supply(concealed)) continue;
      } else if (expected === 'unknown') {
        concealed[random(concealed.length)] = null;
      }
      const key = concealed.slice().sort().join(',');
      if (used.has(key)) continue;
      const hand = shuffled(concealed, random);
      const answer = evaluateHandShape({ concealed: hand, melds: [] });
      if (answer.status !== expected) continue;
      used.add(key);
      accepted = {
        id: 'synthetic-' + (result.length + 1),
        title: titles[expected],
        concealed: hand, melds: [], answer,
      };
      break;
    }
    if (!accepted) throw new Error('Could not create another unique exercise for seed ' + seed + '.');
    result.push(accepted);
  }
  return result;
}
