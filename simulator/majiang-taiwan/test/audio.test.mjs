import assert from 'node:assert/strict';
import test from 'node:test';

const attempts = [];
const pauses = [];
const mediaOutcomes = new Map();
const saved = new Map([['mahjongUseSound', 'true']]);

class Element extends EventTarget {
  attributes = new Map();
  classList = { add() {}, remove() {}, contains() { return false; } };
  dataset = {};

  querySelector() { return new Element(); }
  querySelectorAll() { return []; }
  appendChild() {}
  removeChild() {}
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  contains(node) { return node === this; }
  cloneNode() {
    const file = this.src.split('/').at(-1);
    return { pause() { pauses.push(file); }, play() {
      attempts.push(file);
      return mediaOutcomes.get(file) ?? Promise.resolve();
    } };
  }
}

const initialUrl = 'http://localhost/index.html?seed=1&use_sound=false&wall_hack=open_mahjong_win_on_discard';
const location = new URL(initialUrl);
Object.assign(globalThis, {
  window: new EventTarget(),
  document: Object.assign(new EventTarget(), { createElement: () => new Element(),
    querySelector: () => new Element(), querySelectorAll: () => [], documentElement: { dataset: {} } }),
  HTMLElement: Element,
  Image: class {},
  location,
  history: { state: { fixture: true }, replaceState(_state, _title, url) { location.href = url.href; } },
  localStorage: {
    getItem: key => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value),
    removeItem: key => saved.delete(key),
  },
  customElements: { define() {} },
});

const { CLAIM, config } = await import('../src/config.js');
const { Game } = await import('../src/js/core/game/game.js');
const { bindTableSound, playClip, playTableCue } = await import('../src/js/page/audio.js');
const { ClientUIMaster } = await import('../src/js/core/players/ui/client-ui-master.js');

function watchPlayback(t) {
  attempts.length = 0;
  mediaOutcomes.clear();
  const diagnostics = [];
  const listener = event => diagnostics.push(event.detail);
  window.addEventListener('majiang:audio-event', listener);
  const previous = config.USE_SOUND;
  config.USE_SOUND = true;
  t.after(() => {
    config.USE_SOUND = previous;
    window.removeEventListener('majiang:audio-event', listener);
  });
  return diagnostics;
}

test('an explicitly muted seeded practice table respects its audio setting', () => {
  assert.equal(config.WALL_HACK, 'open_mahjong_win_on_discard');
  assert.equal(config.USE_SOUND, false);
  playTableCue('self-draw');
  assert.deepEqual(attempts, []);
});

test('voice diagnostics record actual playback resolution, rejection, and never a muted request', async t => {
  const diagnostics = watchPlayback(t);
  const delayed = Promise.withResolvers();
  mediaOutcomes.set('zimo.mp3', delayed.promise);
  playTableCue('self-draw');
  assert.deepEqual(attempts, ['win.mp3', 'zimo.mp3']);
  await Promise.resolve();
  assert.deepEqual(diagnostics, []);
  delayed.resolve();
  await delayed.promise;
  assert.deepEqual(diagnostics, [{ type: 'audio.playback', details: { action: 'self-draw', file: 'zimo.mp3' } }]);

  mediaOutcomes.set('kong_voice.mp3', Promise.reject(new Error('autoplay denied')));
  playTableCue('added-kong');
  await Promise.resolve();
  assert.equal(attempts.filter(file => file === 'kong_voice.mp3').length, 1);
  assert.deepEqual(diagnostics.at(-1), { type: 'audio.rejected',
    details: { action: 'added-kong', file: 'kong_voice.mp3', reason: 'autoplay denied' } });

  config.USE_SOUND = false;
  const before = attempts.length;
  playTableCue('pung');
  await Promise.resolve();
  assert.equal(attempts.length, before);
  assert.equal(diagnostics.length, 2);
});

test('ordinary discards play and record one sound for human and computer seats', async t => {
  const diagnostics = watchPlayback(t);
  const ui = Object.assign(Object.create(ClientUIMaster.prototype), {
    id: 0, playerbanks: [new Element(), new Element()], discards: new Element(), sortTiles() {},
  });
  ui.playerDiscarded({ id: 0 }, 30, 1);
  ui.playerDiscarded({ id: 1 }, 20, 2);
  await Promise.resolve();
  assert.match(attempts[0], /^play-0[1-7]\.mp3$/);
  assert.match(attempts[1], /^click(?:2)?-0[1-3]\.mp3$/);
  assert.deepEqual(diagnostics, attempts.map((file, seat) => ({
    type: 'audio.playback', details: { action: 'discard', file, seat },
  })));
  config.USE_SOUND = false;
  ui.playerDiscarded({ id: 1 }, 28, 3);
  assert.equal(attempts.length, 2);
});

test('concealed kong does not consume the previous discard', () => {
  let removed = 0;
  const ui = Object.assign(Object.create(ClientUIMaster.prototype), {
    removeLastDiscard() { removed++; }, sortTiles() {}, append() {}, getLockedTiles: () => [],
  });
  const tiles = Array.from({ length: 4 }, () => ({ lock() {} }));
  ui.lockClaim(tiles, true);
  assert.equal(removed, 0);
  ui.lockClaim(tiles);
  assert.equal(removed, 1);
});

test('opponent discards and reveals consume unlocked placeholders and keep concealed kong backs', t => {
  const previous = { SHOW_OPEN_HANDS: config.SHOW_OPEN_HANDS, BOT_PLAY: config.BOT_PLAY,
    FORCE_OPEN_BOT_PLAY: config.FORCE_OPEN_BOT_PLAY };
  Object.assign(config, { SHOW_OPEN_HANDS: false, BOT_PLAY: false, FORCE_OPEN_BOT_PLAY: false });
  t.after(() => Object.assign(config, previous));
  const kong = Array.from({ length: 4 }, () => ({ locked: true }));
  const first = { locked: false };
  const second = { locked: false };
  const removed = [];
  const tiles = [...kong, first, second];
  const bank = {
    querySelector(selector) {
      if (selector === '.latest') return null;
      return tiles.find(tile => !selector.includes(':not([locked])') || !tile.locked);
    },
    querySelectorAll() { return kong; },
    removeChild(tile) { removed.push(...tiles.splice(tiles.indexOf(tile), 1)); },
    appendChild(tile) { tiles.push(tile); },
  };
  const ui = Object.assign(Object.create(ClientUIMaster.prototype), {
    id: 0, playerbanks: [null, bank], discards: new Element(), sortTiles() {},
  });
  const player = { id: 1 };
  ui.playerDiscarded(player, 20, 2);
  ui.see([17], player);
  assert.deepEqual(removed, [first, second]);
  assert.deepEqual(tiles.slice(0, 4), kong);
});

test('visual meld updates and history replay stay silent; completed wins announce only their real cause', async t => {
  const diagnostics = watchPlayback(t);
  const ui = Object.assign(Object.create(ClientUIMaster.prototype), {
    id: 0, playerbanks: [new Element(), new Element()], discards: new Element(), getLockedTiles: () => [],
    removeLastDiscard() {}, sortTiles() {}, append() {}, see() {}, renderClaimAnnouncement() {},
  });
  const winningChow = [{ lock() {} }, { lock() {} }, { lock() {} }];
  ui.lockClaim(winningChow);
  ui.seeClaim(winningChow, { id: 1 }, { claimtype: CLAIM.WIN });
  assert.deepEqual(attempts, []);

  const winner = { winner: true, bonus: [], locked: [], concealed: [] };
  ui.endOfHand([winner]);
  ui.endOfHand([{ ...winner, selfdraw: true }]);
  ui.endOfHand([{ ...winner, robbed: true }]);
  ui.endOfHand([{ ...winner, selfdraw: true }], true);
  await Promise.resolve();
  assert.deepEqual(attempts, ['win.mp3', 'win_voice.mp3', 'win.mp3', 'zimo.mp3', 'win.mp3', 'win_voice.mp3']);
  assert.deepEqual(diagnostics.map(({ details }) => [details.action, details.file]), [
    ['discard-win', 'win_voice.mp3'], ['self-draw', 'zimo.mp3'], ['rob-kong', 'win_voice.mp3'],
  ]);
});

test('the game emits one added-kong cue only after successful replacement and none for a robbed kong', async () => {
  const actions = [];
  const replacements = [];
  const kong = [{ getTileFace: () => 32 }];
  const player = { id: 0, markTilesLeft() {}, seeKong: (_, __, ___, done) => done(),
    append(face, claimed, supplement) { this.latest = { face }; replacements.push([face, claimed, supplement]); },
    ui: { announceTableAction(action) { actions.push(action); } },
  };
  const opponent = { id: 1, markTilesLeft() {}, seeKong: (_, __, ___, done) => done(),
    ui: { announceTableAction(action) { assert.fail(`duplicate cue: ${action}`); } },
  };
  const game = new Game([player, opponent]);
  game.wall.tiles = [18, 19];
  game.wall.deadSize = 0;
  assert.equal(await game.processKong(player, kong, true), undefined);
  assert.deepEqual(actions, ['added-kong']);
  assert.deepEqual(replacements, [[18, false, true]]);

  const robbed = { from: 0, tile: 32, claimtype: CLAIM.WIN, wintype: CLAIM.PUNG };
  opponent.seeKong = (_, __, ___, done) => done(robbed);
  assert.deepEqual(await game.processKong(player, kong, true), { ...robbed, by: 1 });
  assert.deepEqual(actions, ['added-kong']);
  assert.deepEqual(replacements, [[18, false, true]]);
});

test('the board toggle previews, synchronizes an open form, and persists without changing other URL keys', async t => {
  attempts.length = 0;
  pauses.length = 0;
  mediaOutcomes.clear();
  const button = new Element();
  const setting = new Element();
  setting.value = 'false';
  const settingChanges = [];
  setting.addEventListener('input', () => settingChanges.push(setting.value));
  const originalQuery = document.querySelector;
  document.querySelector = selector => selector === '.modal .settings .use_sound' ? setting : originalQuery(selector);
  t.after(() => { document.querySelector = originalQuery; });
  button.textContent = 'icon stays in place';
  bindTableSound(button);
  assert.equal(config.USE_SOUND, false);
  assert.equal(button.dataset.soundState, 'off');
  assert.equal(button.getAttribute('aria-label'), '音效已關閉');
  assert.equal(button.title, '開啟並試播音效');
  button.dispatchEvent(new Event('click'));
  assert.equal(config.USE_SOUND, true);
  assert.equal(button.dataset.soundState, 'on');
  assert.equal(button.getAttribute('aria-label'), '音效已開啟');
  assert.equal(button.title, '關閉音效');
  assert.equal(button.textContent, 'icon stays in place');
  assert.deepEqual(settingChanges, ['true']);
  assert.equal(button.getAttribute('aria-pressed'), 'true');
  assert.equal(saved.get('mahjongUseSound'), 'true');
  assert.equal(location.searchParams.get('seed'), '1');
  assert.equal(location.searchParams.get('wall_hack'), 'open_mahjong_win_on_discard');
  assert.equal(location.searchParams.has('use_sound'), false);
  assert.deepEqual(attempts, ['click-01.mp3']);

  button.dispatchEvent(new Event('click'));
  assert.equal(button.dataset.soundState, 'off');
  assert.equal(button.getAttribute('aria-label'), '音效已關閉');
  assert.equal(button.getAttribute('aria-pressed'), 'false');
  assert.deepEqual(settingChanges, ['true', 'false']);
  assert.equal(saved.get('mahjongUseSound'), 'false');
  assert(pauses.includes('click-01.mp3'));
  assert.equal((await import('../src/config.js?audio-case=persisted')).config.USE_SOUND, false);
  location.searchParams.set('USE_SOUND', 'true');
  assert.equal((await import('../src/config.js?audio-case=explicit')).config.USE_SOUND, true);
  location.searchParams.delete('USE_SOUND');
  saved.delete('mahjongUseSound');
  assert.equal((await import('../src/config.js?audio-case=fresh')).config.USE_SOUND, false);
});

test('a browser-blocked autoplay retries after a trusted gesture and does not replay the stale clip', async () => {
  attempts.length = 0;
  mediaOutcomes.clear();
  config.USE_SOUND = true;
  const button = new Element();
  bindTableSound(button);
  const denied = new DOMException('User gesture required', 'NotAllowedError');
  mediaOutcomes.set('start.mp3', Promise.reject(denied));
  playClip('start', 0);
  await Promise.resolve();
  assert.deepEqual(attempts, ['start.mp3']);
  assert.equal(button.dataset.soundState, 'pending');
  assert.equal(button.getAttribute('aria-label'), '音效待播');
  assert.equal(button.getAttribute('aria-pressed'), 'true');

  document.dispatchEvent(new Event('click'));
  assert.deepEqual(attempts, ['start.mp3']);
  const gesture = new Event('click');
  Object.defineProperty(gesture, 'isTrusted', { value: true });
  document.dispatchEvent(gesture);
  await Promise.resolve();
  assert.deepEqual(attempts, ['start.mp3', 'click-01.mp3']);
  assert.equal(button.dataset.soundState, 'on');
  assert.equal(button.getAttribute('aria-label'), '音效已開啟');
  playTableCue('self-draw');
  assert.deepEqual(attempts.slice(-2), ['win.mp3', 'zimo.mp3']);
});
