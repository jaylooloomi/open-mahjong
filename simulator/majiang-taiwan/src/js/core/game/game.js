import { Player } from "../players/player.js";
import { Ruleset } from "../scoring/ruleset.js";
import { Wall } from "./wall/wall.js";
import { createHandResult } from "./hand-result.js";
import { chowTypes } from "../players/discard-rules.js";
import { CLAIM } from "../../../config.js";
import { modal } from "../../page/modal/modal.js";
import { config } from "../../../config.js";

function journal(game, type, details = {}) {
  if (typeof window === "undefined" || !window.dispatchEvent) return;
  const hands = game.players?.map(seat => ({
    seat: seat.id,
    concealed: seat.getAvailableTiles?.().map(tile => tile.getTileFace()) ?? null,
    melds: seat.locked?.map(group => ({
      tiles: group.map(tile => tile.getTileFace()),
      concealedKong: group.length === 4 && group.every(tile => tile.isConcealed?.()),
    })) ?? null,
    flowers: seat.bonus?.slice() ?? null,
    declaredReady: Boolean(seat.declaredReady),
    passedWin: Boolean(seat.passedWin),
    exposedKongSupplementWinBlocked: Boolean(seat.exposedKongSupplementWinBlocked),
  })) ?? [];
  window.dispatchEvent(new CustomEvent("majiang:game-event", {
    detail: { round: game.totalPlays ?? null, turn: game.counter ?? null, type, details: { ...details, hands } },
  }));
}

/**
 * This class models an entire game.
 */
class Game {
  constructor(players) {
    this.players = players;
    this.wall = new Wall(players);
    this.latestOwnDraw = new WeakMap();
    this.scoreHistory = [];
    this._playLock = false;
    this.GAME_START = false;

    // This gets redeclared by pause(), but we allocate
    // it here so that it exists as callable noop.
    this.resume = () => { };
  }

  announceTableAction(action, seat) {
    this.players.find(player => player.ui?.announceTableAction)?.ui.announceTableAction(action, seat);
  }

  /**
   * Start a game of mahjong!
   */
  async startGame(whenDone) {
    document.body.classList.remove(`finished`);
    this.GAME_START = Date.now();
    this.currentpid = 0;
    this.wind = 0;
    this.windOfTheRound = 0;
    this.hand = 0;
    this.draws = 0;
    this.totalDraws = 0;
    this.totalPlays = 0;
    this.dealerStreak = 0;
    this.finish = whenDone;
    this.rules = Ruleset.getRuleset(config.RULES);

    let players = this.players;

    await players.asyncAll(p => p.gameWillStart(this, this.rules));

    this.fixValues = () => {
      // drop in term fixes (hand/draw/seed/wind/wotr) here.
    }

    config.log(`starting game.`);
    this.startHand();
  }

  /**
   * Pause this game. Which is harder than it sounds,
   * really what this function does is it sets a
   * local lock that we can check at every point
   * in the code where we can reasonably pause.
   *
   * Being paused is then effected by waiting for
   * the lock to be released again.
   *
   * Note that the corresponding `.resume()` is
   * not part of the class definition, and is built
   * only as needed by when `pause()` is invoked.
   */
  async pause() {
    if (!this.GAME_START) return;
    journal(this, "game.pause");
    console.debug('pausing game');

    let players = this.players;

    this._playLock = new Promise(resolve => {
      this.resume = async () => {
          journal(this, "game.resume");
        console.debug('resuming game');
        this._playLock = false;
        await players.asyncAll(p => p.resume());
        resolve();
      }
    });

    await players.asyncAll(p => p.pause(this._playLock));

    return this.resume;
  }

  /**
   * A utility function that works together with
   * the pause lock to ensure that when we're paused,
   * execution is suspended until the lock is released.
   */
  async continue(where = 'unknown') {
    if (this._playLock) {
      console.debug(`paused at ${where}`);
      await this._playLock;
    }
  }

  /**
   * Triggered immediately after `startGame`, as well as
   * at the end of every `play()` cycle, this function
   * keeps getting called for as long as there are hands
   * left to play in this particular game.
   */
  async startHand(result = {}) {
    await this.continue();

    let players = this.players;

    if (result.draw) {
      this.dealerStreak++;
    } else if (result.winner) {
      // rotate the winds, unless the winner is East and the ruleset says not to in that case.
      let winner = result.winner;
      if (this.rules.pass_on_east_win || winner.wind !== 0) {
        this.dealerStreak = 0;
        let windWas = this.wind;
        this.wind = (this.wind + (this.rules.reverse_wind_direction ? 3 : 1)) % 4;

        if (windWas === (this.rules.reverse_wind_direction ? 1 : 3)) {
          this.wind = 0;
          this.windOfTheRound++;
          if (this.windOfTheRound === 4) {
            let ms = (Date.now() - this.GAME_START);
            let s = ((ms / 10) | 0) / 100;
            let finalScores = players.map(p => p.getScore());
            let highest = finalScores.reduce((t, v) => v > t ? v : t, 0);
            let gamewinner = finalScores.indexOf(highest);
            console.log(`\nfull game played: player ${gamewinner} is the winner!`);
            console.log(`(game took ${s}s. ${this.totalPlays} plays: ${this.hand} hands, ${this.totalDraws} draws)`);

            await players.asyncAll(p => p.endOfGame(finalScores));

            return this.finish(s);
          }
        }
      } else {
        this.dealerStreak++;
        console.debug(`莊家連莊! 連${this.dealerStreak}拉${this.dealerStreak}`);
      }
    }

    this.totalPlays++;
    players.find(player => player.ui)?.ui.clearSeatReadyLabels?.();
    journal(this, "round.start", { dealerWind: this.wind, previousDraw: !!result.draw });
    if (!result.draw && !config.FORCE_DRAW) {
      this.hand++;
      this.draws = 0;
    } else {
      config.log(`Hand was a draw.`);
      this.draws++;
      this.totalDraws++;
    }

    await players.asyncAll(p => {
      // `this.wind` identifies the dealer seat that starts play, and East is relative to that seat.
      const offset = (Number(p.id) - this.wind + 4) % 4;
      const playerwind = this.rules.reverse_wind_direction ? (4 - offset) % 4 : offset;
      p.reset(playerwind, this.windOfTheRound, this.hand, this.draws);
    });
    players.find(player => player.ui?.updateTableStatus)?.ui.updateTableStatus({
      windOfTheRound: this.windOfTheRound, hand: this.hand, draws: this.draws, dealerStreak: this.dealerStreak,
      seatWinds: players.map(player => player.wind),
    });

    // used for play debugging:
    if (config.PAUSE_ON_HAND && this.hand === config.PAUSE_ON_HAND) {
      config.HAND_INTERVAL = 60 * 60 * 1000;
    }

    // "Starting hand" / "Restarting hand"
    let pre = result.draw ? 'Res' : 'S';
    let logNotice = `${pre}tarting hand ${this.hand}.`;
    let style = `color: red; font-weight: bold; font-size: 120%; border-bottom: 1px solid black;`;
    console.log(`\n${(typeof process === "undefined") ? `%c` : ``}${logNotice}`, (typeof process === "undefined") ? style : ``);
    config.log(`\n${logNotice}`);

    if (this.fixValues) { this.fixValues(); this.fixValues = () => { }; }

    logNotice = `this.hand=${this.hand}; this.draws=${this.draws}; config.PRNG.seed(${config.PRNG.seed()}); this.wind=${this.wind}; this.windOfTheRound=${this.windOfTheRound};`;
    console.log(logNotice);
    config.log(logNotice);

    this.wall.reset();
    logNotice = `wall: ${this.wall.tiles}`;
    console.debug(logNotice);
    config.log(logNotice);

    config.log(`initial deal`);

    await this.dealTiles();

    players.forEach(p => {
      let message = `tiles for ${p.id}: ${p.getTileFaces()}`;
      console.debug(message);
      config.log(message);
    });

    config.log(`prepare play`);

    await this.preparePlay(config.FORCE_DRAW || this.draws > 0);
    this.recordHandState("hands.state", { action: "initial-deal" });

    players.forEach(p => {
      let message = `tiles for ${p.id}: ${p.getTileFaces()} [${p.getLockedTileFaces()}]`;
      console.debug(message);
      config.log(message);
    });

    await players.asyncAll(p => p.playWillStart());

    // Give spectators time to see the dealt table before the first bot acts.
    if (config.BOT_PLAY && typeof globalThis.document?.querySelector(".board")?.getBoundingClientRect === "function") {
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    this.PLAY_START = Date.now();
    this.play();
  }

  /**
   * Called as part of `startHand`, this function deals
   * 13 play tiles to each player, making sure that any
   * bonus tiles are compensated for.
   */
  async dealTiles() {
    await this.continue("dealTiles");

    let wall = this.wall;
    let players = this.players;

    // The internal function for actually
    // giving initial tiles to players.
    let runDeal = async (player, done) => {
      let bank = wall.get(config.HAND_TILE_COUNT);
      for (let t = 0, tile; t < bank.length; t++) {
        tile = bank[t];

        await players.asyncAll(p => p.receivedTile(player));

        let revealed = player.append(tile);
        if (revealed) {
          // bonus tile are shown to all other players.
          await players.asyncAll(p => p.see(revealed, player));
          bank.push(wall.get());
        }
      }
      done();
    };

    // make sure the game can wait for all deals to finish:
    return Promise.all(players.map(p => {
      return new Promise(done => runDeal(p, done));
    }));
  }

  /**
   * Called as part of `startHand`, right after `dealTiles`,
   * this function preps all players for the start of actual
   * game play.
   */
  async preparePlay(redraw) {
    await this.continue("preparePlay");

    this.currentPlayerId = (this.wind % 4);
    this.discard = undefined;
    this.counter = 0;

    let players = this.players;

    // wait for "ready" from each player in response to a "hand will start" notice
    await Promise.all(players.map(p => {
      return new Promise(ready => p.handWillStart(redraw, ready))
    }));

    // at this point, the game can be said to have started, but
    // we want to make sure that any player that, at the start
    // of actual play, has a kong in their hand, is given the
    // option to declare that kong before tiles start getting
    // discarded:

    await Promise.all(players.map(p => {
      return new Promise(done => this.resolveKongs(p, done));
    }));
  }

  /**
   * Called as the last step in `preparePlay`, to give
   * players an opportunity to declare any hidden kongs
   * before the first player gets to "draw one, play one".
   */
  async resolveKongs(player, done) {
    await this.continue("resolveKongs");

    let players = this.players;
    let kong;
    do {
      kong = await player.checkKong();
      if (kong) {
        await this.processKong(player, kong);
        // TODO: someone not-East COULD technically win at this point!
      }
    } while (kong);

    done();
  }

  /**
   * When a player declares a kong, show this to all other
   * players and issue them a compensation tile. Which
   * may, of course, be a bonus tile, so keep going until
   * the player no longer reveals their just-dealt tile.
   */
  async processKong(player, kong, melded = false) {
    console.debug(`${player.id} plays kong ${kong[0].getTileFace()} (melded: ${melded})`);
    config.log(`${player.id} locks [${kong.map(t => t.getTileFace())}]`);

    let players = this.players;
    let robbed = await Promise.all(
      players.map(p => new Promise(resolve => p.seeKong(kong, player, this.wall.remaining, resolve)))
    );

    for (let [pid, claim] of robbed.entries()) {
      if (claim) {
        claim.by = pid;
        return claim;
      }
    }

    journal(this, "kong.committed", {
      seat: player.id,
      kind: melded ? "added" : "concealed",
      face: !melded && player.id !== 0 ? null : kong[0].getTileFace(),
    });
    this.recordHandState("hands.state", { action: "kong", seat: player.id, face: kong[0].getTileFace() });

    // deal supplement tile(s) for as long as necessary
    let revealed = false;
    let kongReplacement = true;
    do {
      let tile = this.wall.get(1, kongReplacement);
      if (tile === undefined) return null;
      kongReplacement = false;
      config.log(`${player.id} <  ${tile} (supplement)`);
      revealed = player.append(tile, false, true);
      this.recordHandState("hands.state", { action: "kong-supplement", seat: player.id, face: tile });
      if (revealed) {
        await players.asyncAll(p => p.see(revealed, player));
      } else {
        this.latestOwnDraw.set(player, { tile: player.latest, reason: 'kong-supplement' });
      }
    } while (revealed);
    this.announceTableAction(melded ? 'added-kong' : 'concealed-kong', player.id);
  }

  /**
   * if a kong got robbed, then this hand is over and we should exit play()
   */
  async processKongRob(claim) {
    let pid = claim.from;
    let players = this.players;
    let tile = players[pid].giveUpKongTile(claim.tile);

    journal(this, "kong.robbed", { from: pid, winner: claim.by, face: claim.tile });
    await players.asyncAll(p => p.playerGaveUpKongTile(players[pid], tile));

    let winner = players[claim.by];
    const result = createHandResult(winner, players, { tile, from: pid, kind: 'rob-kong', reason: 'normal', direction: config.TURN_DIRECTION });
    winner.robbed = true;
    this.currentPlayerId = winner.id;
    let robbed = true;
    winner.receiveDiscardForClaim(claim, tile, robbed);
    return this.processWin(winner, pid, result);
  }

  /**
   * This is the last call in `startHand`, and is our main game
   * loop. This function coordinates players drawing a tile
   * (either from the wall, or as a claimed discard from a
   * previous player), rewarding claims on discards, and
   * determining whether the hand has been won or drawn based
   * on whether or not players are witholding their discard,
   * or the wall has run out of tiles to deal from.
   */
  async play(claim) {
    await this.continue("start of play()");

    // Bootstrap this step of play
    let hand = this.hand;
    let players = this.players;
    let wall = this.wall;
    if (claim) this.currentPlayerId = claim.p;
    let discard = this.discard;
    let discardpid = discard ? discard.getFrom() : undefined;
    let currentPlayerId = this.currentPlayerId;
    this.playDelayOverride = hand === config.PAUSE_ON_HAND && this.counter === config.PAUSE_ON_PLAY ? 60 * 60 * 1000 : null;
    let player = players[currentPlayerId];
    let claimedWin = null;
    let winningMeld = null;
    this.latestOwnDraw.delete(player);
    player.passedPungs?.clear();
    player.exposedKongSupplementWinBlocked = false;

    await players.asyncAll(p => p.activate(currentPlayerId));

    // increase the play counter for debugging purposes:
    this.counter++;
    journal(this, "turn.start", { seat: currentPlayerId, claim: claim?.claimtype ?? null, remaining: wall.remaining });
    console.debug(`%chand ${hand}, play ${this.counter}`, `color: red; font-weight: bold;`);
    console.debug(`current seed: ${config.PRNG.seed()}`);

    // ===========================
    // GAME LOOP: "Draw one" phase
    // ===========================

    if (!claim) {
      // If this is a plain call, then the player receives
      // a tile from the shuffled pile of tiles:
      discard = false;
      discardpid = false;
      let claim = await this.dealTile(player);
      if (claim === null) return this.finishDraw();
      if (claim) return this.processKongRob(claim);
    }

    else {
      // If this is claim call, then the player receives
      // the current discard instead of drawing a tile:
      config.log(`${player.id} <  ${discard.getTileFace()} (${claim.claimtype})`);
      if (claim.claimtype === CLAIM.KONG) {
        player.exposedKongSupplementWinBlocked = player.tilesNeeded().waiting;
      }
      const directWin = claim.claimtype === CLAIM.WIN;
      if (directWin) {
        for (const observer of players) observer.ui?.markWinningSeat?.(player.id);
      }
      const completesMeld = (claim.claimtype === CLAIM.PUNG || chowTypes.includes(claim.claimtype)) &&
        player.tilesNeeded().lookout[discard.getTileFace()]?.includes(`${CLAIM.WIN}s${claim.claimtype}`);
      if (directWin || completesMeld) {
        // A bot can accept a meld and recognize the completed hand afterward.
        // Keep the original discard and rack before that winning set is locked.
        const result = createHandResult(player, players, {
          tile: discard, from: discardpid, kind: 'discard', reason: 'normal', direction: config.TURN_DIRECTION,
        });
        if (directWin) claimedWin = result;
        else winningMeld = result;
      }
      let tiles = player.receiveDiscardForClaim(claim, discard);
      this.recordHandState("hands.state", { action: "claim", seat: player.id, claim: claim.claimtype,
        face: discard.getTileFace() });
      config.log(`${player.id} has [${player.getTileFaces()}], [${player.getLockedTileFaces()}]`);

      await players.asyncAll(p => p.seeClaim(tiles, player, discard, claim));

      // If this was a kong, can someone rob it to win?
      if (claim.claimtype === CLAIM.KONG) {
        let kong = tiles;
        let robbed = await Promise.all(
          players.map(p => new Promise(resolve => p.robKong(player.id, kong, this.wall.remaining, resolve)))
        );
        for (let [pid, claim] of robbed.entries()) {
          if (claim) {
            claim.by = pid;
            return this.processKongRob(claim);
          }
        }

        // if no one can, then this player now needs a supplement tile.
        let supplementClaim = await this.dealTile(player, true);
        if (supplementClaim === null) return this.finishDraw();
        if (supplementClaim) return this.processKongRob(supplementClaim);
        this.announceTableAction('exposed-kong', player.id);
      } else if (claim.claimtype === CLAIM.PUNG) {
        this.announceTableAction('pung', player.id);
      } else if (chowTypes.includes(claim.claimtype)) {
        this.announceTableAction('chow', player.id);
      }
    }


    // ===========================
    // GAME LOOP: "Play one" phase
    // ===========================

    do {
      if (discard) discard.unmark('discard');

      journal(this, "discard.wait", { seat: player.id, declaredReady: !!player.declaredReady });
      discard = this.discard = await new Promise(resolve => player.getDiscard(wall.remaining, resolve));

      // Did anyone win?
      if (!discard) return this.processWin(player, player.selfdraw ? false : discardpid,
        claimedWin, player.selfdraw ? null : winningMeld);

      // no winner, but did this player declare/meld a kong?
      if (discard.exception === CLAIM.KONG) {
        winningMeld = null;
        let kong = discard.kong;
        let melded = (kong.length === 1);

        // If they did, can someone rob it?
        let claim = await this.processKong(player, kong, melded);
        if (claim === null) return this.finishDraw();
        if (claim) return this.processKongRob(claim);

        // No one robbed this kong. Set the discard to `false` so
        // that we enter the "waiting for discard from player"
        // state again.
        discard = false;
      }
    } while (!discard);
    // note: we will have exited `play()` in the event of a
    // "no discard" win, which is why this check is safe.


    // No winner - process the discard.
    await this.processDiscard(player);

    // Does someone want to claim this discard?
    await this.continue("just before getAllClaims() in play()");
    claim = await this.getAllClaims(); // players take note of the fact that a discard happened as part of their determineClaim()
    if (claim) {
      return this.processClaim(player, claim);
    }

    // No claims: have we run out of tiles?
    if (wall.dead) return this.finishDraw();

    // If we get here, nothing of note happened, and we just move on to the next player.
    await this.continue("just before scheduling the next play() call");

    await players.asyncAll(p => p.nextPlayer());

    this.currentPlayerId = (this.currentPlayerId + 1) % 4;

    return setTimeout(() => {
      player.disable();
      this.play();
    }, config.BOT_PLAY ? config.BOT_PLAY_DELAY : this.playDelay);
  }

  get playDelay() {
    return this.playDelayOverride ?? config.PLAY_INTERVAL;
  }

  async finishDraw() {
    journal(this, "round.draw", { remaining: this.wall.remaining });
    console.log(`Hand ${this.hand} is a draw.`);
    // Keep the final discard and its seat cue visible until the tile settles.
    const visibleTable = typeof globalThis.document?.querySelector(".board")?.getBoundingClientRect === "function";
    if (visibleTable) {
      const finalTileHold = config.BOT_PLAY ? Math.max(1000, config.BOT_PLAY_DELAY) : 1000;
      await new Promise(resolve => setTimeout(resolve, finalTileHold));
    }
    await this.players.asyncAll(p => p.endOfHand());

    const nextHand = () => this.startHand({ draw: true });
    if (config.BOT_PLAY && config.AUTO_NEXT_HAND && !visibleTable) return setTimeout(nextHand, this.playDelay);
    return modal.gameplayChoice("流局", [{ label: "打下一局" }], nextHand, {
      autoSelectAfter: config.BOT_PLAY && config.AUTO_NEXT_HAND ? Math.max(1000, config.HAND_INTERVAL) : null,
      mayAutoSelect: () => config.AUTO_NEXT_HAND,
    });
  }

  /**
   * Called as part of `play()` during the "draw one"
   * phase, this function simply gets a tile from the
   * wall, and then deals it to the indicated player.
   */
  async dealTile(player, kongReplacement = false) {
    let wall = this.wall;
    let revealed = false;
    let supplement = kongReplacement;
    let drawReason = kongReplacement ? 'kong-supplement' : 'normal';
    do {
      let tile = wall.get(1, kongReplacement);
      if (tile === undefined) return null;
      kongReplacement = false;
      journal(this, supplement ? "draw.supplement" : "draw", { seat: player.id,
        face: player.id === 0 || tile >= 34 ? tile : null, remaining: wall.remaining });
      let players = this.players;

      await players.asyncAll(p => p.receivedTile(player));

      console.debug(`${player.id} receives ${tile} - ${player.getTileFaces()}`);
      config.log(`${player.id} <  ${tile} - ${player.getTileFaces()} - PRNG: ${config.PRNG.seed()}`);
      revealed = player.append(tile, false, supplement);
      this.recordHandState("hands.state", { action: drawReason, seat: player.id, face: tile });

      if (revealed) {
        supplement = true;
        if (drawReason === 'normal') drawReason = 'flower-supplement';
        await players.asyncAll(p => p.see(revealed, player));
      }

      else {
        this.latestOwnDraw.set(player, { tile: player.latest, reason: drawReason });
        if (drawReason !== 'kong-supplement') player.regularDrawCount++;
        let kong = await player.checkKong(tile);
        if (kong) {
          console.debug(`${player.id} plays self-drawn kong ${kong[0].getTileFace()} during play`);
          let claim = await this.processKong(player, kong);
          if (claim !== undefined) return claim;
        }
      }
    } while (revealed);
  }

  /**
   * Called as part of `play()` during the "play one"
   * phase, this function is triggered when the player
   * opts _not_ to discard a tile, instead discarding
   * the value `undefined`. This signals that the player
   * has managed to form a winning hand during the
   * "draw on" phase of their turn, and we should
   * wrap up this hand of play, calculate the scores,
   * and schedule a call to `startHand` so that play
   * can move on to the next hand (or end, if this
   * was the last hand to be played and it resolved
   * in a way that would normally rotate the winds).
   */
  async processWin(player, discardpid, claimedWin = null, winningMeld = null) {
    const drawn = discardpid === false ? this.latestOwnDraw.get(player) : null;
    const result = claimedWin ?? winningMeld ?? createHandResult(player, this.players, {
      ...drawn, from: discardpid, kind: discardpid === false ? 'self-draw' : 'unknown', direction: config.TURN_DIRECTION,
    });
    let hand = this.hand;
    let players = this.players;
    let currentPlayerId = this.currentPlayerId;
    let windOfTheRound = this.windOfTheRound;

    // Let spectators see the final public melds before the score dialog covers them.
    if (config.BOT_PLAY && typeof globalThis.document?.querySelector(".board")?.getBoundingClientRect === "function") {
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    player.markWinner();

    let play_length = (Date.now() - this.PLAY_START);
    let message = `Player ${currentPlayerId} wins hand ${hand}! (hand took ${play_length}ms)`;
    console.log(message);
    config.log(message);

    // Let everyone know what everyone had. It's the nice thing to do.
    let fullDisclosure = players.map(p => p.getDisclosure());
    // The dealer's opening draw completes the initial deal in this engine.
    const openingSelfDraw = result.source.kind === 'self-draw' && result.winningTile !== null &&
      (result.reason === 'normal' || result.reason === 'flower-supplement') &&
      player.regularDrawCount === 1 && player.discardCount === 0 && player.locked.length === 0;
    const opening = {
      dealerOpeningWin: openingSelfDraw && player.wind === 0,
      firstOwnDraw: openingSelfDraw && player.wind !== 0,
      // Keep the existing opening award tied to declaring a win on the discard.
      fromFirstDiscard: !winningMeld && result.source.kind === 'discard' && players[result.source.seat]?.discardCount === 1,
      earlyReady: player.declaredReady ? player.earlyReady : undefined,
      passedLegalWinSinceReady: Boolean(player.passedLegalWinSinceReady),
    };
    fullDisclosure[player.id].opening = opening;
    fullDisclosure[player.id].handResult = result;
    console.debug('disclosure array:', fullDisclosure);

    await players.asyncAll(p => p.endOfHand(fullDisclosure));
    journal(this, "round.win", { winner: player.id, from: Number.isInteger(discardpid) ? discardpid : null, result, opening });

    // And of course, calculate the scores.
    console.debug("SCORING TILES");
    this.rules.dealerStreak = this.dealerStreak;

    let scores = fullDisclosure.map((d, id) => this.rules.scoreTiles(d, id, windOfTheRound, this.wall.remaining));

    // In order to make sure payment is calculated correctly,
    // check which player is currently playing east, and then
    // ask the current ruleset to settle the score differences.
    let eastid = 0;

    // FIXME: TODO: can we get ths information async?
    players.forEach(p => { if (p.wind === 0) eastid = p.id; });

    let adjustments = this.rules.settleScores(scores, player.id, eastid, discardpid);

    await players.asyncAll(p => {
      config.log(`${p.id}: ${adjustments[p.id]}, hand: ${p.getTileFaces()}, [${p.getLockedTileFaces()}], (${p.bonus}), discards: ${fullDisclosure[p.id].discards}`);
      p.recordScores(adjustments);
    });

    // Before we move on, record this step in the game,
    // and show the score line in a dismissable modal.
    this.scoreHistory.push({ fullDisclosure, scores, adjustments, result });
    journal(this, "round.score", { adjustments });
    scores[player.id].winner = true;

    if (config.HAND_INTERVAL > 0 || config.BOT_PLAY && !config.AUTO_NEXT_HAND) {
      // Start a new hand after the scoring modal gets dismissed.
      modal.setScores(hand, this.rules, scores, adjustments, () => {
        this.startHand({ winner: player });
      }, result);
    } else this.startHand({ winner: player });
  }

  /**
   * Called as part of `play()` during the "play one"
   * phase, this function processes the discard as
   * declared by the current player. Note that this
   * function only deals with actual discards: if the
   * player opted not to discard because they were
   * holding a winning tile, this function is not called.
   */
  recordBotDiscardDecision(seat, details) {
    journal(this, "bot.discard.decision", { seat, ...details });
  }

  recordBotWinCheck(details) {
    journal(this, "bot.claim.win-check", details);
  }

  recordHandState(type, details) {
    journal(this, type, details);
  }

  async processDiscard(player) {
    let discard = this.discard;
    if (player.declaredReady && !player.readyDeclarationLogged) {
      player.readyDeclarationLogged = true;
      this.players.find(seat => seat.ui)?.ui.showSeatReadyLabel?.(player.id);
      this.announceTableAction("ready", player.id);
      journal(this, "ready.declared", {
        seat: player.id, face: discard.getTileFace(), waits: player.declaredWaitFaces,
        automatic: player.id > 0 || Boolean(config.BOT_PLAY),
      });
    }
    this.recordHandState("discard.hands", { seat: player.id, face: discard.getTileFace() });
    player.discardCount++;
    const details = { seat: player.id, face: discard.getTileFace(), declaredReady: !!player.declaredReady,
      ...(player.readyAutoDiscard === discard && { automaticReady: true }) };
    console.debug(`${player.id} discarded ${discard.getTileFace()}`);
    config.log(`${player.id}  > ${discard.getTileFace()}`);
    player.remove(discard);
    discard.setFrom(player.id);
    discard.reveal();
    journal(this, "discard", details);

    await this.players.asyncAll(p => p.playerDiscarded(player, discard, this.counter));
  }

  /**
   * Called as part of `play()` during the "play one"
   * phase, after `processDiscard()` takes place, this
   * function ask all players to state whether they are
   * interested in the discarded tile, and if so: what
   * kind of play they intend to make with that tile.
   *
   * This is asynchronous code in that all players are
   * asked to make their determinations simultaneously,
   * and the game is on hold until all claims (including
   * passes) are in.
   *
   * The highest claim wins. For multiple winning claims, the first
   * eligible seat after the discarder has priority (攔胡).
   */
  async getAllClaims() {
    await this.continue("getAllClaims");

    let players = this.players;
    let currentpid = this.currentPlayerId;
    let discard = this.discard;

    journal(this, "claim.wait", { from: currentpid, face: discard.getTileFace() });
    // get all players to put in a claim bid
    let claims = await Promise.all(
      players.map(p => new Promise(resolve => p.getClaim(currentpid, discard, this.wall.remaining, resolve)))
    );

    console.debug('all claims are in');
    journal(this, "claim.responses", { actions: claims.map((c, seat) => ({ seat, claim: c.claimtype })) });
    journal(this, "hands.state", { action: "claim-responses", from: currentpid, face: discard.getTileFace(),
      actions: claims.map((claim, seat) => ({ seat, claim: claim.claimtype })) });

    let highestClaim;
    for (let offset = 1; offset < players.length; offset++) {
      const pid = (currentpid + offset) % players.length;
      const { claimtype, wintype } = claims[pid];
      if (claimtype > (highestClaim?.claimtype ?? CLAIM.IGNORE)) {
        highestClaim = { claimtype, wintype, p: pid };
      }
    }

    if (highestClaim?.claimtype !== CLAIM.WIN) {
      for (const player of players) {
        if (player.declaredReady) {
          player.unwonDiscardsAfterReady?.add(discard.getTileFace());
        }
      }
    }

    if (!config.BOT_PLAY && highestClaim && highestClaim.p !== 0 && claims[0].claimtype > CLAIM.IGNORE) {
      players[0].ui?.showOverriddenClaim?.(claims[0].claimtype, highestClaim.claimtype);
    }

    // artificial delay, if required for human play
    if (currentpid === 0 && !config.BOT_PLAY && config.BOT_DELAY_BEFORE_DISCARD_ENDS) {
      await new Promise(resolve => {
        setTimeout(() => resolve(), config.BOT_DELAY_BEFORE_DISCARD_ENDS);
      });
    }

    return highestClaim;
  }

  /**
   * Called in `play()` during the "play one" phase, after
   * `getAllClaims()` resolves, this function schedules the
   * "recursive" call to `play()` with the winning claim
   * passed in, so that the next "draw one" resolves the
   * claim, instead of drawing a new tile from the wall.
   */
  processClaim(player, claim) {
    journal(this, "claim.awarded", { from: player.id, claimant: claim.p, claim: claim.claimtype });
    let discard = this.discard;
    //console.log(`${claim.p} wants ${discard.getTileFace()} for ${claim.claimtype}`);
    setTimeout(() => {
      player.disable();
      this.play(claim);
    }, config.BOT_PLAY ? config.BOT_PLAY_DELAY : this.playDelay);
  }
}

export { Game };
