import { phaseTwoAdviceDeadline, readPhaseTwoDecision, readPhaseTwoObservation } from './phase2-contract.mjs';
import { createHandAnalyzer, createOffenseEvaluator, FACE_ORDER, knownMelds, knownVisibleCounts } from './phase2-hand-efficiency.mjs';
import { classifyVisibleGroup } from '../shared/rules-tw16.mjs';
import { createRiskEvaluator } from './phase2-risk.mjs';
import { compileRiskCalibration } from './phase2-calibration.mjs';
import { DEFAULT_STRATEGY_PROFILE, RISK_LEVELS } from './phase2-strategy-profile.mjs';
import { evaluatePhaseTwoDiscard } from './phase2-strategy-rules.mjs';

function possiblePriorCalls(table) {
  if (!['missing-prior-meld-count', 'missing-preceding-discard', 'unknown-claimed-tile']
    .includes(table.turn.precedingCallUnknownReason)) return null;
  const seat = table.state.seats.find(item => item.position === table.turn.selfSeat);
  const melds = knownMelds(seat);
  if (!melds?.length || seat.hand?.length + 3 * melds.length !== 17) return [];
  return melds.flatMap(group => {
    const type = classifyVisibleGroup(group);
    if (type === 'kong') return [null];
    if (type === 'pon') return [{ type, claimedTile: group[0] }];
    return group.map((claimedTile, index) => ({ type, claimedTile, handTiles: group.filter((_, i) => i !== index) }));
  });
}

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

export function scoreOffense(offense, weights) {
  return offense === null ? -Infinity :
    offense.ukeire * weights.ukeire + offense.tatsu.quality * weights.tatsu - offense.shanten * weights.shanten +
    (offense.shanten === 0 && offense.ukeire > 0 ? 40 * weights.shanten : 0);
}

function scoreCandidate(candidate, weights, compareEstimates, compareNextSeatEstimates) {
  const attack = scoreOffense(candidate.offense, weights);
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

function comparableRisk(signal) {
  return [signal?.level ?? null, estimate(signal), signal?.bySeat?.map(seat =>
    [seat.position, seat.level ?? null, estimate(seat)]) ?? null];
}

export function discardFlexibility(tile, handCounts) {
  if (!tile) return Infinity;
  if (!/^[1-9][mps]$/u.test(tile)) return handCounts.get(tile) === 1 ? 0 : Infinity;
  return Math.min(Number(tile[0]), 10 - Number(tile[0]), 3);
}

export function rankCandidates(candidates, style, handCounts = new Map(), publicWhiteDragons = 0) {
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
  const byFlexibility = (left, right) => {
    if (left.offense?.shanten !== right.offense?.shanten ||
        left.offense?.ukeire !== right.offense?.ukeire ||
        left.offense?.tatsu.quality !== right.offense?.tatsu.quality ||
        keys(comparableRisk(left.dealInRisk)) !== keys(comparableRisk(right.dealInRisk)) ||
        keys(comparableRisk(left.nextSeatImpact)) !== keys(comparableRisk(right.nextSeatImpact))) return 0;
    return compareNumber(discardFlexibility(left.tile, handCounts), discardFlexibility(right.tile, handCounts));
  };
  let attack = offensives.toSorted((left, right) => byProgress(left, right) ||
    compareNumber(right.attack, left.attack) || left.risk - right.risk || byFlexibility(left, right))[0];
  if (attack?.offense.missingGroups === 1 && Number.isFinite(attack.offense.twoDrawProgress)) {
    const baseline = attack;
    for (const candidate of offensives) {
      if (candidate.offense.shanten !== baseline.offense.shanten ||
          Math.abs(candidate.offense.ukeire - baseline.offense.ukeire) > 1 ||
          keys(comparableRisk(candidate.dealInRisk)) !== keys(comparableRisk(baseline.dealInRisk)) ||
          keys(comparableRisk(candidate.nextSeatImpact)) !== keys(comparableRisk(baseline.nextSeatImpact))) continue;
      if (candidate.offense.twoDrawProgress > attack.offense.twoDrawProgress) attack = candidate;
    }
    if (attack !== baseline) attack = { ...attack, twoDrawPreferred: true };
  }
  // Keep a pair attached to an adjacent tile when an isolated edge can go
  // for a small one-draw cost and leaves the same distance to ready.
  if (attack?.offense.shanten >= 2 && /^[2-8][mps]$/u.test(attack.tile) &&
      handCounts.get(attack.tile) === 2 &&
      [-1, 1].some(offset => handCounts.has(`${Number(attack.tile[0]) + offset}${attack.tile[1]}`))) {
    const baseline = attack;
    const edge = offensives.filter(candidate => {
      if (!/^[19][mps]$/u.test(candidate.tile) || handCounts.get(candidate.tile) !== 1) return false;
      const [rank, suit] = candidate.tile;
      const towardCenter = rank === '1' ? 1 : -1;
      const neighbor = distance => handCounts.get(`${Number(rank) + distance * towardCenter}${suit}`) || 0;
      return !neighbor(1) && !neighbor(2) && neighbor(3) >= 2 &&
        candidate.offense.shanten === baseline.offense.shanten &&
        candidate.offense.tatsu.quality >= baseline.offense.tatsu.quality &&
        candidate.offense.ukeire > 0 && baseline.offense.ukeire - candidate.offense.ukeire <= 5 &&
        keys(comparableRisk(candidate.dealInRisk)) === keys(comparableRisk(baseline.dealInRisk)) &&
        keys(comparableRisk(candidate.nextSeatImpact)) === keys(comparableRisk(baseline.nextSeatImpact));
    }).toSorted((left, right) => right.attack - left.attack)[0];
    if (edge) attack = { ...edge, isolatedEdgePreferred: true };
  }
  if (attack && publicWhiteDragons >= 1 && handCounts.get('P') === 2) {
    const whiteDragon = offensives.find(candidate => candidate.tile === 'P' &&
      candidate.offense.shanten === attack.offense.shanten &&
      (candidate.offense.ukeire > 0 || attack.offense.ukeire === 0) &&
      (useDealIn ? estimate(candidate.dealInRisk) <= estimate(attack.dealInRisk) :
        candidate.level <= Math.max(0, attack.level)));
    if (whiteDragon && attack.tile !== 'P') attack = { ...whiteDragon, exposedWhiteDragonPreferred: true };
  }
  const dealInOrder = (left, right) => useDealIn
    ? estimate(left.dealInRisk) - estimate(right.dealInRisk) : left.level - right.level;
  const defense = defenses.toSorted((left, right) => dealInOrder(left, right) || left.risk - right.risk ||
    compareNumber(right.attack, left.attack) || byFlexibility(left, right))[0];
  const balanced = offensives.filter(candidate => candidate.offense.ukeire > 0 &&
    (useDealIn ? dealInOrder(candidate, attack) < 0 : candidate.level >= 0 && candidate.level < 2))
    .toSorted((left, right) => byProgress(left, right) ||
      compareNumber(right.attack - right.risk, left.attack - left.risk) || byFlexibility(left, right))[0];
  return { attack, defense, balanced };
}

function groupRecommendations(candidates, leaders) {
  const signatures = new Map();
  for (const { slotId, legal, offense, dealInRisk, nextSeatImpact } of candidates) {
    if (legal !== 'valid' || !offense) continue;
    const { shanten, ukeire, tatsu, inventory, twoDrawProgress } = offense;
    if (![shanten, ukeire, tatsu?.quality].every(Number.isFinite)) continue;
    // A list of theoretically possible calls does not distinguish candidates
    // when the downstream impact has no measured risk or probability.
    const comparedImpact = nextSeatImpact?.level === null && nextSeatImpact.probability === null
      ? { ...nextSeatImpact, possibleCalls: null } : nextSeatImpact;
    signatures.set(slotId, keys([shanten, ukeire, tatsu.quality, tatsu.groups, inventory, dealInRisk, comparedImpact, twoDrawProgress]));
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

function assessCandidates(table, style, calibration, previewOnly = false) {
  const analyzer = createHandAnalyzer();
  const visible = knownVisibleCounts(table.state.seats.map(seat => seat.position === table.turn.selfSeat
    ? seat : { ...seat, hand: null }), table.state.visibleRiverFaces);
  const getOffense = createOffenseEvaluator(table, analyzer, visible);
  const getRisk = createRiskEvaluator(table, analyzer, style.rules, calibration);
  const candidates = table.turn.candidateSlots.map(slot => {
    const legal = evaluatePhaseTwoDiscard(slot, table.turn);
    if (legal.status !== 'valid' && !(previewOnly && legal.status === 'unknown' && slot.tile)) return {
      slotId: slot.id, tile: slot.tile, legal: legal.status, offense: null, dealInRisk: null, nextSeatImpact: null,
      reasons: [legal.reason],
    };
    const offense = getOffense(slot.tile);
    const { dealInRisk, nextSeatImpact } = getRisk(slot.tile);
    const reasons = [];
    if (legal.status === 'unknown') reasons.push('上一個吃碰動作未確認，請確認這張牌可以打。');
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
  const baseline = rankCandidates(candidates, style).attack;
  if (baseline?.offense.missingGroups === 1 && baseline.offense.shanten >= 2) {
    const close = candidates.filter(candidate => candidate.offense?.shanten === baseline.offense.shanten &&
      Math.abs(candidate.offense.ukeire - baseline.offense.ukeire) <= 1 &&
      keys(comparableRisk(candidate.dealInRisk)) === keys(comparableRisk(baseline.dealInRisk)) &&
      keys(comparableRisk(candidate.nextSeatImpact)) === keys(comparableRisk(baseline.nextSeatImpact)));
    if (close.some(candidate => candidate.offense.ukeire !== baseline.offense.ukeire)) {
      const scores = new Map();
      for (const candidate of close) {
        if (!scores.has(candidate.tile)) scores.set(candidate.tile, getOffense.twoDrawProgress(candidate.tile));
        candidate.offense = { ...candidate.offense, twoDrawProgress: scores.get(candidate.tile) };
      }
    }
  }
  return candidates;
}

function rankPracticeBotDiscard(candidates, table, handCounts) {
  const seats = table.state.seats;
  const opponents = seats.filter(seat => seat.position !== table.turn.selfSeat && seat.declaredTenpai === true);
  const visible = knownVisibleCounts(seats.map(seat => seat.position === table.turn.selfSeat
    ? seat : { ...seat, hand: null }), table.state.visibleRiverFaces);
  const left = index => Math.max(0, 4 - (visible?.[index] ?? 0));
  const entries = candidates.filter(candidate => candidate.legal === 'valid' && candidate.offense).map(candidate => {
    const index = FACE_ORDER.indexOf(candidate.tile);
    const rank = index % 9;
    const risks = opponents.map(seat => {
      const river = new Set(seat.discards ?? []);
      const sequence = (a, b, otherEnd) => Math.min(left(a), left(b)) *
        (otherEnd !== undefined && river.has(FACE_ORDER[otherEnd]) ? 0.5 : 1);
      let risk = Number(left(index) > 0) + Number(left(index) > 1);
      if (index >= 0 && index < 27) {
        if (rank >= 2) risk += sequence(index - 2, index - 1, rank >= 3 ? index - 3 : undefined);
        if (rank >= 1 && rank <= 7) risk += sequence(index - 1, index + 1);
        if (rank <= 6) risk += sequence(index + 1, index + 2, rank <= 5 ? index + 3 : undefined);
      }
      return river.has(candidate.tile) ? risk * 0.5 : risk;
    }).sort((a, b) => b - a);
    const risk = (risks[0] ?? 0) + risks.slice(1).reduce((sum, value) => sum + value * 0.5, 0);
    const safety = opponents.filter(seat => (seat.discards ?? []).includes(candidate.tile)).length;
    return { candidate, risk, safety, value: candidate.offense.ukeire - risk };
  });
  entries.sort((a, b) => a.candidate.offense.shanten - b.candidate.offense.shanten ||
    b.value - a.value || b.candidate.offense.ukeire - a.candidate.offense.ukeire || b.safety - a.safety ||
    b.candidate.offense.tatsu.quality - a.candidate.offense.tatsu.quality ||
    compareNumber(discardFlexibility(a.candidate.tile, handCounts), discardFlexibility(b.candidate.tile, handCounts)));
  const best = entries[0];
  if (!best) return undefined;
  const honors = entries.filter(({ candidate, risk }) => candidate.offense.shanten === best.candidate.offense.shanten &&
    risk <= best.risk && /^[ESWNFCP]$/u.test(candidate.tile) && handCounts.get(candidate.tile) === 1);
  if (honors.length) {
    const first = honors[0];
    const tied = honors.filter(entry => entry.risk === first.risk && entry.safety === first.safety &&
      entry.candidate.offense.ukeire === first.candidate.offense.ukeire &&
      entry.candidate.offense.tatsu.quality === first.candidate.offense.tatsu.quality);
    return { ...first.candidate, singletonHonorPreferred: true, tiedHonorSlots: tied.map(entry => entry.candidate.slotId) };
  }
  const isolated = entries.find(({ candidate, risk }) => {
    const tile = candidate.tile;
    if (candidate.offense.shanten !== best.candidate.offense.shanten || risk > best.risk ||
        !/^[19][mps]$/u.test(tile) || handCounts.get(tile) !== 1) return false;
    const neighbors = tile[0] === '1' ? [2, 3] : [7, 8];
    return neighbors.every(rank => !handCounts.has(rank + tile[1]));
  });
  if (isolated && isolated !== best) return { ...isolated.candidate, earlyIsolatedTerminalPreferred: true };
  const [rankText, suit] = best.candidate.tile;
  const rank = Number(rankText);
  const inSequence = /^[1-9][mps]$/u.test(best.candidate.tile) && [-2, -1, 0].some(offset => {
    const start = rank + offset;
    return start >= 1 && start <= 7 && [0, 1, 2].every(step => handCounts.has((start + step) + suit));
  });
  const spare = inSequence && entries.find(({ candidate, risk }) => {
    const tile = candidate.tile;
    if (!/^[1-9][mps]$/u.test(tile) || handCounts.get(tile) !== 1 || risk > best.risk ||
        candidate.offense.shanten !== best.candidate.offense.shanten ||
        candidate.offense.ukeire !== best.candidate.offense.ukeire) return false;
    return [-2, -1, 1, 2].every(offset => !handCounts.has((Number(tile[0]) + offset) + tile[1]));
  });
  return spare ? { ...spare.candidate, isolatedTilePreferred: true } : best.candidate;
}

export function createStrategyRuntime(profile = DEFAULT_STRATEGY_PROFILE, selectedStyle = profile.defaultStyle, { calibrationModel = null, practiceBotStrategy = false } = {}) {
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

  let preference = null;
  function version() {
    const strategy = profile.version + ':' + styleName + (preference ? ':' + preference : '') + (practiceBotStrategy ? ':practice-bot-terminal-all-shanten' : '');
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

  function recommend(table, computedAtMs, previewOnly = false) {
    const cutoff = phaseTwoAdviceDeadline(table);
    if (cutoff === null || !Number.isFinite(computedAtMs) || computedAtMs < table.availableAtMs || !previewOnly &&
        (computedAtMs > cutoff || (table.turn.deadlineAtMs !== null && computedAtMs >= table.turn.deadlineAtMs))) return null;
    observe(table);
    if (scope !== keys([table.runId, table.matchId]) || effectiveRoundId !== table.roundId) return null;
    const turnKey = keys([table.roundId, table.turnId]);
    if (turnKey !== latestRiskTurn) return null;
    const candidates = table.turn.candidateSlots === null ? null : assessCandidates(table, activeStyle, calibration, previewOnly);
    const possibleCalls = previewOnly ? possiblePriorCalls(table) : null;
    const ranked = previewOnly && candidates && !candidates.some(candidate => candidate.legal === 'valid')
      ? candidates.map(candidate => {
        if (candidate.legal !== 'unknown' || !candidate.offense) return candidate;
        const safeReference = possibleCalls === null ? candidate.offense.shanten === 0
          : possibleCalls.length > 0 && possibleCalls.every(precedingCall =>
            evaluatePhaseTwoDiscard({ id: candidate.slotId, tile: candidate.tile },
              { ...table.turn, precedingCall, precedingCallUnknownReason: null }).status === 'valid');
        return safeReference ? { ...candidate, legal: 'valid' } : candidate;
      }) : candidates;
    const hand = table.state.seats.find(seat => seat.position === table.turn.selfSeat)?.hand;
    const handCounts = new Map();
    for (const tile of hand ?? []) handCounts.set(tile, (handCounts.get(tile) ?? 0) + 1);
    const publicWhiteDragons = handCounts.get('P') === 2 ? Math.max(
      (table.state.visibleRiverFaces ?? table.state.seats.flatMap(seat => seat.discards ?? []))
        .filter(tile => tile === 'P').length,
      table.state.seats.flatMap(seat => seat.melds?.flat() ?? []).filter(tile => tile === 'P').length,
    ) : 0;
    const { attack, defense, balanced: standardBalanced } = ranked
      ? rankCandidates(ranked, activeStyle, handCounts, publicWhiteDragons) : {};
    const usePracticeBot = practiceBotStrategy && ranked && (preference === 'balanced' || preference === null && effective.mode === 'offense');
    const balanced = usePracticeBot ? rankPracticeBotDiscard(ranked, table, handCounts) ?? standardBalanced : standardBalanced;
    const threshold = riskRank(activeStyle.autoDefense.threshold);
    const highRisk = riskRank(attack?.dealInRisk?.level) >= threshold;
    if (!previewOnly && !countedCurrentTurn && activeStyle.autoDefense.enabled && highRisk) {
      countedCurrentTurn = true;
      highRiskStreak = beforeCurrentTurn + 1;
      if (effective.mode === 'offense' && highRiskStreak >= activeStyle.autoDefense.consecutiveHighTurns) {
        effective = { ...effective, mode: 'defense', reason: `本局連續 ${highRiskStreak} 手達放槍風險門檻，轉守。`, winningStreak: 0 };
      }
    }
    if (candidates === null) return null;
    const lowerRiskDefense = defense?.level < threshold ? defense : null;
    const preferredMode = preference === 'balanced' ? 'offense' : preference ?? effective.mode;
    const recommendation = highRisk ? lowerRiskDefense : (preferredMode === 'defense'
      ? defense ?? balanced ?? attack : preference === 'offense' ? attack ?? balanced ?? defense : balanced ?? attack ?? defense);
    let strategyReason = ({ offense: '手動選擇偏進攻。', balanced: '手動選擇均衡。', defense: '手動選擇偏保守。' })[preference]
      ?? effective.reason;
    if (highRisk && recommendation === null) strategyReason += '進攻首選達風險門檻，此手沒有已確認較安全的候選。';
    else if (highRisk && preferredMode === 'offense') strategyReason = '進攻首選達風險門檻，此手優先防守。';
    if (usePracticeBot && recommendation && recommendation === balanced) strategyReason += '依電腦策略比較向聽、進張及公開放槍線索。';
    if (recommendation?.earlyIsolatedTerminalPreferred) strategyReason += '同向聽時先捨孤張么九，保留搭子。';
    if (recommendation?.singletonHonorPreferred) strategyReason += '同向聽時優先捨單張字牌。';
    if (recommendation?.isolatedTilePreferred) strategyReason += '同向聽、同受入時先捨孤張，保留順子。';
    if (recommendation?.twoDrawPreferred) strategyReason += '向聽相同且受入差距最多一張，優先選擇兩摸內進兩步機會較高的出牌。';
    if (recommendation?.isolatedEdgePreferred) strategyReason += '向聽相同且受入差距最多五張，先打同路孤張，保留有鄰牌的對子。';
    if (recommendation?.exposedWhiteDragonPreferred) strategyReason += '台面已見白板，打白板不退向聽，保留其餘牌形。';
    const recommendations = { balanced: balanced?.slotId ?? null, attack: attack?.slotId ?? null, defense: defense?.slotId ?? null };
    const groups = groupRecommendations(ranked, { overall: recommendation?.slotId ?? null, ...recommendations });
    // Break equivalent recommendations by preferring isolated honors and
    // preserving sequence options.
    // This runs after the risk gate and never compares different safety evidence.
    const faces = new Map(candidates.map(candidate => [candidate.slotId, candidate.tile]));
    const flexibility = slotId => discardFlexibility(faces.get(slotId), handCounts);
    for (const [kind, slots] of Object.entries(groups)) {
      if (balanced?.tiedHonorSlots && (kind === 'balanced' || kind === 'overall' && recommendation === balanced)) {
        groups[kind] = balanced.tiedHonorSlots;
        continue;
      }
      if (slots.length < 2) continue;
      if ((kind === 'attack' && attack?.exposedWhiteDragonPreferred) ||
          (kind === 'overall' && recommendation?.exposedWhiteDragonPreferred)) {
        groups[kind] = slots.filter(id => faces.get(id) === 'P');
        continue;
      }
      if (usePracticeBot && (kind === 'balanced' || kind === 'overall' && recommendation === balanced)) {
        groups[kind] = slots.filter(id => faces.get(id) === balanced?.tile);
        continue;
      }
      const lowest = Math.min(...slots.map(flexibility));
      groups[kind] = slots.filter(id => flexibility(id) === lowest);
    }
    for (const kind of Object.keys(recommendations)) recommendations[kind] = groups[kind][0] ?? null;
    const recommendedSlotId = groups.overall[0] ?? null;
    const result = {
      schemaVersion: 1, runId: table.runId, matchId: table.matchId, roundId: table.roundId, turnId: table.turnId,
      mediaId: table.source.mediaId, sourceTimeMs: table.source.timeMs, sourceFrameIndex: table.source.frameIndex,
      geometryVersion: table.geometry?.version ?? null, basedOnAvailableAtMs: table.availableAtMs,
      computedAtMs, strategyVersion: version(), strategyMode: preferredMode, strategyReason, candidates,
      recommendations, recommendedSlotId,
      recommendationGroups: groups,
    };
    return previewOnly ? result : readPhaseTwoDecision(result, table);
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

  return { observe, recommend: (table, time) => recommend(table, time),
    preview: (table, time) => recommend(table, time, true), status, setMode, setStyle, setPreference(value) {
    if (!['offense', 'balanced', 'defense'].includes(value)) throw new Error('打法無效。');
    preference = value;
  } };
}
