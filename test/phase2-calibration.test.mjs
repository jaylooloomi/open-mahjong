import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { table } from '../fixtures/phase-two-contract.mjs';
import { CALIBRATION_RULESET, CALIBRATION_TARGETS, calibrationPublicState, compileRiskCalibration } from '../src/phase2/phase2-calibration.mjs';
import { fitRiskCalibration } from '../src/phase2/phase2-calibration-fit.mjs';
import { createHandAnalyzer } from '../src/phase2/phase2-hand-efficiency.mjs';
import { createRiskEvaluator } from '../src/phase2/phase2-risk.mjs';
import { createStrategyRuntime, DEFAULT_STRATEGY_PROFILE, rankCandidates } from '../src/phase2/phase2-strategy.mjs';

const digest = input => createHash('sha256').update(input).digest('hex');

function syntheticCalibrationData() {
  const decisions = [];
  const candidates = ['5m', '1p'];
  for (const [split, matches] of [['train', 25], ['holdout', 15]]) {
    for (let match = 0; match < matches; match++) {
      const matchId = split + '-' + match;
      const sha256 = digest(matchId);
      for (let index = 0; index < 8; index++) {
        const late = index >= 4;
        const positive = late ? index !== 7 : index === 0;
        const source = { sha256, frameIndex: index * 60 };
        const waits = positive ? candidates : [];
        decisions.push({
          split, matchId, roundId: 'east-1', turnId: String(index + 1), source,
          publicState: { selfSeat: 'bottom', remainingTiles: late ? 12 : 54, openMelds: [0, 0, 0, 0] },
          candidates,
          labels: { source: { ...source }, opponents: Object.fromEntries(['left', 'top', 'right'].map(position =>
            [position, { waits, legalWins: waits }])), nextSeatCalls: waits },
        });
      }
    }
  }
  return { schemaVersion: 1, ruleset: CALIBRATION_RULESET, dataKind: 'synthetic', decisions };
}

const fit = data => fitRiskCalibration(data, digest(JSON.stringify(data)));
const model = fit(syntheticCalibrationData());

test('fixed public-state frequencies use a held-out set and compare matched coverage with the constant training baseline', () => {
  assert.deepEqual(model.splitSizes, {
    train: { decisions: 200, matches: 25, sources: 25 },
    holdout: { decisions: 120, matches: 15, sources: 15 },
  });
  const lookup = compileRiskCalibration(model, { allowSynthetic: true });
  const visible = { selfSeat: 'bottom', remainingTiles: 54, openMelds: [0, 0, 0, 0] };
  const late = { ...visible, remainingTiles: 12 };
  for (const target of CALIBRATION_TARGETS) {
    assert.ok(model.targets[target].buckets.length >= 2, target);
    const metrics = model.targets[target].metrics;
    assert.equal(metrics.coverage, 1);
    assert.ok(metrics.modelBrier < metrics.baselineBrier, target);
    assert.ok(metrics.meanAbsoluteCalibrationError < 0.02, target);
    assert.ok(Math.abs(lookup.estimate(target, visible, '5m', 'right') - 0.26) < 0.01);
    assert.ok(Math.abs(lookup.estimate(target, late, '5m', 'right') - 0.74) < 0.01);
  }
  assert.equal(lookup.estimate('dealIn', visible, 'E'), null);
  assert.equal(lookup.estimate('dealIn', { ...visible, openMelds: [0, null, 0, 0] }, '5m'), null);
  assert.equal(lookup.estimate('dealIn', { ...visible, remainingTiles: null }, '5m'), null);
});

test('training and holdout cannot share matches or film sources, and future labels and duplicate turns are rejected', () => {
  const modify = callback => {
    const data = syntheticCalibrationData();
    callback(data.decisions, data.decisions.find(decision => decision.split === 'holdout'));
    return () => fit(data);
  };
  assert.throws(modify(([first], later) => { later.matchId = first.matchId; }), /同場/u);
  assert.throws(modify(([first], later) => {
    later.source.sha256 = later.labels.source.sha256 = first.source.sha256;
  }), /同一來源/u);
  assert.throws(modify(([first]) => { first.labels.source.frameIndex++; }), /同一來源畫格/u);
  assert.throws(modify(decisions => { decisions.push(structuredClone(decisions[0])); }), /回合或來源畫格重複/u);
  assert.throws(modify(([first]) => {
    first.labels.opponents.right = { waits: [], legalWins: ['5m'] };
  }), /屬於該家的等待牌/u);
  assert.throws(modify(([first]) => { first.publicState.remainingTiles = 3; }), /三張以下/u);
  assert.throws(modify(([first]) => { first.labels.nextSeatCalls = ['E']; }), /該回合的合法候選/u);
  assert.throws(modify(([first]) => { first.candidates = ['5m', '5m']; }), /不重複/u);
});

test('direct calibration refuses final-three call positives and retains reviewed empty or unknown labels', () => {
  for (const remainingTiles of [0, 1, 2, 3]) {
    const data = syntheticCalibrationData();
    const first = data.decisions[0];
    first.publicState.remainingTiles = remainingTiles;
    assert.throws(() => fit(data), /三張以下/u);
    first.labels.nextSeatCalls = [];
    const confirmedNone = fit(data).targets.nextSeat.metrics.train.labeled;
    first.labels.nextSeatCalls = null;
    assert.equal(fit(data).targets.nextSeat.metrics.train.labeled, confirmedNone - first.candidates.length);
  }
  const data = syntheticCalibrationData();
  data.decisions[0].publicState.remainingTiles = 4;
  assert.doesNotThrow(() => fit(data));
});

test('insufficient matches, unmeasured labels and drifting holdout are not allowed to emit a probability', () => {
  const limited = syntheticCalibrationData();
  limited.decisions = limited.decisions.filter(({ matchId }) => ['train-0', 'holdout-0'].includes(matchId));
  const sparse = fit(limited).targets.dealIn;
  assert.equal(sparse.buckets.length, 0);
  assert.equal(sparse.rejected.length, 4);
  assert.equal(sparse.metrics.coverage, 0);

  const drift = syntheticCalibrationData();
  for (const { split, labels, candidates } of drift.decisions) {
    if (split === 'train') continue;
    for (const label of Object.values(labels.opponents)) {
      label.waits = label.waits.length === 0 ? candidates : [];
      label.legalWins = label.waits;
    }
    labels.nextSeatCalls = labels.nextSeatCalls.length === 0 ? candidates : [];
  }
  const rejected = fit(drift).targets.dealIn;
  assert.equal(rejected.buckets.length, 0);
  assert.equal(rejected.metrics.modelBrier, null);

  const partial = syntheticCalibrationData();
  partial.decisions[0].labels.opponents.left.legalWins = null;
  assert.equal(fit(partial).targets.dealIn.metrics.train.labeled, model.targets.dealIn.metrics.train.labeled - 2);
});

test('production rejects synthetic or invalid artifacts and attaches no probability without a fitted observed model', () => {
  assert.throws(() => compileRiskCalibration(model), /觀測模型/u);
  assert.throws(() => createStrategyRuntime(undefined, undefined, { calibrationModel: model }), /觀測模型/u);
  const altered = structuredClone(model);
  altered.targets.dealIn.buckets[0].estimate = 0.99;
  assert.throws(() => compileRiskCalibration(altered, { allowSynthetic: true }), /驗收門檻/u);
  const data = structuredClone(table);
  data.state.remainingTiles = 54;
  const actual = createStrategyRuntime().recommend(data, 1600);
  assert.equal(actual.candidates[0].dealInRisk.probability, null);
  assert.equal(actual.candidates[0].nextSeatImpact.probability, null);
});

test('eligible synthetic lookup exercises downseat and per-seat fields without changing guard levels or overriding direct evidence', () => {
  const data = structuredClone(table);
  data.state.remainingTiles = 54;
  const lookup = compileRiskCalibration(model, { allowSynthetic: true });
  const evaluate = calibration => createRiskEvaluator(data, createHandAnalyzer(), [], calibration)('5m');
  const baseline = evaluate(null);
  const calibrated = evaluate(lookup);
  assert.equal(calibrated.dealInRisk.level, baseline.dealInRisk.level);
  assert.equal(calibrated.nextSeatImpact.level, baseline.nextSeatImpact.level);
  assert.ok(calibrated.dealInRisk.calibrated);
  assert.ok(calibrated.nextSeatImpact.calibrated);
  for (const seat of calibrated.dealInRisk.bySeat) {
    assert.equal(seat.tenpai.calibrated, true);
    assert.equal(seat.tenpai.waitCalibrated, true);
    assert.equal(seat.calibrated, true);
  }
  const contradictory = evaluate({
    version: 'test-inconsistent-buckets',
    estimate: target => ({ dealIn: 0.1, seatDealIn: 0.2, tenpai: 0.4, wait: 0.5, nextSeat: null })[target],
  });
  assert.equal(contradictory.dealInRisk.bySeat[0].tenpai.waitProbability, undefined);
  assert.equal(contradictory.dealInRisk.probability, null);

  data.state.seats[1].passedWin = true;
  assert.equal(evaluate(lookup).dealInRisk.bySeat[0].probability, null);
  assert.equal(evaluate(lookup).dealInRisk.probability, null);
  data.state.issues.push({ path: '/remainingTiles', reason: 'occluded' });
  assert.equal(calibrationPublicState(data).remainingTiles, null);
  assert.equal(evaluate(lookup).nextSeatImpact.probability, null);
});

test('estimates can rank qualified choices only when the same legal candidates are covered', () => {
  const style = DEFAULT_STRATEGY_PROFILE.styles[DEFAULT_STRATEGY_PROFILE.defaultStyle];
  const signal = probability => ({ level: null, probability, calibrated: probability !== null });
  const candidate = (slotId, ukeire, risk, downstream) => ({
    slotId, legal: 'valid', offense: { ukeire, tatsu: { quality: 0 }, shanten: 1 },
    dealInRisk: signal(risk), nextSeatImpact: signal(downstream),
  });
  const attack = candidate('attack', 12, 0.26, 0.25);
  const unsafeDownstream = candidate('downstream', 11, 0.10, 0.60);
  const safe = candidate('balanced', 11, 0.10, 0.16);
  const comparable = rankCandidates([attack, unsafeDownstream, safe], style);
  assert.equal(comparable.attack.slotId, 'attack');
  assert.equal(comparable.defense.slotId, 'balanced');
  assert.equal(comparable.balanced.slotId, 'balanced');
  assert.equal(comparable.attack.level, -1, 'the estimate does not invent a known risk grade');

  const partial = rankCandidates([attack, unsafeDownstream, { ...safe, dealInRisk: signal(null) }], style);
  assert.equal(partial.attack.slotId, 'attack');
  assert.equal(partial.defense, undefined);
  assert.equal(partial.balanced, undefined);

  const known = rankCandidates([
    attack, { ...unsafeDownstream, dealInRisk: { ...signal(0.01), level: 'high' } },
    { ...safe, dealInRisk: { ...signal(0.9), level: 'low' } },
  ], style);
  assert.equal(known.defense.slotId, 'balanced', 'direct risk evidence has priority over an estimate');
});
