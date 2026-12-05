import { Pattern } from "./pattern.js";
import { PatternSet } from "./pattern-set.js";
import { unroll } from "../utils/utils.js";
import { TileSet } from "./tileset.js";
import { CLAIM, Constants, HAND_TILE_COUNT, REQUIRED_SETS } from "../../../config.js";


/**
 * This function uses the Pattern class to determine which tiles
 * a player might be interested in, to form valid hands. And,
 * if they already have a winning hand, how many interpretations
 * of the tiles involved there might be.
 */
function tilesNeeded(tiles, locked = []) {
  // console.debug('tilesNeeded:', tiles, locked);
  let p = new Pattern(tiles);

  // Transform the "locked tiles" listing to
  // a form that the rest of the code understands.
  locked = convertToPatternSets(locked);

  // Extract the pair, if there is one.
  let pair = [];
  locked.some((set, pos) => {
    if (set.type === 'pair') {
      pair.push(set);
      return locked.splice(pos, 1);
    }
  });

  // Then run a pattern expansion!
  let { results, paths } = p.expand(pair.map(s => s.tilenumber), locked); // TODO: this should not need mapping

  // Is this a winning hand?
  let winpaths = (results.win || []).map(result => {
    let p = pair[0];
    let rpair = new PatternSet('pair', result.pair[0]);
    return [(p && p.equals(rpair)) ? p : rpair, ...result.sets];
  });
  let winner = (winpaths.length > 0);

  // Is this a waiting hand?
  delete results.win;
  let lookout = results;
  let waiting = !winner && lookout.some(list => list.some(type => type.indexOf('32') === 0));

  // What are the various "compositions" in this hand?
  paths = paths.map(path => unroll(path));
  let composed = getUniqueCompositions(paths,);
  let to_complete = getStillNeeded(locked, composed);

  // And that's all the work we need to do.
  return { lookout, waiting, composed, to_complete, winner, winpaths };
};


/**
 * A helper function for converting HTML tile arrays into PatternSet objects.
 */
function convertToPatternSets(locked) {
  return locked.map(set => {
    let numbered = set.map(t => t.getTileFace ? t.getTileFace() : t).sort((a, b) => a - b);
    return PatternSet.fromTiles(numbered, true, set.concealed);
  }).filter(v => v);
}


/**
 * Convert the list of all possible pathing combinations
 * into a concise list of unique compositional paths.
 */
function getUniqueCompositions(paths) {
  // (1) Remove full duplicates
  let composed = [];

  paths.forEach(path => path.forEach(part => {
    if (composed.some(e => e === part)) return;
    composed.push(part);
  }));

  composed.sort((a, b) => a.length - b.length);

  // And then (2) reduce the 'graph' because something like
  // this...
  //
  //   0: Array [ "2p-2", "2p-17" ]
  //   1: Array(3) [ "2p-2", "3c-5", "2p-17" ]
  //   2: Array [ "2p-17" ]
  //   3: Array [ "3c-5", "2p-17"]
  //
  // ... is really just a single chain (1) because all the
  // others are contained by that chain.
  //
  // The real solution to this whole filter/reduce business
  // is a change to Pattern, of course, so that it generates
  // only the maximum path, with splits only when needed.

  let filtered = [];

  for (let i = 0, e = composed.length; i < e; i++) {
    let allFound = false;
    let list = composed[i];

    for (let j = i + 1; j < e; j++) {
      let other = composed[j];
      allFound = list.every(part => other.find(e => e.equals(part)));
      if (allFound) break;
    }

    if (!allFound) filtered.push(list);
  }

  return filtered;
}


/**
 * Determine how many pairs/sets a compositional
 * path still needs to be a winning composition.
 */
function getStillNeeded(locked, composed) {
  let pcount = 1, scount = REQUIRED_SETS;

  if (locked.length > 0) {
    locked.forEach(set => {
      if (set.size() === 2) pcount--;
      else scount--;
    });
  }

  let to_complete = [];

  composed.forEach((composition, pos) => {
    let p = pcount, s = scount, list = [];

    composition.forEach(set => {
      if (set.size() === 2) p--;
      else s--;
    });

    if (p > 0) list.push(Constants.PAIR);
    while (s-- > 0) list.push(Constants.SET);
    to_complete[pos] = list;
  });

  return to_complete;
}

/** Structural waits and publicly unaccounted-for copies for each own-turn discard. */
function readyDiscardsFor(tiles, locked, knownCounts) {
  const ready = new Map();
  if (tiles.length !== HAND_TILE_COUNT + 1 - 3 * locked.length) return ready;

  const owned = new Array(34).fill(0);
  for (const face of [...tiles, ...locked.flat().map(tile => tile.getTileFace?.() ?? tile)]) owned[face]++;

  for (const face of new Set(tiles)) {
    const remaining = tiles.slice();
    remaining.splice(remaining.indexOf(face), 1);
    const { waiting, lookout } = tilesNeeded(remaining, locked);
    if (!waiting) continue;

    const waits = [];
    lookout.forEach((ways, tile) => {
      // A structural wait cannot require a fifth copy in the resulting hand.
      if (owned[tile] - Number(face === tile) >= 4 || !ways.some(way => way.startsWith(`${CLAIM.WIN}s`))) return;
      // The hypothetical discard stays visible, so it still counts as known.
      const known = Math.max(owned[tile], knownCounts?.[tile] ?? 0);
      waits.push({ face: tile, remaining: Math.max(0, 4 - known) });
    });
    if (waits.length) ready.set(face, {
      waits, count: waits.reduce((sum, wait) => sum + wait.remaining, 0), kinds: waits.length,
    });
  }

  return ready;
}

/** Standard-hand shanten and shape quality among equally close arrangements. */
function standardHandProgress(tiles, lockedCount) {
  const counts = new Array(34).fill(0);
  for (const tile of tiles) counts[tile]++;
  let best = 2 * REQUIRED_SETS;
  let bestMelds = lockedCount;
  let bestTwoSided = 0;

  function search(start, melds, shapes, pair, twoSided) {
    while (start < counts.length && !counts[start]) start++;
    const space = REQUIRED_SETS - melds;
    if (start === counts.length) {
      const shanten = 2 * space - Math.min(space, shapes) - pair;
      if (shanten < best || (shanten === best &&
          (twoSided > bestTwoSided || (twoSided === bestTwoSided && melds > bestMelds)))) {
        best = shanten;
        bestMelds = melds;
        bestTwoSided = twoSided;
      }
      return;
    }

    function take(group, nextMelds, nextShapes, nextPair, nextTwoSided = twoSided) {
      for (const face of group) counts[face]--;
      search(start, nextMelds, nextShapes, nextPair, nextTwoSided);
      for (const face of group) counts[face]++;
    }

    const rank = start % 9;
    const suited = start < 27;
    if (space && counts[start] >= 3) take([start, start, start], melds + 1, shapes, pair);
    if (space && suited && rank <= 6 && counts[start + 1] && counts[start + 2])
      take([start, start + 1, start + 2], melds + 1, shapes, pair);
    if (!pair && counts[start] >= 2) take([start, start], melds, shapes, 1);
    if (shapes < space) {
      if (counts[start] >= 2) take([start, start], melds, shapes + 1, pair);
      if (suited && rank <= 7 && counts[start + 1])
        take([start, start + 1], melds, shapes + 1, pair, twoSided + Number(rank > 0 && rank < 7));
      if (suited && rank <= 6 && counts[start + 2]) take([start, start + 2], melds, shapes + 1, pair);
    }
    take([start], melds, shapes, pair);
  }

  search(0, lockedCount, 0, 0, 0);
  return { shanten: best, melds: bestMelds, twoSided: bestTwoSided };
}

export { readyDiscardsFor, standardHandProgress, tilesNeeded };
