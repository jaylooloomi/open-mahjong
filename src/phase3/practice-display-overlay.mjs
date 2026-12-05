import { fitPracticeOverlayPosition, practiceOverlayDefaultPositions, practiceSuitLineSummaries, showsSuspectedTenpai, suspectedTenpaiLabel } from '../../web/phase3/board-display.mjs';

const playingViews = new Set(['table', 'claim', 'variants', 'win-choice']);
const hidden = reason => ({ visible: false, markers: 0, reason });

function seatMarks(summary, board, positions, hiddenSeats) {
  return summary.filter(({ position }) => !hiddenSeats.includes(position)).map(({ position, name, lines }) => {
    const width = Math.round(board.width * 182 / 784);
    const height = Math.round(board.height * 88 / 784);
    const [x, y] = fitPracticeOverlayPosition(...(positions[position] ?? practiceOverlayDefaultPositions[position]));
    const stats = '剩 ' + lines.length + ' 路' + (lines.length ? ' · 每路 ' + Math.round(100 / lines.length) + '%' : '');
    const label = showsSuspectedTenpai(lines) ? [name + '\t' + suspectedTenpaiLabel, stats] : [name + ' · ' + stats];
    for (const [suit, text] of [['m', '萬'], ['p', '筒'], ['s', '條']]) {
      const ranks = lines.filter(line => line[0][1] === suit)
        .map(line => line.map(tile => tile[0]).join(''));
      if (ranks.length) label.push(text + ' ' + ranks.join(' / '));
    }
    return { x: board.x + Math.min(board.width - width, Math.round(x * board.width)),
      y: board.y + Math.min(board.height - height, Math.round(y * board.height)),
      width, height, label: label.join('\n'), role: 'seat', anchor: position };
  });
}

export function createPracticeDisplayOverlay({ now = () => performance.now() } = {}) {
  let shown = null;
  let previousSignature = null;
  let passiveScope = null;
  let passiveGeometry = null;
  let generation = 0;
  let pending = false;
  let positions = {};
  let hiddenSeats = [];
  let contentRound = null;
  let contentTurn = null;
  let confirmedReadyTurn = false;
  let content = [];
  async function hide(source, reason = 'overlay-off') {
    generation++;
    const wasVisible = shown?.visible || pending;
    shown = hidden(reason);
    previousSignature = null;
    passiveScope = null;
    passiveGeometry = null;
    if (reason === 'capture-paused' && source.releaseOverlay) await source.releaseOverlay();
    else if (wasVisible) await source.hideOverlay();
    return shown;
  }

  return {
    hide,
    setPositions(value, hidden = []) { positions = value; hiddenSeats = hidden; },
    async update(source, { frame, table, view }, model) {
      const round = JSON.stringify([table.runId, table.matchId, table.roundId]);
      if (round !== contentRound || view.family === 'settlement') {
        contentRound = round;
        contentTurn = null;
        confirmedReadyTurn = false;
        content = [];
      }
      const geometry = JSON.stringify([round, frame.geometry.version]);
      const scope = JSON.stringify([geometry, view.board]);
      const tableVisible = playingViews.has(view.family) && view.board && table.state.observation === 'table';
      if (model.mode === 'attached' && (!frame.geometry.foreground || view.family === 'unknown') &&
          view.family !== 'settlement' && view.family !== 'start' && passiveGeometry === geometry &&
          (!view.board || passiveScope === scope) &&
          shown?.captureExcluded && frame.overlayVisible === true)
        return { ...shown, retainedInFrameIndex: frame.frameIndex };
      if (model.mode !== 'attached' || !frame.geometry.foreground || !tableVisible || model.status !== 'table') {
        return hide(source, 'no-current-table-overlay');
      }
      const { board } = view;
      if (view.family === 'table') {
        const active = table.state.activeSeat;
        if (active && active !== 'bottom') confirmedReadyTurn = false;
        const readyDiscard = active === 'bottom' && view.controls?.some(control =>
          control.action === 'confirm-discard' && control.state === 'enabled');
        if (active === 'bottom' && (table.turnId && table.turnId !== contentTurn ||
            readyDiscard && !confirmedReadyTurn)) {
          content = practiceSuitLineSummaries(model);
          contentTurn = table.turnId;
          if (readyDiscard) confirmedReadyTurn = true;
        }
      }
      if (!content.length) return hide(source, 'waiting-own-turn-overlay');
      const marks = seatMarks(content, board, positions, hiddenSeats);
      if (!marks.length) return hide(source, 'overlay-off');
      const guardRegions = marks.map(({ x, y, width, height }) => [x, y, width, height]);

      const signature = JSON.stringify([scope, marks]);
      if (shown?.visible && signature === previousSignature && frame.overlayVisible === true)
        return { ...shown, retainedInFrameIndex: frame.frameIndex };
      const cutoff = frame.observedAtMs + 2200;
      if (now() >= cutoff) return hide(source, 'overlay-expired');
      const epoch = generation;
      pending = true;
      let result;
      try {
        result = await source.showOverlay(frame, marks, { deadlineAtMs: cutoff, guardRegions,
          retainAcrossCapture: true });
      } finally { pending = false; }
      if (epoch !== generation) return hidden('overlay-cancelled');
      if (result.retainedPrevious && shown?.captureExcluded && passiveScope === scope)
        return { ...shown, retainedInFrameIndex: frame.frameIndex };
      shown = result;
      passiveScope = shown.visible ? scope : null;
      passiveGeometry = shown.visible ? geometry : null;
      previousSignature = shown.visible ? signature : null;
      return shown;
    },
  };
}
