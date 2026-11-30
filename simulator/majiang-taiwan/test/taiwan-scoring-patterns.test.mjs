import assert from 'node:assert/strict';
import test from 'node:test';

class TestElement {
  attributes = new Map();
  classList = { add() {}, remove() {}, contains() { return false; } };
  setAttribute(name, value) {
    const before = this.getAttribute(name);
    const after = String(value);
    this.attributes.set(name, after);
    this.updateAttribute(name, before, after);
  }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  removeAttribute(name) {
    const before = this.getAttribute(name);
    this.attributes.delete(name);
    this.updateAttribute(name, before, null);
  }
  updateAttribute(name, before, after) {
    if (this.constructor.observedAttributes?.includes(name)) this.attributeChangedCallback(name, before, after);
  }
}

globalThis.HTMLElement = TestElement;
globalThis.customElements = { define() {} };
globalThis.document = { createElement: () => new TestElement(), documentElement: { dataset: {} } };
globalThis.localStorage = { getItem: () => null };
globalThis.location = { search: '?seed=1' };

const { CLAIM, config } = await import('../src/config.js');
const { create } = await import('../src/js/core/game/game-tile.js');
const { Player } = await import('../src/js/core/players/player.js');
const { TaiwanClassical } = await import('../src/js/core/scoring/taiwan-classical.js');

function claim(player, from, face, type, winType) {
  const discard = create(face);
  discard.setFrom(from);
  return player.receiveDiscardForClaim({ claimtype: type, wintype: winType }, discard);
}

function winningHand({ exposed = [], held = [], face, winType, wind = 1, roundWind = 0,
  from = 0, declaredReady = false, opening, robbed = false, bonus = [] }) {
  const rules = new TaiwanClassical();
  const player = new Player(1);
  player.setRules(rules);
  player.reset(wind, roundWind, 1, 0);
  for (const tile of exposed) {
    player.append(tile);
    player.append(tile);
    claim(player, from, tile, CLAIM.PUNG);
  }
  held.forEach(tile => player.append(tile));
  bonus.forEach(tile => player.append(tile));
  if (winType !== undefined) claim(player, from, face, CLAIM.WIN, winType);
  else {
    player.append(face);
    player.selfdraw = true;
    player.markWinner();
  }
  player.robbed = robbed;
  const score = rules.scoreTiles({ ...player.getDisclosure(), declaredReady, opening }, player.id, roundWind, 20);
  assert.equal(score.patterns.reduce((sum, pattern) => sum + pattern.tai, 0), score.tai);
  assert.equal(score.total, config.BASE_SCORE + score.tai * config.TAI_SCORE);
  return { player, score, taiById: Object.fromEntries(score.patterns.map(pattern => [pattern.id, pattern.tai])) };
}

const three = face => [face, face, face];
const concealedPairWait = [0, 1, 2, 12, 13, 14, 20, 21, 22, 23, 24, 25, 6, 7, 8, 33];

test('four exposed pungs plus discarded 二條 forming the fifth pung score 碰碰胡 only', () => {
  const { player, score } = winningHand({ exposed: [4, 13, 19, 26], held: [1, 1, 12, 12], face: 1, winType: CLAIM.PUNG });
  assert.equal(player.locked[4][0].getFrom(), 0);
  assert.equal(player.locked[4][0].isWinningTile(), true);
  assert.deepEqual(score.patterns, [{ id: 'all-pungs', name: '碰碰胡', tai: 4, major: true }]);
  assert.equal(score.log[0], '4 台 碰碰胡');
  assert.deepEqual(new TaiwanClassical().settleScores([{}, score, {}, {}], 1, 0, 0), [-score.total, score.total, 0, 0]);
});

test('discard-completed pung does not count as concealed, but the same self-drawn tile does', () => {
  const hand = { exposed: [19, 26], held: [...three(4), ...three(13), 1, 1, 12, 12], face: 1 };
  assert.equal(winningHand({ ...hand, winType: CLAIM.PUNG }).taiById['three-concealed-pungs'], undefined);
  assert.equal(winningHand(hand).taiById['three-concealed-pungs'], 2);
});

test('all-exposed requires winning on the actual pair after five previous open groups', () => {
  const result = winningHand({ exposed: [1, 4, 13, 19, 26], held: [12], face: 12, winType: CLAIM.PAIR });
  assert.equal(result.taiById['all-exposed'], 2);
  assert.equal(result.taiById['all-pungs'], 4);
});

test('a valid zero-tai hand has an empty award list even when the winning chow was claimed out of face order', () => {
  const { player, score } = winningHand({ exposed: [4, 13, 19, 26], held: [9, 11, 12, 12], face: 10, winType: CLAIM.CHOW2 });
  assert.deepEqual(player.locked[4].map(tile => tile.getTileFace()), [10, 11, 9]);
  assert.deepEqual(player.tilesNeeded().winpaths[0].find(set => set.type === 'chow').tiles(), [9, 10, 11]);
  assert.deepEqual(score.patterns, []);
  assert.equal(score.tai, 0);
});

test('字一色 and 大四喜 stack at 8 and 16 without 碰碰胡 or separate wind awards', () => {
  const { taiById } = winningHand({ exposed: [27, 28, 29, 30], held: [31, 31, 33, 33], face: 31, winType: CLAIM.PUNG });
  assert.equal(taiById['all-honors'], 8);
  assert.equal(taiById['big-four-winds'], 16);
  for (const id of ['all-pungs', 'seat-wind', 'round-wind', 'small-four-winds']) assert.equal(taiById[id], undefined);
  assert.equal(taiById['dragon-pung-31'], 1);
});

test('小四喜 recognizes the honor pair even when a different pung wins, and retains eligible wind tai', () => {
  const { taiById } = winningHand({ exposed: [27, 28, 29, 19], held: [1, 1, 30, 30], face: 1, winType: CLAIM.PUNG });
  assert.equal(taiById['small-four-winds'], 8);
  assert.equal(taiById['seat-wind'], 1);
  assert.equal(taiById['round-wind'], 1);
  assert.equal(taiById['all-pungs'], 4);
});

test('大小三元 awards carry 8 and 4 tai without individually counting their dragons', () => {
  const big = winningHand({ exposed: [31, 32, 33, 19], held: [1, 1, 12, 12], face: 1, winType: CLAIM.PUNG });
  const small = winningHand({ exposed: [31, 32, 19, 13], held: [1, 1, 33, 33], face: 1, winType: CLAIM.PUNG });
  const smallOnPair = winningHand({ exposed: [31, 32, 19, 13, 1], held: [33], face: 33, winType: CLAIM.PAIR });
  assert.equal(big.taiById['big-three-dragons'], 8);
  assert.equal(small.taiById['small-three-dragons'], 4);
  assert.equal(smallOnPair.taiById['small-three-dragons'], 4);
  for (const { score } of [big, small, smallOnPair]) assert.equal(score.patterns.some(pattern => pattern.id.startsWith('dragon-pung')), false);
});

test('清一色 and 湊一色 score distinct major patterns and may stack with 碰碰胡', () => {
  const pure = winningHand({ exposed: [18, 19, 21, 23], held: [25, 25, 26, 26], face: 25, winType: CLAIM.PUNG });
  const mixed = winningHand({ exposed: [18, 19, 21, 23], held: [25, 25, 33, 33], face: 25, winType: CLAIM.PUNG });
  assert.deepEqual(pure.score.patterns.map(({ name, tai, major }) => [name, tai, major]), [['碰碰胡', 4, true], ['清一色', 8, true]]);
  assert.deepEqual(mixed.score.patterns.map(({ name, tai, major }) => [name, tai, major]), [['碰碰胡', 4, true], ['湊一色', 4, true]]);
});

test('only confirmed opening events award 天胡, 地胡 and 人胡', () => {
  const hand = { held: concealedPairWait, face: 33 };
  const ordinary = winningHand({ ...hand, wind: 0 });
  assert.equal(ordinary.taiById['concealed-self-draw'], 3);
  assert.equal(ordinary.taiById['heaven-win'], undefined);
  assert.equal(ordinary.taiById['earth-win'], undefined);
  const heaven = winningHand({ ...hand, wind: 0, opening: { dealerOpeningWin: true } });
  assert.equal(heaven.taiById['heaven-win'], 24);
  assert.equal(heaven.taiById['concealed-self-draw'], undefined);
  const earth = winningHand({ ...hand, opening: { firstOwnDraw: true } });
  assert.equal(earth.taiById['earth-win'], 16);
  assert.equal(earth.taiById['concealed-self-draw'], undefined);
  const human = winningHand({ ...hand, winType: CLAIM.PAIR, opening: { fromFirstDiscard: true } });
  assert.equal(human.taiById['human-win'], 8);
  assert.equal(human.taiById['concealed-hand'], 1);
  const robbery = winningHand({ ...hand, winType: CLAIM.PAIR, robbed: true, opening: { fromFirstDiscard: true } });
  assert.equal(robbery.taiById['human-win'], undefined);
  assert.equal(robbery.taiById['rob-kong'], 1);
});

test('early declarations have distinct scoring, skip after a passed win, and yield to 人胡', () => {
  const hand = { held: concealedPairWait, face: 33, declaredReady: true };
  const early = earlyReady => ({ earlyReady, passedLegalWinSinceReady: false });
  const heaven = winningHand({ ...hand, wind: 0, opening: early('heaven') });
  assert.equal(heaven.taiById['heaven-ready'], 16);
  assert.equal(heaven.taiById['self-draw'], 1);
  const earth = winningHand({ ...hand, opening: early('earth') });
  assert.equal(earth.taiById['earth-ready'], 4);
  assert.equal(earth.taiById['self-draw'], 2);
  for (const { taiById } of [heaven, earth]) {
    assert.equal(taiById['declared-ready'], undefined);
    assert.equal(taiById['concealed-self-draw'], undefined);
  }
  for (const opening of [undefined, { earlyReady: 'earth' }, { earlyReady: 'earth', passedLegalWinSinceReady: true }]) {
    const { taiById } = winningHand({ ...hand, opening });
    assert.equal(taiById['earth-ready'], undefined);
    assert.equal(taiById['declared-ready'], 1);
  }
  for (const [wind, style] of [[0, 'heaven'], [1, 'earth']]) {
    const { taiById } = winningHand({ ...hand, wind, winType: CLAIM.PAIR, opening: { ...early(style), fromFirstDiscard: true } });
    assert.equal(taiById['human-win'], 8);
    assert.equal(taiById[`${style}-ready`], undefined);
    assert.equal(taiById['declared-ready'], undefined);
  }
});
