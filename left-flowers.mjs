const width = 1150;
const height = 720;
const checkedSlots = 5;
const supportedCount = 3;
const pale = (r, g, b) => Math.min(r, g, b) > 145 && Math.max(r, g, b) - Math.min(r, g, b) < 55;
const felt = (r, g, b) => g > r + 12 && g > b + 12;
const orange = (r, g, b) => r > 123 && r > g + 13 && g > b + 24;

function fraction(data, [left, top, boxWidth, boxHeight], predicate) {
  let matches = 0;
  for (let y = top; y < top + boxHeight; y++) {
    for (let x = left; x < left + boxWidth; x++) {
      const i = (y * width + x) * 3;
      if (predicate(data[i], data[i + 1], data[i + 2])) matches++;
    }
  }
  return matches / (boxWidth * boxHeight);
}

// Only call on a confirmed table frame in the native layout. This rail grows
// down-left. A pale final tile and its own orange rim distinguish the measured
// prefix from nearby ordinary melds and partially visible flower faces.
export function observeLeftFlowers(frame) {
  const data = frame?.data ?? frame?.rgb;
  if (frame?.width !== width || frame.height !== height || data?.length !== width * height * 3) return null;
  const cells = Array.from({ length: checkedSlots }, (_, slot) => {
    const rect = [314 - 5 * slot, 256 + 7 * slot, 9, 3];
    const white = fraction(data, rect, pale);
    const cloth = fraction(data, rect, felt);
    const state = white >= 0.24 && cloth <= 0.3 ? 'present'
      : white <= 0.04 && cloth >= 0.96 ? 'empty' : 'unknown';
    return { state, white };
  });
  const prefix = cells.findIndex(cell => cell.state !== 'present');
  const contiguous = prefix >= 0 && prefix <= supportedCount && cells[prefix].state === 'empty' &&
    cells.slice(prefix + 1).every(cell => cell.state !== 'present');
  let count = null;
  if (contiguous) {
    const terminal = Math.max(0, prefix - 1);
    const rim = fraction(data, [316 - 5 * terminal, 259 + 7 * terminal, 12, 3], orange);
    const edgeConfirmed = prefix === 0 ? rim <= 0.05 : cells[terminal].white >= 0.60 && rim >= 0.60;
    if (edgeConfirmed) count = prefix;
  }
  const slots = Array.from({ length: count ?? 0 }, (_, slot) => ({
    slot, bounds: [313 - 5 * slot, 247 + 7 * slot, 23, 16], tile: null,
  }));
  return {
    visibleCount: count,
    flowerDisplay: count === null ? null : count > 0,
    flowers: count === null ? null : slots.map(slot => slot.tile),
    slots,
  };
}
