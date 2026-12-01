const practiceBoardSize = 784;

// The ordinary practice table pulses the shadow around the active rack. The
// table, the active nameplate, and a strip through the tile faces are stable.
// Include the gaps between tiles so that a tile added to or removed from a
// selectable hand also changes protected pixels.
export function practiceDiscardGuardRegions(board, target) {
  const [x, y, width, height] = [board?.x, board?.y, board?.width, board?.height];
  if (![x, y, width, height].every(Number.isSafeInteger) || x < 0 || y < 0 || width < 470 ||
      Math.abs(height - width) > 3 || !Array.isArray(target) || target.length !== 4 ||
      !target.every(Number.isSafeInteger)) return null;
  const translate = (left, top, right, bottom) => {
    const bounds = [x + Math.ceil(left * width / practiceBoardSize), y + Math.ceil(top * height / practiceBoardSize),
      x + Math.floor(right * width / practiceBoardSize), y + Math.floor(bottom * height / practiceBoardSize)];
    return [bounds[0], bounds[1], bounds[2] - bounds[0], bounds[3] - bounds[1]];
  };
  const rack = translate(94, 723, 690, 739);
  const clickX = target[0] + Math.floor(target[2] / 2);
  const clickY = target[1] + Math.floor(target[3] / 2);
  if (target[2] < 1 || target[3] < 1 || clickX < rack[0] || clickY < rack[1] ||
      clickX >= rack[0] + rack[2] || clickY >= rack[1] + rack[3]) return null;
  const edge = Math.ceil(target[2] * 0.14);
  const top = Math.ceil(target[3] * 0.075);
  const rank = [target[0] + edge, target[1] + top, target[2] - edge * 2, Math.floor(target[3] / 4) - top];
  if (rank[2] < 1 || rank[3] < 1 || target[0] < x || target[1] < y ||
      target[0] + target[2] > x + width || target[1] + target[3] > y + height) return null;
  return [translate(0, 0, 784, 667), translate(49, 718, 84, 736), rack, rank];
}
