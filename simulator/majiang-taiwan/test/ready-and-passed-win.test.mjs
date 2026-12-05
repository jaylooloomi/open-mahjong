import assert from 'node:assert/strict';
import test from 'node:test';

class Element extends EventTarget {
  marked = new Set();
  attributes = new Map();
  dataset = {};
  children = [];
  classList = {
    contains: name => this.marked.has(name),
    add: name => this.marked.add(name),
    remove: name => this.marked.delete(name),
  };

  constructor(face) {
    super();
    this.face = face;
  }

  mark(...names) { for (const name of names) this.marked.add(name); }
  unmark(...names) { for (const name of names) this.marked.delete(name); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  setAttribute(name, value) {
    const previous = this.getAttribute(name);
    this.attributes.set(name, value);
    if (this.constructor.observedAttributes?.includes(name)) this.attributeChangedCallback(name, previous, String(value));
  }
  removeAttribute(name) {
    const previous = this.getAttribute(name);
    this.attributes.delete(name);
    if (this.constructor.observedAttributes?.includes(name)) this.attributeChangedCallback(name, previous, null);
  }
  get lastChild() { return this.children.at(-1); }
  appendChild(child) { this.children.push(child); child.parentNode = this; }
  append(...children) { children.forEach(child => this.appendChild(child)); }
  contains(node) { return node === this || this.children.some(child => child.contains(node)); }
  removeChild(child) { child.remove(); }
  replaceChildren(...children) {
    this.children.forEach(child => { child.parentNode = null; });
    this.children = [];
    this.append(...children);
  }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.children = this.parentNode.children.filter(child => child !== this);
    this.parentNode = null;
  }
  setTitle(value) { this.setAttribute('title', value); }
  lock() { this.mark('locked'); }
  conceal() { this.mark('concealed'); }
  isConcealed() { return this.marked.has('concealed'); }
  getTileFace() { return this.face; }
  click() { this.dispatchEvent(new Event('click')); }
  focus() {}
  querySelector() { return new Element(); }
}

const board = new Element();

const overlay = new Element();
overlay.mark('hidden');
Object.assign(globalThis, {
  document: Object.assign(new EventTarget(), {
    documentElement: { dataset: {} },
    querySelector: selector => selector === '.board' ? board : overlay,
    querySelectorAll: () => [],
    createElement: () => new Element(),
  }),
  HTMLElement: Element,
  Image: class {},
  location: { search: '' },
  localStorage: { getItem: () => null },
  customElements: { define() {} },
});

const [{ readyDiscardsFor }, { HumanPlayer }, { BotPlayer }, { ClientUI }, { TaiwanClassical }, { CLAIM, config }, { modal }, { ClientUIMaster }, { Game }] = await Promise.all([
  import('../src/js/core/algorithm/tiles-needed.js'),
  import('../src/js/core/players/human.js'),
  import('../src/js/core/players/bot.js'),
  import('../src/js/core/players/ui/client-ui.js'),
  import('../src/js/core/scoring/taiwan-classical.js'),
  import('../src/config.js'),
  import('../src/js/page/modal/modal.js'),
  import('../src/js/core/players/ui/client-ui-master.js'),
  import('../src/js/core/game/game.js'),
]);

const completeSets = [0, 1, 2, 3, 4, 5, 9, 10, 11, 18, 19, 20, 27, 27, 27];
const declareHand = completeSets.concat(31, 33);
const twoWaits = [0, 1, 2, 3, 4, 5, 9, 10, 11, 27, 27, 27, 19, 20, 33, 33];
const readyBadge = tile => tile.children.find(child => child.className === 'ready-wait-badge');
const shownWaits = ui => ui.readyWaitsTiles.children.map(entry => [
  entry.children[0].getAttribute('tile'), entry.children[1].textContent,
]);

test('the waiting rack shows compact multipliers and exposes each tile name and unseen count', () => {
  const ui = Object.assign(Object.create(ClientUI.prototype), {
    readyWaits: new Element(), readyWaitsLabel: new Element(), readyWaitsTiles: new Element(),
  });
  ui.renderReadyWaits('declared', { waits: [{ face: 18, remaining: 3 }, { face: 21, remaining: 1 }, { face: 25, remaining: 0 }] });
  assert.deepEqual(shownWaits(ui), [['18', '×3'], ['21', '×1'], ['25', '×0']]);
  for (const [index, description] of ['1筒，未見 3 張', '4筒，未見 1 張', '8筒，未見 0 張'].entries()) {
    const entry = ui.readyWaitsTiles.children[index];
    assert.equal(entry.getAttribute('aria-label'), description);
    assert.equal(entry.getAttribute('title'), description);
  }
});

test('the discard preview uses the same tile artwork as waits and clears it on declaration', () => {
  const ui = Object.assign(Object.create(ClientUI.prototype), {
    readyWaits: new Element(), readyWaitsLabel: new Element(), readyWaitsTiles: new Element(),
  });
  const offer = { waits: [{ face: 25, remaining: 3 }] };
  for (const [face, name] of [[18, '1筒'], [21, '4筒']]) {
    ui.renderReadyWaits('preview', offer, face);
    const [discard, wait] = ui.readyWaitsLabel.children;
    assert.equal(discard.className, ui.readyWaitsTiles.children[0].children[0].className);
    assert.equal(discard.getAttribute('tile'), String(face));
    assert.equal(discard.getAttribute('aria-label'), name);
    assert.equal(discard.getAttribute('role'), 'img');
    assert.equal(wait.textContent, '聽');
    assert.deepEqual(shownWaits(ui), [['25', '×3']]);
  }
  ui.renderReadyWaits('declared', offer);
  assert.equal(ui.readyWaitsLabel.textContent, '聽');
  assert.equal(ui.readyWaitsLabel.children.length, 0);
});

function playerFixture(faces = []) {
  const player = Object.create(HumanPlayer.prototype);
  const tiles = faces.map(face => new Element(face));
  const ui = Object.create(ClientUI.prototype);
  Object.assign(player, {
    id: 0, tiles, latest: tiles.at(-1), locked: [], declaredReady: false, passedWin: false, blockedDiscards: new Set(),
    rules: new TaiwanClassical(), tracker: { reset() {} }, el: new Element(), ui,
  });
  Object.assign(ui, {
    player, el: player.el, listeners: [], readyButton: new Element(), kongButton: new Element(), readyStatus: new Element(), gameBoard: board,
    readyWaits: Object.assign(new Element(), { hidden: true }), readyWaitsLabel: new Element(), readyWaitsTiles: new Element(),
    getAvailableTiles: () => player.tiles,
  });
  ui.el.append(...tiles);
  return { player, ui, tiles };
}

test('已聽牌 shows the early declaration only while its bonus remains eligible', () => {
  const { player, ui } = playerFixture(declareHand);
  player.earlyReady = 'heaven';
  ui.showRoundStatus();
  assert.equal(ui.readyStatus.hidden, true);
  player.declaredReady = true;
  ui.showRoundStatus();
  assert.match(ui.readyStatus.textContent, /已聽牌（天聽）/u);
  assert.equal(ui.readyStatus.dataset.declared, 'true');

  player.earlyReady = 'earth';
  ui.showRoundStatus();
  assert.match(ui.readyStatus.textContent, /已聽牌（地聽）/u);
  player.passedWin = true;
  player.passedLegalWinSinceReady = true;
  ui.showRoundStatus();
  assert.match(ui.readyStatus.textContent, /已聽牌.*過水中/u);
  assert.doesNotMatch(ui.readyStatus.textContent, /[天地]聽/u);
});

test('only discards that preserve a legal winning wait can declare a closed or open 16-tile hand', () => {
  assert.deepEqual([...readyDiscardsFor(declareHand, []).keys()], [31, 33]);
  assert.deepEqual([...readyDiscardsFor(declareHand.filter(face => face !== 27), [[27, 27, 27]]).keys()], [31, 33]);
  assert.deepEqual(readyDiscardsFor(declareHand.slice(1), []), new Map());
  assert.deepEqual(readyDiscardsFor([0, 2, 4, 6, 8, 9, 11, 13, 15, 17, 18, 20, 22, 24, 26, 27, 31], []), new Map());
});

test('ready discard offers count unique wait faces and tied candidates without losing zero-copy waits', () => {
  const hand = twoWaits.concat(25);
  const counts = new Array(34).fill(0);
  counts[18] = counts[21] = 1;
  const sixCopies = { waits: [{ face: 18, remaining: 3 }, { face: 21, remaining: 3 }], count: 6, kinds: 2 };
  assert.deepEqual(readyDiscardsFor(hand, [], counts).get(25), sixCopies);
  const duplicates = readyDiscardsFor(twoWaits.concat(0), [], counts);
  assert.deepEqual(duplicates.get(0), sixCopies);
  assert.equal([...duplicates.keys()].filter(face => face === 0).length, 1);
  const ties = readyDiscardsFor(declareHand, []);
  assert.equal(ties.get(31).count, 3);
  assert.equal(ties.get(33).count, 3);
  assert.deepEqual(readyDiscardsFor(twoWaits.concat(18), []).get(18), {
    waits: [{ face: 18, remaining: 3 }, { face: 21, remaining: 4 }], count: 7, kinds: 2,
  });

  counts[18] = counts[21] = 4;
  assert.deepEqual(readyDiscardsFor(hand, [], counts).get(25), {
    waits: [{ face: 18, remaining: 0 }, { face: 21, remaining: 0 }], count: 0, kinds: 2,
  });
});

test('public remaining counts deduplicate a claimed tile and cannot inspect concealed draws or the wall', () => {
  const { player } = playerFixture(twoWaits.concat(25));
  const claimed = new Element(18);
  const concealed = Array.from({ length: 4 }, () => new Element(21));
  concealed.forEach(tile => tile.conceal());
  // The current engine also keeps a placeholder for a concealed kong in discard history.
  concealed[0].exception = CLAIM.KONG;
  const opponent = (discards, locked) => ({ discards, locked,
    get tiles() { assert.fail('opponent concealed tiles must stay inaccessible'); },
    getTileFaces() { assert.fail('opponent concealed faces must stay inaccessible'); },
    getDisclosure() { assert.fail('full opponent state must stay inaccessible'); },
  });
  player.game = {
    players: [player, opponent([claimed], []), opponent([], [[claimed, new Element(18), new Element(18)]]),
      opponent([concealed[0]], [concealed])],
    get wall() { assert.fail('future wall must stay inaccessible'); },
  };

  assert.deepEqual(player.readyDiscardsFor().get(25), {
    waits: [{ face: 18, remaining: 1 }, { face: 21, remaining: 4 }], count: 5, kinds: 2,
  });
  player.game.players[1].discards.push(new Element(18));
  assert.deepEqual(player.readyDiscardsFor().get(25), {
    waits: [{ face: 18, remaining: 0 }, { face: 21, remaining: 4 }], count: 4, kinds: 2,
  });
  player.blockedDiscards.add(25);
  assert.equal(player.readyDiscardsFor().has(25), false);
});

test('declared wait faces stay fixed as the selected discard and later copies become public', () => {
  const { player } = playerFixture(twoWaits.concat(18));
  player.ui = { showRoundStatus() {}, reset() {} };
  const opponent = { discards: [], locked: [] };
  player.discards = [];
  player.game = { players: [player, opponent] };

  assert.equal(player.declaredReadyWaits(), null);
  const offers = player.readyDiscardsFor();
  const selected = player.latest;
  player.discardHandler(discard => {
    assert.equal(discard, selected);
    player.tiles.pop();
    player.discards.push(discard);
  }, offers)(selected, true);
  const initiallyVisible = { waits: [{ face: 18, remaining: 3 }, { face: 21, remaining: 4 }], count: 7, kinds: 2 };
  assert.deepEqual(player.declaredReadyWaits(), initiallyVisible);
  offers.get(18).waits[0].face = 33;

  opponent.locked.push([selected, new Element(18), new Element(18)]);
  opponent.discards.push(...Array.from({ length: 4 }, () => new Element(21)));
  assert.deepEqual(player.declaredReadyWaits(), {
    waits: [{ face: 18, remaining: 1 }, { face: 21, remaining: 0 }], count: 1, kinds: 2,
  });
  player.tiles.push(new Element(18));
  assert.deepEqual(player.declaredReadyWaits(), {
    waits: [{ face: 18, remaining: 0 }, { face: 21, remaining: 0 }], count: 0, kinds: 2,
  });

  player.reset(0, 0, 2, 0);
  assert.equal(player.declaredReadyWaits(), null);
});

test('real chow notifications update declared waits for newly shown tiles and never count a claimed discard twice', async t => {
  const originalSound = config.USE_SOUND;
  config.USE_SOUND = false;
  t.after(() => { config.USE_SOUND = originalSound; });
  for (const [face, type] of [[18, CLAIM.CHOW1], [19, CLAIM.CHOW2], [20, CLAIM.CHOW3]]) {
    const { player, ui } = playerFixture(twoWaits.concat(18));
    const discarder = new BotPlayer(1, true);
    const caller = new BotPlayer(2, true);
    const game = new Game([player, discarder, caller]);
    Object.assign(game, { currentPlayerId: 1, hand: 1, counter: 1 });
    player.game = game;
    player.discards = [];
    player.tracker.seen = () => {};
    const banks = Array.from({ length: 3 }, () => Object.assign(new Element(), {
      querySelector: () => null, querySelectorAll: () => [],
    }));
    Object.assign(ui, { id: 0, playerbanks: banks, discards: new Element(),
      activate() {}, announceTableAction() {}, renderClaimAnnouncement() {} });

    // Our declared discard of 1-dot is already in the river. The 1-dot wait still has three unseen copies.
    player.discardHandler(discard => {
      player.tiles.pop();
      player.discards.push(discard);
      ui.discards.appendChild(new Element(discard.getTileFace()));
    }, player.readyDiscardsFor())(player.latest, true);
    const earlierDiscard = ui.discards.lastChild;
    assert.deepEqual(shownWaits(ui), [['18', '×3'], ['21', '×4']]);

    discarder.append(face);
    [18, 19, 20].filter(candidate => candidate !== face).forEach(candidate => caller.append(candidate));
    discarder.determineDiscard = (_, choose) => choose(discarder.latest);
    game.discard = await new Promise(resolve => discarder.getDiscard(game.wall.remaining, resolve));
    const claimed = game.discard;
    await game.processDiscard(discarder);
    assert.equal(ui.discards.lastChild.getTileFace(), face);
    assert.deepEqual(shownWaits(ui), [['18', face === 18 ? '×2' : '×3'], ['21', '×4']]);

    const reachedNextDiscard = new Error('chow completed before next discard');
    caller.getDiscard = () => { throw reachedNextDiscard; };
    await assert.rejects(game.play({ p: caller.id, claimtype: type }), error => error === reachedNextDiscard);
    assert.equal(caller.locked[0][0], claimed);
    assert.deepEqual(ui.discards.children, [earlierDiscard]);
    assert.deepEqual(banks[caller.id].children.filter(tile => tile.getTileFace() >= 0)
      .map(tile => tile.getTileFace()).sort((a, b) => a - b), [18, 19, 20]);
    assert.deepEqual(shownWaits(ui), [['18', '×2'], ['21', '×4']]);
    assert.equal(ui.readyWaitsTiles.children[0].getAttribute('aria-label'), '1筒，未見 2 張');
  }
});

test('the visible listening selection filters tiles, commits the clicked tile without hover and locks exact tile identity', () => {
  const { player, ui, tiles } = playerFixture(declareHand);
  const outcomes = [];
  const candidates = readyDiscardsFor(declareHand, []);
  ui.listenForDiscard(player.discardHandler(tile => outcomes.push(tile), candidates), undefined, undefined, { readyDiscards: candidates });
  assert.equal(ui.readyButton.textContent, '聽牌');
  assert.equal(ui.currentTile, tiles.at(-1));
  ui.readyButton.click();
  assert.equal(ui.readyButton.attributes.get('aria-pressed'), 'true');
  assert.equal(ui.readyWaits.dataset.mode, 'preview');
  assert.deepEqual(shownWaits(ui), [['31', '×3']]);
  assert.equal(tiles[0].marked.has('selectable'), false);
  tiles[0].click();
  assert.deepEqual(outcomes, []);

  const declaredDiscard = tiles.at(-2);
  assert.notEqual(declaredDiscard, ui.currentTile);
  declaredDiscard.click();
  assert.deepEqual(outcomes, [declaredDiscard]);
  assert.equal(player.declaredReady, true);
  assert.equal(ui.readyButton.hidden, true);
  assert.equal(ui.readyWaits.dataset.mode, 'declared');
  assert.deepEqual(shownWaits(ui), [['33', '×3']]);
  assert.match(ui.readyStatus.textContent, /已聽牌/u);

  const drawn = new Element(27);
  player.tiles = tiles.filter(tile => tile !== declaredDiscard).concat(drawn);
  player.latest = drawn;
  const next = player.discardHandler(tile => outcomes.push(tile));
  ui.listenForDiscard(next, undefined, undefined, { skipWinPrompt: true });
  assert.deepEqual(ui.discardTiles, [drawn]);
  const olderCopy = tiles.find(tile => tile.face === 27);
  assert(readyBadge(drawn));
  assert.equal(readyBadge(olderCopy), undefined);
  olderCopy.click();
  next(olderCopy);
  assert.deepEqual(outcomes, [declaredDiscard]);
  drawn.click();
  assert.deepEqual(outcomes, [declaredDiscard, drawn]);
  ui.reset = () => {};
  player.reset(0, 0, 2, 0);
  assert.equal(player.declaredReady, false);
  assert.equal(player.declaredReadyWaits(), null);
  assert.equal(player.passedWin, false);
});

test('a normal click selects the clicked face instead of the previously highlighted face', () => {
  const { player, ui, tiles } = playerFixture(declareHand);
  let discarded;
  ui.listenForDiscard(player.discardHandler(tile => { discarded = tile; }));
  assert.equal(ui.currentTile, tiles.at(-1));
  tiles[0].click();
  assert.equal(discarded, tiles[0]);
  assert.equal(player.declaredReady, false);
});

test('ordinary rack navigation previews existing wait offers only after player interaction', () => {
  const { player, ui, tiles } = playerFixture(declareHand);
  const [green, white] = tiles.slice(-2);
  const outcomes = [];
  ui.listenForDiscard(player.discardHandler(tile => outcomes.push(tile)));
  assert.equal(ui.currentTile, white);
  assert.equal(ui.readyWaits.hidden, true);
  assert.equal(white.getAttribute('tabindex'), '-1');

  white.dispatchEvent(new Event('mouseover'));
  assert.equal(ui.readyWaits.dataset.mode, 'preview');
  assert.deepEqual(shownWaits(ui), [['31', '×3']]);
  tiles[0].dispatchEvent(new Event('mouseover'));
  assert.equal(ui.readyWaits.hidden, true);
  green.dispatchEvent(new Event('focus'));
  assert.deepEqual(shownWaits(ui), [['33', '×3']]);
  ui.el.dispatchEvent(Object.assign(new Event('focusout'), { relatedTarget: white }));
  assert.equal(ui.readyWaits.hidden, false);
  ui.el.dispatchEvent(Object.assign(new Event('focusout'), { relatedTarget: board }));
  assert.equal(ui.readyWaits.hidden, true);

  const key = keyCode => document.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { keyCode }));
  key(35);
  assert.deepEqual(shownWaits(ui), [['31', '×3']]);
  key(36);
  assert.equal(ui.readyWaits.hidden, true);
  green.dispatchEvent(new Event('mouseover'));
  ui.el.dispatchEvent(new Event('mouseleave'));
  assert.equal(ui.readyWaits.hidden, true);
  green.dispatchEvent(new Event('mouseover'));
  ui.el.dispatchEvent(new Event('mouseover'));
  assert.equal(ui.readyWaits.hidden, true);
  assert.deepEqual(outcomes, []);

  green.dispatchEvent(new Event('mouseover'));
  green.click();
  assert.deepEqual(outcomes, [green]);
  assert.equal(player.declaredReady, false);
  assert.equal(ui.readyWaits.hidden, true);
  assert.equal(white.getAttribute('tabindex'), null);
});

test('every eligible ready discard shows its remaining count and all maximum ties before and during keyboard selection', () => {
  const { player, ui, tiles } = playerFixture(declareHand);
  const offers = readyDiscardsFor(declareHand, []);
  const blocked = tiles[0];
  offers.set(blocked.face, { waits: [{ face: 1, remaining: 4 }], count: 4, kinds: 1 });
  player.blockedDiscards.add(blocked.face);
  const [green, white] = tiles.slice(-2);
  green.setAttribute('title', 'Original title');
  const outcomes = [];
  const showOffers = () => ui.listenForDiscard(player.discardHandler(tile => outcomes.push(tile), offers),
    undefined, undefined, { readyDiscards: offers });
  const badge = readyBadge;

  showOffers();
  assert.equal(badge(blocked), undefined);
  assert.equal(badge(tiles[6]), undefined);
  assert.deepEqual([green, white].map(tile => badge(tile).textContent), ['3張', '3張']);
  assert([green, white].every(tile => badge(tile).dataset.best === 'true'));
  assert.match(badge(green).getAttribute('aria-label'), /打 發 後可聽 白 3 張，1 種，未見 3 張，最多/u);
  assert.equal(green.getAttribute('title'), 'Original title');
  assert.match(ui.readyStatus.textContent, /最多 3 張/u);

  ui.readyButton.click();
  assert.deepEqual(ui.discardTiles, [green, white]);
  assert.equal(ui.readyWaits.dataset.mode, 'preview');
  assert.deepEqual(shownWaits(ui), [['31', '×3']]);
  green.dispatchEvent(new Event('mouseover'));
  assert.deepEqual(shownWaits(ui), [['33', '×3']]);
  ui.el.dispatchEvent(new Event('mouseleave'));
  assert.deepEqual(shownWaits(ui), [['33', '×3']]);
  assert.deepEqual(outcomes, []);
  assert.equal(badge(tiles[6]), undefined);
  assert.equal(badge(green).textContent, '3張');
  ui.readyButton.click();
  assert.equal(ui.readyWaits.hidden, true);
  assert.equal(badge(green).textContent, '3張');
  assert.equal(green.children.length, 1);
  ui.readyButton.click();

  const key = (type, keyCode) => document.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { keyCode }));
  key('keydown', 36);
  assert.equal(ui.currentTile, green);
  assert.deepEqual(shownWaits(ui), [['33', '×3']]);
  assert.deepEqual(outcomes, []);
  key('keydown', 13);
  key('keyup', 13);
  assert.deepEqual(outcomes, [green]);
  assert.equal(player.declaredReady, true);
  assert([green, white].every(tile => !badge(tile)));
  assert.equal(green.getAttribute('title'), 'Original title');
  assert.doesNotMatch(ui.readyStatus.textContent, /最多/u);
});

test('touch previews different wait faces and confirms one discard on a deliberate second tap', t => {
  const { player, ui, tiles } = playerFixture(declareHand);
  const [green, white] = tiles.slice(-2);
  const opponent = { discards: [], locked: [] };
  player.discards = [];
  player.game = { players: [player, opponent] };
  const outcomes = [];
  const offers = player.readyDiscardsFor();
  ui.listenForDiscard(player.discardHandler(tile => {
    outcomes.push(tile);
    player.tiles = player.tiles.filter(member => member !== tile);
    player.discards.push(tile);
  }, offers), undefined, undefined, { readyDiscards: offers });
  ui.readyButton.click();
  const tap = tile => {
    tile.dispatchEvent(new Event('touchstart'));
    tile.click();
  };
  tap(white);
  assert.deepEqual(outcomes, []);
  assert.match(ui.readyStatus.textContent, /再點一次/u);
  tap(green);
  assert.deepEqual(shownWaits(ui), [['33', '×3']]);
  assert.deepEqual(outcomes, []);
  tap(green);
  assert.deepEqual(outcomes, [green]);
  assert.equal(ui.readyWaits.dataset.mode, 'declared');
  assert.equal(ui.readyWaitsLabel.textContent, '聽');

  t.mock.method(ClientUIMaster.prototype, 'playerDiscarded', () => {});
  opponent.discards.push(new Element(33));
  ui.playerDiscarded(opponent, 33, 3);
  assert.deepEqual(shownWaits(ui), [['33', '×2']]);
  ui.clearDiscardInteraction();
  assert.equal(ui.readyWaits.hidden, false);
  t.mock.method(ClientUIMaster.prototype, 'endOfHand', () => {});
  ui.endOfHand([]);
  assert.equal(ui.readyWaits.hidden, true);
  assert.deepEqual(shownWaits(ui), []);

  t.mock.method(ClientUIMaster.prototype, 'reset', () => {});
  player.reset(0, 0, 2, 0);
  assert.equal(ui.readyWaits.hidden, true);
  assert.deepEqual(shownWaits(ui), []);
});

test('ordinary discards show only real positive waits and the picker distinguishes a dead wait', t => {
  const { player, ui, tiles } = playerFixture(declareHand);
  const duplicates = tiles.filter(tile => tile.face === 27);
  const dead = tiles.at(-1);
  const blocked = tiles[0];
  player.blockedDiscards.add(blocked.face);
  const offers = new Map([
    [duplicates[0].face, { waits: [{ face: 32, remaining: 4 }], count: 4, kinds: 1 }],
    [dead.face, { waits: [{ face: 31, remaining: 0 }], count: 0, kinds: 1 }],
  ]);
  const previous = config.SHOW_BOT_SUGGESTION;
  config.SHOW_BOT_SUGGESTION = false;
  t.after(() => { config.SHOW_BOT_SUGGESTION = previous; });
  ui.listenForDiscard(() => assert.fail('seat change did not select a tile'), [dead], undefined, { readyDiscards: offers });

  assert.equal(ui.discardTiles.length, tiles.length - 1);
  assert.equal(ui.readyBadges.length, 3);
  assert.equal(readyBadge(blocked), undefined);
  assert.equal(readyBadge(dead), undefined);
  assert.equal(readyBadge(tiles[6]), undefined);
  assert.equal(duplicates.length, 3);
  for (const tile of duplicates) {
    assert.equal(readyBadge(tile).textContent, '4張');
    assert.equal(readyBadge(tile).dataset.waitState, 'live');
    assert.match(readyBadge(tile).getAttribute('aria-label'), /可聽 中 4 張/u);
    assert.equal(tile.getAttribute('title'), null);
    assert.equal(readyBadge(tile).dataset.best, 'true');
  }
  ui.readyButton.click();
  assert.equal(readyBadge(dead).textContent, '0張');
  assert.equal(readyBadge(dead).dataset.waitState, 'exhausted');
  assert.match(readyBadge(dead).getAttribute('aria-label'), /可聽 發 0 張.*等牌已全數可見/u);
  assert.equal(readyBadge(dead).dataset.best, undefined);
  assert.match(ui.readyStatus.textContent, /最多 4 張/u);
  duplicates[1].dispatchEvent(new Event('mouseover'));
  assert.equal(ui.currentTile, duplicates[1]);
  assert(duplicates[1].marked.has('highlight'));
  assert.equal(readyBadge(duplicates[1]).textContent, '4張');
  ui.readyButton.click();
  assert.equal(readyBadge(dead), undefined);

  const activate = t.mock.method(ClientUIMaster.prototype, 'activate', () => {});
  ui.activate(1);
  assert.equal(activate.mock.callCount(), 1);
  assert.equal(tiles.filter(readyBadge).length, 0);
  assert.equal(ui.discardTiles.length, 0);
});

test('an unready rack or a declared fallback without a real offer never displays placeholder counts', () => {
  const faces = [0, 2, 4, 6, 8, 9, 11, 13, 15, 17, 18, 20, 22, 24, 26, 27, 31];
  const { player, ui, tiles } = playerFixture(faces);
  const resolve = () => assert.fail('rendering does not select a tile');
  ui.listenForDiscard(resolve);
  assert.equal(ui.discardTiles.length, tiles.length);
  assert.equal(tiles.filter(readyBadge).length, 0);
  assert.equal(ui.readyButton.hidden, true);
  player.declaredReady = true;
  ui.listenForDiscard(resolve, undefined, undefined, { readyDiscards: new Map() });
  assert.deepEqual(ui.discardTiles, [player.latest]);
  assert.equal(tiles.filter(readyBadge).length, 0);
});

test('聽牌 waits for an explicit physical tile even with one eligible face', () => {
  for (const { hand, face, copyCount } of [
    { hand: declareHand, face: 31, copyCount: 1 },
    { hand: twoWaits.concat(0), face: 0, copyCount: 2 },
  ]) {
    const { player, ui, tiles } = playerFixture(hand);
    const copies = tiles.filter(tile => tile.face === face);
    assert.equal(copies.length, copyCount);
    const eligible = readyDiscardsFor(hand, []).get(face);
    assert(eligible);
    const offers = new Map([[face, eligible]]);
    const ineligible = tiles.find(tile => tile.face !== face);
    const outcomes = [];
    ui.listenForDiscard(player.discardHandler(tile => {
      assert.equal(tiles.filter(readyBadge).length, 0);
      assert.equal(ui.readyButton.hidden, true);
      assert.doesNotMatch(ui.readyStatus.textContent, /最多/u);
      outcomes.push(tile);
    }, offers), undefined, undefined, { readyDiscards: offers });
    assert.equal(ui.readyButton.textContent, '聽牌');
    assert(copies.every(tile => readyBadge(tile).textContent === `${eligible.count}張`));
    ui.readyButton.click();
    assert.equal(ui.readyButton.textContent, '取消聽牌');
    assert.deepEqual(ui.discardTiles, copies);
    assert.match(ui.readyStatus.textContent, /選一張有標記的牌/u);
    ineligible.click();
    assert.deepEqual(outcomes, []);
    assert.equal(player.declaredReady, false);

    ui.readyButton.click();
    assert.equal(ui.readyButton.textContent, '聽牌');
    assert.deepEqual(ui.discardTiles, tiles);
    assert.deepEqual(outcomes, []);
    assert.equal(player.declaredReady, false);

    ui.readyButton.click();
    const chosen = copies[0];
    if (copyCount > 1) assert.notEqual(chosen, player.latest);
    chosen.click();
    chosen.click();
    assert.deepEqual(outcomes, [chosen]);
    assert.equal(player.declaredReady, true);
    assert.deepEqual(player.declaredReadyWaits(), eligible);
  }
});

test('a declared-ready self-draw prompt explicitly offers both 自摸 and 過', t => {
  const { player, ui } = playerFixture(completeSets.concat(31, 31));
  player.declaredReady = true;
  let prompt;
  t.mock.method(modal, 'choiceInput', (label, options, choose) => { prompt = { label, options, choose }; });
  let wins = 0;
  let passes = 0;
  ui.askForWinConfirmation(() => { wins++; }, () => { passes++; });
  assert.equal(prompt.label, '是否宣告自摸？');
  assert.deepEqual(prompt.options.map(option => option.label), ['自摸', '過']);
  prompt.choose(prompt.options[1].value);
  assert.equal(player.passedWin, true);
  assert.equal(passes, 1);
  assert.equal(wins, 0);
  ui.askForWinConfirmation(() => { wins++; }, () => { passes++; });
  prompt.choose(prompt.options[0].value);
  assert.equal(wins, 1);
  assert.equal(player.selfdraw, true);
  assert.equal(passes, 1);
});

test('an ordinary own-turn win distinguishes a self-drawn tile from a claim', t => {
  const { player, ui } = playerFixture(completeSets.concat(31, 31));
  let prompt;
  t.mock.method(modal, 'choiceInput', (label, options, choose) => { prompt = { label, options, choose }; });
  let wins = 0;
  ui.askForWinConfirmation(() => { wins++; }, () => {});
  assert.equal(prompt.label, '是否宣告自摸？');
  assert.equal(prompt.options[0].label, '自摸');
  prompt.choose(prompt.options[0].value);
  assert.equal(player.selfdraw, true);

  player.lastClaim = { claimtype: CLAIM.PUNG };
  ui.askForWinConfirmation(() => { wins++; }, () => {});
  assert.equal(prompt.label, '是否宣告胡牌？');
  assert.equal(prompt.options[0].label, '胡');
  prompt.choose(prompt.options[0].value);
  assert.equal(player.selfdraw, false);
  assert.equal(wins, 2);
});

test('the own-turn kong panel waits, returns, then locks a drawn concealed kong', t => {
  const { player, ui, tiles } = playerFixture(completeSets.concat(29, 27));
  const kong = tiles.filter(tile => tile.face === 27);
  const discarded = [];
  ui.remove = () => {};
  ui.lockClaim = () => {};
  let prompt;
  t.mock.method(ui, 'makeClaimPanel', () => ({ remove() {} }));
  t.mock.method(ui, 'renderClaimButtons', (_panel, label, options) => {
    prompt = { label, options };
    return options.map(() => ({ focus() {} }));
  });
  const choose = label => prompt.options.find(option => option.label === label).select();
  ui.listenForDiscard(player.discardHandler(tile => discarded.push(tile)));
  assert.deepEqual(prompt.options.map(option => option.label), ['吃', '碰', '槓', '胡', '過']);
  assert.deepEqual(discarded, []);
  assert.deepEqual(player.locked, []);

  choose('槓');
  assert.equal(prompt.label, '選擇要槓的牌');
  assert.deepEqual(prompt.options.map(option => option.label), ['暗槓 東', '返回', '過']);
  choose('返回');
  assert.deepEqual(player.locked, []);
  assert.deepEqual(discarded, []);

  choose('槓');
  choose('暗槓 東');
  assert.deepEqual(player.locked, [kong]);
  assert(!player.tiles.some(tile => kong.includes(tile)));
  assert(kong.every(tile => tile.marked.has('locked') && tile.marked.has('concealed')));
  assert.equal(discarded[0].exception, CLAIM.KONG);
  assert.equal(ui.ownKongPanel, null);
});

test('an added own-turn kong requires a remaining supplement and an unrestricted hand', () => {
  const { player, tiles } = playerFixture([32, 33]);
  player.locked = [Array.from({ length: 3 }, () => new Element(33))];
  assert.deepEqual(player.ownKongOptions(), [{ face: 33, tiles: [tiles[1]], concealed: false }]);
  player.blockedDiscards.add(32);
  assert.deepEqual(player.ownKongOptions(), []);
  player.blockedDiscards.clear();
  player.game = { wall: { remaining: 0 } };
  assert.deepEqual(player.ownKongOptions(), []);
  player.game.wall.remaining = 10;
  player.declaredReady = true;
  assert.deepEqual(player.ownKongOptions(), []);
});

test('passing a legal win blocks discard wins and self-draw until a nonwinning discard', t => {
  const { player, ui } = playerFixture(completeSets.concat(31, 31));
  let prompt;
  t.mock.method(modal, 'choiceInput', (label, options, choose, cancel) => { prompt = { label, options, choose, cancel }; });
  const discarded = [];
  const listen = () => ui.listenForDiscard(player.discardHandler(tile => discarded.push(tile)));
  listen();
  assert.equal(prompt.label, '是否宣告自摸？');
  assert.equal(prompt.cancel, undefined);
  assert.equal(player.tiles.filter(readyBadge).length, 0);
  prompt.choose('');
  assert.equal(player.passedWin, true);
  assert.equal(player.canWinOnOwnTurn(), false);
  assert.equal(player.canWinOnDiscard(new Element(31)), false);
  assert.equal(player.tiles.filter(readyBadge).length, player.tiles.length);
  assert.match(readyBadge(player.latest).getAttribute('aria-label'), /打 發 後可聽 發 2 張/u);
  player.latest.click();
  assert.equal(player.tiles.filter(readyBadge).length, 0);
  assert.equal(player.passedWin, true);
  assert.equal(discarded.length, 1);

  const now = new Element(33);
  player.tiles = player.tiles.slice(0, -1).concat(now);
  player.latest = now;
  listen();
  now.click();
  assert.equal(player.passedWin, false);
  assert.equal(discarded.length, 2);
  player.tiles.pop();
  assert.equal(player.canWinOnDiscard(new Element(31)), true);
});

test('passing an ordinary meld does not trigger 過水 and 胡 remains available after declaration', t => {
  const { player, ui } = playerFixture(completeSets.concat(31));
  const winningTile = new Element(31);
  const ordinaryTile = new Element(0);
  const ignore = { claimtype: CLAIM.IGNORE };
  const win = { claimtype: CLAIM.WIN, wintype: CLAIM.PAIR };
  t.mock.method(BotPlayer.prototype, 'determineClaim', (_pid, _tile, _remaining, resolve) => resolve(ignore));
  const claim = (tile, selection) => {
    ui.listenForClaim = (_pid, _tile, _suggestion, resolve) => resolve(selection);
    let chosen;
    player.determineClaim(1, tile, 20, value => { chosen = value; }, () => {}, null, new Set());
    return chosen;
  };
  assert.deepEqual(claim(ordinaryTile, ignore), ignore);
  assert.equal(player.passedWin, false);
  player.declaredReady = true;
  assert.deepEqual(claim(ordinaryTile, { claimtype: CLAIM.KONG }), ignore);
  assert.deepEqual(claim(winningTile, win), win);
  assert.equal(player.passedWin, false);
  assert.deepEqual(claim(winningTile, ignore), ignore);
  assert.equal(player.passedWin, true);
  assert.deepEqual(claim(winningTile, win), ignore);
});

test('a declared-ready winner receives one extra tai through Taiwan settlement scoring', () => {
  const scoring = new TaiwanClassical();
  const disclosure = { winner: true, selfdraw: false, wind: 1, concealed: completeSets.concat(31, 31), locked: [], bonus: [] };
  const baseline = scoring.scoreTiles(disclosure, 0, 0, 15);
  const declared = scoring.scoreTiles({ ...disclosure, declaredReady: true }, 0, 0, 15);
  assert.equal(declared.tai, baseline.tai + 1);
  assert.equal(declared.total, baseline.total + config.TAI_SCORE);
  assert.deepEqual(declared.log.filter(line => line.includes('宣告聽牌')), ['1 台 宣告聽牌']);
});

test('shanten values a two-sided shape in a four-through-eight run', async () => {
  const { standardHandProgress } = await import('../src/js/core/algorithm/tiles-needed.js');
  const end = standardHandProgress([22, 23, 24, 25, 27, 27, 33], 3);
  const middle = standardHandProgress([21, 22, 23, 25, 27, 27, 33], 3);
  assert.equal(end.shanten, middle.shanten);
  assert.ok(end.twoSided > middle.twoSided);
});

test('bot prefers reaching ready after a pung over a lower keep score', () => {
  const faces = [3, 4, 22, 23, 24, 25, 27, 27];
  const tiles = faces.map(face => new Element(face));
  const bot = Object.assign(Object.create(BotPlayer.prototype), {
    wind: 1,
    windOfTheRound: 0,
    locked: [[2, 2, 2], [5, 5, 5], [28, 28, 28, 28]],
    getAvailableTiles: () => tiles,
    getTileFaces: () => faces,
    getSingleTileFromHand: face => tiles.find(tile => tile.getTileFace() === face),
    canDiscardTile: () => true,
    tracker: { get: () => 2 },
    personality: { deadTile: face => face === 3 ? 70 : 0 },
  });
  bot.determineDiscardCarefully(11, candidates => {
    const suggestedFaces = candidates.map(tile => tile.getTileFace());
    assert.ok(suggestedFaces.includes(25), 'discarding eight circles should be recommended');
    assert.ok(!suggestedFaces.includes(3), 'discarding four bamboo breaks ready');
  }, true);
});

test('bot prioritizes remaining winning copies over keep score and accepts a legal ron', async () => {
  const faces = [0, 1, 2, 5, 7];
  const tiles = faces.map(face => new Element(face));
  const bot = Object.assign(Object.create(BotPlayer.prototype), {
    id: 3,
    wind: 1,
    windOfTheRound: 0,
    locked: [[9, 9, 9], [10, 10, 10], [11, 11, 11], [28, 28, 28, 28]]
      .map(group => group.map(face => new Element(face))),
    getAvailableTiles: () => tiles,
    getTileFaces: () => faces,
    getSingleTileFromHand: face => tiles.find(tile => tile.getTileFace() === face),
    canDiscardTile: () => true,
    tracker: { get: face => face === 7 ? 3 : 1 },
    personality: { deadTile: face => face === 7 ? 1 : face === 5 ? 100 : 0,
      determineWhetherToWin: () => false },
  });
  bot.determineDiscardCarefully(11, candidates => {
    assert.deepEqual(candidates.map(tile => tile.getTileFace()), [5]);
  }, true);
  const { tilesNeeded } = await import('../src/js/core/algorithm/tiles-needed.js');
  const waitingHand = [0, 1, 27, 27];
  bot.getTileFaces = () => waitingHand.slice();
  bot.tilesNeeded = () => tilesNeeded(waitingHand, bot.locked);
  bot.markWaiting = () => {};
  await bot.determineClaim(0, new Element(2), 11, claim => {
    assert.equal(claim.claimtype, CLAIM.WIN);
  }, undefined, undefined, new Set());
});

test('bot accepts a legal chow or pung that immediately opens a live wait', async () => {
  const { tilesNeeded } = await import('../src/js/core/algorithm/tiles-needed.js');
  for (const [shape, claimtype] of [[[1, 2], CLAIM.CHOW1], [[0, 0], CLAIM.PUNG]]) {
    const hand = [...shape, 9, 10, 11, 27, 31];
    const bot = Object.assign(Object.create(BotPlayer.prototype), {
      id: 1,
      locked: [[28, 28, 28], [29, 29, 29], [30, 30, 30]],
      getTileFaces: () => hand.slice(),
      tilesNeeded: () => tilesNeeded(hand, bot.locked),
      tracker: { get: () => 2 },
      personality: { want: () => false },
    });
    await bot.determineClaim(0, new Element(0), 20, claim => {
      assert.equal(claim.claimtype, claimtype);
    }, undefined, undefined, new Set([claimtype]));
  }
});

test('bot passes a legal chow when it only exposes a finished sequence', async () => {
  const { tilesNeeded } = await import('../src/js/core/algorithm/tiles-needed.js');
  const hand = [0, 1, 2, 9, 12, 27, 31];
  const bot = Object.assign(Object.create(BotPlayer.prototype), {
    id: 1,
    locked: [[28, 28, 28], [29, 29, 29], [30, 30, 30]],
    getTileFaces: () => hand.slice(),
    tilesNeeded: () => tilesNeeded(hand, bot.locked),
    tracker: { get: () => 2 },
    personality: { want: () => true },
  });
  await bot.determineClaim(0, new Element(0), 20, claim => {
    assert.equal(claim.claimtype, CLAIM.IGNORE);
  }, undefined, undefined, new Set([CLAIM.CHOW1]));
});

test('a ready opponent breaks an equal wait-copy tie in favor of two characters over three', () => {
  const faces = [33, 11, 33, 3, 11, 4, 2, 10];
  const tiles = faces.map(face => new Element(face));
  const bot = Object.assign(Object.create(BotPlayer.prototype), {
    id: 1,
    locked: [[3, 2, 1], [17, 16, 15], [22, 24, 23]],
    game: { players: [{ id: 3, declaredReady: true, discards: [new Element(9)] }] },
    getTileFaces: () => faces,
    getAvailableTiles: () => tiles,
    getSingleTileFromHand: face => tiles.find(tile => tile.getTileFace() === face),
    canDiscardTile: () => true,
    tracker: { get: face => face === 9 ? 1 : face === 12 ? 3 : 2 },
    personality: { deadTile: () => 0 },
  });
  bot.determineDiscardCarefully(14, candidates => {
    assert.deepEqual(candidates.map(tile => tile.getTileFace()), [10]);
  }, true);
});

test('public safety breaks a tie between identical waits and risk', () => {
  const faces = [33, 11, 33, 3, 11, 4, 2, 10];
  const tiles = faces.map(face => new Element(face));
  const remaining = face => face === 9 ? 1 : face === 12 ? 3 : 2;
  const bot = Object.assign(Object.create(BotPlayer.prototype), {
    id: 1,
    locked: [[3, 2, 1], [17, 16, 15], [22, 24, 23]],
    game: { players: [{ declaredReady: true, unwonDiscardsAfterReady: new Set([11]) }] },
    getTileFaces: () => faces,
    getAvailableTiles: () => tiles,
    getSingleTileFromHand: face => tiles.find(tile => tile.face === face),
    canDiscardTile: () => true,
    tracker: { get: remaining },
    personality: { deadTile: () => 0 },
    estimateReadyOpponentRisk: () => 3,
  });
  bot.determineDiscardCarefully(14, candidates => {
    assert.deepEqual(candidates.map(tile => tile.face), [11]);
  }, true);
});

test('automatic discards can give up one winning copy to reduce danger', () => {
  const faces = [33, 11, 33, 3, 11, 4, 2, 10];
  const tiles = faces.map(face => new Element(face));
  const locked = [[3, 2, 1], [17, 16, 15], [22, 24, 23]];
  const remaining = face => face === 9 ? 1 : face === 12 ? 4 : 2;
  const wins = readyDiscardsFor(faces, locked, Array.from({ length: 34 }, (_, face) => 4 - remaining(face)));
  assert.equal(wins.get(11).count, wins.get(10).count + 1);
  const bot = Object.assign(Object.create(BotPlayer.prototype), {
    id: 1,
    locked,
    game: { players: [{ id: 3, declaredReady: true }] },
    getTileFaces: () => faces,
    getAvailableTiles: () => tiles,
    getSingleTileFromHand: face => tiles.find(tile => tile.getTileFace() === face),
    canDiscardTile: () => true,
    tracker: { get: remaining },
    personality: { deadTile: () => 0 },
    estimateReadyOpponentRisk: face => face === 11 ? 3 : 0,
  });
  bot.determineDiscardCarefully(14, candidates => {
    assert.deepEqual(candidates.map(tile => tile.getTileFace()), [10]);
  }, true);
});

test('the recorded seven bamboo deal-in can be avoided while still one away from ready', () => {
  const faces = [5, 27, 1, 27, 21, 2, 3, 22, 0, 6, 3];
  const tiles = faces.map(face => new Element(face));
  const unseenCopies = [3, 0, 3, 1, 2, 2, 1, 2, 3, 2, 2, 1, 2, 0, 2, 1, 4, 2, 1, 3, 4, 2, 2, 1, 1, 2, 4, 2, 1, 3, 3, 0, 1, 0];
  const publicDiscards = [[23, 32, 14, 22, 4, 11, 19, 28], [28, 17, 15, 31, 23, 9, 3, 28, 1, 4, 10, 13]];
  let logged;
  const bot = Object.assign(Object.create(BotPlayer.prototype), {
    id: 3,
    locked: [[23, 25, 24], [4, 6, 5]],
    game: {
      players: publicDiscards.map(faces => ({ declaredReady: true, discards: faces.map(face => new Element(face)) })),
      recordBotDiscardDecision: (_, decision) => { logged = decision; },
    },
    getTileFaces: () => faces,
    getAvailableTiles: () => tiles,
    getSingleTileFromHand: face => tiles.find(tile => tile.face === face),
    canDiscardTile: () => true,
    tracker: { get: face => unseenCopies[face] },
    personality: { deadTile: () => 0 },
  });
  bot.determineDiscardCarefully(20, pick => assert.ok([0, 27].includes(pick.face)), false);
  const east = logged.candidates.find(candidate => candidate.tile === 27);
  const sevenBamboo = logged.candidates.find(candidate => candidate.tile === 6);
  assert.equal(east.shanten, sevenBamboo.shanten);
  assert.equal(east.improvingCopies, sevenBamboo.improvingCopies - 1);
  assert.ok(east.adjustedImprovementScore > sevenBamboo.adjustedImprovementScore);
});

test('public river weakens only the associated two-sided wait', () => {
  const bot = Object.assign(Object.create(BotPlayer.prototype), {
    tracker: { get: () => 3 },
  });
  const empty = { discards: [] };
  const oppositeEnd = { discards: [new Element(21)] };
  const unrelated = { discards: [new Element(20)] };
  const score = bot.estimateReadyOpponentRisk(24, [empty]);
  assert.equal(score, 11);
  assert.equal(bot.estimateReadyOpponentRisk(24, [oppositeEnd]), score - 1.5);
  assert.equal(bot.estimateReadyOpponentRisk(24, [unrelated]), score);
  assert.equal(bot.estimateReadyOpponentRisk(24, [oppositeEnd, empty]), score + (score - 1.5) * 0.5);
});

test('an unclaimed discard after ready discounts only the relevant opponent and shape', () => {
  const bot = Object.assign(Object.create(BotPlayer.prototype), {
    tracker: { get: () => 3 },
  });
  const unknown = { discards: [], unwonDiscardsAfterReady: new Set() };
  const direct = { discards: [], unwonDiscardsAfterReady: new Set([24]) };
  const otherEnd = { discards: [], unwonDiscardsAfterReady: new Set([21]) };
  const base = bot.estimateReadyOpponentRisk(24, [unknown]);
  assert.equal(bot.estimateReadyOpponentRisk(24, [direct]), base * 0.25);
  assert.equal(bot.estimateReadyOpponentRisk(24, [otherEnd]), base - 2.25);
  assert.equal(bot.estimateReadyOpponentRisk(24, [direct, unknown]), base + base * 0.125);
});

test('the three ready opponents in round eight favor four dots over three', () => {
  const faces = [15, 17, 21, 16, 23, 13, 12, 23, 20, 20, 11];
  const tiles = faces.map(face => new Element(face));
  const unseen = [3, 4, 4, 3, 2, 3, 1, 0, 4, 3, 3, 3, 2, 1, 3, 3, 1, 2, 2, 3, 1, 3, 4, 2, 3, 2, 1, 1, 0, 2, 2, 1, 1, 2];
  const rivers = [[27, 16, 30, 33, 4, 4, 6, 19, 14, 27], [30, 31, 6, 6, 7, 17, 33, 31, 28, 25, 16], [24, 29, 31, 32, 26, 13, 32, 7, 9]];
  let decision;
  const bot = Object.assign(Object.create(BotPlayer.prototype), {
    id: 3,
    locked: [[7, 7, 7], [28, 28, 28, 28]],
    game: {
      players: rivers.map(river => ({ declaredReady: true, discards: river.map(face => new Element(face)) })),
      recordBotDiscardDecision: (_, result) => { decision = result; },
    },
    getTileFaces: () => faces,
    getAvailableTiles: () => tiles,
    getSingleTileFromHand: face => tiles.find(tile => tile.face === face),
    canDiscardTile: () => true,
    tracker: { get: face => unseen[face] },
    personality: { deadTile: () => 0 },
  });
  bot.determineDiscardCarefully(20, pick => assert.equal(pick.face, 21), false);
  assert.equal(decision.candidates.find(candidate => candidate.tile === 21).waitCopies, 3);
  assert.equal(decision.candidates.find(candidate => candidate.tile === 20).waitCopies, 7);
});

test('bot discards isolated eight bamboo ahead of breaking a sequence at equal progress', t => {
  const previousMode = config.BOT_PLAY;
  config.BOT_PLAY = true;
  t.after(() => { config.BOT_PLAY = previousMode; });
  const faces = [0, 1, 2, 2, 2, 3, 7, 18, 19, 20, 21, 23, 23, 24];
  const tiles = faces.map(face => new Element(face));
  let decision;
  const bot = Object.assign(Object.create(BotPlayer.prototype), {
    id: 0,
    locked: [[14, 15, 16]],
    game: { players: [], recordBotDiscardDecision: (_, details) => { decision = details; } },
    getTileFaces: () => faces,
    getAvailableTiles: () => tiles,
    getSingleTileFromHand: face => tiles.find(tile => tile.face === face),
    canDiscardTile: () => true,
    tracker: { get: face => 4 - faces.filter(held => held === face).length },
    personality: { deadTile: () => 0 },
  });
  bot.determineDiscardCarefully(20, pick => assert.equal(pick.face, 7), true);
  assert.equal(decision.face, 7);
});

test('bot keeps a legal self-draw ahead of an available kong', async () => {
  const bot = Object.assign(Object.create(BotPlayer.prototype), {
    id: 2,
    canKongAfterClaim: () => true,
    tilesNeeded: () => ({ winner: true }),
    getTileFaces: () => [0, 0, 0, 0],
    lockClaim: () => assert.fail('a winning draw should not be converted into a kong'),
  });
  assert.equal(await bot.checkKong(0), false);
});

test('committed melds show a seat and action even with sound disabled', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const status = new Element();
  const ui = Object.assign(Object.create(ClientUIMaster.prototype), {
    gameBoard: { querySelector: () => status },
  });
  ui.announceTableAction('chow', 2);
  assert.equal(status.textContent, '電腦 2 · 吃牌');
  t.mock.timers.tick(1000);
  ui.announceTableAction('added-kong', 1);
  assert.equal(status.textContent, '電腦 1 · 補槓');
  t.mock.timers.tick(800);
  assert.equal(status.textContent, '電腦 1 · 補槓');
  t.mock.timers.tick(1000);
  assert.equal(status.textContent, '');
});

test('watch mode shows each confirmed meld beside the acting seat', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const previousMode = config.BOT_PLAY;
  config.BOT_PLAY = true;
  t.after(() => { config.BOT_PLAY = previousMode; });
  const announcements = [];
  const status = new Element();
  const ui = Object.assign(Object.create(ClientUIMaster.prototype), {
    gameBoard: { querySelector: () => status },
    renderClaimAnnouncement: (seat, label) => announcements.push([seat, label]),
  });
  ui.announceTableAction('chow', 0);
  ui.announceTableAction('pung', 1);
  ui.announceTableAction('exposed-kong', 2);
  ui.announceTableAction('concealed-kong', 3);
  ui.announceTableAction('added-kong', 0);
  ui.announceTableAction('ready', 2);
  assert.deepEqual(announcements, [[0, '吃牌'], [1, '碰牌'], [2, '明槓'], [3, '暗槓'], [0, '補槓'], [2, '聽牌']]);
});

test('the original player seat records its actual automatic discard only in watch mode', t => {
  const previousMode = config.BOT_PLAY;
  t.after(() => { config.BOT_PLAY = previousMode; });
  const faces = [0, 1, 2, 5, 7];
  const rack = faces.map(face => new Element(face));
  const events = [];
  const seat = Object.assign(Object.create(BotPlayer.prototype), {
    id: 0,
    locked: [[9, 9, 9], [10, 10, 10], [11, 11, 11], [28, 28, 28, 28]],
    game: { recordBotDiscardDecision: (id, details) => events.push({ id, ...details }) },
    tracker: { get: () => 2 },
    personality: { deadTile: () => 0 },
    getTileFaces: () => faces,
    getAvailableTiles: () => rack,
    getSingleTileFromHand: face => rack.find(tile => tile.getTileFace() === face),
    canDiscardTile: () => true,
  });
  config.BOT_PLAY = false;
  let suggestions;
  seat.determineDiscardCarefully(20, value => { suggestions = value; }, true);
  assert.equal(events.length, 0);
  config.BOT_PLAY = true;
  let choice;
  seat.determineDiscardCarefully(20, value => { choice = value; }, true);
  assert.equal(choice.getTileFace(), suggestions[0].getTileFace());
  assert.equal(events[0].id, 0);
  assert.equal(events[0].face, choice.getTileFace());
  assert.equal(events[0].candidates.length, faces.length);
  assert.ok(events[0].candidates.every(candidate => Number.isInteger(candidate.waitCopies)));
  assert.equal(seat.declaredReady, true);
  assert.ok(seat.declaredWaitFaces.length > 0);
  config.BOT_PLAY = false;
  const opponent = Object.assign(Object.create(BotPlayer.prototype), seat, {
    id: 1, declaredReady: false, declaredWaitFaces: null,
  });
  opponent.determineDiscardCarefully(20, value => { choice = value; }, false);
  assert.equal(opponent.declaredReady, true);
  assert.ok(opponent.declaredWaitFaces.length > 0);
  assert.equal(events.at(-1).id, 1);
});
