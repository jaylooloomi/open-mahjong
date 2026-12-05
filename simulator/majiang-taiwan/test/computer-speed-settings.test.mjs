import assert from "node:assert/strict";
import test from "node:test";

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
    toggle: name => this.classes.has(name) ? this.classes.delete(name) : this.classes.add(name),
  };

  constructor(tag) {
    super();
    this.tag = tag;
  }

  set className(value) { this.classes = new Set(value.split(" ")); }
  get options() { return this.children; }
  setAttribute(name, value) { this.attributes.set(name, value); }
  append(...children) { children.forEach(child => this.appendChild(child)); }
  appendChild(child) {
    child.parentNode?.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
  }
  insertBefore(child, reference) {
    child.parentNode?.removeChild(child);
    child.parentNode = this;
    this.children.splice(this.children.indexOf(reference), 0, child);
  }
  removeChild(child) {
    this.children = this.children.filter(node => node !== child);
    child.parentNode = undefined;
  }
  focus() { document.activeElement = this; }
  click() {
    if (!this.dispatchEvent(new Event("click", { cancelable: true })) || this.type !== "submit") return;
    let form = this.parentNode;
    while (form && form.tag !== "form") form = form.parentNode;
    form?.dispatchEvent(new Event("submit", { cancelable: true }));
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector) {
    return this.children.flatMap(child => {
      const match = selector.startsWith(".") ? child.classList.contains(selector.slice(1))
        : selector.startsWith("#") ? child.id === selector.slice(1)
        : child.tag === selector;
      const descendants = child.querySelectorAll(selector);
      return match ? [child, ...descendants] : descendants;
    });
  }
}

const board = new Element("main");
board.classList.add("board");
const overlay = new Element("div");
overlay.classList.add("modal");
const stored = new Map();
const location = {
  query: "", navigations: 0,
  get href() { return `http://localhost/table/${this.query}#play`; },
  get search() { return this.query; },
  set search(value) { this.query = value; this.navigations++; },
  reload() { this.navigations++; },
};
Object.assign(globalThis, {
  document: Object.assign(new EventTarget(), {
    documentElement: { dataset: {} },
    createElement: tag => new Element(tag),
    querySelector: selector => selector === ".board" ? board : overlay,
  }),
  localStorage: {
    getItem: key => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, value),
    removeItem: key => stored.delete(key),
  },
  location,
  history: {
    state: { table: "practice" },
    replaceState(state, title, url) {
      assert.equal(state, this.state);
      assert.equal(title, "");
      assert.equal(url.pathname, "/table/");
      assert.equal(url.hash, "#play");
      location.query = url.search;
    },
  },
  HTMLElement: Element,
  Image: class {},
  customElements: { define() {} },
});
await import("../src/js/core/utils/utils.js");
const { config, computerSpeedPresets } = await import("../src/config.js");
const { modal } = await import("../src/js/page/modal/modal.js");

const input = (field, value) => {
  field.value = value;
  field.dispatchEvent(new Event("input"));
};
const delays = config => [config.PLAY_INTERVAL, config.BOT_PLAY_DELAY];

test("return to mode selection restarts with saved settings instead of submitting the form", () => {
  const previous = location.query;
  const navigations = location.navigations;
  location.query = "?show_open_hands=true&play_immediately=true";
  modal.pickPlaySettings();
  const settings = modal.panels.at(-1);
  const button = settings.querySelector(".settings-mode-picker");
  assert.equal(button.textContent, "回到模式選擇");
  assert.equal(button.type, "button");
  button.click();
  const params = new URLSearchParams(location.query);
  assert.equal(params.get("return_to_mode"), "1");
  assert.equal(params.get("show_open_hands"), "true");
  assert.equal(params.get("play_immediately"), "true");
  assert.equal(location.navigations, navigations + 1);
  location.query = previous;
  location.navigations = navigations;
  modal.close();
});

test("watch mode leaves the score panel open when automatic next hand is disabled", async t => {
  const previous = [config.BOT_PLAY, config.AUTO_NEXT_HAND, config.HAND_INTERVAL];
  t.after(() => { [config.BOT_PLAY, config.AUTO_NEXT_HAND, config.HAND_INTERVAL] = previous; });
  config.BOT_PLAY = true;
  config.AUTO_NEXT_HAND = false;
  config.HAND_INTERVAL = 1;
  modal.reveal();
  const panel = modal.makePanel("scores");
  let advanced = 0;
  modal.addFooter(panel, "打下一局", () => advanced++, true);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(advanced, 0);
  panel.querySelector("button").click();
  assert.equal(advanced, 1);
});

test("settings and themes can open from each start prompt without advancing it or duplicating tools", () => {
  for (const gameplay of [false, true]) {
    const accepted = [];
    const heading = gameplay ? "準備好了嗎？" : "歡迎！請選擇模式";
    modal.choiceInput(heading, [{ label: "開始", value: "start" }], value => accepted.push(value), undefined, { gameplay });
    const prompt = modal.panels.at(-1);
    assert.equal(overlay.classList.contains("gameplay-choices"), gameplay);

    modal.pickPlaySettings();
    const settings = modal.panels.at(-1);
    const speed = settings.querySelector(".computer_speed");
    input(speed, "extreme");
    modal.pickPlaySettings();
    assert.deepEqual(modal.panels, [prompt, settings]);
    assert.deepEqual(overlay.children, modal.panels);
    assert.equal(prompt.style.display, "none");
    assert.equal(overlay.classList.contains("gameplay-choices"), false);
    assert.equal(document.activeElement, settings.querySelector(".settings-heading"));

    modal.pickTheming();
    const themes = modal.panels.at(-1);
    modal.pickTheming();
    assert.deepEqual(modal.panels, [prompt, settings, themes]);
    modal.pickPlaySettings();
    assert.deepEqual(modal.panels, [prompt, themes, settings]);
    assert.deepEqual(overlay.children, modal.panels);
    assert.equal(settings.querySelector(".computer_speed"), speed);
    assert.equal(speed.value, "extreme");
    assert.deepEqual(accepted, []);

    settings.querySelector(".settings-cancel").click();
    assert.deepEqual(overlay.children, [prompt, themes]);
    assert.equal(themes.style.display, "");
    themes.querySelector(".table-theme-close").click();
    assert.deepEqual(modal.panels, [prompt]);
    assert.deepEqual(overlay.children, [prompt]);
    assert.equal(prompt.style.display, "");
    assert.equal(overlay.classList.contains("gameplay-choices"), gameplay);
    assert.deepEqual(accepted, []);
    prompt.querySelector("button").click();
    assert.deepEqual(accepted, ["start"]);
    assert.equal(modal.isHidden(), true);
  }
});

test("the start prompt accepts Enter without focusing the button on arrival", () => {
  const accepted = [];
  modal.gameplayChoice("準備好了嗎？", [{ label: "開始", value: "start" }], value => accepted.push(value), { focusPrompt: true });
  const prompt = modal.panels.at(-1);
  assert.equal(document.activeElement, prompt);
  assert.equal(prompt.tabIndex, -1);

  const pressEnter = repeat => {
    const event = new Event("keydown", { cancelable: true });
    Object.assign(event, { keyCode: 13, repeat });
    prompt.dispatchEvent(event);
  };
  pressEnter(true);
  assert.deepEqual(accepted, []);
  pressEnter(false);
  assert.deepEqual(accepted, ["start"]);
  assert.equal(modal.isHidden(), true);
});

test("arriving play choices wait behind toolbar dialogs without capturing focus or submitting", () => {
  modal.pickPlaySettings();
  const settings = modal.panels.at(-1);
  modal.pickTheming();
  const themes = modal.panels.at(-1);
  const themeFocus = document.activeElement;
  const accepted = [];
  modal.gameplayChoice("是否宣告胡牌？", [{ label: "胡", value: "win" }, { label: "過", value: "pass" }], value => accepted.push(value));
  const prompt = modal.panels[0];
  assert.equal(prompt.style.display, "none");
  assert.equal(document.activeElement, themeFocus);
  assert.equal(overlay.classList.contains("gameplay-choices"), false);
  const [win, pass] = prompt.querySelectorAll("button");
  pass.click();
  assert.deepEqual(accepted, []);
  modal.pickTheming();
  assert.deepEqual(modal.panels, [prompt, settings, themes]);
  assert.deepEqual(overlay.children, modal.panels);
  themes.querySelector(".table-theme-close").click();
  assert.equal(document.activeElement, settings.querySelector(".settings-heading"));
  assert.equal(prompt.style.display, "none");
  settings.querySelector(".settings-cancel").click();
  assert.deepEqual(modal.panels, [prompt]);
  assert.equal(prompt.style.display, "");
  assert.equal(document.activeElement, win);
  assert.equal(overlay.classList.contains("gameplay-choices"), true);
  const heldEnter = Object.assign(new Event("keydown", { cancelable: true }), { keyCode: 13, repeat: true });
  win.dispatchEvent(heldEnter);
  assert.equal(heldEnter.defaultPrevented, true);
  assert.deepEqual(accepted, []);
  pass.click();
  assert.deepEqual(accepted, ["pass"]);
  assert.equal(modal.isHidden(), true);
  assert.equal(document.activeElement, board);
});

test("a watch-mode score panel waits under settings and continues after it returns to the front", { timeout: 1000 }, async t => {
  const settings = { BOT_PLAY: config.BOT_PLAY, HAND_INTERVAL: config.HAND_INTERVAL };
  t.after(() => config.set(settings));
  config.set({ BOT_PLAY: true, HAND_INTERVAL: 1 });
  modal.pickPlaySettings();
  const tool = modal.panels.at(-1);
  const score = modal.makePanel("scores");
  const advanced = Promise.withResolvers();
  let calls = 0;
  modal.addFooter(score, "打下一局", () => { calls++; advanced.resolve(); }, true);
  const next = score.querySelector("button");
  next.click();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(calls, 0);
  assert.equal(modal.panels.at(-1), tool);

  tool.querySelector(".settings-cancel").click();
  assert.equal(modal.panels.at(-1), score);
  assert.equal(document.activeElement, next);
  await advanced.promise;
  assert.equal(calls, 1);
  assert.equal(modal.isHidden(), true);
});

test("actual settings opens at 正常, applies every preset, and saves or resets speed without restarting", async () => {
  assert.deepEqual(delays(config), [1200, 1200]);
  assert.equal(config.CLAIM_INTERVAL, 5000);
  const navigationBefore = location.navigations;
  const accepted = [];
  modal.gameplayChoice("準備好了嗎？", [{ label: "開始", value: "start" }], value => accepted.push(value));
  const prompt = modal.panels.at(-1);
  modal.pickPlaySettings();
  let form = overlay.querySelector("form");
  const groups = form.querySelector(".settings-groups").children;
  assert.deepEqual(groups.map(group => [group.tag, group.dataset.settingsGroup, group.children[0].tag, group.children[0].textContent]), [
    ["fieldset", "game", "legend", "牌局"],
    ["fieldset", "display", "legend", "顯示與聲音"],
    ["fieldset", "timing", "legend", "時間"],
    ["fieldset", "advanced", "legend", "進階"],
  ]);
  assert.equal(overlay.querySelector(".settings").attributes.get("role"), "dialog");
  assert.deepEqual(form.querySelector(".settings-actions").children.map(button => [button.tag, button.type]), [
    ["button", "button"], ["button", "button"], ["button", "button"], ["button", "submit"],
  ]);
  for (const key of ["play_interval", "bot_play_delay", "claim_interval", "hand_interval", "bot_delay_before_discard_ends"]) {
    const field = form.querySelector(`.${key}`);
    assert.deepEqual([field.tag, field.type, field.min, field.required], ["input", "number", "0", true]);
    assert.equal(field.disabled, undefined);
  }
  for (const key of ["show_open_hands", "show_claim_suggestion", "show_bot_suggestion", "play_immediately", "pause_on_blur", "debug"]) {
    const field = form.querySelector(`.${key}`);
    assert.equal(field.tag, "select");
    assert.deepEqual(field.options.map(option => option.textContent), ["開啟", "關閉"]);
  }
  const select = form.querySelector(".computer_speed");
  const play = form.querySelector(".play_interval");
  const watch = form.querySelector(".bot_play_delay");
  const timing = () => [play.value, watch.value];
  assert.equal(select.parentNode.tag, "label");
  assert.equal(select.parentNode.children[0].textContent, "電腦出牌速度");
  assert.deepEqual(select.options.map(option => option.textContent), ["極快", "快速", "正常", "慢速（方便看牌）", "自訂"]);
  assert.equal(select.value, "normal");
  assert.deepEqual(timing(), ["1200", "1200"]);

  for (const [preset, delay] of Object.entries(computerSpeedPresets)) {
    input(select, preset);
    assert.equal(select.value, preset);
    assert.deepEqual(timing(), [String(delay), String(delay)]);
  }
  input(select, "custom");
  assert.deepEqual(timing(), ["2000", "2000"]);
  input(select, "fast");
  input(play, "725");
  assert.equal(select.value, "custom");
  assert.equal(watch.value, "600");
  input(watch, "2500");
  assert.equal(select.value, "custom");
  assert.equal(stored.size, 0);
  assert.equal(form.querySelector(".settings-apply").textContent, "儲存");
  form.querySelector(".settings-apply").click();
  assert.equal(location.navigations, navigationBefore);
  assert.deepEqual(modal.panels, [prompt]);
  assert.equal(document.activeElement, prompt.querySelector("button"));
  assert.deepEqual(accepted, []);
  assert.deepEqual(delays(config), [725, 2500]);
  assert.deepEqual(JSON.parse(stored.get("mahjongConfig")), { PLAY_INTERVAL: 725, BOT_PLAY_DELAY: 2500 });
  const query = new URLSearchParams(location.search);
  assert.equal(query.get("play_interval"), "725");
  assert.equal(query.get("bot_play_delay"), "2500");
  assert.equal(query.has("computer_speed"), false);
  assert.deepEqual(delays((await import("../src/config.js?speed-case=saved-url")).config), [725, 2500]);
  modal.pickPlaySettings();
  form = overlay.querySelector("form");
  assert.equal(form.querySelector(".computer_speed").value, "custom");
  form.querySelector("#reset").click();
  assert.equal(form.querySelector(".computer_speed").value, "normal");
  assert.deepEqual([form.querySelector(".play_interval").value, form.querySelector(".bot_play_delay").value], ["1200", "1200"]);
  assert.equal(location.search, `?${query}`);
  assert.deepEqual(JSON.parse(stored.get("mahjongConfig")), { PLAY_INTERVAL: 725, BOT_PLAY_DELAY: 2500 });
  form.querySelector(".settings-apply").click();
  assert.equal(location.navigations, navigationBefore);
  assert.deepEqual(delays(config), [1200, 1200]);
  assert.equal(location.search, "");
  assert.equal(stored.has("mahjongConfig"), false);
  assert.deepEqual(delays((await import("../src/config.js?speed-case=reset")).config), [1200, 1200]);
  assert.deepEqual(modal.panels, [prompt]);
  prompt.querySelector("button").click();
  assert.deepEqual(accepted, ["start"]);
});

test("old saved speeds and explicit URL keys retain independent values and open as 自訂", async () => {
  stored.set("mahjongConfig", JSON.stringify({ PLAY_INTERVAL: 1700, bot_play_delay: "3300", unrelated: true }));
  assert.deepEqual(delays((await import("../src/config.js?speed-case=old-saved")).config), [1700, 3300]);
  location.search = "?PLAY_INTERVAL=0&claim_interval=900&handtag=fixture";
  const loaded = (await import("../src/config.js?speed-case=partial-url")).config;
  assert.deepEqual(delays(loaded), [0, 3300]);
  assert.equal(loaded.CLAIM_INTERVAL, 900);
  config.set({ PLAY_INTERVAL: 0, BOT_PLAY_DELAY: 3300, CLAIM_INTERVAL: 900 });
  modal.close();
  modal.pickPlaySettings();
  let form = overlay.querySelector("form");
  assert.equal(form.querySelector(".computer_speed").value, "custom");
  assert.equal(form.querySelector(".play_interval").value, "0");
  assert.equal(form.querySelector(".bot_play_delay").value, "3300");
  const navigationBefore = location.navigations;
  input(form.querySelector(".computer_speed"), "fast");
  form.querySelector(".settings-apply").click();
  assert.equal(location.navigations, navigationBefore);
  assert.deepEqual(delays(config), [600, 600]);
  const savedQuery = new URLSearchParams(location.search);
  assert.equal(savedQuery.has("PLAY_INTERVAL"), false);
  assert.equal(savedQuery.get("play_interval"), "600");
  assert.equal(savedQuery.get("claim_interval"), "900");
  assert.equal(savedQuery.get("handtag"), "fixture");
  assert.deepEqual(delays((await import("../src/config.js?speed-case=replaced-url")).config), [600, 600]);
  modal.pickPlaySettings();
  form = overlay.querySelector("form");
  const beforeReset = [...stored];
  form.querySelector("#reset").click();
  assert.equal(location.search, `?${savedQuery}`);
  assert.deepEqual([...stored], beforeReset);
  form.querySelector(".settings-apply").click();
  assert.deepEqual(JSON.parse(stored.get("mahjongConfig")), { unrelated: true });
});

test("音效 defaults to muted and an explicit enabled preference persists until reset", async () => {
  config.USE_SOUND = false;
  modal.close();
  modal.pickPlaySettings();
  let form = overlay.querySelector("form");
  let sound = form.querySelector(".use_sound");
  assert.equal(sound.value, "false");
  assert.equal(sound.parentNode.children[0].textContent, "音效");
  assert.deepEqual(sound.options.map(option => option.textContent), ["開啟", "關閉"]);
  input(sound, "true");
  form.querySelector(".settings-cancel").click();
  assert.equal(config.USE_SOUND, false);
  assert.equal(stored.has("mahjongUseSound"), false);

  modal.pickPlaySettings();
  form = overlay.querySelector("form");
  sound = form.querySelector(".use_sound");
  assert.equal(sound.value, "false");
  input(sound, "true");
  form.querySelector(".settings-apply").click();
  assert.equal(stored.get("mahjongUseSound"), "true");
  assert.equal(new URLSearchParams(location.search).get("use_sound"), "true");
  modal.pickPlaySettings();
  form = overlay.querySelector("form");
  sound = form.querySelector(".use_sound");
  form.querySelector("#reset").click();
  assert.equal(sound.value, "false");
  assert.equal(config.USE_SOUND, true);
  assert.equal(stored.get("mahjongUseSound"), "true");
  form.querySelector(".settings-apply").click();
  assert.equal(stored.has("mahjongUseSound"), false);
  assert.equal(config.USE_SOUND, false);
  assert.equal((await import("../src/config.js?speed-case=sound-reset")).config.USE_SOUND, false);
});

test("applying keeps hidden debug settings and saves observation and advanced controls when available", t => {
  const previous = { DEBUG: config.DEBUG, FORCE_DRAW: config.FORCE_DRAW, WALL_HACK: config.WALL_HACK };
  t.after(() => { config.set(previous); modal.close(); });
  config.set({ DEBUG: false, FORCE_DRAW: true, WALL_HACK: "open_mahjong_win_on_discard" });
  location.search = "?DEBUG=false&pause_on_hand=7";
  modal.close();
  modal.pickPlaySettings();
  let form = overlay.querySelector("form");
  assert.equal(form.querySelector(".force_draw"), null);
  assert.equal(form.querySelector(".wall_hack"), null);
  input(form.querySelector(".show_open_hands"), "true");
  input(form.querySelector(".debug"), "true");
  input(form.querySelector(".claim_interval"), "900");
  assert.equal(form.querySelector(".settings-apply").textContent, "儲存");
  assert.match(overlay.querySelector(".settings-intro").textContent, /繼續目前牌局/);
  const navigationBefore = location.navigations;
  form.querySelector(".settings-apply").click();
  assert.equal(location.navigations, navigationBefore);
  const applied = new URLSearchParams(location.search);
  assert.equal(applied.get("wall_hack"), "open_mahjong_win_on_discard");
  assert.equal(applied.get("force_draw"), "true");
  assert.equal(applied.has("debug"), false);
  assert.equal(applied.has("DEBUG"), false);
  assert.equal(applied.get("pause_on_hand"), "7");
  assert.equal(applied.get("claim_interval"), "900");
  assert.equal(stored.get("mahjongShowOpenHands"), "true");

  config.set({ DEBUG: true });
  modal.close();
  modal.pickPlaySettings();
  form = overlay.querySelector("form");
  assert.equal(form.querySelector(".wall_hack").value, "open_mahjong_win_on_discard");
  assert.equal(form.querySelector(".force_draw").value, "true");
  assert.equal(form.querySelector(".seed").type, "number");
  assert.equal(form.querySelector(".bot_chicken_threshold").type, "number");
  input(form.querySelector(".force_draw"), "false");
  input(form.querySelector(".write_game_log"), "true");
  form.querySelector(".settings-cancel").click();
  assert.equal(location.search, `?${applied}`);
  assert.equal(overlay.querySelector("form"), null);

  modal.pickPlaySettings();
  form = overlay.querySelector("form");
  form.querySelector("#reset").click();
  for (const key of ["force_draw", "wall_hack", "seed", "bot_chicken_threshold", "write_game_log"]) {
    assert.equal(form.querySelector(`.${key}`).value, String(config.DEFAULT_CONFIG[key.toUpperCase()]));
  }
  input(form.querySelector(".seed"), "314");
  input(form.querySelector(".bot_chicken_threshold"), "0");
  form.querySelector(".settings-apply").click();
  assert.deepEqual(Object.fromEntries(new URLSearchParams(location.search)), { seed: "314", bot_chicken_threshold: "0" });
});

test("restoring settings is a cancellable draft and save clears hidden overrides while retaining new zero and false edits", async t => {
  const current = {
    DEBUG: false, TURN_DIRECTION: "clockwise", SHOW_OPEN_HANDS: true, USE_SOUND: false,
    PLAY_INTERVAL: 450, BOT_PLAY_DELAY: 2600, CLAIM_INTERVAL: 0, HAND_INTERVAL: 0,
    PLAY_IMMEDIATELY: true, PAUSE_ON_BLUR: false, SHOW_CLAIM_SUGGESTION: false, SHOW_BOT_SUGGESTION: false,
    FORCE_DRAW: true, WALL_HACK: "open_mahjong_win_on_discard", WRITE_GAME_LOG: true, SEED: 72,
  };
  const prior = Object.fromEntries(Object.keys(current).map(key => [key, config[key]]));
  t.after(() => { config.set(prior); modal.close(); stored.clear(); location.search = ""; });
  config.set(current);
  stored.clear();
  stored.set("mahjongConfig", JSON.stringify({ DEBUG: false, PLAY_INTERVAL: 450, BOT_PLAY_DELAY: 2600, unrelated: "keep" }));
  stored.set("mahjongTurnDirection", "clockwise");
  stored.set("mahjongShowOpenHands", "true");
  stored.set("mahjongUseSound", "false");
  const saved = [...stored];
  const original = "?debug=false&force_draw=true&wall_hack=open_mahjong_win_on_discard&write_game_log=true&seed=72&pause_on_hand=7";
  location.search = original;
  const navigationBefore = location.navigations;
  const open = () => {
    modal.pickPlaySettings();
    return overlay.querySelector("form");
  };
  modal.close();
  let form = open();
  input(form.querySelector(".computer_speed"), "fast");
  form.querySelector("#reset").click();
  assert.equal(overlay.querySelector("form"), form);
  assert.equal(form.querySelector(".computer_speed").value, "normal");
  for (const key of Object.keys(current)) {
    const field = form.querySelector(`.${key.toLowerCase()}`);
    if (field) assert.equal(field.value, String(config.DEFAULT_CONFIG[key]));
  }
  assert.equal(form.querySelector(".wall_hack"), null);
  assert.equal(location.search, original);
  assert.equal(location.navigations, navigationBefore);
  assert.deepEqual([...stored], saved);
  assert.deepEqual(Object.fromEntries(Object.keys(current).map(key => [key, config[key]])), current);

  form.querySelector(".settings-cancel").click();
  assert.equal(overlay.querySelector("form"), null);
  assert.equal(location.search, original);
  assert.equal(location.navigations, navigationBefore);
  assert.deepEqual([...stored], saved);

  form = open();
  assert.equal(form.querySelector(".debug").value, "false");
  assert.equal(form.querySelector(".computer_speed").value, "custom");
  assert.equal(form.querySelector(".play_interval").value, "450");
  form.querySelector("#reset").click();
  input(form.querySelector(".play_interval"), "0");
  input(form.querySelector(".claim_interval"), "0");
  assert.equal(form.querySelector(".pause_on_blur").value, "false");
  input(form.querySelector(".pause_on_blur"), "true");
  input(form.querySelector(".use_sound"), "false");
  assert.equal(form.querySelector(".computer_speed").value, "custom");
  assert.equal(form.querySelector(".settings-apply").textContent, "儲存並重新開局");
  form.querySelector(".settings-apply").click();
  assert.equal(location.navigations, navigationBefore + 1);
  assert.deepEqual(Object.fromEntries(new URLSearchParams(location.search)), {
    pause_on_blur: "true", play_interval: "0", claim_interval: "0",
  });
  assert.deepEqual(JSON.parse(stored.get("mahjongConfig")), { unrelated: "keep", PLAY_INTERVAL: 0 });
  assert.equal(stored.has("mahjongUseSound"), false);
  assert.equal(stored.has("mahjongTurnDirection"), false);
  assert.equal(stored.has("mahjongShowOpenHands"), false);
  const reloaded = (await import("../src/config.js?speed-case=restored-and-edited")).config;
  assert.deepEqual(delays(reloaded), [0, 1200]);
  assert.equal(reloaded.USE_SOUND, false);
  assert.equal(reloaded.PAUSE_ON_BLUR, true);
  assert.equal(reloaded.CLAIM_INTERVAL, 0);
});

test("debug defaults on, saves an override and resets while keeping opponents' hands hidden on the board", async t => {
  const previous = config.DEBUG;
  t.after(() => { config.set({ DEBUG: previous }); modal.close(); stored.clear(); location.search = ""; });
  stored.clear();
  location.search = "";
  assert.equal(config.DEFAULT_CONFIG.DEBUG, true);
  const fresh = await import("../src/config.js?debug-case=default");
  assert.equal(fresh.config.DEBUG, true);
  assert.equal(fresh.shouldShowOpenHands(), false);
  assert.equal(fresh.config.WRITE_GAME_LOG, false);
  config.set({ DEBUG: true });
  modal.close();
  modal.pickPlaySettings();
  let form = overlay.querySelector("form");
  assert.equal(form.querySelector(".debug").value, "true");
  assert.ok(form.querySelector(".wall_hack"));
  input(form.querySelector(".debug"), "false");
  form.querySelector(".settings-cancel").click();
  assert.equal(stored.has("mahjongConfig"), false);

  modal.pickPlaySettings();
  form = overlay.querySelector("form");
  input(form.querySelector(".debug"), "false");
  form.querySelector(".settings-apply").click();
  assert.equal(JSON.parse(stored.get("mahjongConfig")).DEBUG, false);
  assert.equal(new URLSearchParams(location.search).get("debug"), "false");
  assert.equal((await import("../src/config.js?debug-case=off-url")).config.DEBUG, false);

  location.search = "";
  assert.equal((await import("../src/config.js?debug-case=saved-off")).config.DEBUG, false);
  location.search = "?debug=true";
  assert.equal((await import("../src/config.js?debug-case=on-url")).config.DEBUG, true);
  assert.equal(JSON.parse(stored.get("mahjongConfig")).DEBUG, false);

  config.set({ DEBUG: false });
  modal.close();
  modal.pickPlaySettings();
  form = overlay.querySelector("form");
  assert.equal(form.querySelector(".debug").value, "false");
  assert.equal(form.querySelector(".wall_hack"), null);
  const searchBeforeRestore = location.search;
  form.querySelector("#reset").click();
  assert.equal(form.querySelector(".debug").value, "true");
  assert.equal(location.search, searchBeforeRestore);
  assert.equal(JSON.parse(stored.get("mahjongConfig")).DEBUG, false);
  form.querySelector(".settings-apply").click();
  assert.equal(new URLSearchParams(location.search).has("debug"), false);
  assert.equal(JSON.parse(stored.get("mahjongConfig") ?? "{}").DEBUG, undefined);
  assert.equal((await import("../src/config.js?debug-case=reset")).config.DEBUG, true);
  location.search = "?debug=false";
  assert.equal((await import("../src/config.js?debug-case=override-default")).config.DEBUG, false);
});
