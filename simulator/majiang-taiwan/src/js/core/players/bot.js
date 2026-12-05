import { Player } from "./player.js";
import { Personality } from "./personality/personality.js";
import { config, CLAIM, shouldShowOpenHands } from "../../../config.js";
import { min, max } from "../utils/math.js";
import { unhash, hash } from "../../core/algorithm/hash-printing.js";
import { readyDiscardsFor, standardHandProgress } from "../algorithm/tiles-needed.js";
import { blockedDiscardsAfterClaim, chowTypes } from "./discard-rules.js";

/**
 * This guy should be obvious: bots are simply
 * automated processes that follow play rules
 * and simply do what the code says to do.
 */
class BotPlayer extends Player {
  constructor(id, chicken=false) {
    super(id);
    this.personality = new Personality(this);
    this.chicken = chicken;

  }

  /**
   * Inform the personality object how many draws
   * we've seen for the hand we're about to play,
   * because that will change how much we'll be
   * willing to go harder-to-achieve hands.
   */
  reset(hand, wind, windOfTheRound, draws) {
    super.reset(hand, wind, windOfTheRound, draws);
    if (this.personality) {
      this.personality.setDraws(this.draws);
      if (this.chicken) this.personality.chicken = true;
    }
  }

  showTilesAnyway() {
    if (this.id !== 0 && shouldShowOpenHands()) this.game?.players[0]?.ui?.renderOpenHand(this);
  }

  // pass-through for "show tiles anyway" functionality
  append(tile, claimed, supplement) {
    let _ = super.append(tile, claimed, supplement);
    this.showTilesAnyway();
    return _;
  }

  // pass-through for "show tiles anyway" functionality
  remove(tile) {
    super.remove(tile);
    this.showTilesAnyway();
  }

  lockClaim(tiles, concealed) {
    super.lockClaim(tiles, concealed);
    this.showTilesAnyway();
  }

  meldKong(tile) {
    super.meldKong(tile);
    this.showTilesAnyway();
  }

  /**
   * When real play is about to start, examine our start
   * tiles to determine the kind of plays we'll make.
   */
  playWillStart() {
    super.playWillStart();
    this.personality.determinePersonality();
  }

  /**
   * This is the override for the function that Player calls in order
   * to determine which tile to remove from the hand. The `resolve` function
   * is a promise callback that will allow the game to "unpause" itself.
   *
   * Bot discards are based on what can be meaningfully formed with the
   * tiles currently in hand, and throwing out the tile that contributes
   * the least. Tile availability based on the bot's local knowledge of
   * which tiles might still be available in the game is used to determine
   * whether things like pairs or chows can still be formed.
   *
   * Additionally, the tile value is balanced against its score potential.
   * For example, in a one-suit hand that also has a set of a second suit,
   * the potential payoff for getting rid of that already formed set may
   * outweigh the fact that the tiles involved are already contributing
   * to winning the hand.
   *
   * Note: returning an falsey value leads to the game understanding that
   * as meaning this play has won.
   */
  determineDiscard(tilesRemaining, resolve, showAllSuggestions) {
    // If we were awarded a winning claim, then by the
    // time we are asked to discard, we will already be
    // marked as having won:
    if (this.has_won) return resolve(undefined);

    // we only consider tiles that we can legally play with, meaning
    // (obvious) not bonus tiles, and not any tile already involved
    // in a play-claim earlier.
    let tiles = this.getAvailableTiles().filter(tile => this.canDiscardTile(tile));

    // if we have no concealed tiles, that means it became our turn by
    // declaring a win off of a discard. So... don't discard!
    if (!tiles.length) return resolve(undefined);

    // If we have concealed tiles still, did the tile we just received
    // actually make us win?
    let { winpaths } = this.tilesNeeded();

    if (winpaths.length > 0 && !this.exposedKongSupplementWinBlocked) {
      if (this.id !== 0 || config.BOT_PLAY || this.personality.isValidWin(tilesRemaining)) {
        // We have indeed won! Mark this as a self-drawn win, but only
        // if `this.lastClaim` is false, because it's possible that we
        // reach this code from someone claiming the set they needed,
        // instead of saying it was a win, at which point this code
        // will detect they have (of course) won. That should NOT be
        // a self-drawn win, of course.
        //
        // However, if this was a normal claimed win (by clicking "win"
        // as claim type) then we would have exited `determineDiscard`
        // already (due to `this.has_won`), and then the game.js game
        // loop will discover we've won by the fact that this player
        // is opting not to discard anything.
        if (!this.lastClaim) {
          this.selfdraw = true;
          console.debug(`Self-drawn win for player ${this.id} on ${this.latest.getTileFace()}`);
        }
        return resolve(undefined);
      }
      // If we get here, we have not won.
      this.waiting = false;
    }

    // If we're waiting to win, then this was not (one of)
    // our winning tile(s), so in the absence of determining
    // whether something would be more points, we immediately
    // get rid of this tile again.
    if ((this.id > 0 || config.BOT_PLAY) && this.declaredReady && tiles.includes(this.latest)) {
      this.readyAutoDiscard = this.latest;
      this.game?.recordBotDiscardDecision?.(this.id, {
        face: this.latest.getTileFace(), rule: "declared-ready-draw-discard", waits: this.declaredWaitFaces,
      });
      return resolve(this.latest);
    }
    if (this.waiting && this.id === 0 && !config.BOT_PLAY) {
      const discard = this.determineWhatToWaitFor();
      if (tiles.includes(discard)) {
        return resolve(discard);
      }
    }

    // Did we self-draw a limit hand?
    let allTiles = this.getTileFaces(true).filter(t => t<34);
    let limithand = this.rules.checkForLimit(allTiles);
    if (limithand && !this.exposedKongSupplementWinBlocked) return resolve(undefined);

    // Now then. We haven't won, let's figure out which tiles are worth keeping,
    // and which tiles are worth throwing away.
    this.determineDiscardCarefully(tilesRemaining, resolve, showAllSuggestions);
  }

  /**
   * If we're waiting on a pair, then we can throw out either the
   * tile we already had, or the tile we just got. So, decide on
   * which to throw based on how nice the tile is for the hand.
   *
   * If we're _not_ waiting on a pair, but we reached this
   * function, then we're simply not interested in the tile we
   * just picked up: get rid of it.
   */
  determineWhatToWaitFor() {
    console.debug(this.id,"waiting to win but",this.latest,"is not in our wait list",this.waiting);

    let winTiles = Object.keys(this.waiting);
    if (winTiles.length === 1) {
      let tileNumber = (winTiles[0]|0); // remember: object keys are strings, but we need a number!
      let ways = this.waiting[tileNumber];

      if (ways.length === 1 && ways[0] === "32s1") {
        // Waiting on a pair: do some checking
        let had = this.getSingleTileFromHand(tileNumber);
        let received = this.latest;
        console.debug(`${this.id} has two singles in hand:`, had, received);
        let tile = this.determineWhichPairTileToThrow(had, received);
        console.debug(`${this.id} wants to throw out:`, tile);

        // If we throw out the tile we already had, then we'll have to update
        // our "waiting" object so it's set to wait for the right tile.
        if (tile === had) {
          let nid = received.getTileFace();
          let oid = had.getTileFace();
          console.debug(`${this.id} swapping win information from ${oid} to ${nid}`);
          this.waiting[nid] = this.waiting[oid];
          delete this.waiting[oid];
          console.debug(`${this.id} post-swap:`, this.waiting);
        }
        return tile;
      }
    }

    // Not waiting on a pair: get rid of this tile.
    return this.latest;
  }

  /**
   * Determine what the inate value of a tile is in terms
   * of using it to win on a pair, given the rest of our hand.
   */
  determineWhichPairTileToThrow(had, received) {
    // absolute base step 1: can we even GET another copy of this tile?
    if (this.tracker.get(had.getTileFace()) === 0) return had;
    if (this.tracker.get(received.getTileFace()) === 0) return received;

    // If both tiles are viable pair tiles, we check some more things.
    let tiles = this.getAvailableTiles(true).slice();
    let pos = tiles.indexOf(had);
    tiles.splice(pos,1);

    // For instance: is one of these tiles nicer for our suit composition?
    let suits = [0, 0, 0, 0, 0];
    tiles.forEach(tile => {
      suits[tile.getTileSuit()]++;
    });
    let hsuit = had.getTileSuit();
    let rsuit = received.getTileSuit();
    // If either tile "introduces a new suit", get rid of it.
    if (hsuit < 3 && suits[hsuit] === 0) return had;
    if (rsuit < 3 && suits[rsuit] === 0) return received;

    // if not, going out on a major pair is always nicer
    let hnum = had.getTileFace();
    let rnum = received.getTileFace();
    if (hnum > 26) {
      if (rnum > 26) {
        // keep any dragon, player wind, or wind of the round.
        if (hnum > 30) return received;
        if (hnum === 27 + this.wind) return received;
        if (hnum === 27 + this.windOfTheRound) return received;
        // if the tile was had was none of those, is the received tile?
        if (rnum > 30) return had;
        if (rnum === 27 + this.wind) return had;
        if (rnum === 27 + this.windOfTheRound) return had;
        // okay, so at this point it doesn't matter: just stick with what we had.
        return received;
      }
      return received;
    }

    if (rnum > 26) return had;

    // If we get here, it also doesn't matter: stick with what we had.
    return received;
  }

  /**
   * This is the second part of determineDiscard, which handles all
   * the "we didn't just win" cases.
   */
  determineDiscardCarefully(tilesRemaining, resolve, showAllSuggestions) {
    let tiles = this.getAvailableTiles().filter(tile => this.canDiscardTile(tile));
    let tileCount = [];
    let immediateValue = [];

    // First, let's see how many of each tile we have.
    let faces = Array.from(tiles).map(tile => {
      let id = tile.getTileFace();
      if (!tileCount[id]) { tileCount[id] = 0; }
      tileCount[id]++;
      return id;
    });

    // Cool. With that sorted out, let's start ranking
    // tiles in terms of how valuable they are to us.
    faces.forEach(tile => {
      let value = 0;
      let availability = this.tracker.get(tile);

      // Step 1: are there any tiles that our play policy
      // says need to go? If so, discard any of those.
      let deadScore = this.personality.deadTile(tile, tilesRemaining);
      if (deadScore) return (immediateValue[tile] = deadScore);

      // Step 2: our play policy has nothing to say here,
      // so values are based on "can we get more". If not,
      // then however many tile we have is all we'll get.

      if (tileCount[tile] >= 3) value = max(value, availability>0 ? 100 : 90);
      else if (tileCount[tile] === 2) value = max(value, availability>0 ? 90 : 50);
      else if (tileCount[tile] === 1) {
        // numeral might lead to a chow?
        if (tile < 27)
          value = max(value, this.determineDiscardValueForChow(value, tile, tileCount));

        // scoring honours are good
        if (tile === 27 + this.wind || tile === 27 + this.windOfTheRound || tile > 30)
          value = max(value, availability > 0 ? 45 : 0);

        // double scoring wind is _really_ good
        if (tile === 27 + this.wind && tile === 27 + this.windOfTheRound)
          value = max(value, availability > 0 ? 60 : 0);

        // we've run out of special cases
        //value = max(value, availability ? 40 : 0);
      }

      // Record the (by definition) highest value for this tile.
      immediateValue[tile] = value;
    });

    const hand = this.getTileFaces();
    const knownCounts = Array.from({ length: 34 }, (_, face) => 4 - this.tracker.get(face));
    const ready = readyDiscardsFor(hand, this.locked, knownCounts);
    const automated = this.id > 0 || config.BOT_PLAY;
    const readyOpponents = automated ? this.game?.players?.filter(player => player !== this && player.declaredReady) ?? [] : [];
    const compare = (a, b) => Number(b.ready) - Number(a.ready) ||
      (automated && a.ready ? b.adjustedWaitScore - a.adjustedWaitScore : 0) ||
      (automated ? b.waitCopies - a.waitCopies : 0) || a.shanten - b.shanten ||
      (automated && !a.ready ? b.adjustedImprovementScore - a.adjustedImprovementScore : 0) ||
      (automated && !a.ready ? b.improvingCopies - a.improvingCopies : 0) ||
      (a.ready && b.ready ? a.readyOpponentRisk - b.readyOpponentRisk : 0) ||
      b.publicSafety - a.publicSafety || b.twoSided - a.twoSided || b.melds - a.melds || a.score - b.score;
    const sorted = [...new Set(faces)].map(tile => {
      const remaining = hand.slice();
      remaining.splice(remaining.indexOf(tile), 1);
      const waitCopies = ready.get(tile)?.count ?? 0;
      const readyOpponentRisk = this.estimateReadyOpponentRisk(tile, readyOpponents);
      return {
        tile,
        score: immediateValue[tile],
        ready: ready.has(tile),
        waitCopies,
        remaining,
        improvingCopies: 0,
        readyOpponentRisk,
        publicSafety: this.publicReadySafety(tile, readyOpponents),
        // Trade one available winning copy for one point of estimated danger.
        // The danger score is a ranking heuristic, not a probability.
        adjustedWaitScore: waitCopies - readyOpponentRisk,
        ...standardHandProgress(remaining, this.locked.length),
      };
    });
    if (automated && !sorted.some(choice => choice.ready)) {
      const closest = Math.min(...sorted.map(choice => choice.shanten));
      const memo = new Map();
      for (const choice of sorted.filter(option => option.shanten === closest)) {
        for (let face = 0; face < knownCounts.length; face++) {
          const copies = Math.max(0, 4 - knownCounts[face]);
          if (!copies) continue;
          const drawn = [...choice.remaining, face].sort((a, b) => a - b);
          const key = drawn.join(",");
          if (!memo.has(key)) memo.set(key, standardHandProgress(drawn, this.locked.length).shanten);
          if (memo.get(key) < closest) choice.improvingCopies += copies;
        }
      }
    }
    for (const choice of sorted) {
      choice.adjustedImprovementScore = choice.improvingCopies - choice.readyOpponentRisk;
    }
    sorted.sort((a, b) => compare(a, b) || a.tile - b.tile);

    const top = sorted[0];
    // Keep existing pairs and suited links when an isolated terminal can
    // leave the same shanten without adding to the estimated danger.
    const isolatedTerminal = ({ tile }) => {
      if (tile >= 27 || hand.filter(face => face === tile).length !== 1) return false;
      const rank = tile % 9;
      const neighbors = rank === 0 ? [tile + 1, tile + 2] : rank === 8 ? [tile - 1, tile - 2] : [];
      return neighbors.length === 2 && neighbors.every(face => !hand.includes(face));
    };
    const honorChoices = automated ? sorted.filter(choice =>
      choice.tile >= 27 && choice.tile < 34 && tileCount[choice.tile] === 1 &&
      choice.ready === top.ready && choice.shanten === top.shanten &&
      choice.readyOpponentRisk <= top.readyOpponentRisk) : [];
    const edgeChoices = automated && !honorChoices.length ? sorted.filter(choice =>
      choice.ready === top.ready && choice.shanten === top.shanten &&
      choice.readyOpponentRisk <= top.readyOpponentRisk && isolatedTerminal(choice)) : [];
    const rank = top.tile % 9;
    const topInSequence = top.tile < 27 && [-2, -1, 0].some(offset =>
      rank + offset >= 0 && rank + offset <= 6 &&
      [0, 1, 2].every(step => tileCount[top.tile + offset + step] > 0));
    const spareChoices = automated && !honorChoices.length && !edgeChoices.length && topInSequence ? sorted.filter(choice => {
      const { tile } = choice;
      if (tile >= 27 || tileCount[tile] !== 1 || choice.ready !== top.ready || choice.shanten !== top.shanten ||
          choice.waitCopies !== top.waitCopies || choice.improvingCopies !== top.improvingCopies ||
          choice.readyOpponentRisk > top.readyOpponentRisk) return false;
      return [-2, -1, 1, 2].every(offset => {
        const neighbor = tile % 9 + offset;
        return neighbor < 0 || neighbor > 8 || !tileCount[tile + offset];
      });
    }) : [];
    const eligible = honorChoices.length ? honorChoices : edgeChoices.length ? edgeChoices : spareChoices.length ? spareChoices : sorted;
    const lowest = eligible[0];
    const candidates = eligible.filter(entry => compare(entry, lowest) === 0);
    // Human suggestions do not represent a committed discard. In watch mode
    // the UI seat actually plays the first suggestion, so log that choice.
    if (showAllSuggestions && !config.BOT_PLAY) {
      return resolve(candidates.map(candidate => this.getSingleTileFromHand(candidate.tile)));
    }

    let idx = showAllSuggestions ? 0 : Math.floor(config.PRNG.nextFloat() * candidates.length);
    let candidate = candidates[idx].tile;
    const readyOffer = ready.get(candidate);
    if (automated && !this.declaredReady && readyOffer?.waits.length) {
      this.declaredReady = true;
      this.declaredWaitFaces = readyOffer.waits.map(wait => wait.face);
      if (this.discardCount === 0 && this.locked.length === 0) {
        this.earlyReady = this.wind === 0 ? "heaven" : "earth";
      }
    }
    if (this.id > 0 || config.BOT_PLAY) {
      this.game?.recordBotDiscardDecision?.(this.id, {
        face: candidate, rule: "shanten-and-public-safety-tiebreak", isolatedTerminalPreferred: edgeChoices.length > 0 && lowest !== top,
        isolatedTilePreferred: spareChoices.length > 0 && lowest !== top,
        singletonHonorPreferred: honorChoices.length > 0 && lowest !== top,
        candidates: sorted.map(({ tile, score, ready: reachesReady, waitCopies, shanten, melds, twoSided,
          improvingCopies, readyOpponentRisk, adjustedWaitScore, adjustedImprovementScore, publicSafety }) => ({
          tile, score, reachesReady, waitCopies, shanten, melds, twoSided, improvingCopies, readyOpponentRisk, adjustedWaitScore, adjustedImprovementScore, publicSafety,
          held: tileCount[tile], remaining: this.tracker.get(tile),
        })),
        tie: candidates.length > 1 ? {
          rule: showAllSuggestions ? "first-ranked" : "seeded-random",
          faces: candidates.map(({ tile }) => tile), index: idx,
        } : null,
      });
    }
    resolve(this.getSingleTileFromHand(candidate));
  }

  publicReadySafety(face, opponents) {
    return opponents.reduce((total, opponent) => {
      if (opponent.unwonDiscardsAfterReady?.has(face)) return total + 2;
      return total + Number(opponent.discards?.some(discard => discard?.getTileFace() === face) ?? false);
    }, 0);
  }

  estimateReadyOpponentRisk(face, opponents) {
    if (!opponents.length) return 0;
    const copies = tile => Math.max(0, this.tracker.get(tile));
    const rank = face % 9;
    // One unseen copy can support a single wait, and two can support a pair wait.
    const repeatedFaceRisk = Number(copies(face) > 0) + Number(copies(face) > 1);
    const risks = opponents.map(opponent => {
      const river = new Set(opponent.discards?.map(discard => discard?.getTileFace()));
      const unwon = opponent.unwonDiscardsAfterReady;
      const sequenceRisk = (first, second, otherEnd) => {
        const support = Math.min(copies(first), copies(second));
        // An earlier discard on the other end weakens this two-sided shape.
        // Closed and edge waits do not share that other end.
        if (otherEnd === undefined) return support;
        if (unwon?.has(otherEnd)) return support * 0.25;
        return river.has(otherEnd) ? support * 0.5 : support;
      };
      let risk = repeatedFaceRisk;
      if (face < 27) {
        if (rank >= 2) risk += sequenceRisk(face - 2, face - 1, rank >= 3 ? face - 3 : undefined);
        if (rank >= 1 && rank <= 7) risk += sequenceRisk(face - 1, face + 1);
        if (rank <= 6) risk += sequenceRisk(face + 1, face + 2, rank <= 5 ? face + 3 : undefined);
      }
      if (unwon?.has(face)) return risk * 0.25;
      return river.has(face) ? risk * 0.5 : risk;
    }).sort((a, b) => b - a);
    // Each additional ready opponent adds risk, with less weight than the largest threat.
    return risks[0] + risks.slice(1).reduce((total, risk) => total + risk * 0.5, 0);
  }

  /**
   * determineDiscard helper function dedicated to determining
   * whether chows are an option or not.
   */
  determineDiscardValueForChow(value, tile, tileCount) {
    let face = tile % 9;
    let m2 = face > 1 && tileCount[tile - 2];
    let m1 = face > 0 && tileCount[tile - 1];
    let p1 = face < 8 && tileCount[tile + 1];
    let p2 = face < 7 && tileCount[tile + 2];
    let m2a = this.tracker.get(tile - 2);
    let m1a = this.tracker.get(tile - 1);
    let p1a = this.tracker.get(tile + 1);
    let p2a = this.tracker.get(tile + 2);

    // X?? chow check
    if (face<7) {
      if (p1 && p2) value = max(value, 90) // already in hand
      else if (p1 && p2a) value = max(value, 80) // possible
      else if (p1a && p2) value = max(value, 70) // possible (gap)
    }

    // ?X? chow check
    if (face>0 && face<8) {
      if (m1 && p1) value = max(value, 90) // already in hand
      else if (m1 && p1a) value = max(value, 80) // possible
      else if (m1a && p1) value = max(value, 80) // possible
    }

    // ??X chow check
    if (face>1) {
      if (m2 && m1) value = max(value, 90) // already in hand
      else if (m2 && m1a) value = max(value, 70) // possible (gap)
      else if (m2a && m1) value = max(value, 80) // possible
    }

    if (value===0) {
      // if this tile is not involved in a chow, connected pair,
      // or gapped pair, then its sequential score is some low
      // value, inversely related to how close it is to its
      // nearest in-suit neighbour. And if there are none, then
      // its value in the hand is zero.
      for (let i=3, c1, c2; i<=8; i++) {
        c1 = tileCount[tile-i] && ((tile-i)%9 < face);
        c2 = tileCount[tile+i] && ((tile+i)%9 > face);
        if (c1 || c2) return 8 - i;
      }
    }

    return value;
  }

  /**
   * Automated claim policy
   */
  async determineClaim(pid, discard, tilesRemaining, resolve, interrupt, claimTimer, legalMelds) {
    let ignore = {claimtype: CLAIM.IGNORE};
    let tile = discard.getTileFace();
    legalMelds ??= this.legalDiscardMelds(pid, tile, tilesRemaining);
    let tiles = this.getTileFaces();
    tiles.sort();

    let {lookout, waiting} = this.tilesNeeded();
    const automated = this.id > 0 || config.BOT_PLAY;

    // Do these tiles constitute a "waiting to win" pattern?
    if (waiting) {

      let winTiles = {};
      lookout.forEach((list,tileNumber) => {
        if (list) {
          list = list.filter(v => v.indexOf('32') === 0);
          if (list.length) winTiles[tileNumber] = list;
        }
      });
      this.markWaiting(winTiles);

      console.debug(this.id, 'waiting to win', winTiles, this. getTileFaces(), this.getLockedTileFaces(), 'tile',tile,'in list?', winTiles[tile]);

      // If this is not (one of) the tile(s) we need, ignore it, unless we can form a kong.
      let ways = winTiles[tile] || [];
      const recordWinCheck = (reason, extra = {}) => {
        if (this.id > 0 || config.BOT_PLAY) this.game?.recordBotWinCheck?.({
          seat: this.id, from: pid, face: tile, waits: Object.keys(winTiles).map(Number), reason, ...extra,
        });
      };

      if (!ways.length) {
        recordWinCheck("not-a-winning-tile");
        if (legalMelds.has(CLAIM.KONG) && lookout[tile]?.includes('16')) {
          // but, *should* we kong?
          let allowed = this.personality.want(tile, CLAIM.KONG, tilesRemaining);
          console.debug(`${this.id} wants to claim a kong ${tile} - allowed by policy? ${allowed}`);
          if (allowed) return resolve({claimtype: CLAIM.KONG });
        }
        return resolve(ignore);
      }

      else {
        // (one of) the tile(s) we need: claim a win, if we can.
        let wintype = ways.map(v => parseInt(v.substring(3))).sort((a,b)=>(b-a))[0];
        let allowed = this.id > 0 || config.BOT_PLAY || this.personality.determineWhetherToWin(tile, wintype, tilesRemaining);
        recordWinCheck(allowed === false ? "declined-by-policy" :
          allowed === wintype ? "downgraded-by-policy" : "win", { wintype });
        if (allowed === false) return resolve(ignore);
        if (allowed === wintype) {
          // When the result of determineWhetherToWin is a claim constant,
          // then we can't win on this tile due to policy violations (e.g.
          // trying win on pung of winds while we're not clean yet), but
          // this IS a valid regular claim as far as our play policy is
          // concerned, so resolve it as such.
          return resolve(legalMelds.has(allowed) ? { claimtype: allowed } : ignore);
        }
        return resolve({claimtype: CLAIM.WIN, wintype });
      }
    }


    const progressingMeld = automated && this.bestProgressMeld(tiles, tile, legalMelds);
    if (progressingMeld) {
      this.game?.recordHandState?.(progressingMeld.shanten === 0 ? "bot.claim.ready-meld" : "bot.claim.progress-meld",
        { seat: this.id, from: pid, face: tile, ...progressingMeld });
      return resolve({ claimtype: progressingMeld.claimtype });
    }

    // Keep the normal policy for kongs, whose replacement draw precedes a discard.
    if (lookout[tile]) {
      let claims = lookout[tile].map(print => unhash(print,tile)).map(set => {
        let type = set.type;
        if (automated && type !== CLAIM.KONG) return false;
        if (!legalMelds.has(type) || !this.personality.want(tile, type, tilesRemaining)) return false;
        return { claimtype: type };
      });

      // filter, order highest-to-lowest, and then return the first element if there is one.
      claims = claims.filter(v => v).sort((a,b) => (b.claimtype - a.claimtype));
      if (!claims.length) return resolve(ignore);
      return resolve(claims[0]);
    }

    return resolve(ignore);
  }

  bestProgressMeld(hand, face, legalMelds) {
    if (!legalMelds.size) return null;
    const beforeShanten = standardHandProgress(hand, this.locked.length).shanten;
    if (beforeShanten <= 0) return null;
    const knownCounts = Array.from({ length: 34 }, (_, tile) => 4 - this.tracker.get(tile));
    let best;
    for (const claimtype of legalMelds) {
      const chowIndex = chowTypes.indexOf(claimtype);
      if (claimtype !== CLAIM.PUNG && chowIndex < 0) continue;
      const meld = claimtype === CLAIM.PUNG ? [face, face, face] :
        [face - chowIndex, face - chowIndex + 1, face - chowIndex + 2];
      const remaining = hand.slice();
      const usedFromHand = meld.slice();
      usedFromHand.splice(usedFromHand.indexOf(face), 1);
      for (const tile of usedFromHand) remaining.splice(remaining.indexOf(tile), 1);

      const blocked = blockedDiscardsAfterClaim(face, claimtype);
      const newMelds = [...this.locked, meld];
      const offers = readyDiscardsFor(remaining, newMelds, knownCounts);
      for (const discard of new Set(remaining)) {
        if (blocked.has(discard)) continue;
        const afterDiscard = remaining.slice();
        afterDiscard.splice(afterDiscard.indexOf(discard), 1);
        const ready = offers.get(discard);
        const shanten = ready ? 0 : standardHandProgress(afterDiscard, newMelds.length).shanten;
        const waitCopies = ready?.count ?? 0;
        if (shanten >= beforeShanten || (shanten === 0 && !waitCopies) ||
            (best && (shanten > best.shanten || shanten === best.shanten && waitCopies <= best.waitCopies))) continue;
        best = { claimtype, discard, beforeShanten, shanten, waitCopies, waits: ready?.waits ?? [] };
      }
    }
    return best;
  }

  /**
   * Check whether this player has, and if so,
   * wants to declare, a kong.
   */
  async checkKong(drawnFace) {
    // players with a UI get to decide what to do on their own turn.
    if (this.ui && !config.BOT_PLAY) return false;
    if (this.declaredReady || !this.canKongAfterClaim()) return false;
    if (drawnFace !== undefined && (this.id > 0 || config.BOT_PLAY) && !this.exposedKongSupplementWinBlocked &&
        (this.tilesNeeded().winner || this.rules.checkForLimit(this.getTileFaces(true).filter(tile => tile < 34)))) return false;

    // does this player have a kong in hand that needs to be declared?
    let tiles = this.getTileFaces();
    let counts = new Array(34).fill(0);
    tiles.forEach(t => counts[t]++);
    for (let tile=0, e=34, count; tile<e; tile++) {
      count = counts[tile];
      if (count===4) {
        // TODO: check with this.personality to determine whether to kong or not.
        let tiles = this.tiles.filter(t => t.getTileFace()==tile);
        this.lockClaim(tiles, true);
        return tiles;
      }
    }
    return false;
  }

  /**
   * See if this bot wants to rob the kong that was
   * just played in order to win the current hand.
   */
  robKong(pid, tiles, tilesRemaining, resolve) {
    // Rob this kong?
    let { lookout, waiting } = this.tilesNeeded();
    if (waiting) {
      let tile = tiles[0].getTileFace();
      let need = lookout[tile];
      if (need && need.some(v => v.indexOf('32')===0)) {
        // get the win calls, and remove their win marker
        let reasons = need.filter(v => v.indexOf('32')===0).map(v => parseInt(v.replace('32s','')));
        if (reasons.length > 0) {
          let reason = reasons[0];

          if (reasons.length > 1) {
            // all of these are valid wins, but some will score better than others.
            reasons.sort((a,b)=>(a-b));
            // pairs are always best, but if we can't win on a pair, and the first
            // reason is not a pung, we might have chow/pung competition
            reason = reasons[0];
            if (reason >= CLAIM.CHOW && reason <= CLAIM.PUNG) {
              if (reasons.indexOf(CLAIM.PUNG) > 0) {
                let chows = true;
                let pungs = true;
                this.locked.forEach(set => {
                  if (set[0].getTileFace() !== set[1].getTileFace()) pungs = false;
                  else chows = false;
                });
                if (chows && !pungs) { reason = reasons[0]; } // chow-only
                if (!chows && pungs) { reason = CLAIM.PUNG; } // pung-only
                if (!chows && !pungs) { reason = CLAIM.PUNG; } // mixed, go for the pung
              }
            }
          }

          if (this.id !== 0 || config.BOT_PLAY || this.personality.determineWhetherToWin(tile, reason, tilesRemaining)) return resolve({
            claimtype: CLAIM.WIN,
            wintype: reason,
            from: pid,
            tile: tile,
            by: this.id
          });
        }
      }
    }
    resolve();
  }
}

export { BotPlayer };
