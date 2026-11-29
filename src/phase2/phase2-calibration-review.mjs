import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { classifyVisibleGroup, evaluateHandShape } from '../shared/rules-tw16.mjs';
import { evaluateCallEvidence } from '../shared/study-calls.mjs';
import { fitRiskCalibration } from './phase2-calibration-fit.mjs';
import { CALIBRATION_RULESET, CALIBRATION_SEATS, isCalibrationDigest, isCalibrationTile } from './phase2-calibration.mjs';
import { FACE_ORDER, knownMelds, tileCounts } from './phase2-hand-efficiency.mjs';
import { evaluatePhaseTwoCall, nextSeatOf } from './phase2-strategy-rules.mjs';

const sheetKind = 'phase-two-calibration-review';
const splitOptions = ['train', 'holdout'];
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const count = value => Number.isSafeInteger(value) && value >= 0;
const text = (value, limit) => typeof value === 'string' && value.length > 0 && value.length <= limit && value.trim() === value;
const tileSet = value => Array.isArray(value) && value.every(isCalibrationTile) && new Set(value).size === value.length;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function shapeWaits({ hand, melds }) {
  const groups = melds.map(tiles => ({ type: classifyVisibleGroup(tiles), tiles }));
  return FACE_ORDER.filter(tile => evaluateHandShape({ concealed: [...hand, tile], melds: groups }).status === 'valid');
}

function callSuggestions({ selfSeat, remainingTiles }, seats, candidates, passedPung) {
  const actorSeat = nextSeatOf(selfSeat);
  const { hand } = seats[actorSeat];
  return Object.fromEntries(candidates.map(tile => {
    const candidatesByType = new Map();
    for (const [index, first] of hand.entries()) {
      for (const second of hand.slice(index + 1)) {
        const type = first === second ? 'pon' : 'chi';
        if (candidatesByType.has(type)) continue;
        const action = { type, actorSeat, discardedBy: selfSeat, discardedTile: tile, handTiles: [first, second] };
        if (evaluateCallEvidence(action).status === 'valid') candidatesByType.set(type, action);
      }
    }
    return [tile, Object.fromEntries(['chi', 'pon'].map(type => {
      const action = candidatesByType.get(type);
      if (!action) return [type, { shapeSupported: false, status: 'ruled-out', reason: 'no-call-shape' }];
      const { status, reason } = evaluatePhaseTwoCall({ ...action, remainingTiles, passedPung });
      const suggestion = status === 'valid' ? 'shape-supported' : status === 'invalid' ? 'ruled-out' : 'unknown';
      return [type, { shapeSupported: true, status: suggestion, reason }];
    }))];
  }));
}

function rowEvidence(record, index) {
  const where = 'decisions[' + index + '] ';
  check(isObject(record) && splitOptions.includes(record.split) &&
    [record.matchId, record.roundId, record.turnId].every(id => text(id, 200)), where + '缺少組別、場、局或回合識別。');
  const { split, matchId, roundId, turnId, source, publicState, candidates, seats, alignment, callContext } = record;
  check(isCalibrationDigest(source?.sha256) && count(source.frameIndex), where + '缺少來源 SHA-256 或影格。');
  check(alignment === undefined || isObject(alignment), where + '多視角來源紀錄格式無效。');
  check(callContext === undefined || isObject(callContext) &&
    (callContext.passedPung === null || typeof callContext.passedPung === 'boolean') && text(callContext.evidence, 2000),
  where + '須提供同一巡過水碰狀態及其來源證據。');
  const selfSeat = publicState?.selfSeat;
  check(CALIBRATION_SEATS.includes(selfSeat) && (publicState.remainingTiles === null ||
    count(publicState.remainingTiles) && publicState.remainingTiles <= 144) &&
    Array.isArray(publicState.openMelds) && publicState.openMelds.length === 4, where + '公開局面特徵無效。');
  check(isObject(seats) && Object.keys(seats).length === 4, where + '須附上同幀四家完整手牌與牌組。');
  const completeSeats = Object.fromEntries(CALIBRATION_SEATS.map((position, seatIndex) => {
    const { hand, melds } = seats[position] ?? {};
    const publicMelds = publicState.openMelds[seatIndex];
    const concealedCount = position === selfSeat ? 17 : 16;
    check(knownMelds(seats[position]) && tileCounts(hand) && hand.length === concealedCount - melds.length * 3 &&
      (publicMelds === null || count(publicMelds) && publicMelds <= melds.length),
    where + position + ' 的完整手牌或可見牌組不符出牌當幀。');
    return [position, { hand, melds }];
  }));
  check(tileCounts(Object.values(completeSeats).flatMap(({ hand, melds }) => [...hand, ...melds.flat()])),
    where + '同幀四家有超過四張同牌。');
  check(tileSet(candidates) && candidates.length > 0 && candidates.every(tile => completeSeats[selfSeat].hand.includes(tile)),
    where + '須明列本人可合法捨出的不重複牌種。');
  const opponents = CALIBRATION_SEATS.filter(position => position !== selfSeat);
  return { split, matchId, roundId, turnId, source: { sha256: source.sha256, frameIndex: source.frameIndex },
    publicState: { selfSeat, remainingTiles: publicState.remainingTiles, openMelds: publicState.openMelds },
    seats: completeSeats, candidates, ...(alignment && { alignment }), ...(callContext && { callContext }),
    suggestedWaits: Object.fromEntries(opponents.map(position => [position, shapeWaits(completeSeats[position])])),
    suggestedNextSeatCalls: callSuggestions(publicState, completeSeats, candidates, callContext?.passedPung ?? null) };
}

export function draftCalibrationReview(sourceBytes) {
  const source = JSON.parse(sourceBytes.toString('utf8'));
  check(source?.schemaVersion === 1 && source.ruleset === CALIBRATION_RULESET &&
    ['observed', 'synthetic'].includes(source.dataKind) && Array.isArray(source.decisions) && source.decisions.length > 0,
  '需要同幀完整牌局資料及明確的 observed 或 synthetic 類型。');
  return {
    schemaVersion: 1, kind: sheetKind, ruleset: source.ruleset, dataKind: source.dataKind, sourceBundleSha256: digest(sourceBytes),
    reviews: source.decisions.map((record, index) => {
      const evidence = rowEvidence(record, index);
      return {
        ...evidence,
        review: { reviewer: null, evidence: null, unknownReason: null },
        labels: {
          source: { ...evidence.source },
          opponents: Object.fromEntries(Object.keys(evidence.suggestedWaits).map(position =>
            [position, { waits: null, legalWins: null }])),
          nextSeatCalls: null,
        },
      };
    }),
  };
}

function collectRow(expected, supplied, index) {
  const where = 'reviews[' + index + '] ';
  check(isObject(supplied), where + '缺少審閱資料。');
  const { review, labels, suggestedNextSeatCalls: suppliedSuggestions, ...copiedEvidence } = supplied;
  const { review: _review, labels: _labels, suggestedNextSeatCalls, ...originalEvidence } = expected;
  check(isDeepStrictEqual(copiedEvidence, originalEvidence) && isDeepStrictEqual(labels?.source, expected.labels.source) &&
    (!Object.hasOwn(supplied, 'suggestedNextSeatCalls') || isDeepStrictEqual(suppliedSuggestions, suggestedNextSeatCalls)),
    where + '來源識別、影格或審閱所附的同幀資料有變更。');
  check(text(review?.reviewer, 200) && text(review.evidence, 2000) &&
    (review.unknownReason === null || text(review.unknownReason, 2000)), where + '須填寫審閱者及核對依據。');
  const opponentPositions = Object.keys(expected.suggestedWaits);
  check(isObject(labels.opponents) && Object.keys(labels.opponents).length === opponentPositions.length,
    where + '須逐一標註三家對手。');
  const opponents = Object.fromEntries(opponentPositions.map(position => {
    const { waits, legalWins } = labels.opponents[position] ?? {};
    const suggested = expected.suggestedWaits[position];
    check(waits === null || tileSet(waits) && waits.length === suggested.length && waits.every(tile => suggested.includes(tile)),
      where + position + ' 等待牌未確認或與同幀正常牌型不符。');
    check(legalWins === null || tileSet(legalWins) && legalWins.every(tile => suggested.includes(tile)),
      where + position + ' 可合法胡牌須屬於其等待牌。');
    return [position, { waits, legalWins }];
  }));
  const { nextSeatCalls } = labels;
  const { remainingTiles } = expected.publicState;
  check(nextSeatCalls === null || tileSet(nextSeatCalls), where + '下家可吃碰牌種無效。');
  check(!nextSeatCalls?.length || remainingTiles === null || remainingTiles > 3,
    where + '剩餘三張以下不可以標註吃碰。');
  check(nextSeatCalls === null || nextSeatCalls.every(tile => expected.candidates.includes(tile) &&
    Object.values(suggestedNextSeatCalls[tile]).some(suggestion => suggestion.status !== 'ruled-out')),
  where + '下家可吃碰標註須符合候選及其同幀手牌，也須符合已知的行牌禁制。');
  const unknown = nextSeatCalls === null || Object.values(opponents).some(({ waits, legalWins }) => waits === null || legalWins === null);
  check(!unknown || text(review.unknownReason, 2000), where + '未知欄位須附上無法確認的原因。');
  const { split, matchId, roundId, turnId, source, publicState, candidates, alignment, callContext } = expected;
  return { split, matchId, roundId, turnId, source, publicState, candidates, ...(alignment && { alignment }),
    ...(callContext && { callContext }),
    labels: { source: { ...source }, opponents, nextSeatCalls },
    review: { reviewer: review.reviewer, evidence: review.evidence, unknownReason: review.unknownReason },
  };
}

function fitReviewedEvidence(sourceBytes, sheet) {
  const draft = draftCalibrationReview(sourceBytes);
  check(sheet?.schemaVersion === draft.schemaVersion && sheet.kind === draft.kind && sheet.ruleset === draft.ruleset &&
    sheet.dataKind === draft.dataKind && sheet.sourceBundleSha256 === draft.sourceBundleSha256 &&
    Array.isArray(sheet.reviews) && sheet.reviews.length === draft.reviews.length,
  '審閱表來源摘要、資料類型或筆數不符。');
  const dataset = { schemaVersion: 1, ruleset: draft.ruleset, dataKind: draft.dataKind,
    sourceBundleSha256: draft.sourceBundleSha256,
    decisions: draft.reviews.map((expected, index) => collectRow(expected, sheet.reviews[index], index)),
  };
  const model = fitRiskCalibration(dataset, digest(JSON.stringify(dataset, null, 2) + '\n'));
  return { dataset, model };
}

export function collectCalibrationReview(sourceBytes, sheet) {
  return fitReviewedEvidence(sourceBytes, sheet).dataset;
}

export function fitCalibrationReview(sourceBytes, sheet) {
  return fitReviewedEvidence(sourceBytes, sheet).model;
}
