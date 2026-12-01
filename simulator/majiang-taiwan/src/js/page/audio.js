import { config, saveSoundPreference } from "../../config.js";
import { random } from "../core/utils/math.js";

const filenames = {
  thud: [
    `play-01.mp3`,
    `play-02.mp3`,
    `play-03.mp3`,
    `play-04.mp3`,
    `play-05.mp3`,
    `play-06.mp3`,
    `play-07.mp3`,
  ],

  click: [
    `click-01.mp3`,
    `click-02.mp3`,
    `click-03.mp3`,
    `click2-01.mp3`,
    `click2-02.mp3`,
  ],

  multi: [`click-multi-01.mp3`, `click-multi-02.mp3`, `click-multi-03.mp3`],

  kong: [`click-multi-large-01.mp3`, `click-multi-large-02.mp3`],

  start: [`start.mp3`],
  win: [`win.mp3`],
  draw: [`draw.mp3`],
  end: [`end.mp3`],

  // Voice effects generated via macOS TTS
  chow: [`chow.mp3`],
  pung: [`pung.mp3`],
  kong_voice: [`kong_voice.mp3`],
  win_voice: [`win_voice.mp3`],
  self_draw_voice: [`zimo.mp3`],
};

const actionClips = new Map([
  ['chow', ['multi', 'chow']],
  ['pung', ['multi', 'pung']],
  ['concealed-kong', ['kong', 'kong_voice']],
  ['exposed-kong', ['kong', 'kong_voice']],
  ['added-kong', ['kong', 'kong_voice']],
  ['discard-win', ['win', 'win_voice']],
  ['rob-kong', ['win', 'win_voice']],
  ['self-draw', ['win', 'self_draw_voice']],
]);

// turn filenames into playable clips:
const buildBin = (filename) => {
  let audio = document.createElement("audio");
  audio.src = `audio/${filename}`;
  audio.type = `mp3`;
  return audio;
};

const clips = {};
const activeClips = new Set();
let playbackGeneration = 0;
let awaitingGesture = false;
let renderSoundControl = () => {};

Object.keys(filenames).forEach(
  (bin) => (clips[bin] = filenames[bin].map(buildBin))
);

/**
 * play a random clip from the specified named bin,
 * if `id` is falsey. Otherwise, play that specific
 * clip.
 */
function playClip(name, id, action, seat) {
  if (!config.USE_SOUND) return;

  let bin = clips[name];
  if (!bin) {
    return console.error(`audio bin ${name} does not exist`);
  }

  let pos = id ?? random(bin.length);
  let audio = bin[pos];
  if (!audio) {
    return console.error(`audio bin ${name} does not have a clip ${pos}`);
  }

  const file = filenames[name][pos];
  const playing = audio.cloneNode();
  const generation = playbackGeneration;
  const release = () => activeClips.delete(playing);
  const reject = error => {
    release();
    if (generation !== playbackGeneration || !config.USE_SOUND) return;
    if (error?.name === "NotAllowedError") {
      awaitingGesture = true;
      renderSoundControl();
    }
    reportPlayback("audio.rejected", action, file, seat, error);
  };
  activeClips.add(playing);
  playing.addEventListener?.("ended", release, { once: true });
  playing.addEventListener?.("error", release, { once: true });
  try {
    const playback = playing.play();
    void playback?.then(
      () => {
        if (generation !== playbackGeneration || !config.USE_SOUND) return;
        if (awaitingGesture) {
          awaitingGesture = false;
          renderSoundControl();
        }
        reportPlayback("audio.playback", action, file, seat);
      },
      reject,
    );
  } catch (error) {
    reject(error);
  }

  // cloneNode is used here to make sure that the same
  // clip can be played "while it is already playing",
  // e.g. a randomised tile play a sound that happens to
  // pick the same clip in the sequence should not "cut
  // off" playback of that same file.
}

function reportPlayback(type, action, file, seat, error) {
  if (!action || typeof window === 'undefined') return;
  const details = { action, file };
  if (Number.isInteger(seat)) details.seat = seat;
  if (error) details.reason = String(error.message ?? error).slice(0, 200);
  window.dispatchEvent(new CustomEvent('majiang:audio-event', { detail: { type, details } }));
}

function clearSoundUrlOverride() {
  if (!globalThis.location?.href || !globalThis.history?.replaceState) return;
  const url = new URL(globalThis.location.href);
  const keys = [...url.searchParams.keys()].filter(key => key.toLowerCase() === "use_sound");
  if (keys.length === 0) return;
  for (const key of keys) url.searchParams.delete(key);
  // A manual toggle is a new choice. Keep the other fixture/game parameters.
  globalThis.history.replaceState(globalThis.history.state, "", url);
}

function applyTableSound(enabled, { preview = false } = {}) {
  if (config.USE_SOUND === enabled) return;
  config.USE_SOUND = enabled;
  playbackGeneration++;
  awaitingGesture = false;
  if (!enabled) {
    for (const playing of activeClips) playing.pause?.();
    activeClips.clear();
  }
  renderSoundControl();
  if (enabled && preview) playClip("click", 0, "sound-preview");
}

function bindTableSound(button = document.querySelector("[data-table-sound]")) {
  if (!button) return;
  renderSoundControl = () => {
    const enabled = Boolean(config.USE_SOUND);
    const pending = enabled && awaitingGesture;
    button.dataset.soundState = pending ? "pending" : enabled ? "on" : "off";
    button.setAttribute("aria-label", pending ? "音效待播" : enabled ? "音效已開啟" : "音效已關閉");
    button.setAttribute("aria-pressed", String(enabled));
    button.title = pending ? "待播，操作牌桌後試播" : enabled ? "關閉音效" : "開啟並試播音效";
  };
  const preview = () => {
    awaitingGesture = false;
    renderSoundControl();
    playClip("click", 0, "sound-preview");
  };
  button.addEventListener("click", () => {
    const enabled = !config.USE_SOUND;
    applyTableSound(enabled, { preview: true });
    saveSoundPreference(enabled);
    clearSoundUrlOverride();
    const soundSetting = document.querySelector(".modal .settings .use_sound");
    if (soundSetting && soundSetting.value !== String(enabled)) {
      soundSetting.value = String(enabled);
      soundSetting.dispatchEvent(new Event("input"));
    }
  });
  document.addEventListener("click", event => {
    if (config.USE_SOUND && awaitingGesture && event.isTrusted && !button.contains(event.target)) preview();
  }, { capture: true });
  renderSoundControl();
}

function playTableCue(action) {
  const clips = actionClips.get(action);
  if (!clips) return;
  const [effect, voice] = clips;
  playClip(effect);
  playClip(voice, undefined, action);
}

export { applyTableSound, bindTableSound, playClip, playTableCue };
