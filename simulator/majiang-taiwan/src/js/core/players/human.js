import { config, CLAIM } from "../../../config.js";
import { readyDiscardsFor } from "../algorithm/tiles-needed.js";
import { BotPlayer } from "./bot.js";
import { ClientUI } from "./ui/client-ui.js";


/**
 * And this is a human player... which is "a kind
 * of bot player" and that might seem surprising,
 * but the reason we do this is because it allows
 * us to get a bot player helping the human player
 * "for free", and that's great!
 */
class HumanPlayer extends BotPlayer {
  constructor(id, chicken=false) {
    super(id, chicken);
    // humans need a UI to play mahjong.
    this.ui = new ClientUI(this, this.tracker);
  }

  reset(...args) {
    this.passedWin = false;
    this.passedLegalWinSinceReady = false;
    super.reset(...args);
  }

  getDisclosure() {
    return { ...super.getDisclosure(), declaredReady: this.declaredReady };
  }

  hasWinningHand() {
    return this.tilesNeeded().winner || Boolean(this.rules.checkForLimit(this.getTileFaces().filter(tile => tile < 34)));
  }

  canWinOnOwnTurn() {
    return !this.passedWin && !this.exposedKongSupplementWinBlocked && this.hasWinningHand();
  }

  canWinOnDiscard(discard) {
    if (this.passedWin) return false;
    const { lookout } = this.tilesNeeded();
    return lookout[discard.getTileFace()]?.some(way => way.startsWith(`${CLAIM.WIN}s`)) === true;
  }

  passWin() {
    if (this.declaredReady) this.passedLegalWinSinceReady = true;
    this.passedWin = true;
    this.selfdraw = false;
    this.ui.showRoundStatus();
  }

  ownKongOptions() {
    if (this.declaredReady || !this.canKongAfterClaim()) return [];
    const pungs = new Set(this.locked.filter(group => group.length === 3 &&
      group.every(tile => tile.getTileFace() === group[0].getTileFace())).map(group => group[0].getTileFace()));
    return [...new Set(this.getTileFaces())].flatMap(face => {
      const tiles = this.getAllTilesInHand(face);
      if (tiles.length === 4) return [{ face, tiles, concealed: true }];
      if (tiles.length === 1 && pungs.has(face)) return [{ face, tiles, concealed: false }];
      return [];
    });
  }

  knownTileCounts() {
    // The same GameTile moves from a discard history into another player's meld.
    const known = new Set([...this.tiles, ...this.locked.flat()]);
    for (const player of this.game?.players ?? [this]) {
      for (const tile of player.discards ?? []) {
        if (tile && tile.exception !== CLAIM.KONG) known.add(tile);
      }
      if (player === this) continue;
      for (const tile of player.locked.flat()) {
        if (!tile.isConcealed()) known.add(tile);
      }
    }
    const counts = new Array(34).fill(0);
    for (const tile of known) {
      const face = tile.getTileFace();
      if (face >= 0 && face < counts.length) counts[face]++;
    }
    return counts;
  }

  readyDiscardsFor() {
    const options = readyDiscardsFor(this.getTileFaces(), this.locked, this.knownTileCounts());
    for (const face of this.blockedDiscards) options.delete(face);
    return options;
  }

  declaredReadyWaits() {
    if (!this.declaredReady || !this.declaredWaitFaces) return null;
    const known = this.knownTileCounts();
    const waits = this.declaredWaitFaces.map(face => ({ face, remaining: Math.max(0, 4 - known[face]) }));
    return { waits, count: waits.reduce((sum, wait) => sum + wait.remaining, 0), kinds: waits.length };
  }

  /**
   * Let the human player figure out what to discard
   * through the UI. However, have the underlying bot
   * perform their discard logic and offer the tile
   * they come with as a play suggestion.
   */
  determineDiscard(tilesRemaining, resolve) {
    if (!config.BOT_PLAY && this.declaredReady && !this.has_won) {
      let submitted = false;
      const choose = this.discardHandler(discard => {
        submitted = true;
        resolve(discard);
      });
      const drawn = this.game?.latestOwnDraw?.get(this)?.tile;
      this.ui.clearDiscardInteraction();
      const discardDraw = () => {
        if (submitted) return;
        const tile = drawn ?? this.latest;
        if (tile && tile === this.latest && this.tiles.includes(tile) && this.canDiscardTile(tile) && !tile.exception) {
          return this.ui.confirmReadyDiscard(() => {
            if (!submitted && tile === this.latest && this.tiles.includes(tile) && this.canDiscardTile(tile) && !tile.exception) {
              choose(tile, false, true);
            }
          });
        }
        return this.ui.listenForDiscard(choose, undefined, this.lastClaim, { skipWinPrompt: true, readyDiscards: new Map() });
      };
      return this.canWinOnOwnTurn() ? this.ui.askForWinConfirmation(choose, discardDraw) : discardDraw();
    }
    const giveAllSuggestions = true;
    // Let's ask our "bot" assistant for what
    // it would suggest we throw away:
    super.determineDiscard(tilesRemaining, suggestion => {
      if (config.BOT_PLAY) return resolve((suggestion && suggestion.length) ? suggestion[0] : suggestion);
      if (suggestion && !suggestion.length) suggestion = [suggestion];
      const readyDiscards = this.has_won ? new Map() : this.readyDiscardsFor();
      this.ui.listenForDiscard(this.discardHandler(resolve, readyDiscards), suggestion, this.lastClaim, { readyDiscards });
    }, giveAllSuggestions);
  }

  discardHandler(resolve, readyDiscards = new Map()) {
    let finished = false;
    return (discard, declareReady = false, readyAutoDiscard = false) => {
      if (finished || discard && !this.tiles.includes(discard) ||
          this.declaredReady && discard && (discard !== this.latest || discard.exception)) return;
      if (!discard && !this.has_won && !this.canWinOnOwnTurn()) return;
      const declaresKong = discard?.exception === CLAIM.KONG;
      const kong = declaresKong && this.ownKongOptions().find(option => option.tiles.includes(discard) &&
        option.tiles.length === discard.kong?.length && option.tiles.every(tile => discard.kong.includes(tile)));
      if (declaresKong && !kong || discard && !declaresKong && !this.canDiscardTile(discard)) return;
      const readyOffer = declareReady ? readyDiscards.get(discard?.getTileFace()) : undefined;
      if (declareReady && (this.declaredReady || !readyOffer?.waits?.length || discard.exception)) return;
      finished = true;
      this.readyAutoDiscard = readyAutoDiscard ? discard : null;
      if (declareReady) {
        // The final discard fixes the waiting faces. Future draws only update visible copies.
        this.declaredWaitFaces = readyOffer.waits.map(wait => wait.face);
        this.declaredReady = true;
        if (this.discardCount === 0 && this.locked.length === 0) {
          this.earlyReady = this.wind === 0 ? 'heaven' : 'earth';
        }
        this.ui.showRoundStatus();
      }
      if (discard) this.selfdraw = false;
      if (kong) {
        if (kong.concealed) this.lockClaim(kong.tiles, true);
        else this.meldKong(kong.tiles[0]);
      }
      if (discard && !discard.exception && this.passedWin && !this.hasWinningHand()) {
        this.passedWin = false;
        this.ui.showRoundStatus();
      }
      resolve(discard);
    };
  }

  /**
   * Let the human player figure out whether to make
   * a claim through the UI. However, have the underlying
   * bot perform their claim logic and offer the claim
   * they come with as a play suggestion.
   */
  determineClaim(pid, discard, tilesRemaining, resolve, interrupt, claimTimer, legalMelds) {
    // And of course, the same applies here:
    super.determineClaim(pid, discard, tilesRemaining, suggestion => {
      if (config.BOT_PLAY) return resolve(suggestion);
      const ignore = { claimtype: CLAIM.IGNORE };
      const winAvailable = this.canWinOnDiscard(discard);
      const allowedSuggestion = suggestion?.claimtype === CLAIM.WIN ? winAvailable : !this.declaredReady;
      this.ui.listenForClaim(pid, discard, allowedSuggestion ? suggestion : ignore, claim => {
        if (winAvailable && claim?.claimtype !== CLAIM.WIN) this.passWin();
        if (claim?.claimtype === CLAIM.WIN) return resolve(winAvailable ? claim : ignore);
        resolve(this.declaredReady ? ignore : claim ?? ignore);
      }, interrupt, legalMelds);
    }, interrupt, claimTimer, legalMelds);
  }

  /**
   * Let the human player figure out whether to rob a
   * kong, if it means they can win. However, have the
   * underlyaing bot perform their analysis and offer
   * their conclusion as a play suggestion.
   */
  robKong(pid, tiles, tilesRemaining, resolve) {
    if (!config.BOT_PLAY && this.passedWin) return resolve();
    super.robKong(pid, tiles, tilesRemaining, suggestion => {
      if (config.BOT_PLAY) return resolve(suggestion);
      this.ui.spawnKongRobDialog(pid, tiles, tilesRemaining, suggestion, resolve);
    });
  }
}

export { HumanPlayer };
