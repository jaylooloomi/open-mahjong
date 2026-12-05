import { config, CLAIM } from "../../../config.js";
import { PlayerMaster } from "./player-master.js";
import { TaskTimer } from "../utils/task-timer.js";
import { blockedDiscardsAfterClaim, legalDiscardMelds } from "./discard-rules.js";


// =========================================
//        Let's define a Player class!
// =========================================

class Player extends PlayerMaster {
  constructor(id) {
    super(id);
  }

  reset(...args) {
    this.passedPungs = new Set();
    this.blockedDiscards = new Set();
    this.declaredReady = false;
    this.declaredWaitFaces = null;
    this.unwonDiscardsAfterReady = new Set();
    this.readyDeclarationLogged = false;
    this.readyAutoDiscard = null;
    this.earlyReady = undefined;
    super.reset(...args);
  }

  legalDiscardMelds(pid, face, tilesRemaining) {
    return legalDiscardMelds(this.getTileFaces(), face, {
      upstream: this.mayChow(pid),
      tilesRemaining,
      passedPung: this.passedPungs.has(face),
      declaredReady: this.declaredReady,
    });
  }

  canDiscardTile(tile) {
    return !this.blockedDiscards.has(tile.getTileFace());
  }

  canKongAfterClaim() {
    return this.blockedDiscards.size === 0 && (this.game?.wall?.remaining ?? Infinity) > 0;
  }

  async getDiscard(tilesRemaining, resolve) {
    let resolveProxy = (discard) => {
      this.blockedDiscards.clear();
      this.discards.push(discard);
      resolve(discard);
    }
    return this.determineDiscard(tilesRemaining, resolveProxy);
  }

  /**
   * players have a way to determine what the discard,
   * but we're not going to specify _how_ to determine
   * that here. We'll leave that up to the specific
   * player types instead.
   */
  determineDiscard(tilesRemaining, resolve) {
    resolve(undefined);
  }

  /**
   * In terms of universal behaviour, we want
   * to make sure that we exit early if this is
   * "our own" discard. No bidding on that please.
   */
  async getClaim(pid, discard, tilesRemaining, resolve) {
    if (pid == this.id) return resolve({ claimtype: CLAIM.IGNORE });

    const face = discard.getTileFace();
    const legalMelds = this.legalDiscardMelds(pid, face, tilesRemaining);
    let settled = false;
    const submit = claim => {
      if (settled) return;
      settled = true;
      const type = claim?.claimtype;
      const accepted = type === CLAIM.WIN || legalMelds.has(type) ? claim : { claimtype: CLAIM.IGNORE };
      if (legalMelds.has(CLAIM.PUNG) &&
          accepted.claimtype !== CLAIM.PUNG && accepted.claimtype !== CLAIM.KONG && accepted.claimtype !== CLAIM.WIN) {
        this.passedPungs.add(face);
      }
      resolve(accepted);
    };
    new TaskTimer(
      timer => {
        let claimfn = claim => {
          if (timer.hasTimedOut()) return;
          timer.cancel();
          submit(claim);
        };
        let cancelfn = () => timer.cancel();
        this.determineClaim(pid, discard, tilesRemaining, claimfn, cancelfn, timer, legalMelds);
      },
      () => submit({ claimtype: CLAIM.IGNORE }),
      config.CLAIM_INTERVAL
    );
  }

  /**
   * Just like determineDiscard, players have a way
   * to determine whether they want a discard, and
   * for what, but we're not going to say how to
   * determine that in this class.
   */
  determineClaim(pid, discard, tilesRemaining, resolve, interrupt, claimTimer) {
    resolve({ claimtype: CLAIM.IGNORE });
  }

  /**
   * Handle receiving a tile in order to fulfill a
   * claim that was put out on a discard by this
   * player during a play turn.
   */
  receiveDiscardForClaim(claim, discard) {
    this.lastClaim = claim;
    let tile = discard.getTileFace();
    let claimtype = claim.claimtype;
    this.blockedDiscards = blockedDiscardsAfterClaim(tile, claimtype);

    let set = [];
    set.push(discard);
    set.locked = true;

    if (claimtype === CLAIM.WIN) {
      this.markWinner();
      if (!set.winning) claimtype = claim.wintype; // prevent double counting!
      set.winning = true;
      if (claimtype === CLAIM.CHOW) {
        claimtype = convertSubtypeToClaim(claimtype);
      }
    }

    this.append(discard, true);

    discard.lock();
    if(this.has_won) discard.winning();

    // lock related tiles if this was a pung/kong
    if (claimtype === CLAIM.PAIR || claimtype === CLAIM.PUNG || claimtype === CLAIM.KONG) {
      let count = 0;
      if (claimtype === CLAIM.PAIR) count = 1;
      if (claimtype === CLAIM.PUNG) count = 2;
      if (claimtype === CLAIM.KONG) count = 3;

      let tiles = this.getAllTilesInHand(tile);
      tiles = Array.from(tiles).slice(0,count);

      Array.from(tiles).forEach(t => {
        if (t.getTileFace() == tile) {
          t.reveal();
          t.lock();
          if(this.has_won) t.winning();
          set.push(t);
        }
      });

      this.lockClaim(set);
      return set;
    }

    // No pair, pung, or kong: must be a chow... but which type of chow?
    let t1, t2;
    if (claimtype === CLAIM.CHOW1) {
      t1 = this.getSingleTileFromHand(tile + 2);
      t2 = this.getSingleTileFromHand(tile + 1);
    }
    else if (claimtype === CLAIM.CHOW2) {
      t1 = this.getSingleTileFromHand(tile + 1);
      t2 = this.getSingleTileFromHand(tile - 1);
    }
    else if (claimtype === CLAIM.CHOW3) {
      t1 = this.getSingleTileFromHand(tile - 1);
      t2 = this.getSingleTileFromHand(tile - 2);
    }

    [t1, t2].forEach(t => {
      t.reveal();
      t.lock();
      if(this.has_won) t.winning();
      set.push(t);
    });

    const handTiles = [t1, t2].sort((a, b) => a.getTileFace() - b.getTileFace());
    [handTiles[0], discard, handTiles[1]].forEach((tile, index) => { tile.chowOrder = index; });

    this.lockClaim(set);
    return set;
  }

  /**
   * Lock away a set of tiles, for all
   * to see and know about.
   */
  lockClaim(tiles, concealed=false) {
    const concealedKong = concealed && tiles.length === 4;

    tiles.forEach(tile => {
      this.remove(tile);
      tile.unmark('latest');
      tile.setTitle(``);
      tile.lock();
      if (concealedKong) tile.conceal();
    });

    this.locked.push(tiles);
    if (this.ui) this.ui.lockClaim(tiles, concealedKong);
  }
}

export { Player };
