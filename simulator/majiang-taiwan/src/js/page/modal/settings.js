import {
  computerSpeedPresets, config, saveComputerTiming, saveDebugPreference, saveOpenHands, saveSoundPreference, saveTurnDirection,
} from "../../../config.js";
import { WallHack } from "../../core/game/wall/wall-hack.js";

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
      { key: "turn_direction", label: "打牌輪序", choices: {
        counterclockwise: "逆時針（下家在右）",
        clockwise: "順時針（下家在左）",
      } },
      { key: "play_immediately", label: "直接開始遊戲", choices: toggleLabels },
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
      { key: "force_draw", label: "模擬上局流局", choices: toggleLabels, debugOnly: true },
      { key: "write_game_log", label: "結束後產生記錄檔", choices: toggleLabels, debugOnly: true },
      { key: "seed", label: "亂數種子", debugOnly: true },
      { key: "bot_chicken_threshold", label: "電腦快速出牌門檻", debugOnly: true },
      { key: "wall_hack", label: "指定牌山", debugOnly: true },
    ],
  },
];

function restartWith(search) {
  if (globalThis.location.search === search) globalThis.location.reload();
  else globalThis.location.search = search;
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
    intro.textContent = "儲存設定會結束目前的牌局並重新開始。";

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
      const draftValue = key => controls.get(key)?.value ?? String((restoredDefaults ? defaults : config)[key.toUpperCase()]);
      const savedValue = key => {
        const value = draftValue(key);
        return restoredDefaults && value === String(defaults[key.toUpperCase()]) ? undefined : value;
      };
      const savedToggle = key => {
        const value = savedValue(key);
        return value === undefined ? undefined : value === "true";
      };
      saveTurnDirection(savedValue("turn_direction"));
      saveOpenHands(savedToggle("show_open_hands"));
      saveSoundPreference(savedToggle("use_sound"));
      saveDebugPreference(savedToggle("debug"));
      saveComputerTiming(savedValue("play_interval"), savedValue("bot_play_delay"));

      const keys = settingsGroups.flatMap(({ settings }) => settings.map(({ key }) => key));
      const params = new URLSearchParams(restoredDefaults ? "" : globalThis.location.search);
      for (const key of [...params.keys()]) {
        if (keys.includes(key.toLowerCase())) params.delete(key);
      }
      for (const key of keys) {
        if (key === "computer_speed") continue;
        const value = draftValue(key);
        if (value !== String(defaults[key.toUpperCase()])) params.set(key, value);
      }
      restartWith(params.size ? `?${params}` : "");
    });

    const actions = document.createElement("div");
    actions.className = "settings-actions";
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
      intro.textContent = "已填入預設值。你可以繼續修改，或儲存並重新開局。";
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
    apply.textContent = "儲存並重新開局";
    actions.append(reset, cancel, apply);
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
    caption.textContent = label;

    if (key === "wall_hack") {
      choices = Object.fromEntries([["", "不指定"], ...Object.keys(WallHack.hacks).map(name => [name, name])]);
    }
    const control = document.createElement(choices ? "select" : "input");
    control.className = `settings-control ${key}`;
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
