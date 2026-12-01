import { phaseTwoAdviceDeadline, readPhaseTwoDecision, readPhaseTwoObservation } from './phase2-contract.mjs';
import { createHandAnalyzer, createOffenseEvaluator, knownVisibleCounts } from './phase2-hand-efficiency.mjs';
import { createRiskEvaluator } from './phase2-risk.mjs';
import { compileRiskCalibration } from './phase2-calibration.mjs';
import { DEFAULT_STRATEGY_PROFILE, RISK_LEVELS } from './phase2-strategy-profile.mjs';
import { evaluatePhaseTwoDiscard } from './phase2-strategy-rules.mjs';

export {
  compileStrategyProfile, DEFAULT_STRATEGY_PROFILE, loadStrategySelection, saveStrategySelection,
} from './phase2-strategy-profile.mjs';

const riskRank = level => RISK_LEVELS.indexOf(level);
const keys = values => JSON.stringify(values);

function mergeSettlement(previous, observation) {
  if (!previous) return { result: observation, conflicts: new Set() };
  const result = { ...previous.result };
  for (const field of ['outcome', 'selfResult', 'netDelta']) {
    const next = observation[field];
    if (previous.conflicts.has(field) || next === null) continue;
    if (result[field] === null) result[field] = next;
    else if (result[field] !== next) {
      result[field] = null;
      previous.conflicts.add(field);
    }
  }
  return { result, conflicts: previous.conflicts };
}

function afterSettlement(status, result) {
  if (result.outcome === 'draw') return { ...status, reason: '流局，維持攻守並重算連勝。', winningStreak: 0 };
  if (result.selfResult === 'loss' || result.netDelta < 0) {
    return { mode: 'defense', reason: '確認上一局輸局或淨損，下一局轉守。', winningStreak: 0 };
  }
  if (result.selfResult !== 'win') {
    return { ...status, reason: '結算未能確認為本人勝局，維持攻守並重算連勝。', winningStreak: 0 };
  }
  if (status.mode === 'offense') return { ...status, reason: '本人獲勝，維持進攻。', winningStreak: 0 };
  const winningStreak = status.winningStreak + 1;
  return winningStreak >= 2
    ? { mode: 'offense', reason: '確認本人連勝兩局，下一局轉攻。', winningStreak: 0 }
    : { ...status, reason: '確認本人勝局，維持防守並累計連勝。', winningStreak };
}

const estimate = signal => signal?.calibrated === true && Number.isFinite(signal.probability) &&
  signal.probability >= 0 && signal.probability <= 1 ? signal.probability : null;

function scoreCandidate(candidate, weights, compareEstimates, compareNextSeatEstimates) {
  const offense = candidate.offense;
  const attack = offense === null ? -Infinity :
    offense.ukeire * weights.ukeire + offense.tatsu.quality * weights.tatsu - offense.shanten * weights.shanten +
    (offense.shanten === 0 && offense.ukeire > 0 ? 40 * weights.shanten : 0);
  const level = riskRank(candidate.dealInRisk?.level);
  const downseat = riskRank(candidate.nextSeatImpact?.level);
  const dealIn = compareEstimates ? estimate(candidate.dealInRisk) * (RISK_LEVELS.length - 1) : level === -1 ? 1.25 : level;
  const nextSeat = compareNextSeatEstimates
    ? estimate(candidate.nextSeatImpact) * (RISK_LEVELS.length - 1) : downseat === -1 ? 0.5 : downseat;
  const risk = dealIn * weights.risk + nextSeat * weights.nextSeat;
  return { attack, risk, level };
}

function compareNumber(left, right) {
  return Number(left > right) - Number(left < right);
}

export function rankCandidates(candidates, style) {
  const weights = style.rules.includes('shape-tatsu') ? style.weights : { ...style.weights, tatsu: 0 };
  const legal = candidates.filter(candidate => candidate.legal === 'valid');
  // Compare estimates only with coverage for the same set of legal choices.
  const useDealIn = legal.length > 0 && legal.every(candidate =>
    riskRank(candidate.dealInRisk?.level) < 0 && estimate(candidate.dealInRisk) !== null);
  const useNextSeat = legal.length > 0 && legal.every(candidate =>
    riskRank(candidate.nextSeatImpact?.level) < 0 && estimate(candidate.nextSeatImpact) !== null);
  const scored = legal.map(candidate => ({
    ...candidate, ...scoreCandidate(candidate, weights, useDealIn, useNextSeat),
  }));
  const offensives = scored.filter(candidate => Number.isFinite(candidate.attack));
  const defenses = scored.filter(candidate => candidate.level >= 0 || useDealIn);
  // Ukeire counts the next improvement from each candidate's own starting shanten.
  // For the progress-first profile, compare it within the same remaining distance.
  const byProgress = style.offenseOrder === 'shanten-first'
    ? (left, right) => Number(right.offense.ukeire > 0) - Number(left.offense.ukeire > 0) ||
      left.offense.shanten - right.offense.shanten
    : () => 0;
  const attack = offensives.toSorted((left, right) => byProgress(left, right) ||
    compareNumber(right.attack, left.attack) || left.risk - right.risk)[0];
  const dealInOrder = (left, right) => useDealIn
    ? estimate(left.dealInRisk) - estimate(right.dealInRisk) : left.level - right.level;
  const defense = defenses.toSorted((left, right) => dealInOrder(left, right) || left.risk - right.risk ||
    compareNumber(right.attack, left.attack))[0];
  const balanced = offensives.filter(candidate => candidate.offense.ukeire > 0 &&
    (useDealIn ? dealInOrder(candidate, attack) < 0 : candidate.level >= 0 && candidate.level < 2))
    .toSorted((left, right) => byProgress(left, right) ||
      compareNumber(right.attack - right.risk, left.attack - left.risk))[0];
  return { attack, defense, balanced };
}

function groupRecommendations(candidates, leaders) {
  const signatures = new Map();
  for (const { slotId, legal, offense, dealInRisk, nextSeatImpact } of candidates) {
    if (legal !== 'valid' || !offense) continue;
    const { shanten, ukeire, tatsu, inventory } = offense;
    if (![shanten, ukeire, tatsu?.quality].every(Number.isFinite)) continue;
    // A list of theoretically possible calls does not distinguish candidates
    // when the downstream impact has no measured risk or probability.
    const comparedImpact = nextSeatImpact?.level === null && nextSeatImpact.probability === null
      ? { ...nextSeatImpact, possibleCalls: null } : nextSeatImpact;
    signatures.set(slotId, keys([shanten, ukeire, tatsu.quality, tatsu.groups, inventory, dealInRisk, comparedImpact]));
  }
  return Object.fromEntries(Object.entries(leaders).map(([kind, leader]) => {
    if (leader === null) return [kind, []];
    const group = [leader];
    const signature = signatures.get(leader);
    if (signature !== undefined) {
      for (const [slotId, candidate] of signatures) {
        if (slotId !== leader && candidate === signature) group.push(slotId);
      }
    }
    return [kind, group];
  }));
}

function assessCandidates(table, style, calibration) {
  const analyzer = createHandAnalyzer();
  const visible = knownVisibleCounts(table.state.seats, table.state.visibleRiverFaces);
  const getOffense = createOffenseEvaluator(table, analyzer, visible);
  const getRisk = createRiskEvaluator(table, analyzer, style.rules, calibration);
  return table.turn.candidateSlots.map(slot => {
    const legal = evaluatePhaseTwoDiscard(slot, table.turn);
    if (legal.status !== 'valid') return {
      slotId: slot.id, tile: slot.tile, legal: legal.status, offense: null, dealInRisk: null, nextSeatImpact: null,
      reasons: [legal.reason],
    };
    const offense = getOffense(slot.tile);
    const { dealInRisk, nextSeatImpact } = getRisk(slot.tile);
    const reasons = [];
    if (offense) {
      const reference = style.rules.includes('shape-tatsu') ? '（shape-tatsu）' : '';
      reasons.push(`受入上限 ${offense.ukeire} 張，向聽 ${offense.shanten}，搭子品質 ${offense.tatsu.quality}${reference}。`);
    } else reasons.push('手牌或牌面不完整，牌效率未知。');
    if (dealInRisk?.bySeat.some(seat => seat.evidence.includes('reading-discard'))) {
      reasons.push('有玩家曾捨此牌（reading-discard），仍須看當前牌形與碰胡條件。');
    }
    if (dealInRisk?.calibrated) reasons.push('放槍百分比為獨立保留樣本驗收過的相似局面估計。');
    else if (dealInRisk?.level == null) reasons.push('可見證據不足，整體放槍風險未知。');
    else if (dealInRisk.level === 'high') reasons.push('有對手可見牌形已等待此牌，且未過水。');
    else if (dealInRisk.level === 'medium') reasons.push('有聽牌及搭型證據，但可否胡牌仍未確認。');
    else reasons.push('目前對每家均有排除胡牌的可見證據。');
    if (nextSeatImpact?.calibrated) reasons.push('下家百分比估計具備合法吃碰條件的機會。');
    else if (nextSeatImpact?.level == null) reasons.push('下家的手牌或實際叫牌機會未能確認。');
    else if (nextSeatImpact.level === 'high') reasons.push(`下家可見搭型可配合此牌${nextSeatImpact.possibleCalls.map(call => call === 'chi' ? '吃' : '碰').join('或')}。`);
    else reasons.push('依已知牌面或剩餘牌數，目前可排除下家的吃碰。');
    return { slotId: slot.id, tile: slot.tile, legal: legal.status, offense, dealInRisk, nextSeatImpact, reasons };
  });
}

export function createStrategyRuntime(profile = DEFAULT_STRATEGY_PROFILE, selectedStyle = profile.defaultStyle, { calibrationModel = null } = {}) {
  if (!Object.hasOwn(profile.styles, selectedStyle)) throw new Error(`未知打法「${selectedStyle}」。`);
  const calibration = compileRiskCalibration(calibrationModel);
  let styleName = selectedStyle;
  let activeStyle = profile.styles[styleName];
  let effective = { mode: 'offense', reason: '新場或中途接入，初始偏攻。', winningStreak: 0 };
  let scope = null;
  let effectiveRoundId = null;
  let latestRiskTurn = null;
  let highRiskStreak = 0;
  let beforeCurrentTurn = 0;
  let countedCurrentTurn = false;
  const enteredRiskTurns = new Set();
  const pendingResults = new Map();
  const settledRounds = new Set();
  const retiredScopes = new Set();

  function version() {
    const strategy = profile.version + ':' + styleName;
    return calibration ? strategy + ':' + calibration.version : strategy;
  }

  function status() {
    const next = [...pendingResults.values()].reduce((state, value) => afterSettlement(state, value.result), effective);
    return {
      ...effective, effectiveRoundId, highRiskStreak, profileName: profile.name, styleName,
      strategyVersion: version(), nextMode: next.mode, nextReason: next.reason, nextWinningStreak: next.winningStreak,
    };
  }

  function observe(input) {
    const record = readPhaseTwoObservation(input);
    const newScope = keys([record.runId, record.matchId]);
    if (retiredScopes.has(newScope)) return status();
    if (scope !== newScope) {
      if (scope !== null) retiredScopes.add(scope);
      scope = newScope;
      effective = { mode: 'offense', reason: '新場或中途接入，初始偏攻。', winningStreak: 0 };
      effectiveRoundId = null;
      latestRiskTurn = null;
      highRiskStreak = 0;
      beforeCurrentTurn = 0;
      countedCurrentTurn = false;
      enteredRiskTurns.clear();
      pendingResults.clear();
      settledRounds.clear();
    }
    if (record.type === 'settlement' && !settledRounds.has(record.roundId)) {
      const previous = pendingResults.get(record.roundId);
      if (!previous || record.settlement.id === previous.result.id) {
        pendingResults.set(record.roundId, mergeSettlement(previous, record.settlement));
      }
    }
    if (record.type === 'table' && record.roundId !== null && record.roundId !== effectiveRoundId &&
        !settledRounds.has(record.roundId)) {
      if (effectiveRoundId !== null && !pendingResults.has(effectiveRoundId)) {
        effective = { ...effective, reason: '上一局結算未能確認，維持攻守並重算連勝。', winningStreak: 0 };
      }
      for (const [roundId, pending] of pendingResults) {
        if (roundId === record.roundId) continue;
        effective = afterSettlement(effective, pending.result);
        settledRounds.add(roundId);
        pendingResults.delete(roundId);
      }
      if (effectiveRoundId !== null) settledRounds.add(effectiveRoundId);
      effectiveRoundId = record.roundId;
      highRiskStreak = 0;
      latestRiskTurn = null;
      beforeCurrentTurn = 0;
      countedCurrentTurn = false;
      enteredRiskTurns.clear();
    }
    if (record.type === 'table' && record.turn.canDiscard === true && record.roundId === effectiveRoundId) {
      const turnKey = keys([record.roundId, record.turnId]);
      if (!enteredRiskTurns.has(turnKey)) {
        enteredRiskTurns.add(turnKey);
        latestRiskTurn = turnKey;
        beforeCurrentTurn = highRiskStreak;
        highRiskStreak = 0;
        countedCurrentTurn = false;
      }
    }
    return status();
  }

  function recommend(table, computedAtMs) {
    const cutoff = phaseTwoAdviceDeadline(table);
    if (cutoff === null || !Number.isFinite(computedAtMs) || computedAtMs < table.availableAtMs || computedAtMs > cutoff ||
        (table.turn.deadlineAtMs !== null && computedAtMs >= table.turn.deadlineAtMs)) return null;
    observe(table);
    if (scope !== keys([table.runId, table.matchId]) || effectiveRoundId !== table.roundId) return null;
    const turnKey = keys([table.roundId, table.turnId]);
    if (turnKey !== latestRiskTurn) return null;
    const candidates = table.turn.candidateSlots === null ? null : assessCandidates(table, activeStyle, calibration);
    const { attack, defense, balanced } = candidates ? rankCandidates(candidates, activeStyle) : {};
    const threshold = riskRank(activeStyle.autoDefense.threshold);
    const highRisk = riskRank(attack?.dealInRisk?.level) >= threshold;
    if (!countedCurrentTurn && activeStyle.autoDefense.enabled && highRisk) {
      countedCurrentTurn = true;
      highRiskStreak = beforeCurrentTurn + 1;
      if (effective.mode === 'offense' && highRiskStreak >= activeStyle.autoDefense.consecutiveHighTurns) {
        effective = { ...effective, mode: 'defense', reason: `本局連續 ${highRiskStreak} 手達放槍風險門檻，轉守。`, winningStreak: 0 };
      }
    }
    if (candidates === null) return null;
    const lowerRiskDefense = defense?.level < threshold ? defense : null;
    const recommendation = highRisk ? lowerRiskDefense : (effective.mode === 'defense'
      ? defense ?? balanced ?? attack : balanced ?? attack ?? defense);
    let strategyReason = effective.reason;
    if (highRisk && recommendation === null) strategyReason = `${effective.reason}進攻首選達風險門檻，此手沒有已確認較安全的候選。`;
    else if (highRisk && effective.mode === 'offense') strategyReason = '進攻首選達風險門檻，此手優先防守。';
    const recommendations = { balanced: balanced?.slotId ?? null, attack: attack?.slotId ?? null, defense: defense?.slotId ?? null };
    const recommendedSlotId = recommendation?.slotId ?? null;
    return readPhaseTwoDecision({
      schemaVersion: 1, runId: table.runId, matchId: table.matchId, roundId: table.roundId, turnId: table.turnId,
      mediaId: table.source.mediaId, sourceTimeMs: table.source.timeMs, sourceFrameIndex: table.source.frameIndex,
      geometryVersion: table.geometry?.version ?? null, basedOnAvailableAtMs: table.availableAtMs,
      computedAtMs, strategyVersion: version(), strategyMode: effective.mode, strategyReason, candidates,
      recommendations, recommendedSlotId,
      recommendationGroups: groupRecommendations(candidates, { overall: recommendedSlotId, ...recommendations }),
    }, table);
  }

  function setMode(mode) {
    if (mode !== 'offense' && mode !== 'defense') throw new Error('攻守模式須為 offense 或 defense。');
    effective = { ...effective, mode, reason: mode === 'offense' ? '使用者手動切回進攻。' : '使用者手動切至防守。', winningStreak: 0 };
    highRiskStreak = 0;
    beforeCurrentTurn = 0;
    countedCurrentTurn = latestRiskTurn !== null;
    return status();
  }

  function setStyle(name) {
    if (!Object.hasOwn(profile.styles, name)) throw new Error(`未知打法「${name}」。`);
    if (styleName !== name) {
      styleName = name;
      activeStyle = profile.styles[styleName];
      highRiskStreak = 0;
      beforeCurrentTurn = 0;
      countedCurrentTurn = latestRiskTurn !== null;
    }
    return status();
  }

  return { observe, recommend, status, setMode, setStyle };
}
