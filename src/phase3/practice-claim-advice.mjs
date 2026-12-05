import { createOffenseEvaluator, FACE_ORDER, knownMelds, knownVisibleCounts, tileCounts } from '../phase2/phase2-hand-efficiency.mjs';
import { evaluatePhaseTwoDiscard } from '../phase2/phase2-strategy-rules.mjs';
import { DEFAULT_STRATEGY_PROFILE, discardFlexibility, scoreOffense } from '../phase2/phase2-strategy.mjs';

const calls = new Set(['chi', 'peng', 'kong']);
const weights = DEFAULT_STRATEGY_PROFILE.styles[DEFAULT_STRATEGY_PROFILE.defaultStyle].weights;
const offensePriority = (a, b) => Number(b.ukeire > 0) - Number(a.ukeire > 0) ||
  a.shanten - b.shanten || scoreOffense(b, weights) - scoreOffense(a, weights);
const suitLabels = { m: '萬', p: '筒', s: '條' };

function estimateReplacement(rack, meldCount, inventory, baseline, analyzer) {
  if (!inventory) return null;
  let weightedShanten = 0;
  let improvingCopies = 0;
  let possibleCopies = 0;
  for (const [index, count] of inventory.entries()) {
    const copies = 4 - count;
    if (copies <= 0 || rack[index] >= 4) continue;
    const drawn = rack.slice();
    drawn[index]++;
    let best = analyzer.analyzeCounts(drawn, meldCount).shanten;
    if (best >= 0) {
      best = Infinity;
      for (const [discard, held] of drawn.entries()) {
        if (!held) continue;
        drawn[discard]--;
        best = Math.min(best, analyzer.analyzeCounts(drawn, meldCount).shanten);
        drawn[discard]++;
      }
    }
    weightedShanten += best * copies;
    if (best < baseline) improvingCopies += copies;
    possibleCopies += copies;
  }
  return possibleCopies ? { expectedShanten: weightedShanten / possibleCopies, improvingCopies, possibleCopies } : null;
}

function kongPriority(option, other) {
  return (option.replacement?.expectedShanten ?? option.shanten) -
    (other.replacement?.expectedShanten ?? other.shanten);
}

export function practiceClaimAdvice(view, state, analyzer, ownDraw = null) {
  if (!['claim', 'win-choice', 'variants'].includes(view?.family) || !state) return null;
  const win = view.controls.find(control => control.action === 'hu' && control.state === 'enabled');
  if (win) {
    const selfDraw = win.label === '自摸';
    return {
      tile: selfDraw ? ownDraw : state.visibleRiverFaces?.at(-1) ?? null,
      available: [], options: [], recommended: selfDraw ? 'self-draw' : 'hu',
    };
  }
  if (view.family === 'win-choice') return null;
  const enabled = view.controls.filter(control => control.state === 'enabled');
  const actions = enabled.map(control => control.action);
  const selectingSequence = view.family === 'variants';
  const visibleSequences = selectingSequence ? enabled.filter(control => control.action === 'claim-variant' &&
    /^[1-9]{3}[萬條筒]$/u.test(control.label ?? '')).map(control => control.label) : null;
  const available = selectingSequence ? ['chi'] : actions.filter(action => calls.has(action));
  const self = state.seats.find(seat => seat.position === 'bottom');
  const melds = knownMelds(self);
  const counts = tileCounts(self?.hand);
  const kongLabels = enabled.filter(control => /^(暗槓|補槓) /u.test(control.label ?? '')).map(control => control.label);
  const ownKongMenu = (view.family === 'claim' && actions.includes('kong') &&
    !actions.includes('chi') && !actions.includes('peng') && state.activeSeat === 'bottom') || kongLabels.length > 0;
  if (ownKongMenu && actions.includes('pass')) {
    const base = { tile: null, available: ['kong'], options: [], recommended: null };
    if (!counts || !melds || self.hand.length + 3 * melds.length !== 17) return base;
    const visible = knownVisibleCounts(state.seats.map(seat => seat === self ? seat : { ...seat, hand: null }), state.visibleRiverFaces);
    const evaluate = createOffenseEvaluator({ state: { seats: [self] }, turn: { selfSeat: 'bottom' } }, analyzer, visible);
    const discards = [...new Set(self.hand)].map(evaluate).filter(Boolean).sort(offensePriority);
    if (!discards.length) return base;
    const pass = { ...discards[0], action: 'pass' };
    const kongs = FACE_ORDER.flatMap((tile, index) => {
      const concealed = counts[index] === 4;
      if (!concealed && !(counts[index] === 1 && melds.some(group => group.length === 3 && group.every(face => face === tile)))) return [];
      const rack = counts.slice();
      rack[index] -= concealed ? 4 : 1;
      const { shanten } = analyzer.analyzeCounts(rack, melds.length + Number(concealed));
      const replacement = estimateReplacement(rack, melds.length + Number(concealed), visible, pass.shanten, analyzer);
      return [{ action: 'kong', group: Array(4).fill(tile), shanten, ukeire: null, replacementPending: true, replacement }];
    });
    if (!kongs.length) return base;
    const options = [pass, ...kongs];
    const best = kongs.reduce((winner, option) => kongPriority(option, winner) < 0 ? option : winner, pass);
    return { ...base, tile: best.group?.[0] ?? kongs[0].group[0], options, recommended: best.action,
      recommendedIndices: [options.indexOf(best)] };
  }
  if (!available.length || (selectingSequence ? !visibleSequences.length : !actions.includes('pass'))) return null;
  const tile = state.visibleRiverFaces?.at(-1);
  const index = FACE_ORDER.indexOf(tile);
  const base = { tile: index < 0 ? null : tile, available, options: [], recommended: null, selectingSequence };
  if (index < 0 || !counts || !melds || self.hand.length + 3 * melds.length !== 16) return base;
  const visible = knownVisibleCounts(state.seats.map(seat => seat === self ? seat : { ...seat, hand: null }), state.visibleRiverFaces);
  const inventory = visible ?? counts;
  const handCounts = new Map(FACE_ORDER.map((face, i) => [face, counts[i]]));
  const compare = (a, b) => offensePriority(a, b) ||
    (a.discard && b.discard ? Math.sign(discardFlexibility(a.discard, handCounts) -
      discardFlexibility(b.discard, handCounts)) || 0 : 0);
  const standing = (rack, groups) => {
    const { shanten, quality, missingGroups } = analyzer.analyzeCounts(rack, groups);
    const ukeire = rack.reduce((total, count, i) => {
      const remaining = 4 - inventory[i];
      if (!remaining || count === 4) return total;
      const drawn = rack.slice();
      drawn[i]++;
      return total + (analyzer.analyzeCounts(drawn, groups).shanten < shanten ? remaining : 0);
    }, 0);
    return { shanten, ukeire, tatsu: { quality }, missingGroups };
  };
  const pass = { action: 'pass', ...standing(counts, melds.length) };
  const variants = [];
  for (const action of available) {
    const shapes = action === 'chi'
      ? [index - 2, index - 1, index].filter(start => start >= 0 && index < 27 &&
        Math.floor(start / 9) === Math.floor((start + 2) / 9) && Math.floor(start / 9) === Math.floor(index / 9))
        .map(start => [start, start + 1, start + 2].filter(i => i !== index))
      : [Array(action === 'peng' ? 2 : 3).fill(index)];
    for (const shape of shapes) {
      const rack = self.hand.slice();
      if (!shape.every(i => {
        const slot = rack.indexOf(FACE_ORDER[i]);
        if (slot < 0) return false;
        rack.splice(slot, 1);
        return true;
      })) continue;
      const group = [tile, ...shape.map(i => FACE_ORDER[i])];
      const variant = action === 'chi' ? group.map(face => face[0]).sort().join('') + suitLabels[tile[1]] : null;
      if (selectingSequence && !visibleSequences.includes(variant)) continue;
      const seat = { ...self, hand: rack, melds: [...melds, group] };
      if (action === 'kong') {
        const rackCounts = tileCounts(rack);
        const replacement = estimateReplacement(rackCounts, seat.melds.length, visible, pass.shanten, analyzer);
        variants.push({ action, group, ...standing(rackCounts, seat.melds.length), replacementPending: true, replacement });
        continue;
      }
      const evaluate = createOffenseEvaluator({ state: { seats: [seat] }, turn: { selfSeat: 'bottom' } }, analyzer, visible);
      const precedingCall = { type: action === 'peng' ? 'pon' : action, claimedTile: tile, handTiles: group.slice(1) };
      const choices = [...new Set(rack)].flatMap(discard => {
        if (evaluatePhaseTwoDiscard({ tile: discard }, { precedingCall }).status !== 'valid') return [];
        const result = evaluate(discard);
        return result ? [{
          discard, shanten: result.shanten, ukeire: result.ukeire, tatsu: result.tatsu,
          waits: result.shanten === 0 ? result.improvements.map(item => item.tile) : [],
        }] : [];
      }).sort(compare);
      const readyChoices = choices.filter(choice => choice.shanten === 0);
      for (const choice of readyChoices.length ? readyChoices : choices.slice(0, 1)) {
        const option = { action, group, variant, ...choice };
        variants.push(option);
      }
    }
  }
  if (available.some(action => !variants.some(option => option.action === action))) return base;
  if (selectingSequence && visibleSequences.some(label => !variants.some(option => option.variant === label))) return base;
  variants.sort((a, b) => (a.replacementPending || b.replacementPending ? kongPriority(a, b) : 0) || compare(a, b));
  const canPass = actions.includes('pass');
  const progresses = option => option.replacementPending ? kongPriority(option, pass) < 0 :
    option.shanten < pass.shanten && (option.shanten !== 0 || option.ukeire > 0);
  const best = variants.find(progresses);
  const options = canPass ? [pass, ...variants] : variants;
  const recommended = best ?? options[0];
  const recommendedIndices = options.flatMap((option, index) =>
    (option === recommended || best && !option.replacementPending && !best.replacementPending &&
      option.action !== 'pass' && progresses(option) &&
      compare(option, best) === 0) ? [index] : []);
  return { ...base, options, recommended: recommended.action, recommendedIndices,
    recommendedVariant: selectingSequence ? recommended.variant ?? null : null };
}
