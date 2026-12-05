import assert from "node:assert/strict";
import test from "node:test";
import { renderHandResult } from "../src/js/page/modal/hand-result.js";

class Element {
  attributes = new Map();
  children = [];
  dataset = {};
  classList = { add() {} };

  constructor(tag) { this.tag = tag; }
  get childElementCount() { return this.children.length; }
  get textContent() { return this.content ?? ""; }
  set textContent(value) { this.content = String(value); }
  setAttribute(name, value) { this.attributes.set(name, value); }
  append(...children) { this.children.push(...children); }
  appendChild(child) { this.append(child); }
  addEventListener() {}
  add(tag) {
    const element = new Element(tag);
    this.append(element);
    return element;
  }
  createTHead() { return this.add("thead"); }
  createTBody() { return this.add("tbody"); }
  insertRow() { return this.add("tr"); }
  insertCell() { return this.add("td"); }
}

globalThis.document = { createElement: tag => new Element(tag), documentElement: { dataset: {} } };
globalThis.HTMLElement = Element;
globalThis.customElements = { define() {} };
globalThis.localStorage = { getItem: () => null };
globalThis.location = { search: "?seed=1" };

await import("../src/config.js");
const { Ruleset } = await import("../src/js/core/scoring/ruleset.js");
const { ScoreModal } = await import("../src/js/page/modal/scores.js");

function findAll(root, predicate) {
  return [...(predicate(root) ? [root] : []), ...root.children.flatMap(child => findAll(child, predicate))];
}

function group(card, kind) {
  return findAll(card, node => node.dataset.group === kind)[0];
}

function faces(node) {
  return findAll(node, child => child.attributes.has("tile")).map(tile => Number(tile.attributes.get("tile")));
}

test("a self-draw shows the correct opponent and its exact winning tile beside the concealed rack", () => {
  const concealed = [0, 1, 2, 9, 10, 11, 20, 21, 22, 24, 25, 26, 31, 31, 31, 22];
  const card = renderHandResult({
    winner: { id: 2, wind: 1, position: "top" },
    winningTile: 22,
    source: { kind: "self-draw", seat: null, wind: null, position: null },
    reason: "kong-supplement",
    concealed,
    melds: [],
    flowers: [],
  });
  assert.equal(card.dataset.sourceKind, "self-draw");
  assert.equal(card.children[0].textContent, "對家（電腦 2）自摸 五筒");
  assert.equal(card.children[1].textContent, "門風 南風 · 槓上補牌");
  assert.deepEqual(faces(group(card, "concealed")), concealed);
  assert.equal(group(card, "winning").attributes.get("aria-label"), "自摸牌");
  assert.deepEqual(faces(group(card, "winning")), [22]);
  assert.equal(findAll(group(card, "winning"), node => node.attributes.has("tile"))[0].attributes.get("aria-label"), "自摸牌 五筒");
  assert.equal(faces(card).length, 17);
});

test("discard win identifies the oriented 放槍 seat and shows genuine melds, flowers and one winning tile", () => {
  const concealed = [0, 1, 2, 9, 10, 11, 19, 20, 30, 30];
  const card = renderHandResult({
    winner: { id: 0, wind: 0, position: "bottom" },
    winningTile: 18,
    source: { kind: "discard", seat: 1, wind: 1, position: "right" },
    reason: "normal",
    concealed,
    melds: [
      { kind: "chow", tiles: [3, 4, 5], claimedTile: 4 },
      { kind: "exposed-kong", tiles: [33, 33, 33, 33], claimedTile: 33 },
    ],
    flowers: [34, 38],
  });
  assert.equal(card.dataset.winningFace, "18");
  assert.equal(card.children[0].textContent, "你胡一筒，下家（電腦 1）放槍");
  assert.deepEqual(faces(group(card, "concealed")), concealed);
  assert.deepEqual(faces(group(card, "winning")), [18]);
  assert.deepEqual(faces(group(card, "chow")), [3, 4, 5]);
  assert.deepEqual(faces(group(card, "exposed-kong")), [33, 33, 33, 33]);
  assert.deepEqual(faces(group(card, "flowers")), [34, 38]);
  assert.equal(faces(card).length, 20);
  const kongTiles = findAll(group(card, "exposed-kong"), node => node.attributes.has("tile"));
  assert.equal(kongTiles.filter(tile => tile.attributes.get("aria-label") === "接牌 白板").length, 1);
});

test("seat zero as the discard source remains explicit, and an unknown winning face is not drawn", () => {
  const card = renderHandResult({
    winner: { id: 1, position: "left" }, winningTile: null,
    source: { kind: "discard", seat: 0, position: "bottom" },
    concealed: null, melds: [], flowers: [],
  });
  assert.equal(card.children[0].textContent, "下家（電腦 1）胡牌，你放槍");
  assert.equal(card.dataset.winningFace, undefined);
  assert.deepEqual(faces(card), []);
});

test("the actual score table assigns seat zero its loss role and distinguishes self-draw and robbery", () => {
  const rules = { scoretype: Ruleset.TAIWAN_BASE_TAI };
  const scores = [
    { total: 0, log: [] }, { winner: true, tai: 2, total: 340, log: [] }, { total: 0, log: [] }, { total: 0, log: [] },
  ];
  const adjustments = [-340, 340, 0, 0];
  const result = {
    winner: { id: 1, position: "right" }, winningTile: 18, concealed: [], melds: [], flowers: [],
  };
  for (const [kind, seat, roles] of [
    ["discard", 0, ["放槍", "胡牌", "", ""]],
    ["rob-kong", 0, ["被搶槓", "搶槓胡", "", ""]],
    ["self-draw", null, ["", "自摸", "", ""]],
    ["unknown", 0, ["", "胡牌", "", ""]],
  ]) {
    const panel = new Element("section");
    const modal = new ScoreModal({ makePanel: () => panel, addFooter() {} });
    modal.show(1, rules, scores, adjustments, undefined, { ...result, source: { kind, seat, position: "bottom" } });
    const body = findAll(panel, element => element.tag === "tbody")[0];
    assert.deepEqual(body.children[0].children.map(cell => cell.textContent), ["本局結果", ...roles]);
    assert.deepEqual(body.children[1].children.map(cell => cell.textContent), ["台數", "—", "2", "—", "—"]);
    assert.deepEqual(body.children[3].children.map(cell => cell.textContent), ["本局輸贏", "-340", "+340", "0", "0"]);
  }
});

test("the winner's paid major patterns appear between the result summary and the tiles", () => {
  const panel = new Element("section");
  const modal = new ScoreModal({ makePanel: () => panel, addFooter() {} });
  const result = {
    winner: { id: 1, wind: 1, position: "right" }, winningTile: 33, concealed: [1, 1, 1], melds: [], flowers: [],
    source: { kind: "discard", seat: 0, position: "bottom" },
  };
  const score = {
    winner: true, tai: 13, total: 560, log: ["1 台 門清", "4 台 碰碰胡", "8 台 五暗刻"],
    patterns: [
      { id: "closed-hand", name: "門清", tai: 1, major: false },
      { id: "all-pungs", name: "碰碰胡", tai: 4, major: true },
      { id: "five-concealed-pungs", name: "五暗刻", tai: 8, major: true },
      { id: "not-earned", name: "清一色", tai: 0, major: true },
    ],
  };
  const other = { total: 0, log: [], patterns: [{ id: "other-seat", name: "字一色", tai: 16, major: true }] };
  modal.show(1, { scoretype: Ruleset.TAIWAN_BASE_TAI }, [other, score, other, other], [-560, 560, 0, 0], undefined, result);
  const card = findAll(panel, node => node.className === "hand-result")[0];
  const list = findAll(card, node => node.className === "hand-result-patterns")[0];
  assert.equal(list.attributes.get("aria-label"), "本局主要牌型");
  assert.deepEqual(list.children.map(item => item.children.map(child => child.textContent)), [["碰碰胡", "4 台"], ["五暗刻", "8 台"]]);
  assert.ok(card.children.indexOf(list) > card.children.findIndex(node => node.className === "hand-result-heading"));
  assert.ok(card.children.indexOf(list) < card.children.findIndex(node => node.className === "hand-result-tiles"));
  assert.equal(findAll(panel, node => node.className === "score-details-button").length, 4);
});

test("a legacy score, unauthoritative pattern, unsupported ruleset or draw shows no pattern badge", () => {
  const result = {
    winner: { id: 0 }, winningTile: 33, concealed: [], melds: [], flowers: [], source: { kind: "self-draw" },
  };
  const scoredPattern = { id: "all-pungs", name: "碰碰胡", tai: 4, major: true };
  const other = { total: 0, log: [] };
  const score = { winner: true, tai: 4, total: 380, log: ["4 台 碰碰胡"] };
  for (const [scoretype, winnerScore, hand] of [
    [Ruleset.TAIWAN_BASE_TAI, score, result],
    [Ruleset.TAIWAN_BASE_TAI, { ...score, patterns: [{ ...scoredPattern, major: false }] }, result],
    [Ruleset.FAAN_LAAK, { ...score, patterns: [scoredPattern] }, result],
    [Ruleset.TAIWAN_BASE_TAI, { ...score, winner: false, patterns: [scoredPattern] }, undefined],
  ]) {
    const panel = new Element("section");
    const modal = new ScoreModal({ makePanel: () => panel, addFooter() {} });
    modal.show(1, { scoretype }, [winnerScore, other, other, other], [0, 0, 0, 0], undefined, hand);
    assert.equal(findAll(panel, node => node.className === "hand-result-patterns").length, 0);
  }
});

test("settlement can reveal the table and restore the same score panel without advancing", () => {
  const previousCreate = document.createElement;
  document.createElement = tag => {
    const element = new Element(tag);
    element.addEventListener = (name, handler) => { element[name] = handler; };
    element.focus = () => {};
    element.remove = () => { board.children = board.children.filter(child => child !== element); };
    return element;
  };
  const panel = new Element("section");
  const board = new Element("main");
  let hidden = false;
  const modal = {
    gameBoard: board, panels: [panel],
    isPanelActive: value => value === panel && !hidden,
    hide: () => { hidden = true; },
    reveal: () => { hidden = false; },
  };
  try {
    new ScoreModal(modal).addTablePeek(panel);
    panel.children[0].click();
    assert.equal(hidden, true);
    assert.equal(board.children[0].textContent, "返回計分");
    board.children[0].click();
    assert.equal(hidden, false);
    assert.equal(board.children.length, 0);
    assert.equal(modal.panels[0], panel);
  } finally {
    document.createElement = previousCreate;
  }
});
