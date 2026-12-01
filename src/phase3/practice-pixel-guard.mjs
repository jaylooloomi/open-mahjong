const practiceBoardSize = 784;
const controlAreas = {
  bottom: [[0, 0, 784, 674], [49, 718, 84, 736], [94, 723, 690, 739]],
  right: [[0, 0, 667, 784], [714, 710, 734, 735]],
  top: [[0, 117, 784, 784], [704, 44, 730, 65]],
  left: [[117, 0, 784, 784], [48, 49, 69, 73]],
};

function supportedBoard(board) {
  return [board?.x, board?.y, board?.width, board?.height].every(Number.isSafeInteger) &&
    board.x >= 0 && board.y >= 0 && board.width >= 470 && Math.abs(board.height - board.width) <= 3;
}

function translate(board, [left, top, right, bottom]) {
  const x = board.x + Math.ceil(left * board.width / practiceBoardSize);
  const y = board.y + Math.ceil(top * board.height / practiceBoardSize);
  return [x, y, board.x + Math.floor(right * board.width / practiceBoardSize) - x,
    board.y + Math.floor(bottom * board.height / practiceBoardSize) - y];
}

function coveredBy([x, y, width, height], [left, top, w, h]) {
  return left >= x && top >= y && left + w <= x + width && top + h <= y + height;
}

// Protect the entire central action area and the active player's fixed badge.
// The only omitted area is the side where that player's shadow is pulsing.
export function practiceControlGuardRegions(board, bounds, activeSeat) {
  if (!supportedBoard(board) || !Object.hasOwn(controlAreas, activeSeat) ||
      !Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(Number.isSafeInteger)) return null;
  const regions = controlAreas[activeSeat].map(area => translate(board, area));
  return bounds[2] > 0 && bounds[3] > 0 && coveredBy(regions[0], bounds) ? regions : null;
}

// The ordinary practice table pulses the shadow around the active rack. The
// table, the active nameplate, and a strip through the tile faces are stable.
// Include the gaps between tiles so that a tile added to or removed from a
// selectable hand also changes protected pixels.
export function practiceDiscardGuardRegions(board, target) {
  if (!supportedBoard(board) || !Array.isArray(target) || target.length !== 4 ||
      !target.every(Number.isSafeInteger)) return null;
  const regions = [[0, 0, 784, 667], ...controlAreas.bottom.slice(1)].map(area => translate(board, area));
  const clickX = target[0] + Math.floor(target[2] / 2);
  const clickY = target[1] + Math.floor(target[3] / 2);
  if (target[2] < 1 || target[3] < 1 || !coveredBy(regions[2], [clickX, clickY, 1, 1])) return null;
  const edge = Math.ceil(target[2] * 0.14);
  const top = Math.ceil(target[3] * 0.075);
  const rank = [target[0] + edge, target[1] + top, target[2] - edge * 2, Math.floor(target[3] / 4) - top];
  if (rank[2] < 1 || rank[3] < 1 || !coveredBy([board.x, board.y, board.width, board.height], target)) return null;
  return [...regions, rank];
}
