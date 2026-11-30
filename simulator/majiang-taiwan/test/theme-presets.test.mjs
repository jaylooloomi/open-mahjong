import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { TileSetManager } from "../src/js/page/utils.js";

class Element extends EventTarget {
  children = [];
  attributes = new Map();
  dataset = {};
  style = {};
  classes = new Set();
  classList = {
    add: name => this.classes.add(name),
    remove: name => this.classes.delete(name),
    contains: name => this.classes.has(name),
  };

  constructor(tag) {
    super();
    this.tag = tag;
  }

  set className(value) { this.classes = new Set(value.split(" ")); }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  append(...children) { children.forEach(child => this.appendChild(child)); }
  appendChild(child) {
    child.parentNode?.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
  }
  removeChild(child) {
    this.children.splice(this.children.indexOf(child), 1);
    child.parentNode = undefined;
  }
  remove() { this.parentNode?.removeChild(this); }
  focus() { document.activeElement = this; }
  click() { return this.dispatchEvent(new Event("click", { cancelable: true })); }

  find(predicate) {
    if (predicate(this)) return this;
    for (const child of this.children) {
      const match = child.find(predicate);
      if (match) return match;
    }
    return null;
  }
}

const preferenceKey = "mahjongTableTheme";
const presetIds = ["jade", "indigo", "classic"];
const presetLabels = ["深翡翠", "深靛藍", "經典山水"];
const legacy = {
  mahjongBackground: "data:image/png;base64,dGFibGU=",
  mahjongSidebar: "data:image/png;base64,c2lkZWJhcg==",
  mahjongPlayerBanks: "data:image/png;base64,YmFua3M=",
  mahjongTileset: "data:image/png;base64,dGlsZXM=",
  mahjongCSS: ":root { --board-text-color: #eeeeee; }",
};

let instance = 0;

async function openApp(stored, { denyWrite = false } = {}) {
  const board = new Element("main");
  const overlay = new Element("div");
  const body = new Element("body");
  board.className = "board";
  overlay.className = "hidden modal";
  body.append(board);
  board.append(overlay);
  Object.assign(globalThis, {
    document: Object.assign(new EventTarget(), {
      documentElement: { dataset: {} },
      body,
      createElement: tag => new Element(tag),
      querySelector: selector => body.find(node => node.classList.contains(selector.slice(1))),
      getElementById: id => body.find(node => node.id === id),
    }),
    localStorage: {
      getItem: key => stored.get(key) ?? null,
      setItem: (key, value) => {
        if (denyWrite) throw new DOMException("Storage disabled", "SecurityError");
        stored.set(key, String(value));
      },
    },
    location: { search: "" },
    HTMLElement: Element,
    Image: class {},
    customElements: { define() {} },
  });

  const { modal } = await import(`../src/js/page/modal/modal.js?theme-case=${instance++}`);
  return { modal, board };
}

function openThemePicker(modal) {
  modal.pickTheming();
  const panel = modal.panels.at(-1);
  const cards = panel.find(node => node.classList.contains("table-theme-choices")).children;
  const close = panel.find(node => node.classList.contains("table-theme-close"));
  return { panel, cards, close };
}

function escape(panel) {
  const event = new Event("keydown", { cancelable: true });
  Object.defineProperty(event, "key", { value: "Escape" });
  panel.dispatchEvent(event);
  assert.equal(event.defaultPrevented, true);
}

function assertSelected(cards, id) {
  assert.equal(document.documentElement.dataset.tableTheme, id);
  assert.deepEqual(cards.map(card => card.getAttribute("aria-pressed")), presetIds.map(value => String(value === id)));
}

test("fresh theme picker defaults to Jade and needs only the bundled tile artwork", async t => {
  const loadDefault = t.mock.method(TileSetManager, "loadDefault", () => {});
  const loadCustom = t.mock.method(TileSetManager, "createTileSetCSS", () => Promise.resolve(""));
  const stored = new Map();
  const { modal } = await openApp(stored);
  const { panel, cards } = openThemePicker(modal);
  assert.equal(loadDefault.mock.callCount(), 1);
  assert.equal(loadCustom.mock.callCount(), 0);
  assert.equal(stored.size, 0);
  assert.equal(modal.isHidden(), false);
  assert.equal(panel.getAttribute("role"), "dialog");
  assert.equal(panel.getAttribute("aria-modal"), null);
  assert.equal(panel.children[0].id, panel.getAttribute("aria-labelledby"));
  assert.deepEqual(cards.map(card => card.dataset.themeChoice), presetIds);
  assert.deepEqual(cards.map(card => card.children[1].textContent), presetLabels);
  assert.equal(panel.find(node => node.tag === "input" && node.type === "file"), null);
  for (const card of cards) {
    const [preview] = card.children;
    assert.equal(preview.getAttribute("aria-hidden"), "true");
    assert.deepEqual(preview.children[0].children.map(tile => tile.getAttribute("tile")), ["0", "13", "22"]);
  }
  assertSelected(cards, "jade");
  assert.equal(document.activeElement, cards[0]);
});

test("the three cards persist each choice and neither Close nor Escape resets a chosen theme", async t => {
  t.mock.method(TileSetManager, "loadDefault", () => {});
  const stored = new Map();
  const { modal, board } = await openApp(stored);

  for (const [index, id] of presetIds.entries()) {
    const { panel, cards, close } = openThemePicker(modal);
    cards[index].click();
    assertSelected(cards, id);
    assert.equal(stored.get(preferenceKey), id);

    if (index % 2 === 0) close.click();
    else escape(panel);
    assert.equal(modal.isHidden(), true);
    assert.equal(document.activeElement, board);
    assert.equal(document.documentElement.dataset.tableTheme, id);
  }

  const reopened = openThemePicker(modal);
  assertSelected(reopened.cards, "classic");
  reopened.close.click();

  const { modal: next } = await openApp(stored);
  const restarted = openThemePicker(next);
  assertSelected(restarted.cards, "classic");
  assert.equal(document.activeElement, restarted.cards[2]);
});

test("stored custom textures and styles load and stay in storage when switching to a preset", async t => {
  const loadDefault = t.mock.method(TileSetManager, "loadDefault", () => {});
  const tileCSS = '[tile="18"] { background-image: url(custom-tile); }';
  const loadCustom = t.mock.method(TileSetManager, "createTileSetCSS", async () => tileCSS);
  const stored = new Map(Object.entries(legacy));
  const { modal } = await openApp(stored);
  assert.equal(document.documentElement.dataset.tableTheme, "classic");
  assert.equal(loadDefault.mock.callCount(), 0);
  assert.deepEqual(loadCustom.mock.calls[0].arguments, [legacy.mahjongTileset]);
  for (const key of ["mahjongBackground", "mahjongSidebar", "mahjongPlayerBanks", "mahjongCSS"]) {
    assert.ok(document.getElementById(key)?.textContent.includes(legacy[key]));
  }
  assert.equal(document.getElementById("mahjongTileset")?.textContent, tileCSS);

  const { cards } = openThemePicker(modal);
  cards[1].click();
  assertSelected(cards, "indigo");
  assert.equal(loadDefault.mock.callCount(), 1);
  for (const [key, original] of Object.entries(legacy)) {
    assert.equal(document.getElementById(key), null);
    assert.equal(stored.get(key), original);
  }
  const { modal: reopened } = await openApp(stored);
  assertSelected(openThemePicker(reopened).cards, "indigo");
  assert.equal(loadCustom.mock.callCount(), 1);
  assert.equal(document.getElementById("mahjongCSS"), null);
});

test("classic fallback tokens retain equal specificity with legacy :root colors", () => {
  const stylesheet = readFileSync(new URL("../src/css/table-themes.css", import.meta.url), "utf8");
  assert.match(stylesheet, /:root:where\(\[data-table-theme\]\)\s*\{[^}]*--discard-pause-text-color:/);
  assert.match(stylesheet, /:root:where\(\[data-table-theme="classic"\]\)\s*\{[^}]*--board-text-color:/);
});

test("a slow legacy tile image cannot overwrite the newly picked preset", async t => {
  t.mock.method(TileSetManager, "loadDefault", () => {});
  const pending = Promise.withResolvers();
  t.mock.method(TileSetManager, "createTileSetCSS", () => pending.promise);
  const stored = new Map([["mahjongTileset", legacy.mahjongTileset]]);
  const { modal } = await openApp(stored);
  const { cards } = openThemePicker(modal);
  cards[0].click();
  pending.resolve("legacy tile CSS arriving late");
  await pending.promise;
  assertSelected(cards, "jade");
  assert.equal(document.getElementById("mahjongTileset"), null);
});

test("a failed storage write still applies the choice until the page is reloaded", async t => {
  t.mock.method(TileSetManager, "loadDefault", () => {});
  const stored = new Map([[preferenceKey, "classic"]]);
  const { modal } = await openApp(stored, { denyWrite: true });
  const { cards, close } = openThemePicker(modal);
  assertSelected(cards, "classic");
  cards[1].click();
  assertSelected(cards, "indigo");
  assert.equal(stored.get(preferenceKey), "classic");
  close.click();
  assertSelected(openThemePicker(modal).cards, "indigo");

  const { modal: restarted } = await openApp(stored);
  assertSelected(openThemePicker(restarted).cards, "classic");
});

test("an invalid saved value uses a compatible fallback and an invalid runtime choice is ignored", async t => {
  t.mock.method(TileSetManager, "loadDefault", () => {});
  const stored = new Map([[preferenceKey, "ultraviolet"]]);
  const { modal } = await openApp(stored);
  const { cards } = openThemePicker(modal);
  modal.theming.select("unknown");
  assertSelected(cards, "jade");
  assert.equal(stored.get(preferenceKey), "ultraviolet");

  stored.set("mahjongBackground", legacy.mahjongBackground);
  const { modal: compatible } = await openApp(stored);
  assertSelected(openThemePicker(compatible).cards, "classic");
  assert.ok(document.getElementById("mahjongBackground"));
});
