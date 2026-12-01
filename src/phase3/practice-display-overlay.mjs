import { practiceSeatName } from './practice-display-model.mjs';

const seatBoxes = { left: [0.12, 0.23, 0.29, 0.043], top: [0.36, 0.14, 0.28, 0.043], right: [0.59, 0.23, 0.29, 0.043] };
const wind = { E: '東', S: '南', W: '西', N: '北', C: '中', F: '發', P: '白板' };
const playingViews = new Set(['table', 'claim', 'variants', 'win-choice']);
const face = tile => wind[tile] ?? tile[0] + ({ m: '萬', p: '筒', s: '條' }[tile[1]] ?? '');
const hidden = reason => ({ visible: false, markers: 0, reason });

function seatMarks(model, board) {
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
  return result;
}

export function createPracticeDisplayOverlay({ now = () => performance.now() } = {}) {
  let shown = null;
  let previousSignature = null;
  let passiveScope = null;
  let generation = 0;
  let pending = false;
  async function hide(source, reason = 'overlay-off') {
    generation++;
    const wasVisible = shown?.visible || pending;
    shown = hidden(reason);
    previousSignature = null;
    passiveScope = null;
    if (reason === 'capture-paused' && source.releaseOverlay) await source.releaseOverlay();
    else if (wasVisible) await source.hideOverlay();
    return shown;
  }

  return {
    hide,
    async update(source, { frame, table, view }, model) {
      const scope = JSON.stringify([table.runId, table.matchId, frame.geometry.version, view.board]);
      const tableVisible = playingViews.has(view.family) && view.board && table.state.observation === 'table';
      if (model.mode === 'attached' && !frame.geometry.foreground && tableVisible && passiveScope === scope &&
          shown?.captureExcluded && frame.overlayVisible === true)
        return { ...shown, retainedInFrameIndex: frame.frameIndex };
      if (model.mode !== 'attached' || !frame.geometry.foreground || !tableVisible || model.status !== 'table') {
        return hide(source, 'no-current-table-overlay');
      }
      const { board } = view;
      const marks = seatMarks(model, board);
      const guardRegions = marks.map(({ x, y, width, height }) => [x, y, width, height]);

      const cutoff = frame.observedAtMs + 850;
      if (now() >= cutoff) return hide(source, 'overlay-expired');
      const signature = JSON.stringify([scope, marks]);
      if (shown?.visible && signature === previousSignature && frame.overlayVisible === true)
        return { ...shown, retainedInFrameIndex: frame.frameIndex };
      const epoch = generation;
      pending = true;
      let result;
      try {
        result = await source.showOverlay(frame, marks, { deadlineAtMs: cutoff, guardRegions,
          retainAcrossCapture: true });
      } finally { pending = false; }
      if (epoch !== generation) return hidden('overlay-cancelled');
      if (result.retainedPrevious && shown?.captureExcluded && passiveScope === scope && frame.overlayVisible === true)
        return { ...shown, retainedInFrameIndex: frame.frameIndex };
      shown = result;
      passiveScope = shown.visible ? scope : null;
      previousSignature = shown.visible ? signature : null;
      return shown;
    },
  };
}
