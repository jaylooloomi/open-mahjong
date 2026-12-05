import { classifyVisibleGroup } from '../shared/rules-tw16.mjs';

export const FACE_ORDER = Object.freeze([
  ...['m', 'p', 's'].flatMap(suit => Array.from({ length: 9 }, (_, index) => `${index + 1}${suit}`)),
  'E', 'S', 'W', 'N', 'C', 'F', 'P',
]);
const faceIndex = new Map(FACE_ORDER.map((face, index) => [face, index]));
const fiveGroups = 5;

export function knownMelds(seat) {
  if (!Array.isArray(seat?.melds) || seat.melds.length > fiveGroups ||
      seat.melds.some(group => !Array.isArray(group) || classifyVisibleGroup(group) === null)) return null;
  return seat.melds;
}

export function tileCounts(faces) {
  if (!Array.isArray(faces)) return null;
  const counts = Array(FACE_ORDER.length).fill(0);
  for (const tile of faces) {
    const index = faceIndex.get(tile);
    if (index === undefined || ++counts[index] > 4) return null;
  }
  return counts;
}

function keepBest(states, melds, partials, head, quality) {
  const key = `${melds}:${partials}:${head}`;
  if (quality > (states.get(key)?.quality ?? -1)) states.set(key, { melds, partials, head, quality });
}

function partitions(counts, suited, cache) {
  const key = counts.join('');
  if (cache.has(key)) return cache.get(key);
  const current = new Map();
  const first = counts.findIndex(value => value > 0);
  if (first < 0) {
    keepBest(current, 0, 0, 0, 0);
  } else {
    function remove(indices, meld, partial, head, quality) {
      for (const index of indices) --counts[index];
      for (const rest of partitions(counts, suited, cache)) {
        if (rest.head + head <= 1) keepBest(current, rest.melds + meld, rest.partials + partial, rest.head + head, rest.quality + quality);
      }
      for (const index of indices) ++counts[index];
    }
    remove([first], 0, 0, 0, 0);
    if (counts[first] >= 2) {
      remove([first, first], 0, 0, 1, 0);
      remove([first, first], 0, 1, 0, 2);
    }
    if (counts[first] >= 3) remove([first, first, first], 1, 0, 0, 0);
    if (suited && counts[first + 1]) {
      const quality = first === 0 || first === 7 ? 1 : 3;
      remove([first, first + 1], 0, 1, 0, quality);
      if (counts[first + 2]) remove([first, first + 1, first + 2], 1, 0, 0, 0);
    }
    if (suited && counts[first + 2]) remove([first, first + 2], 0, 1, 0, 1);
  }
  const result = [...current.values()];
  cache.set(key, result);
  return result;
}

export function createHandAnalyzer() {
  const suited = new Map();
  const honors = new Map();
  const results = new Map();

  function analyzeCounts(counts, openMelds) {
    const target = fiveGroups - openMelds;
    const key = `${target}:${counts.join('')}`;
    if (results.has(key)) return results.get(key);
    let states = new Map();
    keepBest(states, 0, 0, 0, 0);
    for (let offset = 0; offset < 34; offset += 9) {
      const next = new Map();
      const options = partitions(counts.slice(offset, offset + 9), offset < 27, offset < 27 ? suited : honors);
      for (const left of states.values()) {
        for (const right of options) {
          const melds = left.melds + right.melds;
          const head = left.head + right.head;
          if (head <= 1 && melds <= target) {
            keepBest(next, melds, left.partials + right.partials, head, left.quality + right.quality);
          }
        }
      }
      states = next;
    }

    let best = { shanten: target * 2, quality: 0, groups: 0 };
    for (const result of states.values()) {
      const groups = Math.min(target - result.melds, result.partials);
      const shanten = target * 2 - result.melds * 2 - groups - result.head;
      const quality = Math.min(groups * 3, result.quality);
      const missingGroups = target - result.melds - groups;
      if (shanten < best.shanten) {
        best = { shanten, quality, groups, missingGroups };
      } else if (shanten === best.shanten) {
        const maxMissing = Math.max(best.missingGroups ?? 0, missingGroups);
        if (quality > best.quality) best = { shanten, quality, groups, missingGroups: maxMissing };
        else best.missingGroups = maxMissing;
      }
    }
    results.set(key, best);
    return best;
  }

  return { analyzeCounts };
}

export function knownVisibleCounts(seats, visibleRiverFaces = null) {
  const known = faces => tileCounts(faces.filter(tile => faceIndex.has(tile)));
  const hands = known(seats.flatMap(seat => seat.hand ?? []));
  // A fully read river can provide inventory without assigning each tile to a seat.
  const rivers = tileCounts(visibleRiverFaces) ?? known(seats.flatMap(seat => seat.discards ?? []));
  const melds = known(seats.flatMap(seat => seat.melds?.filter(Array.isArray).flat() ?? []));
  if (hands === null || rivers === null || melds === null) return null;
  // A claimed tile can still be visible in a river. Take the larger count
  // instead of treating the two observations as separate physical copies.
  const counts = hands.map((count, index) => count + Math.max(rivers[index], melds[index]));
  return counts.every(count => count <= 4) ? counts : null;
}

export function createOffenseEvaluator(table, analyzer, publicCounts) {
  const seat = table.state.seats.find(item => item.position === table.turn.selfSeat);
  // A completely observed 17-tile concealed hand also establishes zero open groups.
  const melds = knownMelds(seat) ?? (seat?.melds === null && seat.concealedCount === 17 ? [] : null);
  const counts = tileCounts(seat?.hand);
  const ownCounts = melds === null || counts === null ? null : tileCounts([...seat.hand, ...melds.flat()]);
  if (ownCounts === null || seat.hand.length !== 17 - melds.length * 3) return () => null;
  const visible = publicCounts ?? ownCounts;
  const results = new Map();
  const evaluate = tile => {
    if (results.has(tile)) return results.get(tile);
    const index = faceIndex.get(tile);
    if (index === undefined || counts[index] === 0) return null;
    --counts[index];
    const current = analyzer.analyzeCounts(counts, melds.length);
    const improvements = [];
    for (const [drawIndex, draw] of FACE_ORDER.entries()) {
      const remaining = 4 - visible[drawIndex];
      if (remaining === 0) continue;
      ++counts[drawIndex];
      const advanced = analyzer.analyzeCounts(counts, melds.length);
      --counts[drawIndex];
      if (advanced.shanten < current.shanten) improvements.push({ tile: draw, remaining, shanten: advanced.shanten });
    }
    ++counts[index];
    const output = {
      shanten: current.shanten,
      ukeire: improvements.reduce((sum, item) => sum + item.remaining, 0),
      improvements, tatsu: { quality: current.quality, groups: current.groups },
      inventory: publicCounts === null ? 'self-only-upper-bound' : 'visible-upper-bound',
      missingGroups: current.missingGroups,
    };
    results.set(tile, output);
    return output;
  };
  evaluate.twoDrawProgress = tile => {
    const initial = evaluate(tile);
    if (!initial || initial.shanten < 2) return null;
    const rack = counts.slice();
    rack[faceIndex.get(tile)]--;
    let paths = 0;
    for (const first of initial.improvements) {
      const firstIndex = faceIndex.get(first.tile);
      rack[firstIndex]++;
      let best = 0;
      for (const [discard, held] of rack.entries()) {
        if (!held) continue;
        rack[discard]--;
        if (analyzer.analyzeCounts(rack, melds.length).shanten === initial.shanten - 1) {
          let copies = 0;
          for (const [second, seen] of visible.entries()) {
            const remaining = 4 - seen - Number(firstIndex === second);
            if (remaining <= 0) continue;
            rack[second]++;
            if (analyzer.analyzeCounts(rack, melds.length).shanten <= initial.shanten - 2) copies += remaining;
            rack[second]--;
          }
          best = Math.max(best, copies);
        }
        rack[discard]++;
      }
      rack[firstIndex]--;
      paths += first.remaining * best;
    }
    return paths;
  };
  return evaluate;
}
