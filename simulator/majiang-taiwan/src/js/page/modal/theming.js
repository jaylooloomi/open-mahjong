import { setStyleSheet, TileSetManager } from "../utils.js";

const preferenceKey = "mahjongTableTheme";
const themes = [
  { id: "jade", name: "深翡翠" },
  { id: "indigo", name: "深靛藍" },
  { id: "classic", name: "經典山水" },
];
const legacyBackgrounds = {
  mahjongBackground: ".board .discards",
  mahjongSidebar: ".board .sidebar",
  mahjongPlayerBanks: ".players .player",
};
const legacyKeys = [...Object.keys(legacyBackgrounds), "mahjongTileset", "mahjongCSS"];

function readPreference(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

class ThemeModal {
  constructor(modal) {
    this.modal = modal;
    const stored = readPreference(preferenceKey);
    const savedTheme = themes.find(theme => theme.id === stored);
    const legacy = savedTheme ? null : Object.fromEntries(legacyKeys.map(key => [key, readPreference(key)]));
    this.usingLegacy = legacy !== null && Object.values(legacy).some(Boolean);
    this.apply(savedTheme?.id ?? (this.usingLegacy ? "classic" : "jade"));
    if (this.usingLegacy) {
      for (const [key, selector] of Object.entries(legacyBackgrounds)) {
        if (legacy[key]) setStyleSheet(key, `${selector} { background-image: url(${legacy[key]}); }`);
      }
    }
    if (this.usingLegacy && legacy.mahjongTileset) {
      TileSetManager.createTileSetCSS(legacy.mahjongTileset).then(css => {
        if (this.usingLegacy) setStyleSheet("mahjongTileset", css);
      });
    } else {
      TileSetManager.loadDefault();
    }
  }

  apply(id) {
    this.currentTheme = id;
    document.documentElement.dataset.tableTheme = id;
  }

  select(id) {
    if (!themes.some(theme => theme.id === id)) return;
    if (this.usingLegacy) {
      this.usingLegacy = false;
      legacyKeys.forEach(key => document.getElementById(key)?.remove());
      if (readPreference("mahjongTileset")) TileSetManager.loadDefault();
    }
    this.apply(id);
    try {
      localStorage.setItem(preferenceKey, id);
    } catch {
      // The selected theme still applies for the current page.
    }
  }

  show() {
    const panel = this.modal.makePanel("table-theme-picker", { tableTool: "theme" });
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-labelledby", "table-theme-title");

    const title = element("h3", "table-theme-title", "外觀主題");
    title.id = "table-theme-title";
    const choices = element("div", "table-theme-choices");
    const buttons = themes.map(({ id, name }) => {
      const button = element("button", "table-theme-choice");
      button.type = "button";
      button.dataset.themeChoice = id;
      button.setAttribute("aria-pressed", String(id === this.currentTheme));

      const preview = element("span", "table-theme-preview");
      preview.setAttribute("aria-hidden", "true");
      const tiles = element("span", "table-theme-preview-tiles");
      for (const face of [0, 13, 22]) {
        const tile = element("span", "table-theme-preview-tile");
        tile.setAttribute("tile", String(face));
        tiles.append(tile);
      }
      preview.append(tiles);
      button.append(preview, element("span", "table-theme-name", name));
      button.addEventListener("click", () => {
        this.select(id);
        for (const choice of buttons) {
          choice.setAttribute("aria-pressed", String(choice.dataset.themeChoice === this.currentTheme));
        }
      });
      return button;
    });
    choices.append(...buttons);

    const close = element("button", "action-button table-theme-close", "關閉");
    close.type = "button";
    const dismiss = () => {
      if (this.modal.panels.at(-1) === panel) this.modal.close();
    };
    close.addEventListener("click", dismiss);
    panel.addEventListener("keydown", event => {
      if (event.key === "Escape") {
        event.preventDefault();
        dismiss();
      }
    });

    panel.append(title, choices, close);
    panel.gainFocus = () => buttons.find(button => button.dataset.themeChoice === this.currentTheme)?.focus();
    panel.gainFocus();
  }
}

export { ThemeModal };
