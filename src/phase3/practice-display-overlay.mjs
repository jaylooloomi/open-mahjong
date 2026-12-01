import { phaseTwoAdviceDeadline } from '../phase2/phase2-contract.mjs';
import { practiceSeatName } from './practice-display-model.mjs';
import { practiceControlGuardRegions, practiceDiscardGuardRegions } from './practice-pixel-guard.mjs';

const seatBoxes = { left: [0.12, 0.23, 0.29, 0.043], top: [0.36, 0.14, 0.28, 0.043], right: [0.59, 0.23, 0.29, 0.043] };
const riskName = { low: '低', medium: '中', moderate: '中', high: '高', severe: '很高', critical: '很高' };
const wind = { E: '東', S: '南', W: '西', N: '北', C: '中', F: '發', P: '白板' };
const face = tile => wind[tile] ?? tile[0] + ({ m: '萬', p: '筒', s: '條' }[tile[1]] ?? '');
const hidden = reason => ({ visible: false, markers: 0, reason });

function suggestions(model, board) {
  const result = [];
  for (const seat of model.seats.filter(seat => seat.position in seatBoxes)) {
    const [x, y, w, h] = seatBoxes[seat.position];
    const strongest = seat.groups[0];
    const text = strongest ? strongest.tiles.map(face).join(' ') : '等牌未知';
    const extra = seat.groups.length > 1 ? ' ＋' + (seat.groups.length - 1) + '組' : '';
    result.push({ x: board.x + Math.round(x * board.width), y: board.y + Math.round(y * board.height),
      width: Math.round(w * board.width), height: Math.round(h * board.height),
      label: practiceSeatName(seat.position, model.turnDirection) + ' ' + text + extra, role: 'seat', anchor: seat.position });
  }
  const pick = model.decision?.candidates.find(candidate => candidate.slotId === model.decision.recommendedSlotId);
  if (pick?.bounds && pick.tile) {
    const [x, y, width, height] = pick.bounds;
    const risk = riskName[pick.dealInRisk?.level] ?? '未知';
    const leadingSlots = new Set(model.decision.recommendationGroups?.overall ?? []);
    const leadingTiles = new Set(model.decision.candidates.filter(candidate => candidate.legal === 'valid' &&
      candidate.tile && leadingSlots.has(candidate.slotId)).map(candidate => candidate.tile));
    const label = leadingTiles.size > 1 ? '並列打 ' + [...leadingTiles].map(face).join('、')
      : '打 ' + face(pick.tile) + ' · 風險' + risk;
    result.push({ x, y, width, height, label, recommended: true });
  }
  return { marks: result, pick };
}

export function createPracticeDisplayOverlay({ now = () => performance.now() } = {}) {
  let shown = null;
  let previousSignature = null;
  let generation = 0;
  let pending = false;
  async function hide(source, reason = 'overlay-off') {
    generation++;
    const wasVisible = shown?.visible || pending;
    shown = hidden(reason);
    previousSignature = null;
    if (wasVisible) await source.hideOverlay();
    return shown;
  }

  return {
    hide,
    async update(source, { frame, table, view }, model) {
      if (model.mode !== 'attached' || !frame.geometry.foreground || view.family !== 'table' ||
          !view.board || model.status !== 'table' || !table.state.activeSeat) {
        return hide(source, 'no-current-table-overlay');
      }
      const { board } = view;
      const { marks, pick } = suggestions(model, board);
      const center = [board.x + Math.floor(board.width / 2), board.y + Math.floor(board.height / 2), 1, 1];
      const guardRegions = pick
        ? practiceDiscardGuardRegions(board, pick.bounds)
        : practiceControlGuardRegions(board, center, table.state.activeSeat);
      if (!guardRegions) return hide(source, 'practice-overlay-guard-unavailable');

      const cutoff = pick ? phaseTwoAdviceDeadline(table) : frame.observedAtMs + 850;
      if (cutoff === null || now() >= cutoff) return hide(source, 'overlay-expired');
      const signature = JSON.stringify([table.roundId, table.turnId, frame.geometry.version, marks]);
      if (shown?.visible && signature === previousSignature && frame.overlayVisible === true)
        return { ...shown, retainedInFrameIndex: frame.frameIndex };
      const epoch = generation;
      pending = true;
      let result;
      try {
        result = await source.showOverlay(frame, marks, { deadlineAtMs: cutoff, guardRegions,
          retainAcrossCapture: true, hardDeadlineAtMs: pick ? cutoff : null });
      } finally { pending = false; }
      if (epoch !== generation) return hidden('overlay-cancelled');
      shown = result;
      previousSignature = shown.visible ? signature : null;
      return shown;
    },
  };
}
