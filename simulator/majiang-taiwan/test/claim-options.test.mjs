import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";

class Element extends EventTarget {
  #textContent = "";
  attributes = new Map();
  children = [];
  classes = new Set();
  classList = {
    add: name => this.classes.add(name),
    remove: name => this.classes.delete(name),
    contains: name => this.classes.has(name),
  };
  dataset = {};
  style = {};

  constructor(tagName) {
    super();
    this.tagName = tagName;
  }

  get lastChild() {
    return this.children.at(-1);
  }

  get textContent() {
    return this.children.length ? this.children.map(child => child.textContent).join("") : this.#textContent;
  }

  set textContent(value) {
    this.#textContent = value;
    this.replaceChildren();
  }

  setAttribute(name, value) {
    this.attributes.set(name, value);
  }

  appendChild(child) {
    this.children.push(child);
    child.parentNode = this;
  }

  replaceChildren(...children) {
    for (const child of this.children.slice()) this.removeChild(child);
    this.append(...children);
  }

  append(...children) {
    for (const child of children) this.appendChild(child);
  }

  removeChild(child) {
    this.children.splice(this.children.indexOf(child), 1);
    child.parentNode = undefined;
  }

  remove() {
    this.parentNode?.removeChild(this);
  }

  focus() { document.activeElement = this; }
  querySelector() { return new Element(); }
  querySelectorAll(tagName) {
    if (tagName === ":scope > .claim-options") return this.children.filter(child => child.className === "claim-options");
    return this.children.filter(child => child.tagName === tagName);
  }

  click() {
    if (!this.disabled) this.dispatchEvent(new Event("click"));
  }
}

const board = new Element();
const overlay = new Element();
overlay.classList.add("hidden");
const document = new EventTarget();
Object.assign(document, {
  createElement: tagName => new Element(tagName),
  createTextNode: text => Object.assign(new Element("#text"), { textContent: text }),
  documentElement: { dataset: {} },
  querySelector: selector => selector === ".board" ? board : selector === ".modal" ? overlay : new Element(),
  querySelectorAll: () => [],
});
Object.assign(globalThis, {
  document,
  HTMLElement: Element,
  Image: class {},
  location: { search: "" },
  localStorage: { getItem: () => null },
  customElements: { define() {} },
});

const [{ ClientUI }, { Player }, { Game }, { config, CLAIM }, { modal }, { legalDiscardMelds, blockedDiscardsAfterClaim }, { HumanPlayer }] = await Promise.all([
  import("../src/js/core/players/ui/client-ui.js"),
  import("../src/js/core/players/player.js"),
  import("../src/js/core/game/game.js"),
  import("../src/config.js"),
  import("../src/js/page/modal/modal.js"),
  import("../src/js/core/players/discard-rules.js"),
  import("../src/js/core/players/human.js"),
]);

function setup({ face = 14, hand = [12, 13, 15, 16], winning = [], declaredReady = false, mayChow = true, tilesLeft = 20 } = {}) {
  const tile = new Element("game-tile");
  tile.getTileFace = () => face;
  tile.mark = () => {};
  tile.unmark = () => {};
  const ui = Object.create(ClientUI.prototype);
  Object.assign(ui, {
    listeners: [],
    discards: new Element(),
    gameBoard: board,
    player: { id: 0, declaredReady, tilesLeft, mayChow: () => mayChow, tilesNeeded: () => ({ lookout: { [face]: winning } }) },
    getSingleTileFromHand: number => hand.includes(number),
    getAllTilesInHand: number => hand.filter(tile => tile === number),
  });
  ui.discards.append(tile);
  const melds = (upstream = mayChow) => legalDiscardMelds(hand, face, { upstream, tilesRemaining: tilesLeft, declaredReady });
  return { ui, tile, melds };
}

test("claims name all legal chows and quote the incoming tile in sequence order", () => {
  const { ui, tile, melds } = setup();
  assert.deepEqual(ui.discardClaimOptions(tile, melds())[0].options.map(({ label, value }) => ({ label, value })), [
    { label: "4萬5萬「6萬」", value: CLAIM.CHOW3 },
    { label: "5萬「6萬」7萬", value: CLAIM.CHOW2 },
    { label: "「6萬」7萬8萬", value: CLAIM.CHOW1 },
  ]);
  assert.deepEqual(ui.discardClaimOptions(tile, melds(false))[0].options, []);
  const first = setup({ face: 0, hand: [1, 2, 4] });
  assert.equal(first.ui.discardClaimOptions(first.tile, first.melds())[0].options[0].label, "「1條」2條3條");
  const last = setup({ face: 26, hand: [24, 25, 0] });
  assert.equal(last.ui.discardClaimOptions(last.tile, last.melds())[0].options[0].label, "7筒8筒「9筒」");
  const honor = setup({ face: 27 });
  assert.deepEqual(honor.ui.discardClaimOptions(honor.tile, honor.melds())[0].options, []);
});

test("incoming 5筒 yields compact 345筒 and 456筒 buttons, with the incoming digit highlighted", () => {
  const { ui, tile, melds } = setup({ face: 22, hand: [20, 21, 23] });
  let claim;
  ui.listenForClaim(3, tile, undefined, value => { claim = value; }, () => {}, melds());
  const panel = board.lastChild;
  panel.querySelectorAll("button").find(button => button.textContent === "吃").click();
  const sequences = panel.querySelectorAll("button").filter(button => button.className === "chow-sequence");
  assert.deepEqual(sequences.map(button => button.textContent), ["345筒", "456筒"]);
  assert.deepEqual(sequences.map(button => button.attributes.get("aria-label")), ["3筒4筒「5筒」", "4筒「5筒」6筒"]);
  assert.deepEqual(sequences.map(button => button.children.findIndex(child => child.className === "chow-sequence-incoming")), [2, 1]);
  assert(sequences.every(button => button.children.find(child => child.className === "chow-sequence-incoming").textContent === "5"));
  assert.equal(overlay.children.length, 0);
  sequences[1].click();
  assert.deepEqual(claim, { claimtype: CLAIM.CHOW2 });
  assert.equal(board.children.length, 0);
});

test("win and rob-kong offer the exact winning chow even after declaring ready", () => {
  const { ui, tile, melds } = setup({ winning: ["4", "32s4", "32s6"], declaredReady: true });
  const options = ui.discardClaimOptions(tile, melds());
  assert.deepEqual(options.slice(0, 3).map(choice => choice.options), [[], [], []]);
  assert.deepEqual(options[3].options.map(({ label, value }) => ({ label, value })), [
    { label: "4萬5萬「6萬」", value: CLAIM.CHOW3 },
    { label: "「6萬」7萬8萬", value: CLAIM.CHOW1 },
  ]);

  let claim;
  ui.spawnKongRobDialog(1, [tile], 20, undefined, value => { claim = value; });
  const panel = board.lastChild;
  const buttons = panel.querySelectorAll("button");
  assert.deepEqual(buttons.map(button => button.textContent), ["胡", "過"]);
  buttons[0].click();
  const winOptions = panel.querySelectorAll("button");
  assert.deepEqual(winOptions.map(button => button.textContent), ["456萬", "678萬", "返回", "過"]);
  assert.equal(winOptions[0].attributes.get("aria-label"), "4萬5萬「6萬」");
  winOptions[0].click();
  assert.deepEqual(claim, { from: 1, tile: 14, claimtype: CLAIM.WIN, wintype: CLAIM.CHOW3 });
  assert.equal(board.children.length, 0);
  assert.equal(overlay.children.length, 0);

  ui.spawnKongRobDialog(0, [tile], 20, undefined, value => { claim = value; });
  assert.equal(claim, undefined);
  assert.equal(overlay.children.length, 0);
});

test("legal human choice stays actionable past the timer and beats a waiting bot pung", { timeout: 1500 }, async () => {
  const { ui, tile, melds } = setup({ winning: ["32s4", "32s6"] });
  config.CLAIM_INTERVAL = 20;
  const human = {
    id: 0,
    getClaim: Player.prototype.getClaim,
    legalDiscardMelds: melds,
    determineClaim: (pid, discard, remaining, resolve, interrupt, timer, legalMelds) =>
      ui.listenForClaim(pid, discard, undefined, resolve, interrupt, legalMelds),
  };
  const makeBot = claimtype => ({ getClaim: (pid, discard, remaining, resolve) => resolve({ claimtype }) });
  const game = {
    continue: async () => {},
    players: [human, makeBot(CLAIM.IGNORE), makeBot(CLAIM.PUNG), makeBot(CLAIM.IGNORE)],
    currentPlayerId: 1,
    discard: tile,
    wall: { remaining: 20 },
  };

  let settled = false;
  const claimPromise = Game.prototype.getAllClaims.call(game)
    .then(claim => { settled = true; return claim; });
  await delay(75);
  assert.equal(settled, false);
  assert.equal(board.lastChild.className, "claim-options");
  const win = board.lastChild.querySelectorAll("button").find(button => button.textContent === "胡");
  win.click();
  assert.equal(board.children.length, 1);
  assert.equal(overlay.children.length, 0);
  const options = board.lastChild.querySelectorAll("button");
  assert.deepEqual(options.map(button => button.textContent), ["456萬", "678萬", "返回", "過"]);
  options[0].click();
  assert.deepEqual(await claimPromise, { claimtype: CLAIM.WIN, wintype: CLAIM.CHOW3, p: 0 });
  assert.equal(overlay.children.length, 0);

  let cancelled = 0;
  modal.choiceInput("查驗", [{ label: "過", value: 0 }], () => {}, () => { cancelled++; });
  overlay.lastChild.querySelectorAll("button")[0].click();
  const escape = new Event("keydown");
  Object.defineProperty(escape, "keyCode", { value: 27 });
  board.dispatchEvent(escape);
  assert.equal(cancelled, 0);
});

test("river, backdrop, blur and arrow/Escape presses leave the inline choice open", () => {
  const { ui, tile, melds } = setup();
  const claims = [];
  ui.listenForClaim(1, tile, undefined, claim => { claims.push(claim); }, () => {}, melds());
  const panel = board.lastChild;
  const disturb = () => {
    tile.click();
    ui.discards.click();
    board.click();
    board.dispatchEvent(new Event("blur"));
    for (const keyCode of [27, 37, 39]) {
      const event = new Event("keydown");
      Object.defineProperty(event, "keyCode", { value: keyCode });
      document.dispatchEvent(event);
    }
    assert.deepEqual(claims, []);
    assert.equal(board.lastChild, panel);
    assert.equal(overlay.children.length, 0);
  };
  disturb();
  const find = label => panel.querySelectorAll("button").find(button => button.textContent === label);
  find("吃").click();
  assert.equal(panel.attributes.get("aria-label"), "選擇順子");
  disturb();
  find("返回").click();
  assert.equal(panel.attributes.get("aria-label"), "可選叫牌動作");
  assert.deepEqual(claims, []);
  assert.equal(find("過").title, "放過這張牌");
  find("過").click();
  assert.deepEqual(claims, [{ claimtype: CLAIM.IGNORE }]);
  assert.equal(board.children.length, 0);
});

test("inline claim panels suspend actions behind toolbar dialogs and regain focus without passing", () => {
  for (const existingClaim of [true, false]) {
    const { ui, tile, melds } = setup();
    const claims = [];
    const showClaim = () => ui.listenForClaim(3, tile, undefined, claim => claims.push(claim), () => {}, melds());
    if (existingClaim) showClaim();
    modal.pickPlaySettings();
    const retainedFocus = document.activeElement;
    if (!existingClaim) showClaim();
    const panel = board.lastChild;
    assert.equal(panel.inert, true);
    assert.equal(document.activeElement, retainedFocus);
    const pass = panel.querySelectorAll("button").find(button => button.textContent === "過");
    const enter = Object.assign(new Event("keydown", { cancelable: true }), { keyCode: 13 });
    pass.dispatchEvent(enter);
    pass.click();
    assert.equal(enter.defaultPrevented, true);
    assert.deepEqual(claims, []);

    modal.close();
    assert.equal(panel.inert, false);
    assert.equal(document.activeElement, panel);
    assert.deepEqual(claims, []);
    const heldEnter = Object.assign(new Event("keydown", { cancelable: true }), { keyCode: 13, repeat: true });
    pass.dispatchEvent(heldEnter);
    assert.equal(heldEnter.defaultPrevented, true);
    assert.deepEqual(claims, []);
    panel.querySelectorAll("button").find(button => button.textContent === "吃").click();
    panel.querySelectorAll("button").find(button => button.className === "chow-sequence").click();
    assert.deepEqual(claims, [{ claimtype: CLAIM.CHOW3 }]);
    assert.equal(board.children.length, 0);
  }
});

test("過 is last and declines once from the action group, chow chooser and rob-kong", () => {
  for (const mode of ["group", "chow", "rob"]) {
    const { ui, tile, melds } = setup({ winning: ["32s6"] });
    const results = [];
    const resolve = claim => results.push(claim);
    let passedWins = 0;
    ui.player.passWin = () => { passedWins++; };
    if (mode === "rob") ui.spawnKongRobDialog(1, [tile], 20, undefined, resolve);
    else ui.listenForClaim(3, tile, undefined, resolve, () => {}, melds());
    const panel = board.lastChild;
    const find = label => panel.querySelectorAll("button").find(button => button.textContent === label);
    if (mode === "group") {
      assert.deepEqual(panel.querySelectorAll("button").map(button => button.textContent), ["吃", "碰", "槓", "胡", "過"]);
    }
    if (mode === "chow") {
      const stalePass = find("過");
      find("吃").click();
      stalePass.click();
      assert.equal(results.length, 0);
      assert.equal(panel.attributes.get("aria-label"), "選擇順子");
    }
    const selected = find("過");
    assert.equal(panel.querySelectorAll("button").at(-1), selected);
    assert.equal(find("取消"), undefined);
    assert.equal(selected.disabled, false);
    selected.click();
    selected.click();
    assert.deepEqual(results, mode === "rob" ? [undefined] : [{ claimtype: CLAIM.IGNORE }]);
    assert.equal(passedWins, mode === "rob" ? 1 : 0);
    assert.equal(board.children.length, 0);
  }
});

test("no legal human action passes through without creating a panel", () => {
  const { ui, tile, melds } = setup({ hand: [] });
  let cancelled = 0;
  let claim;
  ui.listenForClaim(1, tile, undefined, value => { claim = value; }, () => { cancelled++; }, melds());
  assert.equal(cancelled, 1);
  assert.deepEqual(claim, { claimtype: CLAIM.IGNORE });
  assert.equal(board.children.length, 0);
});

test("a human waiting on a different tile receives only one legal action panel", async () => {
  const { ui, tile, melds } = setup({ hand: [14, 14, 14, 20] });
  const human = Object.create(HumanPlayer.prototype);
  const lookout = [];
  lookout[14] = ["8"];
  Object.assign(human, {
    ui,
    locked: [],
    getTileFaces: () => [14, 14, 14, 20],
    tilesNeeded: () => ({ lookout, waiting: true }),
    canWinOnDiscard: () => false,
    markWaiting: () => {},
    personality: { want: () => true },
  });
  let result;
  await human.determineClaim(3, tile, 20, claim => { result = claim; }, () => {}, undefined, melds());
  assert.equal(board.children.length, 1);
  const [kong, pass] = ["槓", "過"].map(label => board.lastChild.querySelectorAll("button")
    .find(button => button.textContent === label));
  assert.equal(kong.disabled, true);
  assert.equal(kong.title, "上家打出的牌不能明槓");
  const note = board.lastChild.children.find(child => child.id === kong.attributes.get("aria-describedby"));
  assert.equal(note.textContent, kong.title);
  pass.click();
  assert.deepEqual(result, { claimtype: CLAIM.IGNORE });
  assert.equal(board.children.length, 0);
});

test("unavailable kong is explained at the last three tiles and after declaring ready", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const [state, message] of [
    [{ tilesLeft: 3 }, "牌牆剩三張以內，不能明槓"],
    [{ declaredReady: true }, "已宣告聽牌，不能用別人打出的牌明槓"],
  ]) {
    const { ui, tile, melds } = setup({ hand: [14, 14, 14, 20], ...state });
    let result;
    ui.listenForClaim(3, tile, undefined, claim => { result = claim; }, () => {}, melds());
    assert.deepEqual(result, { claimtype: CLAIM.IGNORE });
    assert.equal(board.lastChild.attributes.get("role"), "status");
    assert.equal(board.lastChild.textContent, message);
    t.mock.timers.tick(3000);
    assert.equal(board.children.length, 0);
  }
});

test("claim arbitration reports the action that superseded the human choice", async () => {
  const { tile } = setup();
  const feedback = [];
  const make = claimtype => ({ getClaim: (pid, discard, remaining, resolve) => resolve({ claimtype }) });
  const human = { ...make(CLAIM.KONG), ui: { showOverriddenClaim: (...claims) => feedback.push(claims) } };
  const game = {
    continue: async () => {},
    players: [human, make(CLAIM.IGNORE), make(CLAIM.WIN), make(CLAIM.IGNORE)],
    currentPlayerId: 1,
    discard: tile,
    wall: { remaining: 20 },
  };
  assert.equal((await Game.prototype.getAllClaims.call(game)).p, 2);
  assert.deepEqual(feedback, [[CLAIM.KONG, CLAIM.WIN]]);
});

test("draw waits outside clicks and Escape until its explicit next-hand button is pressed", async () => {
  const rounds = [];
  let endOfHandCalls = 0;
  await Game.prototype.finishDraw.call({
    hand: 1,
    wall: { remaining: 0 },
    players: [{ endOfHand() { endOfHandCalls++; } }],
    startHand: details => rounds.push(details),
  });
  assert.equal(endOfHandCalls, 1);
  assert(overlay.classList.contains("gameplay-choices"));
  const panel = overlay.lastChild;
  assert(panel.classList.contains("gameplay-choice"));
  assert(panel.classList.contains("claim-options"));
  assert.equal(panel.attributes.get("aria-label"), "流局");
  assert.equal(panel.children[0].textContent, "流局");
  overlay.click();
  board.click();
  board.dispatchEvent(new Event("blur"));
  const escape = new Event("keydown");
  Object.defineProperty(escape, "keyCode", { value: 27 });
  board.dispatchEvent(escape);
  await delay(30);
  assert.deepEqual(rounds, []);
  assert.equal(overlay.lastChild, panel);
  const next = panel.querySelectorAll("button")[0];
  assert.equal(next.textContent, "打下一局");
  assert(next.classList.contains("action-button"));
  next.click();
  next.click();
  assert.deepEqual(rounds, [{ draw: true }]);
  assert.equal(overlay.children.length, 0);
  assert.equal(overlay.classList.contains("gameplay-choices"), false);
});

test("melds obey the last-three, upstream kong and same/alternate discard restrictions", () => {
  const hand = [11, 12, 13, 14, 14, 14, 15, 16, 18];
  const check = (upstream, tilesRemaining) => legalDiscardMelds(hand, 14, { upstream, tilesRemaining });
  assert.deepEqual(check(true, 3), new Set());
  assert.deepEqual(check(true, 4), new Set([CLAIM.PUNG, CLAIM.CHOW1, CLAIM.CHOW2, CLAIM.CHOW3]));
  assert.deepEqual(check(false, 4), new Set([CLAIM.PUNG, CLAIM.KONG]));
  assert.deepEqual(blockedDiscardsAfterClaim(14, CLAIM.CHOW3), new Set([14, 11]));
  assert.deepEqual(blockedDiscardsAfterClaim(14, CLAIM.CHOW2), new Set([14]));
  assert.deepEqual(blockedDiscardsAfterClaim(14, CLAIM.CHOW1), new Set([14, 17]));
  assert.deepEqual(blockedDiscardsAfterClaim(15, CLAIM.CHOW1), new Set([15]));
  assert.deepEqual(blockedDiscardsAfterClaim(14, CLAIM.PUNG), new Set([14]));
  assert.deepEqual(legalDiscardMelds([11, 12, 13, 14], 14, { upstream: true, tilesRemaining: 8 }), new Set());
});

test("a player who passes a pung cannot claim the same tile again that lap", { timeout: 1500 }, async () => {
  const human = Object.create(Player.prototype);
  human.id = 0;
  human.passedPungs = new Set();
  human.getTileFaces = () => [14, 14, 27];
  const discard = { getTileFace: () => 14 };
  const submit = decision => {
    human.determineClaim = (pid, tile, remaining, resolve) => resolve({ claimtype: decision });
    return new Promise(resolve => human.getClaim(1, discard, 20, resolve));
  };
  assert.deepEqual(await submit(CLAIM.IGNORE), { claimtype: CLAIM.IGNORE });
  assert(human.passedPungs.has(14));
  assert.deepEqual(await submit(CLAIM.PUNG), { claimtype: CLAIM.IGNORE });
  human.passedPungs.clear();
  assert.deepEqual(await submit(CLAIM.PUNG), { claimtype: CLAIM.PUNG });
});

test("a completed chow blocks the incoming and alternate tiles and immediate kong until discard", async () => {
  const player = Object.create(Player.prototype);
  const faces = [11, 12, 13, 14, 20];
  const hand = faces.map(face => ({ getTileFace: () => face, reveal() {}, lock() {} }));
  const discard = { getTileFace: () => 14, lock() {} };
  player.append = () => {};
  player.lockClaim = tiles => { player.locked = tiles; };
  player.getSingleTileFromHand = face => hand.find(tile => tile.getTileFace() === face);
  player.discards = [];
  player.receiveDiscardForClaim({ claimtype: CLAIM.CHOW3 }, discard);
  assert.deepEqual(player.locked.map(tile => tile.getTileFace()).sort(), [12, 13, 14]);
  assert.deepEqual([...player.locked].sort((a, b) => a.chowOrder - b.chowOrder).map(tile => tile.getTileFace()),
    [12, 14, 13]);
  assert.equal(player.canDiscardTile(hand[0]), false);
  assert.equal(player.canDiscardTile(hand[3]), false);
  assert.equal(player.canDiscardTile(hand[4]), true);
  assert.equal(player.canKongAfterClaim(), false);
  player.determineDiscard = (remaining, resolve) => resolve(hand[4]);
  assert.equal(await new Promise(resolve => player.getDiscard(20, resolve)), hand[4]);
  assert.equal(player.canKongAfterClaim(), true);
  assert.equal(player.canDiscardTile(hand[0]), true);
});
