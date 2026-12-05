import assert from 'node:assert/strict';
import test from 'node:test';

// Game, tiles, and score modules expect browser primitives on import.
class TestElement {
  attributes = new Map();
  classList = { add() {}, remove() {}, contains() { return false; } };
  querySelector() { return new TestElement(); }

  setAttribute(name, value) {
    const previous = this.getAttribute(name);
    const next = String(value);
    this.attributes.set(name, next);
    this.updateAttribute(name, previous, next);
  }

  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name) {
    const previous = this.getAttribute(name);
    this.attributes.delete(name);
    this.updateAttribute(name, previous, null);
  }

  updateAttribute(name, previous, next) {
    if (this.constructor.observedAttributes?.includes(name)) this.attributeChangedCallback(name, previous, next);
  }
}

globalThis.HTMLElement = TestElement;
globalThis.Image = class Image {};
globalThis.customElements = { define() {} };
globalThis.document = { createElement: () => new TestElement(), querySelector: () => new TestElement(), querySelectorAll: () => [],
  documentElement: { dataset: {} } };
globalThis.localStorage = { getItem: () => null };
globalThis.location = { search: '?seed=1' };

const { CLAIM, config } = await import('../../config.js');
const { readyDiscardsFor, tilesNeeded } = await import('../core/algorithm/tiles-needed.js');
const { Game } = await import('../core/game/game.js');
const { createHandResult } = await import('../core/game/hand-result.js');
const { create } = await import('../core/game/game-tile.js');
const { ClientUIMaster } = await import('../core/players/ui/client-ui-master.js');
const { BotPlayer } = await import('../core/players/bot.js');
const { HumanPlayer } = await import('../core/players/human.js');
const { Ruleset } = await import('../core/scoring/ruleset.js');
const { WallHack } = await import('../core/game/wall/wall-hack.js');
const { Wall } = await import('../core/game/wall/wall.js');
const { modal } = await import('../page/modal/modal.js');

function fixtureTurn(name, drawOffset) {
  const prefix = WallHack.hacks[name];
  const deal = typeof prefix[0] === 'object' ? prefix.slice(1) : prefix;
  const rules = Ruleset.getRuleset(config.RULES);
  const players = Array.from({ length: 4 }, (_, position) => {
    const player = new BotPlayer(position, true);
    player.setRules(rules);
    player.reset(position, 0, 1, 0);
    deal.slice(position * 16, (position + 1) * 16).forEach(tile => player.append(tile));
    player.playWillStart();
    return player;
  });
  const game = new Game(players);
  Object.assign(game, { rules, windOfTheRound: 0, hand: 1, counter: 2, dealerStreak: 0, currentPlayerId: 0, PLAY_START: Date.now() });
  WallHack.set(game.wall, prefix);
  game.wall.get(64 + drawOffset);
  return game;
}

function openingFixture(t, name, ownAction) {
  const options = {
    WALL_HACK: name, BOT_CHICKEN_THRESHOLD: 1, BOT_PLAY: false, PLAY_INTERVAL: 0,
    BOT_DELAY_BEFORE_DISCARD_ENDS: 0, CLAIM_INTERVAL: 500, HAND_INTERVAL: 1, TURN_DIRECTION: 'counterclockwise',
  };
  const oldOptions = Object.fromEntries(Object.keys(options).map(key => [key, config[key]]));
  t.after(() => Object.assign(config, oldOptions));
  Object.assign(config, options);

  const players = Array.from({ length: 4 }, (_, seat) => new BotPlayer(seat));
  const own = Object.setPrototypeOf(players[0], HumanPlayer.prototype);
  const game = new Game(players);
  const rules = Ruleset.getRuleset(config.RULES);
  Object.assign(game, { rules, wind: 0, windOfTheRound: 0, hand: 0, draws: 0, totalDraws: 0, totalPlays: 0, dealerStreak: 0 });
  players.forEach(player => { player.setRules(rules); player.setActiveGame(game); });
  own.ui = new Proxy({
    handWillStart(_redraw, choose) { choose(); },
    listenForDiscard(choose, _suggestions, _claim, { readyDiscards }) { ownAction(game, own, choose, readyDiscards); },
    askForWinConfirmation(choose) { ownAction(game, own, choose); },
    confirmReadyDiscard(choose) { choose(); },
    listenForClaim(_from, _tile, _suggestion, choose, interrupt) {
      interrupt();
      choose({ claimtype: CLAIM.IGNORE });
    },
    spawnKongRobDialog(_from, _tiles, _remaining, _suggestion, choose) { choose(); },
  }, { get: (ui, key) => ui[key] ?? (() => {}) });

  const base = game.wall.getBase().sort((a, b) => a - b);
  assert.equal(game.wall.tiles.length, 144);
  assert.deepEqual(game.wall.tiles.slice().sort((a, b) => a - b), base);

  const discards = [];
  const processDiscard = game.processDiscard.bind(game);
  t.mock.method(game, 'processDiscard', player => {
    discards.push([game.hand, player.id, game.discard.getTileFace()]);
    return processDiscard(player);
  });

  let score = Promise.withResolvers();
  const play = game.play.bind(game);
  t.mock.method(game, 'play', claim => play(claim).catch(error => score.reject(error)));
  t.mock.method(modal, 'gameplayChoice', () => score.reject(new Error(`unexpected draw: ${JSON.stringify(discards)}`)));
  t.mock.method(modal, 'setScores', (_hand, _rules, _scores, _adjustments, next) => {
    score.resolve({ ...game.scoreHistory.at(-1), next });
  });
  return {
    game, discards,
    async playHand(start = () => game.startHand()) {
      score = Promise.withResolvers();
      await start();
      return score.promise;
    },
  };
}

test('the 天胡 browser fixture awards 24 tai immediately upon the dealer completing the deal', { timeout: 6000 }, async t => {
  const { playHand, discards } = openingFixture(t, 'open_mahjong_heavenly_win', (_game, own, choose) => {
    assert.equal(own.wind, 0);
    assert.equal(own.latest.getTileFace(), 18);
    assert.equal(own.canWinOnOwnTurn(), true);
    own.selfdraw = true;
    choose();
  });
  const { result, scores } = await playHand();
  assert.deepEqual(discards, []);
  assert.equal(result.winner.id, 0);
  assert.equal(result.source.kind, 'self-draw');
  assert.ok(scores[0].patterns.some(pattern => pattern.id === 'heaven-win' && pattern.tai === 24));
});

test('the 地胡 browser fixture settles the real right-seat bot first draw after North is discarded', { timeout: 6000 }, async t => {
  const { playHand, discards } = openingFixture(t, 'open_mahjong_earthly_win', (_game, own, choose) => {
    assert.equal(own.latest.getTileFace(), 30);
    choose(own.latest);
  });
  const { result, scores } = await playHand();
  assert.deepEqual(discards, [[1, 0, 30]]);
  assert.equal(result.winner.id, 1);
  assert.equal(result.winner.position, 'right');
  assert.equal(result.source.kind, 'self-draw');
  assert.equal(result.winningTile, 17);
  assert.ok(scores[1].patterns.some(pattern => pattern.id === 'earth-win' && pattern.tai === 16));
});

test('the 地聽 browser fixture advances the real dealer, then declares on own first discard and self-draws', { timeout: 8000 }, async t => {
  const { game, playHand, discards } = openingFixture(t, 'open_mahjong_earth_ready', (game, own, choose, readyDiscards) => {
    if (game.hand === 1) return choose(own.getSingleTileFromHand(14));
    assert.equal(own.wind, 3);
    if (own.discardCount === 0) {
      assert.equal(own.latest.getTileFace(), 29);
      assert.equal(readyDiscards.has(29), true);
      return choose(own.latest, true);
    }
    assert.equal(own.latest.getTileFace(), 18);
    assert.equal(own.declaredReady, true);
    assert.equal(own.canWinOnOwnTurn(), true);
    own.selfdraw = true;
    choose();
  });
  const first = await playHand();
  assert.deepEqual(discards, [[1, 0, 14]]);
  assert.equal(first.result.winner.id, 1);
  assert.equal(first.result.source.seat, 0);
  assert.ok(first.scores[1].patterns.some(pattern => pattern.id === 'human-win' && pattern.tai === 8));

  for (const bot of game.players.slice(1)) {
    t.mock.method(bot, 'determineClaim', (_pid, _tile, _remaining, resolve) => resolve({ claimtype: CLAIM.IGNORE }));
    t.mock.method(bot, 'checkKong', async () => false);
    t.mock.method(bot, 'determineDiscard', (_remaining, resolve) => resolve(bot.latest));
  }
  const resetWall = game.wall.reset.bind(game.wall);
  t.mock.method(game.wall, 'reset', () => {
    resetWall();
    const tiles = game.wall.tiles;
    [tiles[70], tiles[71]] = [tiles[71], tiles[70]];
  });
  const second = await playHand(first.next);
  assert.equal(game.wind, 1);
  assert.deepEqual(game.players.map(player => player.wind), [3, 0, 1, 2]);
  assert.deepEqual(discards, [
    [1, 0, 14], [2, 1, 30], [2, 2, 29], [2, 3, 28], [2, 0, 29], [2, 1, 30], [2, 2, 21], [2, 3, 28],
  ]);
  assert.equal(second.result.winner.id, 0);
  assert.equal(second.result.source.kind, 'self-draw');
  assert.equal(second.result.winningTile, 18);
  assert.equal(second.fullDisclosure[0].opening.earlyReady, 'earth');
  assert.ok(second.scores[0].patterns.some(pattern => pattern.id === 'earth-ready' && pattern.tai === 4));
  assert.ok(second.scores[0].patterns.some(pattern => pattern.id === 'self-draw' && pattern.tai === 2));
});

test('a real 123-dot chow reduces only the newly revealed waits after declaring', { timeout: 6000 }, async t => {
  const bothThree = { waits: [{ face: 18, remaining: 3 }, { face: 21, remaining: 3 }], count: 6, kinds: 2 };
  const { game, discards, playHand } = openingFixture(t, 'open_mahjong_ready_chow_counts', (_game, own, choose, readyDiscards) => {
    assert.equal(own.latest.getTileFace(), 25);
    assert.deepEqual(readyDiscards.get(25), bothThree);
    choose(own.latest, true);
    assert.deepEqual(own.declaredReadyWaits(), bothThree);
  });
  const [own, right, opposite] = game.players;
  // Exercise the real claim and tile tracking using the fixture's scripted actions.
  t.mock.method(right, 'determineDiscard', (_remaining, resolve) => {
    const tile = right.getSingleTileFromHand(20);
    assert.ok(tile);
    resolve(tile);
  });
  const determineClaim = opposite.determineClaim.bind(opposite);
  t.mock.method(opposite, 'determineClaim', (pid, tile, remaining, resolve, interrupt, timer, legalMelds) => {
    if (pid === right.id && tile.getTileFace() === 20) return resolve({ claimtype: CLAIM.CHOW3 });
    return determineClaim(pid, tile, remaining, resolve, interrupt, timer, legalMelds);
  });
  const observed = [];
  const playerDiscarded = own.playerDiscarded.bind(own);
  t.mock.method(own, 'playerDiscarded', (player, tile, turn) => {
    playerDiscarded(player, tile, turn);
    if (player === right && tile.getTileFace() === 20) {
      observed.push('3-dot on river');
      assert.deepEqual(own.declaredReadyWaits(), bothThree);
      assert.equal(own.knownTileCounts()[20], 2);
    }
  });
  const finished = new Error('fixture recorded the claimed three-dot');
  const seeClaim = own.seeClaim.bind(own);
  t.mock.method(own, 'seeClaim', (tiles, player, tile, claim) => {
    seeClaim(tiles, player, tile, claim);
    assert.equal(player, opposite);
    assert.equal(claim.claimtype, CLAIM.CHOW3);
    assert.deepEqual(tiles.map(value => value.getTileFace()).sort((a, b) => a - b), [18, 19, 20]);
    assert.equal(right.discards.at(-1), tile);
    assert.ok(opposite.locked.at(-1).includes(tile));
    assert.equal(own.knownTileCounts()[20], 2);
    assert.deepEqual(own.declaredReadyWaits(), {
      waits: [{ face: 18, remaining: 2 }, { face: 21, remaining: 3 }], count: 5, kinds: 2,
    });
    observed.push('123-dot shown in meld');
    throw finished;
  });
  await assert.rejects(playHand(), error => error === finished);
  assert.deepEqual(discards, [[1, 0, 25], [1, 1, 20]]);
  assert.deepEqual(observed, ['3-dot on river', '123-dot shown in meld']);
});

test('opening ready fixture offers three legal discards with public totals of 3, 3 and 6', () => {
  const game = fixtureTurn('open_mahjong_ready_counts', 0);
  const own = game.players[0];
  own.append(game.wall.get());
  const hand = own.getTileFaces();
  assert.equal(own.latest.getTileFace(), 25);
  assert.equal(own.tilesNeeded().winner, false);

  const estimates = readyDiscardsFor(hand, own.locked);
  const legal = [...estimates.keys()].sort((a, b) => a - b);
  assert.deepEqual(legal, [18, 21, 25]);
  assert.ok(game.players.slice(1).every(player => player.getTileFaces().every(face => !legal.includes(face))));

  const choices = legal.map(discard => {
    const afterDiscard = hand.slice();
    afterDiscard.splice(afterDiscard.indexOf(discard), 1);
    const waits = Array.from({ length: 34 }, (_, face) => face)
      .filter(face => tilesNeeded([...afterDiscard, face]).winner)
      .map(face => [face, 4 - hand.filter(visible => visible === face).length]);
    return [discard, waits];
  });
  assert.deepEqual(choices, [[18, [[25, 3]]], [21, [[25, 3]]], [25, [[18, 3], [21, 3]]]]);
  assert.deepEqual(legal.map(face => estimates.get(face).count), [3, 3, 6]);
});

test('the one-draw fixture reaches a real draw after the first unclaimed North discard', async t => {
  const game = fixtureTurn('open_mahjong_draw_after_first_discard', 0);
  assert.equal(game.wall.remaining, 1);
  assert.equal(game.wall.tiles.length, 17);
  const own = game.players[0];
  t.mock.method(own, 'determineDiscard', (_remaining, resolve) => resolve(own.latest));
  const finish = t.mock.method(game, 'finishDraw', () => {});

  await game.play();

  assert.equal(game.discard.getTileFace(), 30);
  assert.equal(game.discard.getFrom(), 0);
  assert.equal(game.wall.remaining, 0);
  assert.equal(game.wall.tiles.length, 16);
  assert.equal(finish.mock.callCount(), 1);
  assert.deepEqual(game.scoreHistory, []);
});

test('the demo wall gives the upstream 5-dot discard exactly the 345 and 456 chow options', async t => {
  const name = 'open_mahjong_two_dot_chows';
  const prefix = WallHack.hacks[name];
  const counts = Array.from({ length: 34 }, (_, face) => prefix.filter(tile => tile === face).length);
  assert(counts.every(count => count <= 4));

  const game = fixtureTurn(name, 0);
  const own = game.players[0];
  t.mock.method(own, 'getClaim', (_pid, _discard, _remaining, resolve) => resolve({ claimtype: CLAIM.IGNORE }));
  for (const player of game.players) {
    game.currentPlayerId = player.id;
    player.append(game.wall.get());
    game.discard = player === own ? player.latest : await new Promise(resolve => player.determineDiscard(game.wall.remaining, resolve));
    assert(game.discard);
    await game.processDiscard(player);
    if (player.id < 3) assert.equal(await game.getAllClaims(), undefined);
  }

  assert.equal(game.discard.getFrom(), 3);
  assert.equal(game.discard.getTileFace(), 22);
  assert.deepEqual(own.legalDiscardMelds(3, 22, game.wall.remaining), new Set([CLAIM.CHOW2, CLAIM.CHOW3]));
  assert.equal(own.tilesNeeded().lookout[22]?.some(way => way.startsWith(`${CLAIM.WIN}s`)), false);
});

test('a supplement after an exposed kong preserves the discard turn even with a winning shape', async () => {
  for (const [scenario, supplement, winningShape] of [
    ['open_mahjong_kong_supplement', 29, false],
    ['open_mahjong_kong_blocked_self_draw', 18, true],
  ]) {
    const game = fixtureTurn(scenario, 1);
    game.discard = create(game.wall.get());
    game.discard.setFrom(1);
    const liveBeforeKong = game.wall.remaining;
    const completedDiscard = new Error('fixture completed a legal discard');
    const processDiscard = game.processDiscard.bind(game);
    game.processDiscard = async player => {
      assert.equal(player.exposedKongSupplementWinBlocked, true);
      assert.equal(player.latest.getTileFace(), supplement);
      assert.equal(player.latest.isSupplement(), 'true');
      assert.equal(game.wall.deadSize, 17);
      assert.equal(game.wall.remaining, liveBeforeKong - 2);
      assert.equal(player.tilesNeeded().winner, winningShape);
      assert.equal(player.selfdraw, false);
      assert.ok(game.discard);
      await processDiscard(player);
      throw completedDiscard;
    };
    await assert.rejects(game.play({ p: 0, claimtype: CLAIM.KONG }), error => error === completedDiscard);
    assert.deepEqual(game.scoreHistory, []);
  }
});

test('an upstream red dragon may be punged but may only be konged from another seat', () => {
  const game = fixtureTurn('open_mahjong_upstream_kong', 1);
  const own = game.players[0];
  const upstream = own.legalDiscardMelds(3, 32, game.wall.remaining);
  assert.equal(upstream.has(CLAIM.PUNG), true);
  assert.equal(upstream.has(CLAIM.KONG), false);
  assert.equal(own.legalDiscardMelds(1, 32, game.wall.remaining).has(CLAIM.KONG), true);
});

test('only concealed kongs are hidden and an added kong retains the original discard source', async () => {
  const game = fixtureTurn('open_mahjong_kong_supplement', 1);
  const openPlayer = game.players[0];
  const exposedDiscard = create(32);
  exposedDiscard.setFrom(1);
  const exposed = openPlayer.receiveDiscardForClaim({ claimtype: CLAIM.KONG }, exposedDiscard);
  assert.ok(exposed.every(tile => !tile.isConcealed()));
  assert.deepEqual(exposed.map(tile => tile.getFrom()), [1, undefined, undefined, undefined]);

  const concealedPlayer = fixtureTurn('open_mahjong_kong_supplement', 1).players[0];
  concealedPlayer.append(32);
  const concealed = await concealedPlayer.checkKong();
  assert.ok(concealed.every(tile => tile.isConcealed() && tile.getFrom() === undefined));

  const addedPlayer = fixtureTurn('open_mahjong_kong_supplement', 1).players[0];
  addedPlayer.remove(addedPlayer.getSingleTileFromHand(32));
  const pungDiscard = create(32);
  pungDiscard.setFrom(1);
  const added = addedPlayer.receiveDiscardForClaim({ claimtype: CLAIM.PUNG }, pungDiscard);
  addedPlayer.append(32);
  const ownDraw = addedPlayer.latest;
  addedPlayer.meldKong(ownDraw);
  assert.equal(added[3], ownDraw);
  assert.deepEqual(added.map(tile => tile.getFrom()), [1, undefined, undefined, undefined]);
  assert.equal(addedPlayer.giveUpKongTile(32), ownDraw);
  assert.equal(added[0], pungDiscard);
});

test('playable added-kong fixtures resolve the final 3-dot as a supplement or a robbery', { timeout: 6000 }, async t => {
  const timing = { PLAY_INTERVAL: config.PLAY_INTERVAL, BOT_DELAY_BEFORE_DISCARD_ENDS: config.BOT_DELAY_BEFORE_DISCARD_ENDS };
  config.set({ PLAY_INTERVAL: 1, BOT_DELAY_BEFORE_DISCARD_ENDS: 0 });
  try {
    for (const name of ['open_mahjong_added_kong', 'open_mahjong_rob_added_kong']) {
      const game = fixtureTurn(name, 0);
      const own = game.players[0];
      const initialCards = game.players.flatMap(player => player.getTileFaces()).concat(game.wall.tiles).sort((a, b) => a - b);
      assert.deepEqual(initialCards, game.wall.getBase().sort((a, b) => a - b));
      own.ownKongOptions = HumanPlayer.prototype.ownKongOptions;

      const finished = Promise.withResolvers();
      let ownDecision = 0;
      let fourth;
      let beforeKong;
      const discards = [];
      const processDiscard = game.processDiscard.bind(game);
      game.processDiscard = player => {
        discards.push([player.id, game.discard.getTileFace()]);
        return processDiscard(player);
      };
      const play = game.play.bind(game);
      game.play = claim => play(claim).catch(finished.reject);
      own.determineClaim = (from, tile, _remaining, resolve, interrupt, _timer, legal) => {
        const shouldPung = from === 1 && tile.getTileFace() === 20 && own.locked.length === 0;
        if (shouldPung) assert.ok(legal.has(CLAIM.PUNG));
        interrupt();
        resolve({ claimtype: shouldPung ? CLAIM.PUNG : CLAIM.IGNORE });
      };
      own.determineDiscard = (_remaining, resolve) => {
        ownDecision++;
        const choose = HumanPlayer.prototype.discardHandler.call(own, resolve);
        if (ownDecision === 1) return choose(own.latest);
        if (ownDecision === 2) return choose(own.getSingleTileFromHand(29));
        if (ownDecision === 3) {
          const [option] = own.ownKongOptions();
          assert.equal(option.face, 20);
          assert.equal(option.concealed, false);
          assert.deepEqual(option.tiles, [own.latest]);
          fourth = own.latest;
          beforeKong = game.wall.remaining;
          fourth.exception = CLAIM.KONG;
          fourth.kong = option.tiles;
          return choose(fourth);
        }
        finished.resolve('supplement');
      };
      const scored = t.mock.method(modal, 'setScores', () => finished.resolve('settled'));
      try {
        void game.play();
        const result = await finished.promise;
        assert.deepEqual(discards, [[0, 30], [1, 20], [0, 29], [1, 28], [2, 28], [3, 29]]);
        if (name === 'open_mahjong_added_kong') {
          assert.equal(result, 'supplement');
          assert.equal(own.latest.getTileFace(), 31);
          assert.equal(own.latest.isSupplement(), 'true');
          assert.equal(own.locked[0].at(-1), fourth);
          assert.equal(game.wall.remaining, beforeKong - 2);
        } else {
          assert.equal(result, 'settled');
          assert.deepEqual(game.scoreHistory[0].result.source, { kind: 'rob-kong', seat: 0, wind: 0, position: 'bottom' });
          assert.equal(game.scoreHistory[0].result.winningTile, 20);
          assert.equal(game.scoreHistory[0].result.winner.id, 3);
          assert.equal(game.players[3].latest, fourth);
          assert.equal(own.locked[0].length, 3);
          assert.equal(game.wall.remaining, beforeKong);
        }
      } finally {
        scored.mock.restore();
      }
    }
  } finally {
    config.set(timing);
  }
});

test('a robbed kong does not take a replacement or enlarge the dead wall', async t => {
  const game = fixtureTurn('open_mahjong_kong_supplement', 1);
  game.discard = create(game.wall.get());
  game.discard.setFrom(1);
  const liveBeforeKong = game.wall.remaining;
  const stolen = { from: 0, tile: 32, claimtype: CLAIM.WIN, wintype: CLAIM.PAIR };
  t.mock.method(game.players[2], 'robKong', (_, __, ___, resolve) => resolve(stolen));
  const settle = t.mock.method(game, 'processKongRob', () => {});
  await game.play({ p: 0, claimtype: CLAIM.KONG });
  assert.equal(settle.mock.callCount(), 1);
  assert.deepEqual([game.wall.remaining, game.wall.deadSize], [liveBeforeKong, 16]);
});

test('the wall exhausts at zero and refuses to consume reserved tiles', () => {
  const wall = new Wall([]);
  assert.equal(wall.remaining, 128);
  wall.get(127);
  assert.equal(wall.remaining, 1);
  assert.ok(Number.isInteger(wall.get(1, true)));
  assert.equal(wall.deadSize, 17);
  assert.equal(wall.remaining, 0);
  assert.equal(wall.dead, true);
  assert.equal(wall.get(), undefined);
  assert.deepEqual(wall.get(2), []);
  assert.equal(wall.tiles.length, 16);
});

test('a last flower with no replacement opens the draw result once', async t => {
  const game = fixtureTurn('open_mahjong_win_on_discard', 0);
  game.wall.tiles = [34, ...game.wall.tiles.slice(-16)];
  game.wall.remaining = 1;
  const settlement = t.mock.method(modal, 'choiceInput', () => {});
  await game.play();
  assert.equal(game.wall.remaining, 0);
  assert.equal(game.players[0].bonus[0], 34);
  assert.equal(game.players[0].regularDrawCount, 0);
  assert.equal(settlement.mock.callCount(), 1);
  assert.equal(settlement.mock.calls[0].arguments[0], '流局');
});

test('discard wins charge the discarder and ordinary self-draw charges three players', async t => {
  const shown = t.mock.method(modal, 'setScores', () => {});
  const discard = fixtureTurn('open_mahjong_win_on_discard', 1);
  const originalRack = discard.players[0].getTileFaces();
  discard.discard = create(discard.wall.get());
  discard.discard.setFrom(1);
  await discard.play({ p: 0, claimtype: CLAIM.WIN, wintype: CLAIM.PAIR });
  const discardPrice = discard.scoreHistory[0].adjustments[0];
  assert.ok(discardPrice > 0);
  assert.deepEqual(discard.scoreHistory[0].adjustments, [discardPrice, -discardPrice, 0, 0]);
  assert.deepEqual(discard.scoreHistory[0].result, {
    winner: { id: 0, wind: 0, position: 'bottom' }, winningTile: 18,
    source: { kind: 'discard', seat: 1, wind: 1, position: 'right' },
    reason: 'normal', concealed: originalRack, melds: [], flowers: [],
  });
  assert.equal(discard.scoreHistory[0].fullDisclosure[0].locked.at(-1).winning, true);
  assert.equal(shown.mock.calls[0].arguments[5], discard.scoreHistory[0].result);

  const selfDraw = fixtureTurn('open_mahjong_declare_tenpai', 8);
  const beforeDraw = selfDraw.players[0].getTileFaces();
  await selfDraw.play();
  const selfDrawPrice = selfDraw.scoreHistory[0].adjustments[0] / 3;
  assert.ok(selfDrawPrice > 0);
  assert.deepEqual(selfDraw.scoreHistory[0].adjustments, [3 * selfDrawPrice, -selfDrawPrice, -selfDrawPrice, -selfDrawPrice]);
  assert.deepEqual(selfDraw.scoreHistory[0].result, {
    winner: { id: 0, wind: 0, position: 'bottom' }, winningTile: 18,
    source: { kind: 'self-draw', seat: null, wind: null, position: null },
    reason: 'normal', concealed: beforeDraw, melds: [], flowers: [],
  });
  assert.equal(shown.mock.calls[1].arguments[5], selfDraw.scoreHistory[0].result);
});

test('a bot completing a winning pung retains the original discard and earlier melds', async t => {
  const game = fixtureTurn('open_mahjong_win_on_discard', 1);
  const winner = game.players[2];
  winner.reset(1, 2, 0, 0);
  game.players.forEach(player => { player.wind = player.id; });
  [0, 0, 3, 4, 5, 13, 14, 15, 15, 24, 25, 31, 31].forEach(face => winner.append(face));
  for (const [face, from, claimtype] of [[12, 1, CLAIM.CHOW1], [26, 1, CLAIM.CHOW3], [31, 3, CLAIM.PUNG]]) {
    const tile = create(face);
    tile.setFrom(from);
    winner.receiveDiscardForClaim({ claimtype }, tile);
  }
  winner.append(41);
  const originalRack = winner.getTileFaces();
  assert.deepEqual(originalRack, [0, 0, 3, 4, 5, 15, 15]);
  assert.ok(winner.tilesNeeded().lookout[15].includes(`${CLAIM.WIN}s${CLAIM.PUNG}`));

  game.players[1].discardCount = 1;
  game.discard = create(15);
  game.discard.setFrom(1);
  const browser = new EventTarget();
  const emitted = [];
  browser.addEventListener('majiang:game-event', event => emitted.push(event.detail));
  const previousWindow = globalThis.window;
  globalThis.window = browser;
  const shown = t.mock.method(modal, 'setScores', () => {});
  try {
    await game.play({ p: 2, claimtype: CLAIM.PUNG });
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }

  const { result, fullDisclosure, scores, adjustments } = game.scoreHistory[0];
  assert.deepEqual(result.source, { kind: 'discard', seat: 1, wind: 1, position: 'right' });
  assert.equal(result.winner.id, 2);
  assert.equal(result.winningTile, 15);
  assert.equal(result.reason, 'normal');
  assert.deepEqual(result.concealed, originalRack);
  assert.deepEqual(result.melds.map(meld => meld.tiles), [[12, 13, 14], [24, 25, 26], [31, 31, 31]]);
  assert.deepEqual(result.flowers, [41]);
  assert.equal(winner.locked.length, 4);
  assert.equal(fullDisclosure[2].opening.fromFirstDiscard, false);
  assert.ok(!scores[2].patterns.some(pattern => pattern.id === 'human-win'));
  assert.deepEqual(adjustments, [0, -340, 340, 0]);
  assert.equal(emitted.find(event => event.type === 'round.win').details.result, result);
  assert.equal(shown.mock.calls[0].arguments[5], result);
});

test('a bot robbery records seat zero, the actual fourth tile, and a genuine earlier meld', async t => {
  const game = fixtureTurn('open_mahjong_win_on_discard', 1);
  const [declarer, winner] = game.players;
  declarer.reset(0, 0, 1, 0);
  [20, 20].forEach(face => declarer.append(face));
  const originalDiscard = create(20);
  originalDiscard.setFrom(2);
  const added = declarer.receiveDiscardForClaim({ claimtype: CLAIM.PUNG }, originalDiscard);
  declarer.append(20);
  const robbedTile = declarer.latest;
  declarer.meldKong(robbedTile);

  winner.reset(1, 0, 1, 0);
  [0, 1, 2, 3, 4, 5, 9, 10, 11, 18, 19, 27, 27, 32, 32].forEach(face => winner.append(face));
  const previousMeld = create(32);
  previousMeld.setFrom(3);
  winner.receiveDiscardForClaim({ claimtype: CLAIM.PUNG }, previousMeld);
  winner.append(34);
  const originalRack = winner.getTileFaces();
  assert.equal(tilesNeeded([...originalRack, 20], winner.locked).winner, true);

  const browser = new EventTarget();
  const emitted = [];
  browser.addEventListener('majiang:game-event', event => emitted.push(event.detail));
  const previousWindow = globalThis.window;
  globalThis.window = browser;
  const shown = t.mock.method(modal, 'setScores', () => {});
  try {
    await game.processKongRob({ from: 0, by: 1, tile: 20, claimtype: CLAIM.WIN, wintype: CLAIM.CHOW3 });
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }

  const { result } = game.scoreHistory[0];
  assert.equal(winner.latest, robbedTile);
  assert.equal(added[0], originalDiscard);
  assert.deepEqual(result, {
    winner: { id: 1, wind: 1, position: 'right' }, winningTile: 20,
    source: { kind: 'rob-kong', seat: 0, wind: 0, position: 'bottom' }, reason: 'normal', concealed: originalRack,
    melds: [{ kind: 'pung', tiles: [32, 32, 32], from: 3, fromWind: 3, fromPosition: 'left', claimedTile: 32 }], flowers: [34],
  });
  assert.equal(result.concealed.length + result.melds[0].tiles.length + 1, 17);
  const { opening } = game.scoreHistory[0].fullDisclosure[1];
  assert.equal(opening.fromFirstDiscard, false);
  const { hands: winningHands, ...winDetails } = emitted.find(event => event.type === 'round.win').details;
  assert.deepEqual(winningHands.map(hand => hand.seat), [0, 1, 2, 3]);
  assert.deepEqual(winDetails, { winner: 1, from: 0, result, opening });
  assert.equal(shown.mock.calls[0].arguments[5], result);
});

test('robbing the upper player’s concealed two-dot kong redraws the three remaining backs and settles', async t => {
  const game = fixtureTurn('open_mahjong_win_on_discard', 1);
  const [own, , winner, declarer] = game.players;
  declarer.reset(3, 0, 1, 0);
  [16, 16, 16, 16, 19, 19, 19, 19].forEach(face => declarer.append(face));
  declarer.lockClaim(declarer.getAvailableTiles().filter(tile => tile.getTileFace() === 16), true);
  const kong = declarer.getAvailableTiles().filter(tile => tile.getTileFace() === 19);
  declarer.lockClaim(kong, true);
  winner.reset(2, 0, 1, 0);
  [1, 1, 1, 29, 29, 29, 33, 33, 33, 23, 22, 20, 18, 31, 31, 24].forEach(face => winner.append(face));
  for (const face of [1, 29, 33]) {
    winner.lockClaim(winner.getAvailableTiles().filter(tile => tile.getTileFace() === face));
  }
  assert.equal(tilesNeeded([...winner.getTileFaces(), 19], winner.locked).winner, true);
  const calls = [];
  const ui = {
    id: 0,
    renderOpenHand(player) {
      calls.push(player.locked.at(-1).map(tile => tile.isConcealed() ? -1 : tile.getTileFace()));
    },
  };
  t.mock.method(own, 'playerGaveUpKongTile', (player, tile) => ClientUIMaster.prototype.playerGaveUpKongTile.call(ui, player, tile));
  t.mock.method(modal, 'setScores', () => {});
  await game.processKongRob({ from: 3, by: 2, tile: 19, claimtype: CLAIM.WIN, wintype: CLAIM.CHOW2 });
  assert.deepEqual(calls, [[-1, -1, -1]]);
  assert.equal(game.scoreHistory[0].result.winningTile, 19);
  assert.equal(game.scoreHistory[0].result.source.kind, 'rob-kong');
});

test('bot self-draw results distinguish flower and kong supplement identity', async t => {
  t.mock.method(modal, 'setScores', () => {});
  const flower = fixtureTurn('open_mahjong_win_on_discard', 0);
  flower.wall.tiles[0] = 34;
  await flower.play();
  const flowerResult = flower.scoreHistory[0].result;
  assert.equal(flowerResult.winningTile, 18);
  assert.equal(flowerResult.reason, 'flower-supplement');
  assert.deepEqual(flowerResult.flowers, [34]);
  assert.equal(flowerResult.concealed.filter(face => face === 18).length, 1);
  assert.equal(flower.players[0].regularDrawCount, 1);
  assert.equal(flower.scoreHistory[0].fullDisclosure[0].opening.dealerOpeningWin, true);

  const kong = fixtureTurn('open_mahjong_kong_blocked_self_draw', 1);
  await kong.play();
  const kongResult = kong.scoreHistory[0].result;
  assert.equal(kongResult.winningTile, 18);
  assert.equal(kongResult.reason, 'kong-supplement');
  assert.deepEqual(kongResult.flowers, []);
  assert.deepEqual(kongResult.melds, [{ kind: 'concealed-kong', tiles: [32, 32, 32, 32], from: null,
    fromWind: null, fromPosition: null, claimedTile: null }]);
  assert.equal(kongResult.concealed.length + kongResult.melds[0].tiles.length + 1, 18);
  assert.equal(kong.players[0].regularDrawCount, 1);
  assert.equal(kong.scoreHistory[0].fullDisclosure[0].opening.dealerOpeningWin, false);
});

test('an opponent meld leaves a nondealer first normal self-draw eligible, and a later draw is ineligible', async t => {
  t.mock.method(modal, 'setScores', () => {});
  for (const later of [false, true]) {
    const game = fixtureTurn('open_mahjong_win_on_discard', 1);
    const [own, discarder, chowPlayer] = game.players;
    game.players.forEach(player => { player.wind = (player.id + 1) % 4; });
    game.discard = discarder.getSingleTileFromHand(7);
    await game.processDiscard(discarder);
    const chow = chowPlayer.receiveDiscardForClaim({ claimtype: CLAIM.CHOW2 }, game.discard);
    assert.equal(chow[0], game.discard);
    if (later) {
      game.wall.tiles.unshift(30);
      game.wall.remaining++;
      await game.dealTile(own);
      game.discard = own.latest;
      await game.processDiscard(own);
    }
    await game.play();
    const { opening } = game.scoreHistory[0].fullDisclosure[0];
    assert.equal(own.regularDrawCount, later ? 2 : 1);
    assert.equal(opening.dealerOpeningWin, false);
    assert.equal(opening.firstOwnDraw, !later);
  }
});

test('a later discard stays later when the first discard is used in somebody else’s meld', async t => {
  t.mock.method(modal, 'setScores', () => {});
  for (const later of [false, true]) {
    const game = fixtureTurn('open_mahjong_win_on_discard', 1);
    const [, discarder, chowPlayer] = game.players;
    if (later) {
      game.discard = discarder.getSingleTileFromHand(7);
      await game.processDiscard(discarder);
      const chow = chowPlayer.receiveDiscardForClaim({ claimtype: CLAIM.CHOW2 }, game.discard);
      assert.equal(chow[0], game.discard);
    }
    await game.dealTile(discarder);
    game.discard = discarder.latest;
    await game.processDiscard(discarder);
    await game.play({ p: 0, claimtype: CLAIM.WIN, wintype: CLAIM.PAIR });
    assert.equal(discarder.discardCount, later ? 2 : 1);
    assert.equal(game.scoreHistory[0].fullDisclosure[0].opening.fromFirstDiscard, !later);
  }
});

test('early ready requires the first actual discard without a prior meld or kong; ordinary passes do not disqualify it', { timeout: 3000 }, async t => {
  const game = fixtureTurn('open_mahjong_declare_tenpai', 0);
  const own = Object.setPrototypeOf(game.players[0], HumanPlayer.prototype);
  const originalFaces = own.getTileFaces();
  own.reset(1, 0, 1, 0);
  originalFaces.forEach(face => own.append(face));
  own.playWillStart();
  own.setActiveGame(game);
  const statuses = [];
  own.ui = new Proxy({
    showRoundStatus() { statuses.push([own.earlyReady, own.passedLegalWinSinceReady]); },
    listenForClaim(_from, _tile, _suggestion, choose, interrupt) {
      interrupt();
      choose({ claimtype: CLAIM.IGNORE });
    },
    listenForDiscard(choose) {
      assert.equal(own.has_won, true);
      choose();
    },
    spawnKongRobDialog(from, _tiles, _remaining, _suggestion, finish) {
      assert.equal(from, own.id);
      finish();
    },
  }, { get: (ui, key) => ui[key] ?? (() => {}) });
  const discard = (tile, ready = false) => {
    own.discardHandler(value => { game.discard = value; }, own.readyDiscardsFor())(tile, ready);
    assert.equal(game.discard, tile);
    return game.processDiscard(own);
  };
  const pass = async face => {
    const tile = create(face);
    tile.setFrom(1);
    return new Promise(resolve => own.getClaim(1, tile, game.wall.remaining, resolve));
  };

  await game.dealTile(own);
  await discard(own.latest, true);
  assert.equal(own.earlyReady, 'earth');
  assert.deepEqual(statuses.at(-1), ['earth', false]);
  await pass(33);
  assert.equal(own.passedLegalWinSinceReady, false);
  await pass(18);
  assert.deepEqual(statuses.at(-1), ['earth', true]);
  game.wall.tiles.unshift(30);
  game.wall.remaining++;
  await game.dealTile(own);
  await discard(own.latest);
  assert.equal(own.passedWin, false);
  assert.equal(own.passedLegalWinSinceReady, true);
  t.mock.method(modal, 'setScores', () => {});
  game.discard = create(18);
  game.discard.setFrom(1);
  await game.play({ p: 0, claimtype: CLAIM.WIN, wintype: CLAIM.PAIR });
  assert.deepEqual(game.scoreHistory[0].fullDisclosure[0].opening, {
    dealerOpeningWin: false, firstOwnDraw: false, fromFirstDiscard: false,
    earlyReady: 'earth', passedLegalWinSinceReady: true,
  });

  Object.assign(game, { wind: 3, totalPlays: 1, draws: 0, totalDraws: 0 });
  game.dealTiles = () => originalFaces.forEach(face => own.append(face));
  game.preparePlay = () => {};
  game.play = () => {};
  await game.startHand({ draw: true });
  assert.deepEqual([own.regularDrawCount, own.discardCount, own.declaredReady, own.earlyReady, own.passedLegalWinSinceReady],
    [0, 0, false, undefined, false]);

  own.append(30);
  await discard(own.latest);
  own.append(30);
  await discard(own.latest, true);
  assert.equal(own.declaredReady, true);
  assert.equal(own.earlyReady, undefined);

  await game.startHand({ draw: true });
  own.append(32);
  const kong = own.getAllTilesInHand(32);
  own.lockClaim(kong, true);
  game.wall.tiles[0] = 30;
  await game.processKong(own, kong);
  assert.equal(own.regularDrawCount, 0);
  assert.equal(own.discardCount, 0);
  await discard(own.latest, true);
  assert.equal(own.declaredReady, true);
  assert.equal(own.earlyReady, undefined);
});

test('a same-face object without draw identity stays unknown and does not remove a rack copy', () => {
  const game = fixtureTurn('open_mahjong_win_on_discard', 1);
  const player = game.players[0];
  const result = createHandResult(player, game.players, { tile: create(18), kind: 'self-draw', reason: 'normal', direction: 'clockwise' });
  assert.equal(result.winningTile, null);
  assert.equal(result.reason, 'unknown');
  assert.deepEqual(result.concealed, player.getTileFaces());
  const bot = game.players[1];
  const botResult = createHandResult(bot, game.players, { tile: create(18), kind: 'discard', from: 3, reason: 'normal', direction: 'clockwise' });
  assert.equal(botResult.winner.position, 'left');
  assert.equal(botResult.source.position, 'right');
});

test('a declared player confirms the next nonwinning draw and stops for a real self-draw choice', { timeout: 6000 }, async t => {
  const game = fixtureTurn('open_mahjong_declare_tenpai', 0);
  const own = Object.setPrototypeOf(game.players[0], HumanPlayer.prototype);
  own.setActiveGame(game);
  const settings = { PLAY_INTERVAL: config.PLAY_INTERVAL, BOT_DELAY_BEFORE_DISCARD_ENDS: config.BOT_DELAY_BEFORE_DISCARD_ENDS };
  config.set({ PLAY_INTERVAL: 1, BOT_DELAY_BEFORE_DISCARD_ENDS: 0 });
  t.after(() => config.set(settings));

  const prompt = Promise.withResolvers();
  const settled = Promise.withResolvers();
  const handScreens = [];
  const actions = [];
  const discardPrompt = Promise.withResolvers();
  own.ui = new Proxy({
    listenForDiscard(choose, _suggestions, _lastClaim, { readyDiscards }) {
      handScreens.push(own.latest.getTileFace());
      assert.ok(readyDiscards.has(30));
      choose(own.latest, true);
      assert.deepEqual(own.declaredReadyWaits(), { waits: [{ face: 18, remaining: 3 }], count: 3, kinds: 1 });
    },
    listenForClaim(_pid, discard, _suggestion, resolve, interrupt) {
      assert.equal(own.canWinOnDiscard(discard), false);
      interrupt();
      resolve({ claimtype: CLAIM.IGNORE });
    },
    askForWinConfirmation(choose) { prompt.resolve(choose); },
    confirmReadyDiscard(choose) { discardPrompt.resolve(choose); },
  }, { get: (ui, key) => ui[key] ?? (() => {}) });

  const browser = new EventTarget();
  browser.addEventListener('majiang:game-event', event => actions.push(event.detail));
  const previousWindow = globalThis.window;
  globalThis.window = browser;
  t.after(() => {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  });
  t.mock.method(modal, 'setScores', () => settled.resolve());
  const play = game.play.bind(game);
  game.play = claim => play(claim).catch(error => { prompt.reject(error); settled.reject(error); });
  void game.play();

  const discardDraw = await discardPrompt.promise;
  assert.equal(actions.filter(action => action.type === 'discard' && action.details.seat === 0).length, 1);
  discardDraw();
  const choose = await prompt.promise;
  assert.equal(own.latest.getTileFace(), 18);
  assert.equal(own.declaredReady, true);
  assert.deepEqual(own.declaredReadyWaits(), { waits: [{ face: 18, remaining: 2 }], count: 2, kinds: 1 });
  assert.deepEqual(handScreens, [30]);
  const ownDiscards = actions.filter(action => action.type === 'discard' && action.details.seat === 0);
  const declarations = actions.filter(action => action.type === 'ready.declared' && action.details.seat === 0);
  assert.equal(declarations.length, 1);
  assert.equal(declarations[0].details.seat, 0);
  assert.equal(declarations[0].details.face, 30);
  assert.equal(declarations[0].details.automatic, false);
  assert.equal(declarations[0].details.hands.length, 4);
  for (const { details } of ownDiscards) assert.deepEqual(details.hands.map(hand => hand.seat), [0, 1, 2, 3]);
  assert.deepEqual(ownDiscards.map(({ details: { hands, ...details } }) => details), [
    { seat: 0, face: 30, declaredReady: true }, { seat: 0, face: 29, declaredReady: true, automaticReady: true },
  ]);
  assert.deepEqual(game.scoreHistory, []);

  own.selfdraw = true;
  choose();
  await settled.promise;
  assert.equal(game.scoreHistory[0].result.source.kind, 'self-draw');
  assert.equal(game.scoreHistory[0].result.winningTile, 18);
  assert.equal(game.scoreHistory[0].fullDisclosure[0].opening.earlyReady, 'heaven');
  assert.deepEqual(own.declaredReadyWaits(), { waits: [{ face: 18, remaining: 2 }], count: 2, kinds: 1 });
});

test('passing a declared self-draw submits the physical drawn duplicate only once', async () => {
  const game = fixtureTurn('open_mahjong_win_on_discard', 1);
  const own = Object.setPrototypeOf(game.players[0], HumanPlayer.prototype);
  own.setActiveGame(game);
  own.declaredReady = true;
  const original = own.getSingleTileFromHand(18);
  const discarded = [];
  let decline;
  let confirmDiscard;
  own.ui = new Proxy({
    askForWinConfirmation(_choose, pass) { decline = pass; },
    confirmReadyDiscard(choose) { confirmDiscard = choose; },
    listenForDiscard() { assert.fail('the exact current draw must not reopen a picker'); },
  }, { get: (ui, key) => ui[key] ?? (() => {}) });

  await game.dealTile(own);
  const drawn = own.latest;
  assert.notEqual(drawn, original);
  assert.equal(drawn.getTileFace(), 18);
  own.determineDiscard(game.wall.remaining, tile => discarded.push(tile));
  assert.deepEqual(discarded, []);
  own.passWin();
  decline();
  assert.deepEqual(discarded, []);
  confirmDiscard();
  own.remove(drawn);
  decline();
  assert.deepEqual(discarded, [drawn]);
  assert.equal(own.readyAutoDiscard, drawn);
  assert.equal(own.passedWin, true);
});

test('a declared player receives a discard-win choice until an explicit response', async t => {
  const game = fixtureTurn('open_mahjong_win_on_discard', 1);
  const own = Object.setPrototypeOf(game.players[0], HumanPlayer.prototype);
  own.setActiveGame(game);
  own.declaredReady = true;
  const incoming = create(game.wall.get());
  incoming.setFrom(1);
  const options = Promise.withResolvers();
  const result = [];
  const claimInterval = config.CLAIM_INTERVAL;
  config.set({ CLAIM_INTERVAL: 3 });
  t.after(() => config.set({ CLAIM_INTERVAL: claimInterval }));
  own.ui = new Proxy({
    listenForClaim(from, discard, _suggested, choose, interrupt, legal) {
      assert.equal(from, 1);
      assert.equal(discard, incoming);
      assert.equal(own.canWinOnDiscard(discard), true);
      assert.equal(legal.size, 0);
      interrupt();
      options.resolve(choose);
    },
  }, { get: (ui, key) => ui[key] ?? (() => {}) });

  void own.getClaim(1, incoming, game.wall.remaining, claim => result.push(claim));
  const choose = await options.promise;
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.deepEqual(result, []);
  choose({ claimtype: CLAIM.WIN, wintype: CLAIM.PAIR });
  assert.deepEqual(result, [{ claimtype: CLAIM.WIN, wintype: CLAIM.PAIR }]);
});

test('competing wins select the nearest next seat, including wraparound', async () => {
  const players = Array.from({ length: 4 }, (_, position) => ({
    getClaim: (_, __, ___, resolve) => resolve({ claimtype: position % 2 === 0 ? CLAIM.WIN : CLAIM.IGNORE, wintype: CLAIM.PAIR }),
  }));
  const game = new Game(players);
  game.discard = create(1);
  game.currentPlayerId = 1;
  assert.equal((await game.getAllClaims()).p, 2);
  game.currentPlayerId = 3;
  assert.equal((await game.getAllClaims()).p, 0);
});

test('a draw retains the dealer and increments the streak even without a ready hand', async () => {
  const game = fixtureTurn('open_mahjong_win_on_discard', 1);
  Object.assign(game, { wind: 2, hand: 4, draws: 0, totalDraws: 0, dealerStreak: 2 });
  game.dealTiles = () => {};
  game.preparePlay = () => {};
  game.play = () => {};
  await game.startHand({ draw: true });
  assert.deepEqual([game.wind, game.hand, game.dealerStreak, game.draws, game.totalDraws], [2, 4, 3, 1, 1]);
});

test('the playable all-pungs round awards 碰碰胡 for North discard followed by White Dragon ron', async t => {
  const game = fixtureTurn('open_mahjong_pung_hand', 0);
  const initialCards = game.players.flatMap(player => player.getTileFaces()).concat(game.wall.tiles).sort((a, b) => a - b);
  assert.deepEqual(initialCards, game.wall.getBase().sort((a, b) => a - b));
  const [own, right] = game.players;
  own.append(game.wall.get());
  game.discard = own.latest;
  assert.equal(own.latest.getTileFace(), 30);
  await game.processDiscard(own);
  assert.equal(await game.getAllClaims(), undefined);

  game.currentPlayerId = 1;
  right.game = game;
  right.append(game.wall.get());
  const shown = t.mock.method(modal, 'setScores', () => {});
  const browser = new EventTarget();
  const events = [];
  browser.addEventListener('majiang:game-event', event => events.push(event.detail));
  const previousWindow = globalThis.window;
  globalThis.window = browser;
  try {
    game.discard = await new Promise(resolve => right.determineDiscard(game.wall.remaining, resolve));
    assert.equal(game.discard.getTileFace(), 33);
    await game.processDiscard(right);
    assert.equal(HumanPlayer.prototype.canWinOnDiscard.call(own, game.discard), true);
    assert.ok(events.some(event => event.type === 'bot.discard.decision'));
    assert.ok(events.some(event => event.type === 'discard.hands'));
    await game.play({ p: 0, claimtype: CLAIM.WIN, wintype: CLAIM.PAIR });
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
  const discardEvent = events.find(event => event.type === 'discard');
  const decisionEvent = events.find(event => event.type === 'bot.discard.decision');
  const handEvent = events.find(event => event.type === 'discard.hands' && event.details.seat === 1);
  assert.equal(handEvent.turn, discardEvent.turn);
  assert.equal(handEvent.details.face, 33);
  assert.deepEqual(handEvent.details.hands.map(hand => hand.seat), [0, 1, 2, 3]);
  assert.ok(handEvent.details.hands[1].concealed.includes(33));
  assert.ok(events.indexOf(handEvent) < events.findIndex(event => event.type === 'round.score'));
  assert.equal(decisionEvent.turn, discardEvent.turn);
  assert.equal(decisionEvent.details.face, discardEvent.details.face);
  assert.equal(decisionEvent.details.seat, 1);
  assert.ok(decisionEvent.details.candidates.some(candidate => candidate.tile === 33));
  assert.ok(events.indexOf(decisionEvent) < events.findIndex(event => event.type === 'round.score'));
  const { scores, result } = game.scoreHistory[0];
  assert.equal(result.winner.id, 0);
  assert.equal(result.source.seat, 1);
  assert.equal(result.winningTile, 33);
  assert.ok(scores[0].log.includes('4 台 碰碰胡'));
  assert.ok(scores[0].log.includes('8 台 五暗刻'));
  const majorPatterns = scores[0].patterns.filter(pattern => pattern.major);
  assert.ok(majorPatterns.some(pattern => pattern.name === '碰碰胡' && pattern.tai === 4));
  assert.ok(majorPatterns.some(pattern => pattern.name === '五暗刻' && pattern.tai === 8));
  assert.equal(shown.mock.calls[0].arguments[2][0], scores[0]);
});

test('first draw, East seat, settlement dealer tai, and continuation agree after a nondealer victory', async t => {
  const startingDirection = config.TURN_DIRECTION;
  t.after(() => { config.TURN_DIRECTION = startingDirection; });
  for (const direction of ['counterclockwise', 'clockwise']) {
    for (const reverse of [false, true]) await t.test(`${direction} / reverse winds ${reverse}`, async () => {
      config.TURN_DIRECTION = direction;
      const game = fixtureTurn('open_mahjong_win_on_discard', 1);
      game.rules.reverse_wind_direction = reverse;
      const nextDealer = reverse ? 3 : 1;
      const other = 2;
      Object.assign(game, { wind: 0, hand: 1, draws: 0, totalDraws: 0, totalPlays: 1, dealerStreak: 0 });
      const updates = [];
      game.players[0].ui = { reset() {}, handWillStart: (_, ready) => ready(), playWillStart() {},
        updateTableStatus: snapshot => updates.push(snapshot) };
      game.dealTiles = async () => {};
      game.resolveKongs = (_, done) => done();
      game.play = () => {};
      await game.startHand({ winner: game.players[other] });

      assert.equal(game.currentPlayerId, nextDealer);
      assert.equal(game.players[nextDealer].wind, 0);
      assert.deepEqual(game.players.map(player => player.wind), reverse ? [3, 2, 1, 0] : [3, 0, 1, 2]);
      assert.deepEqual(updates.at(-1), { hand: 2, windOfTheRound: 0, draws: 0, dealerStreak: 0,
        seatWinds: reverse ? [3, 2, 1, 0] : [3, 0, 1, 2] });
      const score = player => game.rules.scoreTiles({ winner: true, selfdraw: false, wind: player.wind,
        concealed: [0, 1, 2, 3, 4, 5, 9, 10, 11, 18, 19, 20, 21, 22, 23, 33, 33], locked: [], bonus: [] },
      player.id, game.windOfTheRound, 15);
      assert.equal(score(game.players[nextDealer]).tai - score(game.players[other]).tai, 1);
      assert.ok(score(game.players[nextDealer]).log.includes('1 台 莊家'));
      assert.ok(!score(game.players[other]).log.includes('1 台 莊家'));

      await game.startHand({ winner: game.players[nextDealer] });
      assert.deepEqual([game.currentPlayerId, game.hand, game.dealerStreak, game.draws], [nextDealer, 3, 1, 0]);
      await game.startHand({ draw: true });
      assert.deepEqual([game.currentPlayerId, game.hand, game.dealerStreak, game.draws], [nextDealer, 3, 2, 1]);
      assert.deepEqual([updates.at(-1).draws, updates.at(-1).dealerStreak], [1, 2]);

      game.wind = reverse ? 1 : 3;
      await game.startHand({ winner: game.players[other] });
      assert.deepEqual([game.currentPlayerId, game.players[0].wind, updates.at(-1).windOfTheRound], [0, 0, 1]);
    });
  }
});
