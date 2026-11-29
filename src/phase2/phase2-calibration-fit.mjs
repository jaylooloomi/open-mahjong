import {
  CALIBRATION_RULESET, CALIBRATION_SEATS, CALIBRATION_TARGETS, binaryBrier, calibrationBucket,
  calibrationBucketAccepted, calibrationVersion, isCalibrationDigest, isCalibrationTile, smoothedCalibrationEstimate,
} from './phase2-calibration.mjs';
import { nextSeatOf } from './phase2-strategy-rules.mjs';

const partitions = ['train', 'holdout'];
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const validId = value => typeof value === 'string' && value.length > 0 && value.length <= 200 && value.trim() === value;
const count = value => Number.isSafeInteger(value) && value >= 0;
const uniqueTiles = value => Array.isArray(value) && value.every(isCalibrationTile) && new Set(value).size === value.length;
const denominatorRatio = (numerator, denominator) => denominator > 0 ? numerator / denominator : null;

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function validAnchor(anchor) {
  return isCalibrationDigest(anchor?.sha256) && count(anchor.frameIndex);
}

function checkDecision(record, position) {
  const fail = message => 'decisions[' + position + '] ' + message;
  check(isObject(record) && partitions.includes(record.split) && [record.matchId, record.roundId, record.turnId].every(validId),
    fail('缺少訓練或保留驗收組別、場、局或回合識別。'));
  const { source, labels, publicState, candidates } = record;
  check(validAnchor(source) && validAnchor(labels?.source) && source.sha256 === labels.source.sha256 &&
    source.frameIndex === labels.source.frameIndex, fail('標註須與出牌決策位於同一來源畫格。'));
  check(isObject(publicState) && CALIBRATION_SEATS.includes(publicState.selfSeat) &&
    (publicState.remainingTiles === null || count(publicState.remainingTiles) && publicState.remainingTiles <= 144) &&
    Array.isArray(publicState.openMelds) && publicState.openMelds.length === 4 &&
    publicState.openMelds.every(value => value === null || count(value) && value <= 5), fail('可見牌桌特徵無效。'));
  check(uniqueTiles(candidates) && candidates.length > 0 && candidates.length <= 17, fail('候選必須是同回合可合法打出的不重複牌種。'));
  const opponents = CALIBRATION_SEATS.filter(seat => seat !== publicState.selfSeat);
  check(isObject(labels.opponents) && Object.keys(labels.opponents).length === 3,
    fail('須各自標明三家對手的等待牌及合法胡牌。'));
  for (const seat of opponents) {
    const label = labels.opponents[seat];
    check(isObject(label) && (label.waits === null || uniqueTiles(label.waits)) &&
      (label.legalWins === null || uniqueTiles(label.legalWins)), fail('牌型或胡牌標註無效，未知欄須為 null。'));
    check(label.legalWins === null || label.waits === null || label.legalWins.every(tile => label.waits.includes(tile)),
      fail('合法胡牌必須屬於該家的等待牌。'));
  }
  check(labels.nextSeatCalls === null || uniqueTiles(labels.nextSeatCalls) && labels.nextSeatCalls.every(tile => candidates.includes(tile)),
    fail('下家可吃碰牌種須屬於該回合的合法候選。'));
  check(labels.nextSeatCalls === null || publicState.remainingTiles === null || publicState.remainingTiles > 3 ||
    labels.nextSeatCalls.length === 0, fail('剩餘三張以下不可以標註吃碰。'));
  return opponents;
}

function recordMatch(map, match, outcome) {
  let scores = map.get(match);
  if (!scores) {
    scores = { rows: 0, positives: 0 };
    map.set(match, scores);
  }
  scores.rows++;
  scores.positives += Number(outcome);
}

function summarize(samples) {
  let rows = 0;
  let positiveMatches = 0;
  let negativeMatches = 0;
  let sumRate = 0;
  for (const sample of samples.values()) {
    rows += sample.rows;
    if (sample.positives > 0) positiveMatches++;
    if (sample.positives < sample.rows) negativeMatches++;
    sumRate += sample.positives / sample.rows;
  }
  return { rows, matches: samples.size, positiveMatches, negativeMatches, rate: denominatorRatio(sumRate, samples.size) };
}

function addOutcome(group, target, record, result, tile, seat) {
  const { split, matchId, publicState } = record;
  group.counts[split].rows++;
  if (result === null) return;
  group.counts[split].labeled++;
  if (split === 'train') recordMatch(group.baselineTraining, matchId, result);
  const key = calibrationBucket(target, publicState, tile, seat);
  if (key === null) return;
  group.counts[split].withFeatures++;
  let bucket = group.byKey.get(key);
  if (!bucket) {
    bucket = { train: new Map(), holdout: new Map() };
    group.byKey.set(key, bucket);
  }
  recordMatch(bucket[split], matchId, result);
}

function calculateOutcomes(groups, record, opponents) {
  const { labels, candidates, publicState } = record;
  const downseat = nextSeatOf(publicState.selfSeat);
  for (const position of opponents) {
    const waits = labels.opponents[position].waits;
    addOutcome(groups.tenpai, 'tenpai', record, waits === null ? null : waits.length > 0, null, position);
  }
  for (const tile of candidates) {
    let anyLegalWin = false;
    let allWinsPresent = true;
    for (const position of opponents) {
      const { waits, legalWins } = labels.opponents[position];
      const wait = waits?.includes(tile) ?? null;
      const win = legalWins?.includes(tile) ?? null;
      anyLegalWin ||= win === true;
      allWinsPresent &&= win !== null;
      addOutcome(groups.wait, 'wait', record, wait, tile, position);
      addOutcome(groups.seatDealIn, 'seatDealIn', record, win, tile, position);
    }
    // The combined target uses complete annotations for both outcomes.
    // Counting partially labeled positives would bias the rate upwards.
    const dealIn = allWinsPresent ? anyLegalWin : null;
    addOutcome(groups.dealIn, 'dealIn', record, dealIn, tile);
    addOutcome(groups.nextSeat, 'nextSeat', record, labels.nextSeatCalls?.includes(tile) ?? null, tile, downseat);
  }
}

function reportTarget(group) {
  const baselineTraining = summarize(group.baselineTraining);
  const baseline = smoothedCalibrationEstimate(baselineTraining);
  const buckets = [];
  const rejected = [];
  let modelBrier = 0;
  let baselineBrier = 0;
  let absoluteError = 0;
  let verifiedMatches = 0;
  let verifiedRows = 0;
  for (const [key, samples] of [...group.byKey].sort(([left], [right]) => left.localeCompare(right, 'en'))) {
    const train = summarize(samples.train);
    const holdout = summarize(samples.holdout);
    const estimate = smoothedCalibrationEstimate(train);
    const bucket = { key, estimate, train, holdout };
    if (!calibrationBucketAccepted(bucket, baseline)) {
      rejected.push(bucket);
      continue;
    }
    buckets.push(bucket);
    baselineBrier += holdout.matches * binaryBrier(baseline, holdout.rate);
    modelBrier += holdout.matches * binaryBrier(estimate, holdout.rate);
    absoluteError += holdout.matches * Math.abs(estimate - holdout.rate);
    verifiedMatches += holdout.matches;
    verifiedRows += holdout.rows;
  }
  return { baseline, baselineTraining, buckets, rejected, metrics: {
    ...group.counts, verifiedRows, coverage: denominatorRatio(verifiedRows, group.counts.holdout.rows),
    modelBrier: denominatorRatio(modelBrier, verifiedMatches),
    baselineBrier: denominatorRatio(baselineBrier, verifiedMatches),
    meanAbsoluteCalibrationError: denominatorRatio(absoluteError, verifiedMatches),
  } };
}

export function fitRiskCalibration(dataset, datasetSha256) {
  check(dataset?.schemaVersion === 1 && dataset.ruleset === CALIBRATION_RULESET &&
    ['observed', 'synthetic'].includes(dataset.dataKind) && Array.isArray(dataset.decisions) &&
    dataset.decisions.length > 0 && isCalibrationDigest(datasetSha256), '台麻校準資料格式無效。');
  const matches = new Map();
  const sources = new Map();
  const turns = new Set();
  const frames = new Set();
  const splitSizes = Object.fromEntries(partitions.map(split => [split, { decisions: 0, matches: 0, sources: 0 }]));
  const groups = Object.fromEntries(CALIBRATION_TARGETS.map(target => [target, {
    baselineTraining: new Map(), byKey: new Map(),
    counts: Object.fromEntries(partitions.map(split => [split, { rows: 0, labeled: 0, withFeatures: 0 }])),
  }]));
  for (const [index, record] of dataset.decisions.entries()) {
    const opponents = checkDecision(record, index);
    const { split, matchId, roundId, turnId, source } = record;
    check(!matches.has(matchId) || matches.get(matchId) === split, '同場資料不能分入訓練組及保留驗收組。');
    check(!sources.has(source.sha256) || sources.get(source.sha256) === split, '同一來源不能分入訓練組及保留驗收組。');
    const turn = JSON.stringify([matchId, roundId, turnId]);
    const frame = source.sha256 + ':' + source.frameIndex;
    check(!turns.has(turn) && !frames.has(frame), '出牌回合或來源畫格重複。');
    matches.set(matchId, split);
    sources.set(source.sha256, split);
    turns.add(turn);
    frames.add(frame);
    splitSizes[split].decisions++;
    calculateOutcomes(groups, record, opponents);
  }
  check(partitions.every(split => splitSizes[split].decisions > 0), '資料須同時有訓練組及獨立保留驗收組。');
  for (const split of matches.values()) splitSizes[split].matches++;
  for (const split of sources.values()) splitSizes[split].sources++;
  return {
    schemaVersion: 1, ruleset: dataset.ruleset, dataKind: dataset.dataKind, datasetSha256,
    version: calibrationVersion(datasetSha256), splitSizes,
    targets: Object.fromEntries(CALIBRATION_TARGETS.map(target => [target, reportTarget(groups[target])])),
  };
}
