import {
  computerSpeedPresets, config, saveComputerTiming, saveDebugPreference, saveOpenHands, saveSoundPreference, saveTurnDirection,
  shouldShowOpenHands,
} from "../../../config.js";
import { WallHack } from "../../core/game/wall/wall-hack.js";
import { applyTableSound } from "../audio.js";

const computerSpeedLabels = {
  extreme: "極快",
  fast: "快速",
  normal: "正常",
  slow: "慢速（方便看牌）",
  custom: "自訂",
};
const toggleLabels = { true: "開啟", false: "關閉" };

function matchingComputerSpeed(playInterval, botPlayDelay) {
  return Object.keys(computerSpeedPresets).find(
    preset => computerSpeedPresets[preset] === playInterval && computerSpeedPresets[preset] === botPlayDelay
  ) ?? "custom";
}

const settingsGroups = [
  {
    id: "game", title: "牌局", settings: [
      { key: "turn_direction", label: "打牌輪序", restart: true, choices: {
        counterclockwise: "逆時針（下家在右）",
        clockwise: "順時針（下家在左）",
      } },
      { key: "play_immediately", label: "直接開始遊戲（下次開啟時）", choices: toggleLabels },
      { key: "auto_next_hand", label: "觀戰時自動打下一局", choices: toggleLabels },
      { key: "pause_on_blur", label: "切出視窗時暫停", choices: toggleLabels },
    ],
  },
  {
    id: "display", title: "顯示與聲音", settings: [
      { key: "show_open_hands", label: "四家攤牌（觀察模式）", choices: toggleLabels },
      { key: "show_claim_suggestion", label: "標示可吃碰的牌", choices: toggleLabels },
      { key: "show_bot_suggestion", label: "顯示電腦建議", choices: toggleLabels },
      { key: "use_sound", label: "音效", choices: toggleLabels },
    ],
  },
  {
    id: "timing", title: "時間", settings: [
      { key: "computer_speed", label: "電腦出牌速度", choices: computerSpeedLabels },
      { key: "play_interval", label: "人機對局每手間隔（毫秒）", min: 0 },
      { key: "bot_play_delay", label: "觀戰每手間隔（毫秒）", min: 0 },
      { key: "claim_interval", label: "叫牌等待（毫秒）", min: 0 },
      { key: "hand_interval", label: "每局間隔（毫秒）", min: 0 },
      { key: "bot_delay_before_discard_ends", label: "電腦反應延遲（毫秒）", min: 0 },
    ],
  },
  {
    id: "advanced", title: "進階", settings: [
      { key: "debug", label: "除錯模式", choices: toggleLabels },
      { key: "force_draw", label: "模擬上局流局（下局生效）", choices: toggleLabels, debugOnly: true },
      { key: "write_game_log", label: "結束後產生記錄檔", choices: toggleLabels, debugOnly: true },
      { key: "seed", label: "亂數種子", debugOnly: true, restart: true },
      { key: "bot_chicken_threshold", label: "電腦快速出牌門檻（下局生效）", debugOnly: true },
      { key: "wall_hack", label: "指定牌山", debugOnly: true, restart: true },
    ],
  },
];
const persistentSettings = settingsGroups.flatMap(({ settings }) => settings).filter(({ key }) => key !== "computer_speed");
const settingsKeys = new Set(["computer_speed", ...persistentSettings.map(({ key }) => key)]);

function restartWith(search) {
  if (globalThis.location.search === search) globalThis.location.reload();
  else globalThis.location.search = search;
}

function saveSearch(search) {
  if (globalThis.location.search === search) return;
  const url = new URL(globalThis.location.href);
  url.search = search;
  globalThis.history.replaceState(globalThis.history.state, "", url);
}

class SettingsModal {
  constructor(modal) {
    this.modal = modal;
  }

  show() {
    const panel = this.modal.makePanel("settings", { tableTool: "settings" });
    const heading = document.createElement("h2");
    heading.id = "game-settings-heading";
    heading.className = "settings-heading";
    heading.textContent = "遊戲設定";
    heading.tabIndex = -1;
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-labelledby", heading.id);

    const intro = document.createElement("p");
    intro.className = "settings-intro";
    intro.setAttribute("aria-live", "polite");

    const form = document.createElement("form");
    form.name = "settings";
    form.className = "settings-form";
    const groups = document.createElement("div");
    groups.className = "settings-groups";
    const controls = new Map();
    for (const { id, title, settings } of settingsGroups) {
      const group = document.createElement("fieldset");
      group.className = "settings-group";
      group.dataset.settingsGroup = id;
      const legend = document.createElement("legend");
      legend.className = "settings-group-title";
      legend.textContent = title;
      const fields = document.createElement("div");
      fields.className = "settings-fields";
      for (const setting of settings) {
        if (setting.debugOnly && !config.DEBUG) continue;
        fields.append(this.makeField(setting, controls));
      }
      group.append(legend, fields);
      groups.append(group);
    }

    const playInterval = controls.get("play_interval");
    const botPlayDelay = controls.get("bot_play_delay");
    const speed = controls.get("computer_speed");
    const defaults = config.DEFAULT_CONFIG;
    let restoredDefaults = false;
    const draftValue = key => {
      const name = key.toUpperCase();
      const control = controls.get(key);
      if (!control) return (restoredDefaults ? defaults : config)[name];
      const value = control.value;
      if (typeof defaults[name] === "boolean") return value === "true";
      if (typeof defaults[name] === "number") return value ? Number(value) : config[name];
      return value;
    };
    const changed = ({ key }) => draftValue(key) !== config[key.toUpperCase()];
    const restartChanges = () => persistentSettings.filter(setting => setting.restart && changed(setting));
    speed.addEventListener("input", () => {
      const delay = computerSpeedPresets[speed.value];
      if (delay === undefined) return;
      playInterval.value = String(delay);
      botPlayDelay.value = String(delay);
    });
    for (const timing of [playInterval, botPlayDelay]) {
      timing.addEventListener("input", () => { speed.value = "custom"; });
    }

    form.addEventListener("submit", event => {
      event.preventDefault();
      if (this.modal.panels.at(-1) !== panel) return;
      const savedValue = key => {
        const value = draftValue(key);
        return restoredDefaults && value === defaults[key.toUpperCase()] ? undefined : value;
      };
      saveTurnDirection(savedValue("turn_direction"));
      saveOpenHands(savedValue("show_open_hands"));
      saveSoundPreference(savedValue("use_sound"));
      saveDebugPreference(savedValue("debug"));
      saveComputerTiming(savedValue("play_interval"), savedValue("bot_play_delay"));

      const params = new URLSearchParams(restoredDefaults ? "" : globalThis.location.search);
      for (const key of [...params.keys()]) {
        if (settingsKeys.has(key.toLowerCase())) params.delete(key);
      }
      for (const { key } of persistentSettings) {
        const value = draftValue(key);
        if (value !== defaults[key.toUpperCase()]) params.set(key, value);
      }
      const search = params.size ? `?${params}` : "";
      if (restartChanges().length) {
        restartWith(search);
        return;
      }

      saveSearch(search);
      const liveChanges = persistentSettings.filter(changed);
      const previouslyOpen = shouldShowOpenHands();
      config.set(Object.fromEntries(liveChanges
        .filter(({ key }) => key !== "use_sound")
        .map(({ key }) => [key.toUpperCase(), draftValue(key)])));
      const open = shouldShowOpenHands();
      if (open !== previouslyOpen) {
        const players = globalThis.currentGame?.players;
        const ui = players?.[0]?.ui;
        if (ui) for (const player of players.slice(1)) ui.renderOpenHand(player, open);
      }
      applyTableSound(draftValue("use_sound"));
      this.modal.close();
    });

    const actions = document.createElement("div");
    actions.className = "settings-actions";
    const modePicker = document.createElement("button");
    modePicker.type = "button";
    modePicker.className = "settings-mode-picker";
    modePicker.textContent = "回到模式選擇";
    modePicker.title = "結束目前牌局並回到遊戲模式選擇";
    modePicker.addEventListener("click", () => {
      if (this.modal.panels.at(-1) !== panel) return;
      const params = new URLSearchParams(globalThis.location.search);
      params.set("return_to_mode", "1");
      restartWith(`?${params}`);
    });
    const reset = document.createElement("button");
    reset.type = "button";
    reset.id = "reset";
    reset.className = "settings-reset";
    reset.textContent = "恢復預設";
    reset.addEventListener("click", () => {
      restoredDefaults = true;
      for (const [key, control] of controls) {
        if (key !== "computer_speed") control.value = String(defaults[key.toUpperCase()]);
      }
      speed.value = matchingComputerSpeed(defaults.PLAY_INTERVAL, defaults.BOT_PLAY_DELAY);
      updateSaveAction();
    });
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "settings-cancel";
    cancel.textContent = "取消";
    cancel.addEventListener("click", () => {
      if (this.modal.panels.at(-1) === panel) this.modal.close();
    });
    const apply = document.createElement("button");
    apply.type = "submit";
    apply.id = "ok";
    apply.className = "settings-apply";
    const updateSaveAction = () => {
      const restarting = restartChanges();
      apply.textContent = restarting.length ? "儲存並重新開局" : "儲存";
      const notice = restarting.length
        ? `變更${restarting.map(({ label }) => `「${label}」`).join("、")}會結束目前牌局並重新開局。`
        : "儲存後繼續目前牌局。出牌速度會從下一次安排出牌起生效。";
      intro.textContent = (restoredDefaults ? "已填入預設值。" : "") + notice;
    };
    for (const control of controls.values()) control.addEventListener("input", updateSaveAction);
    updateSaveAction();
    actions.append(reset, modePicker, cancel, apply);
    form.append(groups, actions);
    panel.append(heading, intro, form);
    panel.gainFocus = () => heading.focus();
    panel.gainFocus();
  }

  makeField({ key, label, choices, min }, controls) {
    const row = document.createElement("label");
    row.className = "settings-field";
    const caption = document.createElement("span");
    caption.className = "settings-field-label";
    caption.id = `game-settings-${key}-label`;
    caption.textContent = label;

    if (key === "wall_hack") {
      choices = Object.fromEntries([["", "不指定"], ...Object.keys(WallHack.hacks).map(name => [name, name])]);
    }
    const control = document.createElement(choices ? "select" : "input");
    control.className = `settings-control ${key}`;
    control.setAttribute("aria-labelledby", caption.id);
    control.name = key;
    if (choices) {
      for (const [value, text] of Object.entries(choices)) {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = text;
        control.append(option);
      }
    } else {
      control.type = "number";
      if (min !== undefined) control.min = String(min);
      control.step = "any";
      control.required = true;
    }
    if (key === "computer_speed") {
      control.value = matchingComputerSpeed(config.PLAY_INTERVAL, config.BOT_PLAY_DELAY);
    } else {
      const current = config[key.toUpperCase()];
      control.value = String(choices === toggleLabels ? Boolean(current) : current);
    }
    row.append(caption, control);
    controls.set(key, control);
    return row;
  }
}

export { SettingsModal };
