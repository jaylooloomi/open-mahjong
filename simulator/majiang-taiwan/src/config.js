import { Random } from "./js/core/utils/prng.js";
import { playlog } from "./js/core/utils/logger.js";

import "./js/core/scoring/taiwan-classical.js";

const noop = () => { };
const __console_debug = console.debug.bind(console);
const computerSpeedPresets = Object.freeze({ extreme: 100, fast: 600, normal: 1200, slow: 2000 });
const computerTimingKeys = ["PLAY_INTERVAL", "BOT_PLAY_DELAY"];

const DEFAULT_CONFIG = {
  // Show advanced diagnostics and enable browser console debug output.
  DEBUG: true,

  // This flag also needs no explanation
  USE_SOUND: false,

  // The pseudo-random number generator seed.
  // This value lets us "replay" problematic
  // games to find out where things go wrong.
  SEED: 0,

  // The ruleset to play with.
  RULES: `Taiwan Classical`,

  // Physical seating around the table. Logical player IDs keep their order.
  TURN_DIRECTION: "counterclockwise",

  SHOW_OPEN_HANDS: false,

  // This determines whether you get asked to
  // choose normal vs. automated play when you
  // load the page.
  PLAY_IMMEDIATELY: false,
  AUTO_NEXT_HAND: true,

  // Continue the game when the page loses focus unless the player opts in.
  PAUSE_ON_BLUR: false,

  // Debugging around drawn hands requires
  // being able to force a draw
  FORCE_DRAW: false,

  // This determines whether we bypass the
  // separation of concern and force bots to
  // update the player's ui, even though they
  // normally would have no way to access it.
  FORCE_OPEN_BOT_PLAY: false,

  // Highlight discarded tiles if the human
  // player can claim them for something.
  SHOW_CLAIM_SUGGESTION: true,

  // Work play suggestions as determined by
  // the bot that underpins the human player
  // into the game UI.
  SHOW_BOT_SUGGESTION: true,

  // How likely are bots to go for chicken
  // hands, rather than for hands worth points?
  //
  // Set this to 1 to turn all bots into chickens!
  //
  // Set this to 0 to turn off chicken hands
  // (except when a bot goes into panic mode).
  //
  // Defaults to a roughly 1:72 chance to
  // chicken. Note that once panic mode sets in,
  // this value doubles with each check.
  BOT_CHICKEN_THRESHOLD: 0.0008,

  // The number of milliseconds the game
  // allows players to lay claim to a discard.
  // Bots need nowhere near this much, but
  // humans tend to need more than a few ms!
  CLAIM_INTERVAL: 5000,

  // The number of milliseconds between
  // players taking their turn.
  PLAY_INTERVAL: computerSpeedPresets.normal,

  // The number of milliseconds pause
  // between playing "hands".
  HAND_INTERVAL: 3000,

  // The number of milliseconds that
  // the bots will wait before putting
  // in their claim for a discard.
  // If this is 0, humans feel like they
  // are playing bots. Which they are.
  // But if this is a few hundred ms,
  // game play "Feel" more natural.
  BOT_DELAY_BEFORE_DISCARD_ENDS: 300,

  // When autoplay is enabled, how fast
  // should the bots play, for people to
  // be able to enjoy what's happening?
  BOT_PLAY_DELAY: computerSpeedPresets.normal,

  // Turning on wall hacks will set the wall
  // to very specific walls for debugging
  // purposes. This option simple fixes the
  // wall to a pattern on reset() so you can't
  // play a game if you use this. You just
  // get to debug a very specific situation.
  WALL_HACK: "",

  // Write the game log to disk, or to a new
  // tab as a text file.
  WRITE_GAME_LOG: false,
};

function readStoredConfiguration() {
  try {
    const stored = JSON.parse(localStorage.getItem("mahjongConfig") || "{}");
    return stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
  } catch {
    return {};
  }
}

function writeStoredConfiguration(stored) {
  if (Object.keys(stored).length) localStorage.setItem("mahjongConfig", JSON.stringify(stored));
  else localStorage.removeItem("mahjongConfig");
}

function parseComputerDelay(value) {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return undefined;
  const delay = Number(value);
  return Number.isFinite(delay) && delay >= 0 ? delay : undefined;
}

function saveComputerTiming(playInterval, botPlayDelay) {
  const stored = readStoredConfiguration();
  for (const [index, value] of [playInterval, botPlayDelay].entries()) {
    const key = computerTimingKeys[index];
    const delay = parseComputerDelay(value);
    delete stored[key.toLowerCase()];
    if (delay === undefined) delete stored[key];
    else stored[key] = delay;
  }
  writeStoredConfiguration(stored);
}

const fromStorage = readStoredConfiguration();
let currentConfig = { ...fromStorage, ...DEFAULT_CONFIG };

// runtime overrides?
let queryArgs = globalThis.location.search.replace(
  /([a-z_]+)=/g,
  (a, b) => b.toUpperCase() + "="
);

let params = new URLSearchParams(queryArgs);
let urlConfig = Object.fromEntries(params.entries());

currentConfig = Object.assign(currentConfig, urlConfig);
currentConfig.AUTO_NEXT_HAND = parseBooleanPreference(urlConfig.AUTO_NEXT_HAND) ?? DEFAULT_CONFIG.AUTO_NEXT_HAND;
currentConfig.DEBUG = parseBooleanPreference(urlConfig.DEBUG) ??
  parseBooleanPreference(fromStorage.DEBUG) ??
  parseBooleanPreference(fromStorage.debug) ?? DEFAULT_CONFIG.DEBUG;
for (const key of computerTimingKeys) {
  const savedDelay = parseComputerDelay(fromStorage[key]) ?? parseComputerDelay(fromStorage[key.toLowerCase()]);
  currentConfig[key] = parseComputerDelay(urlConfig[key]) ?? savedDelay ?? DEFAULT_CONFIG[key];
}

const turnDirectionPreference = "mahjongTurnDirection";
const openHandsPreference = "mahjongShowOpenHands";
const soundPreference = "mahjongUseSound";
const requestedTurnDirection = urlConfig.TURN_DIRECTION ?? localStorage.getItem(turnDirectionPreference);
currentConfig.TURN_DIRECTION = requestedTurnDirection === "clockwise" ? "clockwise" : DEFAULT_CONFIG.TURN_DIRECTION;
currentConfig.SHOW_OPEN_HANDS = (urlConfig.SHOW_OPEN_HANDS ?? localStorage.getItem(openHandsPreference)) === "true";
currentConfig.USE_SOUND = parseBooleanPreference(urlConfig.USE_SOUND) ??
  parseBooleanPreference(localStorage.getItem(soundPreference)) ??
  parseBooleanPreference(fromStorage.USE_SOUND ?? fromStorage.use_sound) ?? DEFAULT_CONFIG.USE_SOUND;
document.documentElement.dataset.turnDirection = currentConfig.TURN_DIRECTION;

function parseBooleanPreference(value) {
  if ([true, "true", 1, "1"].includes(value)) return true;
  if ([false, "false", 0, "0"].includes(value)) return false;
  return undefined;
}

function saveDebugPreference(enabled) {
  const stored = readStoredConfiguration();
  delete stored.debug;
  if (enabled === undefined || enabled === DEFAULT_CONFIG.DEBUG) delete stored.DEBUG;
  else stored.DEBUG = enabled;
  writeStoredConfiguration(stored);
}

function saveSoundPreference(enabled) {
  if (enabled === undefined) {
    localStorage.removeItem(soundPreference);
    const stored = readStoredConfiguration();
    if (!Object.hasOwn(stored, "USE_SOUND") && !Object.hasOwn(stored, "use_sound")) return;
    delete stored.USE_SOUND;
    delete stored.use_sound;
    writeStoredConfiguration(stored);
  } else {
    localStorage.setItem(soundPreference, String(enabled));
  }
}

function saveTurnDirection(direction) {
  if (direction === "clockwise" || direction === "counterclockwise") {
    localStorage.setItem(turnDirectionPreference, direction);
  } else {
    localStorage.removeItem(turnDirectionPreference);
  }
}

function saveOpenHands(value) {
  if (value === undefined) localStorage.removeItem(openHandsPreference);
  else localStorage.setItem(openHandsPreference, String(value));
}

function shouldShowOpenHands() {
  return config.SHOW_OPEN_HANDS || config.BOT_PLAY || config.FORCE_OPEN_BOT_PLAY;
}

for (const [key, value] of Object.entries(currentConfig)) {
  if (value === "true") currentConfig[key] = true;
  if (value === "false") currentConfig[key] = false;
  if (value == parseFloat(value)) currentConfig[key] = parseFloat(value); // note: == rather than ===
}


console.log("playing with", currentConfig);

if (currentConfig.WALL_HACK) currentConfig.FORCE_OPEN_BOT_PLAY = true;

// Taiwan 16-tile mahjong: hand size and set count
const HAND_TILE_COUNT = 16;  // 台灣麻將：16 張手牌
const REQUIRED_SETS = 5;     // 5 面子 + 1 雀頭
const BASE_SCORE = 300;      // 底
const TAI_SCORE = 20;        // 每台分數

// Constants used during play, for determining
// claim types on discarded tiles.
const CLAIM = {
  IGNORE: 0,
  PAIR: 1,
  CHOW: 2,
  CHOW1: 4, // first tile in pattern: X**
  CHOW2: 5, // middle tile in pattern: *X*
  CHOW3: 6, // last time in pattern: **X
  PUNG: 8,
  KONG: 16,
  SET: 30, // masks 0b.0001.1110
  WIN: 32,
};

// This is a legacy list and needs to just be
// removed from the game code, with "CLAIM"
// getting renamed to something more general.
const Constants = {
  PAIR: CLAIM.PAIR,
  CHOW: CLAIM.CHOW,
  CHOW1: CLAIM.CHOW1,
  CHOW2: CLAIM.CHOW2,
  CHOW3: CLAIM.CHOW3,
  PUNG: CLAIM.PUNG,
  KONG: CLAIM.KONG,
  SET: CLAIM.SET,
  WIN: CLAIM.WIN,
};

// Tile names...
const TILE_NAMES = {
  0: "bamboo 1",
  1: "bamboo 2",
  2: "bamboo 3",
  3: "bamboo 4",
  4: "bamboo 5",
  5: "bamboo 6",
  6: "bamboo 7",
  7: "bamboo 8",
  8: "bamboo 9",
  9: "characters 1",
  10: "characters 2",
  11: "characters 3",
  12: "characters 4",
  13: "characters 5",
  14: "characters 6",
  15: "characters 7",
  16: "characters 8",
  17: "characters 9",
  18: "dots 1",
  19: "dots 2",
  20: "dots 3",
  21: "dots 4",
  22: "dots 5",
  23: "dots 6",
  24: "dots 7",
  25: "dots 8",
  26: "dots 9",
  27: "east",
  28: "south",
  29: "west",
  30: "north",
  31: "green dragon",
  32: "red dragon",
  33: "white dragon",
  34: "flower 1",
  35: "flower 2",
  36: "flower 3",
  37: "flower 4",
  38: "season 1",
  39: "season 2",
  40: "season 3",
  41: "season 4",
};

const TILE_GLYPHS = {
  0: "b1", // '🀐',
  1: "b2", // '🀑',
  2: "b3", // '🀒',
  3: "b4", // '🀓',
  4: "b5", // '🀔',
  5: "b6", // '🀕',
  6: "b7", // '🀖',
  7: "b8", // '🀗',
  8: "b9", // '🀘',
  9: "c1", // '🀇',
  10: "c2", // '🀈',
  11: "c3", // '🀉',
  12: "c4", // '🀊',
  13: "c5", // '🀋',
  14: "c6", // '🀌',
  15: "c7", // '🀍',
  16: "c8", // '🀎',
  17: "c9", // '🀏',
  18: "d1", // '🀙',
  19: "d2", // '🀚',
  20: "d3", // '🀛',
  21: "d4", // '🀜',
  22: "d5", // '🀝',
  23: "d6", // '🀞',
  24: "d7", // '🀟',
  25: "d8", // '🀠',
  26: "d9", // '🀡',
  27: "E", // '🀀',
  28: "S", // '🀁',
  29: "W", // '🀂',
  30: "N", // '🀃',
  31: "F", // '🀅',
  32: "C", // '🀄',
  33: "P", // '🀆',
  34: "f1", // '🀢',
  35: "f2", // '🀣',
  36: "f3", // '🀤',
  37: "f4", // '🀥',
  38: "s1", // '🀦',
  39: "s2", // '🀧',
  40: "s3", // '🀨',
  41: "s4", // '🀩'
};

const SUIT_NAMES = {
  0: "bamboo",
  1: "characters",
  2: "dots",
  3: "winds",
  4: "dragons",
  5: "bonus",
};

// And then rest of the configuration.
const config = Object.assign(
  {
    set: (opt) => {
      Object.keys(opt).forEach((key) => {
        let value = opt[key];
        if (typeof config[key] !== "undefined") {
          config[key] = value;
          if (key === `DEBUG`) {
            if (value) {
              console.log("activating");
              console.debug = __console_debug;
            } else {
              console.log("deactivating");
              console.debug = noop;
            }
          }
        }
      });
    },

    // which settings can the user update?
    DEFAULT_CONFIG,

    // The pseudo-random number generator used by
    // any code that needs to randomise data.
    PRNG: new Random(currentConfig.SEED),
    DEBUG: currentConfig.DEBUG,
    log: noop,
    flushLog: noop,

    // For debugging purposes, if we're messing
    // with which hand/draw it is, we need to
    // probably also peg the PRNG seed.
    START_OVERRIDE_SEED: 0,

    // For debugging purposes, we can tell
    // the game to effectively start on a
    // hand other than hand 1.
    START_ON_HAND: 0,

    // For debugging purposes, we can tell
    // the game to effectively pause play
    // at the end of the following "hand".
    // A value of 0 means "don't pause".
    PAUSE_ON_HAND: 0,

    // For debugging purposes, we prespecify
    // the number of draws.
    START_ON_DRAWS: 0,

    // For debugging purposes, we can tell
    // the game to effectively pause play
    // at the end of the following "draw".
    // A value of 0 means "don't pause".
    PAUSE_ON_DRAW: 0,

    // For debugging purposes, we can tell
    // the game to pause play after a specific
    // tile getting dealt during a hand.
    // A value of 0 means "don't pause".
    PAUSE_ON_PLAY: 0,

    // This setting determines which type of play
    // is initiated if PLAY_IMMEDIATELY is true
    BOT_PLAY: false,

    // This value determines how long bots will
    // "wait" before discarding a tile. This is
    // a purely cosmetic UX thing, where humans
    // enjoy a game more if it doesn't feel like
    // they're playing against perfect machines.
    // We're weird that way.
    ARTIFICIAL_BOT_DELAY: 300,

    // Determine whether we award points based on
    // the losers paying the winner, or the losers
    // also paying each other.
    //
    // Note that this is purely a fallback value,
    // and rulesets should specify this instead.
    LOSERS_SETTLE_SCORES: true,

    // See above
    CLAIM,

    // See above
    Constants,

    // Taiwan 16-tile constants
    HAND_TILE_COUNT,
    REQUIRED_SETS,
    BASE_SCORE,
    TAI_SCORE,

    // See above
    TILE_NAMES,
    TILE_GLYPHS,
    SUIT_NAMES,

    // A conversion function for turning computer
    // chow differences into claim types. This will
    // probably be migrated to somewhere else soon.
    convertSubtypeToClaim: (diff) => {
      if (diff === -1) return CLAIM.CHOW3;
      if (diff === 1) return CLAIM.CHOW2;
      if (diff === 2) return CLAIM.CHOW1;
      return diff;
    },
  },
  currentConfig
);

// bind console.debug correctly.
config.set({ DEBUG: currentConfig.DEBUG });

config.log = playlog.log;
config.flushLog = playlog.flush;

export { config, computerSpeedPresets, saveComputerTiming, saveTurnDirection, saveOpenHands, saveDebugPreference, saveSoundPreference, shouldShowOpenHands, CLAIM, Constants, TILE_NAMES, TILE_GLYPHS, SUIT_NAMES, HAND_TILE_COUNT, REQUIRED_SETS, BASE_SCORE, TAI_SCORE };
