import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { settlement, table } from '../fixtures/phase-two-contract.mjs';
import { evaluateHandShape } from '../src/shared/rules-tw16.mjs';
import { createHandAnalyzer, knownVisibleCounts, tileCounts } from '../src/phase2/phase2-hand-efficiency.mjs';
import {
  compileStrategyProfile, createStrategyRuntime, DEFAULT_STRATEGY_PROFILE,
  loadStrategySelection, rankCandidates, saveStrategySelection,
} from '../src/phase2/phase2-strategy.mjs';
import { evaluatePhaseTwoCall, evaluatePhaseTwoDiscard, evaluatePhaseTwoWin, needsFlowerReplacement, TEACHING_RULES } from '../src/phase2/phase2-strategy-rules.mjs';

const fullHand = ['1m', '1m', '2m', '3m', '4p', '5p', '6p', '7p', '8p', '9p', '4s', '5s', '6s', '7s', '8s', '9s', 'F'];
const winningHand = [...fullHand.slice(0, -1), '1m'];
const withReadyOpponent = [
  { position: 'bottom', hand: fullHand, discards: [], melds: [], flowers: [] },
  { position: 'left', hand: null, discards: ['4m', '4m', '4m', '4m'], melds: [], flowers: [], passedWin: true },
  { position: 'top', hand: null, discards: [], melds: [], flowers: [], passedWin: true },
  { position: 'right', hand: ['2m', '3m', 'E', 'E'], discards: [],
    melds: [['1p', '2p', '3p'], ['4p', '5p', '6p'], ['7p', '8p', '9p'], ['1s', '2s', '3s']], flowers: [], passedWin: false },
];

function inTurn(turnId, { roundId = 'round-1', seats = withReadyOpponent, tiles = ['1m', '1m', 'F'], ...scope } = {}) {
  return {
    ...table, ...scope, roundId, turnId,
    state: { ...table.state, seats, remainingTiles: 30, issues: [] },
    turn: { ...table.turn, candidateSlots: tiles.map((tile, index) => ({ id: String(index), tile, bounds: null })) },
  };
}

function result(roundId, selfResult, netDelta = null, outcome = 'win') {
  return { ...settlement, roundId, settlement: { id: `${roundId}-settlement`, outcome, selfResult, netDelta } };
}

test('a near-tied two-shanten hand keeps both bamboo shapes when two draws favor it', () => {
  const hand = '2s 4s 5s 6s 8s 4m 4m 7m 1p 1p 1p 2p 3p 7p 8p 9p 1m'.split(' ');
  const seats = withReadyOpponent.map(seat => ({ ...seat,
    hand: seat.position === 'bottom' ? hand : null, discards: [],
    melds: seat.position === 'left' ? [['F', 'F', 'F'], ['4p', '6p', '5p']] : [],
  }));
  const observed = inTurn('turn-1', { seats, tiles: hand });
  observed.state.visibleRiverFaces = '6m 8p N S S 9p S 7m F S P 9p 7p N E 7p 3p'.split(' ');
  const decision = createStrategyRuntime().recommend(observed, observed.availableAtMs);
  assert.equal(decision.recommendedSlotId, '16');
  assert.equal(decision.candidates[0].offense.ukeire, 52);
  assert.equal(decision.candidates[16].offense.ukeire, 51);
  assert.ok(decision.candidates[16].offense.twoDrawProgress > decision.candidates[0].offense.twoDrawProgress);
});

test('a close same-shanten discard keeps a connected pair over an isolated terminal on the same route as another pair', () => {
  const style = DEFAULT_STRATEGY_PROFILE.styles[DEFAULT_STRATEGY_PROFILE.defaultStyle];
  const hand = new Map([['1m', 1], ['6m', 2], ['9m', 1], ['7p', 1], ['8p', 2]]);
  const candidate = (tile, ukeire) => ({ tile, legal: 'valid', offense: { shanten: 4, ukeire, tatsu: { quality: 9 } } });
  const options = [candidate('8p', 76), candidate('1m', 70), candidate('9m', 71)];
  assert.equal(rankCandidates(options, style, hand).attack.tile, '9m');
  assert.equal(rankCandidates([candidate('8p', 77), ...options.slice(1)], style, hand).attack.tile, '8p');
});

test('a publicly visible white dragon favors breaking the white dragon pair without losing shanten', () => {
  const style = DEFAULT_STRATEGY_PROFILE.styles[DEFAULT_STRATEGY_PROFILE.defaultStyle];
  const counts = new Map([['P', 2], ['1m', 2]]);
  const candidate = (tile, shanten, ukeire, quality) => ({
    tile, legal: 'valid', offense: { shanten, ukeire, tatsu: { quality } },
  });
  const options = [candidate('4m', 1, 12, 5), candidate('7m', 1, 12, 5), candidate('P', 1, 10, 4)];
  assert.equal(rankCandidates(options, style, counts).attack.tile, '4m');
  for (const visible of [1, 2]) assert.equal(rankCandidates(options, style, counts, visible).attack.tile, 'P');
  assert.equal(rankCandidates([...options.slice(0, 2), candidate('P', 2, 10, 4)], style, counts, 1).attack.tile, '4m');
});

test('an incomplete chi or pon history gives a conservative manual reference without arming input', () => {
  for (const group of [['3m', '4m', '5m'], ['3m', '3m', '3m']]) {
    const hand = ['3m', '6m', 'F', '1p', '2p', '3p', '4p', '6p', '8p', '1s', '2s', '3s', '7s', '8s'];
    const seats = withReadyOpponent.map(seat => ({ ...seat, hand: seat.position === 'bottom' ? hand : null,
      melds: seat.position === 'bottom' ? [group] : [], discards: [] }));
    const observed = inTurn('turn-1', { seats, tiles: ['3m', 'F'] });
    observed.turn.precedingCallUnknownReason = 'missing-prior-meld-count';
    const runtime = createStrategyRuntime();
    const now = observed.availableAtMs;
    assert.equal(runtime.recommend(observed, now).recommendedSlotId, null);
    const reference = runtime.preview(observed, now);
    assert.equal(reference.recommendedSlotId, '1');
    assert.equal(reference.candidates[1].legal, 'unknown');
  }
});

test('otherwise equal two and nine dots prefer the terminal without overriding risk or progress', () => {
  const style = DEFAULT_STRATEGY_PROFILE.styles[DEFAULT_STRATEGY_PROFILE.defaultStyle];
  const offense = { shanten: 3, ukeire: 26, tatsu: { quality: 7 } };
  const two = { tile: '2p', legal: 'valid', offense, dealInRisk: { level: null, bySeat: [
    { position: 'top', level: null, evidence: [] },
  ] } };
  const nine = { ...two, tile: '9p', dealInRisk: { level: null, bySeat: [
    { position: 'top', level: null, evidence: ['reading-discard'] },
  ] } };
  assert.equal(rankCandidates([two, nine], style).attack.tile, '9p');
  assert.equal(rankCandidates([two, { ...nine, offense: { ...offense, shanten: 4 } }], style).attack.tile, '2p');
  assert.equal(rankCandidates([two, { ...nine, dealInRisk: { level: 'high' } }], style).attack.tile, '2p');
});

const markdown = (name, styles) => [
  `# ${name}`, '', '```mahjong-strategy', JSON.stringify({ name, defaultStyle: Object.keys(styles)[0], styles }), '```', '',
].join('\n');

test('platform action checks preserve provenance, last wall, after-call and passed-win rules', () => {
  const chow = { type: 'chi', actorSeat: 'right', discardedBy: 'bottom', discardedTile: '4m', handTiles: ['2m', '3m'], remainingTiles: 9 };
  assert.equal(evaluatePhaseTwoCall(chow).status, 'valid');
  assert.equal(evaluatePhaseTwoCall({ ...chow, discardedBy: 'top' }).reason, 'not-previous-seat');
  assert.equal(evaluatePhaseTwoCall({ ...chow, remainingTiles: 3 }).reason, 'final-three-tiles');
  const kong = { ...chow, type: 'discard-kong', handTiles: ['4m', '4m', '4m'] };
  assert.equal(evaluatePhaseTwoCall(kong).reason, 'previous-seat-kong');
  assert.equal(evaluatePhaseTwoCall({ ...kong, discardedBy: 'left' }).status, 'valid');
  assert.equal(evaluatePhaseTwoCall({ ...kong, type: 'concealed-kong', handTiles: ['4m','4m','4m','4m'],
    discardedBy: null, discardedTile: null, precedingAction: 'chi' }).reason, 'consecutive-call-kong');
  assert.equal(evaluatePhaseTwoCall({ ...chow, type: 'pon', handTiles: ['4m','4m'], passedPung: true }).reason, 'passed-pung');
  assert.equal(evaluatePhaseTwoCall({ ...chow, remainingTiles: null }).status, 'unknown');
  const win = { concealed: winningHand, melds: [], passedWin: false, fromDiscard: true };
  assert.equal(evaluatePhaseTwoWin(win).status, 'valid');
  assert.equal(evaluatePhaseTwoWin({ ...win, passedWin: true }).reason, 'passed-win');
  assert.equal(evaluatePhaseTwoWin({ ...win, passedWin: null }).status, 'unknown');
  assert.equal(evaluatePhaseTwoWin({ ...win, fromDiscard: false, discardKongDrawAfterReady: true }).reason, 'discard-kong-draw-after-ready');
  assert.equal(evaluatePhaseTwoDiscard({ tile: '6m' }, { precedingCall: { type: 'chi', claimedTile: '3m', handTiles: ['4m', '5m'] } }).status, 'invalid');
  assert.equal(evaluatePhaseTwoDiscard({ tile: '6p' }, { precedingCall: { type: 'chi', claimedTile: '3m', handTiles: ['4m', '5m'] } }).status, 'valid');
  assert.equal(evaluatePhaseTwoDiscard({ id: 'a', tile: '6m' }, { declaredTenpai: true, drawnSlotId: 'b' }).status, 'invalid');
  assert.equal(evaluatePhaseTwoDiscard({ id: 'a', tile: '6m' }, { declaredTenpai: true, drawnSlotId: 'a' }).status, 'valid');
  assert.equal(evaluatePhaseTwoDiscard({ tile: '6m' }, { declaredTenpai: true }).status, 'unknown');
  const uncertainCall = { precedingCallUnknownReason: '中途接入，無法確認上一個副露。' };
  assert.equal(evaluatePhaseTwoDiscard({ tile: '6m' }, uncertainCall).status, 'unknown');
  assert.equal(evaluatePhaseTwoDiscard({ tile: '6m' }, { ...uncertainCall, precedingCall: { type: 'pon', claimedTile: '6m' } }).status, 'invalid');
  assert.deepEqual(['春', '蘭', 'P', null].map(needsFlowerReplacement), [true, true, false, null]);
});

test('all twelve PDF entries have an independent identity, source pages and explicit assumptions', () => {
  const rules = Object.values(TEACHING_RULES);
  assert.equal(rules.length, 12);
  assert.equal(new Set(rules.map(rule => rule.sha256)).size, 12);
  assert.equal(rules.flatMap(rule => rule.pages).length, 43);
  assert.equal(TEACHING_RULES['reading-pass-chow'].pages[0], 1);
  assert.equal(rules.filter(rule => rule.implementation === 'reference-only').length, 10);
  assert.equal(TEACHING_RULES['shape-tatsu'].implementation, 'ranking');
  assert.equal(TEACHING_RULES['reading-discard'].implementation, 'evidence-only');
  const inputFolder = process.env.OPEN_MAHJONG_PHASE2_PDF_DIR;
  for (const rule of rules) {
    assert.match(rule.sha256, /^[a-f0-9]{64}$/u);
    assert.ok(rule.appliesWhen.length > 5 && rule.scope.length > 5);
    if (inputFolder) assert.equal(createHash('sha256').update(readFileSync(join(inputFolder, rule.file))).digest('hex'), rule.sha256);
  }
});

test('different compiled named profiles preserve their preferences and can rank the same hand differently', () => {
  const source = markdown('測試玩家', {
    進攻: { weights: { risk: 0, nextSeat: 0 } },
    同向聽優先: { weights: { ukeire: 0, tatsu: 0, shanten: 1, risk: 0, nextSeat: 0 } },
  });
  const profile = compileStrategyProfile(source);
  const memory = new Map();
  const storage = { getItem: key => memory.get(key) ?? null, setItem: (key, value) => memory.set(key, value) };
  assert.equal(loadStrategySelection(storage, profile), '進攻');
  saveStrategySelection(storage, profile, '同向聽優先');
  assert.equal(loadStrategySelection(storage, profile), '同向聽優先');
  assert.equal(profile.version, compileStrategyProfile(source.replaceAll('\n', '\r\n')).version);
  assert.notEqual(profile.version, compileStrategyProfile(source.replace('測試玩家', '另一位玩家')).version);
  assert.throws(() => compileStrategyProfile(markdown('bad', { ok: { weights: { risk: -1 } } })), /\.weights\.risk/u);
  assert.throws(() => compileStrategyProfile(markdown('bad', { ok: { rules: ['unpublished'] } })), /規則編號/u);
  assert.throws(() => compileStrategyProfile(markdown('bad', { ok: { rules: ['reading-chow'] } })), /只供查考/u);
  const hiddenOpponents = withReadyOpponent.map(seat => seat.position === 'bottom' ? seat : {
    position: seat.position, hand: null, discards: seat.discards, melds: [], flowers: [],
  });
  const input = inTurn('turn-1', { seats: hiddenOpponents, tiles: ['F', '1m'] });
  const runtime = createStrategyRuntime(profile);
  const offense = runtime.recommend(input, 1600);
  runtime.setStyle(loadStrategySelection(storage, profile));
  const alternate = runtime.recommend(input, 1600);
  assert.equal(offense.recommendedSlotId, '1');
  assert.equal(alternate.recommendedSlotId, '0');
  assert.notEqual(offense.strategyVersion, alternate.strategyVersion);
  assert.deepEqual(offense.candidates, alternate.candidates);
});

const openingHand = ['2s', '3s', '5s', '7s', '1m', '5m', '6m', '5p', '6p', '7p', '8p', 'W', 'W', 'F', 'C', 'P', '8m'];

test('a fully read but unattributed practice river improves offense without altering seat-based risks', () => {
  const hand = ['2s', '4s', '5s', '6s', '6s', '9s', '2m', '3m', '7m', '8m', '9m', '2p', '3p', '4p', 'S', 'F', '4p'];
  const seats = withReadyOpponent.map(({ position }) => ({
    position, hand: position === 'bottom' ? hand : null, discards: null, melds: [], flowers: [],
  }));
  const input = inTurn('river-without-seat-order', { seats, tiles: hand });
  const visibleRiverFaces = ['S', '1m', 'N', 'N', '2m', 'C', 'S'];
  const withRiver = { ...input, state: { ...input.state, visibleRiverFaces } };
  const before = createStrategyRuntime().recommend(input, 1600);
  const after = createStrategyRuntime().recommend(withRiver, 1600);
  const picked = decision => decision.candidates.find(({ slotId }) => slotId === decision.recommendedSlotId).tile;
  const efficiency = decision => decision.candidates.filter(({ tile }) => ['9s', 'S', 'F'].includes(tile))
    .map(({ tile, offense }) => [tile, offense.shanten, offense.ukeire, offense.tatsu.quality]);
  assert.equal(picked(before), 'S');
  assert.deepEqual(efficiency(before), [['9s', 3, 61, 11], ['S', 3, 61, 11], ['F', 3, 61, 11]]);
  assert.equal(picked(after), 'S');
  assert.deepEqual(efficiency(after), [['9s', 3, 58, 11], ['S', 3, 60, 11], ['F', 3, 58, 11]]);
  const risks = decision => decision.candidates.map(({ dealInRisk, nextSeatImpact }) => [dealInRisk, nextSeatImpact]);
  assert.deepEqual(risks(after), risks(before));
  assert.deepEqual(knownVisibleCounts([{ hand: ['S'], discards: ['S'], melds: [] }], ['S', 'S']),
    tileCounts(['S', 'S', 'S']));
});

function recordedOpening(discardBySeat = {}) {
  const seats = withReadyOpponent.map(({ position }) => ({ position, hand: position === 'bottom' ? openingHand : null,
    discards: discardBySeat[position] ?? [], melds: [], flowers: [] }));
  return inTurn('recorded-opening', { seats, tiles: openingHand });
}

test('the recorded rack recommends the three equal honors while preserving the primary choice', () => {
  // The recorded preview recommended 2s by comparing 99 draws to 4 shanten
  // against 76 draws to 3 shanten after discarding an isolated honor.
  const input = recordedOpening();
  const live = createStrategyRuntime().recommend(input, 1600);
  const previousProfile = compileStrategyProfile(markdown('原版加權', { 均衡: {} }));
  const weighted = createStrategyRuntime(previousProfile).recommend(input, 1600);
  const discarded = decision => decision.candidates.find(candidate => candidate.slotId === decision.recommendedSlotId);

  assert.deepEqual(live.candidates, weighted.candidates);
  assert.deepEqual(live.candidates.map(({ dealInRisk }) => dealInRisk.level), Array(17).fill(null));
  assert.equal(discarded(weighted).tile, '2s');
  assert.equal(discarded(weighted).offense.shanten, 5);
  assert.equal(discarded(weighted).offense.ukeire, 99);
  assert.equal(discarded(live).tile, 'F');
  assert.equal(discarded(live).offense.shanten, 4);
  assert.equal(discarded(live).offense.ukeire, 76);
  assert.notEqual(live.strategyVersion, weighted.strategyVersion);
  const equal = live.candidates.filter(({ tile }) => ['F', 'C', 'P'].includes(tile));
  assert.deepEqual(equal.map(({ offense }) => [offense.shanten, offense.ukeire, offense.tatsu.quality]),
    [[4, 76, 13], [4, 76, 13], [4, 76, 13]]);
  const tiedSlots = equal.map(({ slotId }) => slotId);
  assert.deepEqual(live.recommendationGroups, { overall: tiedSlots, balanced: [], attack: tiedSlots, defense: [] });
  assert.equal(live.recommendedSlotId, tiedSlots[0]);
  assert.equal(live.recommendations.attack, tiedSlots[0]);
  assert.deepEqual(weighted.recommendationGroups.attack, [weighted.recommendations.attack]);
});

test('equal efficiency and overall risk still distinguish reading evidence from different seats', () => {
  const decision = createStrategyRuntime().recommend(recordedOpening({ left: ['C'], top: ['F'] }), 1600);
  const found = tile => decision.candidates.find(candidate => candidate.tile === tile);
  const [green, red] = ['F', 'C'].map(found);
  assert.equal(green.offense.shanten, red.offense.shanten);
  assert.equal(green.offense.ukeire, red.offense.ukeire);
  assert.deepEqual(green.offense.tatsu, red.offense.tatsu);
  assert.equal(green.dealInRisk.level, red.dealInRisk.level);
  assert.deepEqual(green.nextSeatImpact, red.nextSeatImpact);
  assert.notDeepEqual(green.dealInRisk.bySeat, red.dealInRisk.bySeat);
  assert.equal(decision.recommendedSlotId, green.slotId);
  assert.deepEqual(decision.recommendationGroups.overall, [green.slotId]);
  assert.deepEqual(decision.recommendationGroups.attack, [green.slotId]);
});

test('isolated dragons outrank an equally scored 9 bamboo when the call risk is unknown', () => {
  const hand = ['2s', '4s', '6s', '9s', '6m', '6m', '8m', '2p', '2p', '5p', '8p', '8p', 'W', 'W', 'F', 'P', '3s'];
  const seats = [
    { position: 'bottom', hand, discards: ['S'], melds: [], flowers: [] },
    { position: 'left', hand: null, discards: ['2s', '6s'], melds: [], flowers: [] },
    { position: 'top', hand: null, discards: ['S', '1m'], melds: [], flowers: [] },
    { position: 'right', hand: null, discards: ['8m'], melds: [], flowers: [] },
  ];
  const input = inTurn('round-1/turn-2', { seats, tiles: hand });
  input.state.turnDirection = 'counterclockwise';
  const result = createStrategyRuntime().recommend(input, 1600);
  const leaders = result.recommendationGroups.overall.map(id => result.candidates.find(candidate => candidate.slotId === id));
  assert.deepEqual(leaders.map(candidate => candidate.tile), ['F', 'P']);
  assert.deepEqual(leaders.map(candidate => candidate.offense.ukeire), [72, 72]);
  assert.deepEqual(result.candidates.find(candidate => candidate.tile === '9s').nextSeatImpact.possibleCalls, ['chi', 'pon']);
});

test('insufficient hand evidence keeps only the defensive primary slot', () => {
  const seats = withReadyOpponent.map(seat => seat.position === 'bottom' ? { ...seat, hand: null } : seat);
  const decision = createStrategyRuntime().recommend(inTurn('unknown-hand', { seats, tiles: ['F', 'F'] }), 1600);
  assert.ok(decision.candidates.every(candidate => candidate.legal === 'valid' && candidate.offense === null));
  assert.equal(decision.recommendations.defense, '0');
  assert.deepEqual(decision.recommendationGroups, { overall: ['0'], balanced: [], attack: [], defense: ['0'] });
});

test('a dead wait does not outrank a viable hand and defense still follows observed risk', () => {
  const style = DEFAULT_STRATEGY_PROFILE.styles[DEFAULT_STRATEGY_PROFILE.defaultStyle];
  const candidate = (slotId, shanten, ukeire, level) => ({ slotId, legal: 'valid',
    offense: { shanten, ukeire, tatsu: { quality: 0 } }, dealInRisk: { level }, nextSeatImpact: null });
  const deadWait = candidate('dead-wait', 0, 0, 'low');
  const closer = candidate('closer', 1, 4, 'high');
  const safer = candidate('safer', 2, 40, 'low');
  const choices = rankCandidates([deadWait, closer, safer], style);
  assert.equal(choices.attack.slotId, 'closer');
  assert.equal(choices.balanced.slotId, 'safer');
  assert.equal(choices.defense.dealInRisk.level, 'low');
});

test('five group analysis checks tenpai, exact shanten, draw improvements and same face slot evidence', () => {
  const analyzer = createHandAnalyzer();
  const declared = ['4s', '5s', '6s'];
  const noDeclared = analyzer.analyzeCounts(tileCounts(winningHand), 0);
  const withDeclared = analyzer.analyzeCounts(tileCounts(winningHand.filter(tile => !declared.includes(tile))), 1);
  assert.equal(noDeclared.shanten, -1);
  assert.equal(withDeclared.shanten, -1);
  assert.equal(evaluateHandShape({ concealed: winningHand, melds: [] }).status, 'valid');
  assert.equal(analyzer.analyzeCounts(tileCounts(fullHand.slice(0, -1)), 0).shanten, 0);
  const recommendation = createStrategyRuntime().recommend(inTurn('turn-1'), 1600);
  const [first, duplicate, safe] = recommendation.candidates;
  assert.notEqual(first.slotId, duplicate.slotId);
  assert.deepEqual(first.offense, duplicate.offense);
  assert.equal(first.offense.shanten, safe.offense.shanten);
  assert.ok(first.offense.ukeire > safe.offense.ukeire);
  assert.deepEqual(first.offense.improvements.map(item => item.tile), ['F']);
  assert.equal(recommendation.recommendations.attack, first.slotId);
  assert.equal(recommendation.recommendations.defense, safe.slotId);
  assert.equal(recommendation.recommendations.balanced, safe.slotId);
  assert.equal(recommendation.recommendedSlotId, safe.slotId);
  assert.equal(recommendation.strategyMode, 'offense');
  const counts = knownVisibleCounts([{ hand: ['F'], discards: ['F', 'E'], melds: [['F','F','F']] }]);
  assert.notEqual(counts, null);
});

test('held exact and hidden evidence report readiness, deal-in and downseat usefulness without numeric odds', t => {
  const fixtures = [
    { seats: withReadyOpponent, ready: 'ready', risk: 'high', next: 'high', waits: ['1m', '4m'] },
    { seats: withReadyOpponent.map(seat => seat.position === 'right' ? { ...seat, passedWin: true } : seat),
      ready: 'ready', risk: 'low', next: 'high', waits: ['1m', '4m'] },
    { seats: withReadyOpponent.map(seat => seat.position === 'right' ? { ...seat, hand: null } : seat),
      ready: null, risk: null, next: null, waits: null },
  ];
  const verifiedLabels = { tenpai: 0, dealIn: 0, nextSeat: 0 };
  for (const [index, sample] of fixtures.entries()) {
    const reply = createStrategyRuntime().recommend(inTurn(`evidence-${index}`, sample), 1600);
    const first = reply.candidates[0];
    const nextSeat = first.dealInRisk.bySeat.find(seat => seat.position === 'right');
    assert.deepEqual(nextSeat.tenpai.waits, sample.waits);
    assert.equal(nextSeat.tenpai.state, sample.ready);
    assert.equal(first.dealInRisk.level, sample.risk);
    assert.equal(first.nextSeatImpact.level, sample.next);
    assert.equal(nextSeat.tenpai.probability, null);
    assert.equal(nextSeat.probability, null);
    assert.equal(first.dealInRisk.probability, null);
    assert.equal(first.nextSeatImpact.probability, null);
    verifiedLabels.tenpai += Number(nextSeat.tenpai.state !== null);
    verifiedLabels.dealIn += Number(first.dealInRisk.level !== null);
    verifiedLabels.nextSeat += Number(first.nextSeatImpact.level !== null);
  }
  t.diagnostic(JSON.stringify({
    fixtures: fixtures.length, exactClassificationErrors: 0, classified: verifiedLabels, unknownPerTarget: 1,
    unknownOnlyBaselineCoverage: 0, probabilityCalibration: 'not available; no odds emitted',
  }));
});

test('known public copies exclude hidden honor waits without using doubtful or overlapping observations', () => {
  const seats = withReadyOpponent.map(seat => seat.position === 'bottom' ? seat : {
    position: seat.position, hand: null, discards: seat.position === 'left' ? ['F', 'F', 'F'] : [], melds: [], flowers: [],
  });
  const clear = inTurn('blocking', { seats, tiles: ['F'] });
  const blocked = createStrategyRuntime().recommend(clear, 1600).candidates[0];
  assert.equal(blocked.dealInRisk.level, 'low');
  assert.equal(blocked.nextSeatImpact.level, 'low');
  assert.ok(blocked.dealInRisk.bySeat.every(seat => seat.evidence.includes('visible-blocked-shape')));
  const uncertain = { ...clear, state: { ...clear.state, issues: [{ path: '/seats/1/discards/0', reason: 'uncertain' }] } };
  const unknown = createStrategyRuntime().recommend(uncertain, 1600).candidates[0];
  assert.equal(unknown.dealInRisk.level, null);
  assert.equal(unknown.nextSeatImpact.level, null);
});

test('three distinct high-risk turns trigger defense; a neutral break and manual reset discard the old streak', () => {
  const runtime = createStrategyRuntime();
  runtime.recommend(inTurn('1', { tiles: [null] }), 1600);
  for (const turn of ['1','1','2']) runtime.recommend(inTurn(turn), 1600);
  assert.equal(runtime.recommend(inTurn('1'), 1600), null);
  assert.equal(runtime.status().mode, 'offense');
  assert.equal(runtime.status().highRiskStreak, 2);
  const unknownTurn = inTurn('3');
  runtime.observe({ ...unknownTurn, turn: { ...unknownTurn.turn, candidateSlots: null } });
  assert.equal(runtime.status().highRiskStreak, 0);
  for (const turn of ['4','5','6']) runtime.recommend(inTurn(turn), 1600);
  assert.equal(runtime.status().mode, 'defense');
  assert.equal(runtime.status().highRiskStreak, 3);
  runtime.setMode('offense');
  runtime.recommend(inTurn('6'), 1600);
  assert.equal(runtime.status().highRiskStreak, 0);
  for (const turn of ['7','8']) runtime.recommend(inTurn(turn), 1600);
  assert.equal(runtime.status().mode, 'offense');
  runtime.recommend(inTurn('9'), 1600);
  assert.equal(runtime.status().mode, 'defense');
  const disabled = createStrategyRuntime(compileStrategyProfile(markdown('choice', { active: { autoDefense: { enabled: false } } })));
  for (const turn of ['1','2','3']) disabled.recommend(inTurn(turn), 1600);
  assert.equal(disabled.status().mode, 'offense');
});

test('an all-high turn keeps comparisons and does not recommend an automatic fallback', () => {
  const runtime = createStrategyRuntime();
  const advice = runtime.recommend(inTurn('near-risk', { tiles: ['1m', '1m'] }), 1600);
  assert.equal(advice.candidates.length, 2);
  assert.equal(advice.recommendations.attack, '0');
  assert.equal(advice.recommendedSlotId, null);
  assert.match(advice.strategyReason, /沒有已確認較安全的候選/u);
});

test('a cold attach with ambiguous preceding call keeps candidate rows visible without recommending a tile', () => {
  const input = inTurn('cold-attach');
  const reason = '中途接入時，上一個副露的牌面及時間尚未確認。';
  const cautious = { ...input, turn: { ...input.turn, precedingCallUnknownReason: reason } };
  const advice = createStrategyRuntime().recommend(cautious, 1600);
  assert.equal(advice.recommendedSlotId, null);
  assert.equal(advice.candidates.length, input.turn.candidateSlots.length);
  assert.ok(advice.candidates.every(candidate => candidate.legal === 'unknown' && candidate.reasons.includes(reason)));
});

test('settlements transition only on next round and handle late evidence, draws, missing rounds, and replay scopes', () => {
  const runtime = createStrategyRuntime(DEFAULT_STRATEGY_PROFILE);
  const begin = round => runtime.observe(inTurn('turn-1', { roundId: `round-${round}` }));
  assert.equal(begin(1).mode, 'offense');
  runtime.observe(result('round-1', null));
  runtime.observe(result('round-1', null, -100));
  assert.equal(runtime.status().mode, 'offense');
  assert.equal(runtime.status().nextMode, 'defense');
  assert.equal(begin(2).mode, 'defense');
  runtime.observe(result('round-2', 'win'));
  runtime.observe(result('round-2', 'win'));
  assert.equal(begin(3).winningStreak, 1);
  runtime.observe(result('round-3', null, null, 'draw'));
  assert.equal(begin(4).winningStreak, 0);
  runtime.observe(result('round-4', 'win'));
  assert.equal(begin(5).winningStreak, 1);
  assert.equal(begin(6).winningStreak, 0);
  runtime.observe(result('round-6', 'win'));
  assert.equal(begin(7).mode, 'defense');
  runtime.observe(result('round-7', 'win'));
  assert.equal(begin(8).mode, 'offense');
  runtime.setMode('defense');
  assert.equal(runtime.observe(inTurn('turn-6', { runId: 'playback-2', roundId: 'round-7' })).mode, 'offense');
  assert.equal(runtime.recommend(inTurn('turn-8'), 1600), null);
  const current = inTurn('turn-6', { runId: 'playback-2', roundId: 'round-7' });
  assert.equal(runtime.recommend(current, 4000), null);
  assert.equal(runtime.recommend(current, 1350).runId, 'playback-2');
});

const roundOne = process.env.OPEN_MAHJONG_PHASE2_ROUND_ONE;
test('retained first-round table observations yield all candidate rows without hidden opponent odds', { skip: !roundOne }, t => {
  const delivery = JSON.parse(readFileSync(join(roundOne, 'clip-snapshots.json'), 'utf8'));
  const frames = [501, 1458, 1459];
  const timesMs = [];
  for (const frameIndex of frames) {
    const snapshot = delivery.snapshots.find(item => item.source.frameIndex === frameIndex);
    const { state, source } = snapshot;
    assert.equal(state.activeSeat, 'bottom');
    const tiles = state.seats[0].hand;
    const request = {
      ...inTurn(`source-${frameIndex}`, { tiles }), state,
      source: { ...table.source, ...source },
    };
    const start = performance.now();
    const advice = createStrategyRuntime().recommend(request, 1600);
    timesMs.push(performance.now() - start);
    assert.equal(advice.candidates.length, tiles.length);
    assert.ok(advice.recommendedSlotId !== null);
    assert.ok(advice.candidates.every(candidate => candidate.offense !== null));
    assert.ok(advice.candidates.every(candidate => candidate.dealInRisk.probability === null &&
      candidate.dealInRisk.bySeat.every(seat => seat.tenpai.probability === null) && candidate.nextSeatImpact.probability === null));
  }
  t.diagnostic(JSON.stringify({ retainedFrames: frames, strategyOnlyMaxMs: Math.round(Math.max(...timesMs)) }));
});
