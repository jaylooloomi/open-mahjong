export const CALIBRATION_RULESET = 'gamesofa-tw16';
export const CALIBRATION_SEATS = Object.freeze(['bottom', 'left', 'top', 'right']);
export const CALIBRATION_TARGETS = Object.freeze(['dealIn', 'seatDealIn', 'tenpai', 'wait', 'nextSeat']);
export const CALIBRATION_MINIMUM = Object.freeze({
  trainRows: 80, trainMatches: 20, holdoutRows: 40, holdoutMatches: 10,
  positiveMatches: 3, negativeMatches: 3, absoluteError: 0.10,
});

const method = 'public-frequency-v1';
const sha256 = /^[a-f0-9]{64}$/u;
const riskTile = /^(?:[1-9][mps]|[ESWNCFP])$/u;
const bucketShape = /^(early|middle|late)\/(closed|open)(?:\/(honor|edge|middle))?$/u;
const probability = value => Number.isFinite(value) && value >= 0 && value <= 1;
const count = value => Number.isSafeInteger(value) && value >= 0;

export const calibrationVersion = digest => method + '-' + digest.slice(0, 16);
export const isCalibrationDigest = digest => typeof digest === 'string' && sha256.test(digest);
export const isCalibrationTile = tile => typeof tile === 'string' && riskTile.test(tile);

function knownGroupCount(seat, index, issues) {
  const path = '/seats/' + index;
  const uncertain = field => issues.some(issue => issue.path === path + '/' + field ||
    issue.path?.startsWith(path + '/' + field + '/'));
  if (count(seat.visibleMeldGroups) && seat.visibleMeldGroups <= 5 && !uncertain('visibleMeldGroups')) {
    return seat.visibleMeldGroups;
  }
  if (Array.isArray(seat.melds) && seat.melds.length <= 5 && !uncertain('melds')) return seat.melds.length;
  return null;
}

export function calibrationPublicState(table) {
  const { state, turn } = table;
  return {
    selfSeat: turn.selfSeat,
    remainingTiles: state.issues.some(issue => issue.path === '/remainingTiles') ? null : state.remainingTiles ?? null,
    openMelds: state.seats.map((seat, index) => knownGroupCount(seat, index, state.issues)),
  };
}

export function calibrationBucket(target, visible, tile = null, position = null) {
  const { remainingTiles, openMelds, selfSeat } = visible;
  if (!count(remainingTiles) || remainingTiles > 144 || !CALIBRATION_TARGETS.includes(target) ||
      (target === 'nextSeat' && remainingTiles <= 3)) return null;
  const wall = remainingTiles <= 20 ? 'late' : remainingTiles <= 40 ? 'middle' : 'early';
  const seats = target === 'dealIn' ? openMelds.filter((_, index) => CALIBRATION_SEATS[index] !== selfSeat) :
    [openMelds[CALIBRATION_SEATS.indexOf(position)]];
  let open;
  if (seats.some(value => value > 0)) open = 'open';
  else if (seats.every(value => value === 0)) open = 'closed';
  else return null;
  if (target === 'tenpai') return wall + '/' + open;
  if (!isCalibrationTile(tile)) return null;
  const family = tile.length === 1 ? 'honor' : '1289'.includes(tile[0]) ? 'edge' : 'middle';
  return wall + '/' + open + '/' + family;
}

function validSupport(summary) {
  return summary && count(summary.rows) && count(summary.matches) && count(summary.positiveMatches) &&
    count(summary.negativeMatches) && summary.rows >= summary.matches &&
    summary.positiveMatches <= summary.matches && summary.negativeMatches <= summary.matches &&
    summary.positiveMatches + summary.negativeMatches >= summary.matches &&
    (summary.matches === 0 ? summary.rows === 0 && summary.rate === null : probability(summary.rate) &&
      (summary.rate > 0) === (summary.positiveMatches > 0) && (summary.rate < 1) === (summary.negativeMatches > 0));
}

export function smoothedCalibrationEstimate(summary) {
  return summary.matches > 0 ? (summary.matches * summary.rate + 0.5) / (summary.matches + 1) : null;
}

export function calibrationBucketAccepted(bucket, baseline) {
  const { train, holdout, estimate } = bucket ?? {};
  const limits = CALIBRATION_MINIMUM;
  if (!validSupport(train) || !validSupport(holdout) || !probability(estimate) || !probability(baseline) ||
      train.rows < limits.trainRows || train.matches < limits.trainMatches ||
      holdout.rows < limits.holdoutRows || holdout.matches < limits.holdoutMatches) return false;
  for (const sample of [train, holdout]) {
    if (sample.positiveMatches < limits.positiveMatches || sample.negativeMatches < limits.negativeMatches) return false;
  }
  const smoothed = smoothedCalibrationEstimate(train);
  return Math.abs(estimate - smoothed) <= 1e-12 &&
    Math.abs(estimate - holdout.rate) <= limits.absoluteError &&
    binaryBrier(estimate, holdout.rate) <= binaryBrier(baseline, holdout.rate) + 1e-12;
}

export function binaryBrier(estimate, rate) {
  return rate * (1 - estimate) ** 2 + (1 - rate) * estimate ** 2;
}

export function compileRiskCalibration(model, { allowSynthetic = false } = {}) {
  if (model === null) return null;
  if (model?.schemaVersion !== 1 || model?.ruleset !== CALIBRATION_RULESET ||
      model.dataKind !== 'observed' && !(allowSynthetic && model.dataKind === 'synthetic') ||
      !isCalibrationDigest(model.datasetSha256) || model.version !== calibrationVersion(model.datasetSha256) ||
      Object.keys(model.targets ?? {}).length !== CALIBRATION_TARGETS.length) {
    throw new Error('風險校準檔必須是有效的台麻觀測模型。');
  }
  const lookup = new Map();
  for (const target of CALIBRATION_TARGETS) {
    const group = model.targets[target];
    if (!Array.isArray(group?.buckets) || group.buckets.length > 18 || !validSupport(group.baselineTraining) ||
        group.baseline !== smoothedCalibrationEstimate(group.baselineTraining)) {
      throw new Error('風險校準檔的預測目標資料無效。');
    }
    const buckets = new Map();
    for (const bucket of group.buckets) {
      const key = typeof bucket?.key === 'string' ? bucket.key.match(bucketShape) : null;
      if (!key || Boolean(key[3]) !== (target !== 'tenpai') || buckets.has(bucket.key) ||
          !calibrationBucketAccepted(bucket, group.baseline)) {
        throw new Error('風險校準檔組別未達獨立驗收門檻。');
      }
      buckets.set(bucket.key, bucket.estimate);
    }
    lookup.set(target, buckets);
  }
  return Object.freeze({
    version: model.version,
    estimate(target, visible, tile, position) {
      return lookup.get(target)?.get(calibrationBucket(target, visible, tile, position)) ?? null;
    },
  });
}
