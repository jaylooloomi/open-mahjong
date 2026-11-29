import { classifyVisibleGroup, RULE_PROFILE } from '../shared/rules-tw16.mjs';

const positions = ['bottom', 'left', 'top', 'right'];
const choices = [
  { kind: 'chi', label: '順子' },
  { kind: 'pon', label: '刻子' },
  { kind: 'kong', label: '槓子' },
];
const explanations = {
  chi: '這三張是同一門數牌，數字連續，所以可組成順子。',
  pon: '這三張是同一種牌，所以可組成刻子。',
  kong: '這四張是同一種牌，所以可組成槓子。',
};

function timedLocator(locator) {
  return Number.isFinite(locator?.timeMs) && locator.timeMs >= 0;
}

function exactLocator(locator) {
  return timedLocator(locator) && Number.isSafeInteger(locator.frameIndex) && locator.frameIndex >= 0;
}

function locatorCopy({ timeMs, frameIndex }) {
  return { timeMs, frameIndex };
}

function comparableExample(example, round) {
  if (!example || !positions.includes(example.position) ||
      !Number.isSafeInteger(example.observations) || example.observations < 2 ||
      !exactLocator(example.firstObserved) || !exactLocator(example.lastObserved)) return null;
  const { firstObserved, lastObserved } = example;
  const duration = lastObserved.timeMs - firstObserved.timeMs;
  const opening = round.opening?.source;
  const ending = round.ending?.source;
  if (duration < 500 || lastObserved.frameIndex <= firstObserved.frameIndex ||
      (opening && (firstObserved.timeMs < opening.timeMs || (exactLocator(opening) &&
        firstObserved.frameIndex < opening.frameIndex))) ||
      (ending && (lastObserved.timeMs > ending.timeMs || (exactLocator(ending) &&
        lastObserved.frameIndex > ending.frameIndex)))) return null;
  const kind = classifyVisibleGroup(example.tiles);
  return kind && kind === example.type ? { ...example, kind, duration } : null;
}

function preferred(first, second) {
  const order = second.duration - first.duration || second.observations - first.observations ||
    first.firstObserved.frameIndex - second.firstObserved.frameIndex ||
    positions.indexOf(first.position) - positions.indexOf(second.position);
  if (order) return order;
  const firstTiles = first.tiles.join(',');
  const secondTiles = second.tiles.join(',');
  return firstTiles < secondTiles ? -1 : firstTiles > secondTiles ? 1 : 0;
}

// These exercises classify a visibly identified group. They do not infer a
// player's complete hand, how the group was formed, or the round's scoring.
export function buildSourceExercises(review) {
  if (review?.profile?.id !== RULE_PROFILE.id || review.source?.kind !== 'video' ||
      typeof review.source.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(review.source.sha256) ||
      !Array.isArray(review.rounds)) {
    throw new Error('Source exercises require a source-identified CML video review.');
  }
  const seen = new Set();
  return review.rounds.flatMap((round, index) => {
    if (typeof round?.id !== 'string' || !round.id || seen.has(round.id) ||
        (round.opening && !timedLocator(round.opening.source)) || (round.ending && !timedLocator(round.ending.source))) {
      throw new Error('Invalid or repeated round in the source exercise review.');
    }
    seen.add(round.id);
    const best = (round.visibleGroupExamples ?? []).map(example => comparableExample(example, round))
      .filter(Boolean).sort(preferred)[0];
    if (!best) return [];
    return [{
      id: 'source-' + round.id,
      kind: 'group-kind',
      title: '判斷第 ' + (index + 1) + ' 局這組可見的牌',
      roundId: round.id,
      position: best.position,
      tiles: [...best.tiles],
      sourceSha256: review.source.sha256,
      source: locatorCopy(best.firstObserved),
      choices: choices.map(choice => ({ ...choice })),
      answer: { kind: best.kind, explanation: explanations[best.kind], ruleSource: RULE_PROFILE.source },
      evidence: { lastObserved: locatorCopy(best.lastObserved), observations: best.observations },
    }];
  });
}
