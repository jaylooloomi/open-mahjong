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

// Only call on a confirmed table frame in the native layout. The protected
// face bands sit to the left of the much larger ordinary meld/backs rail.
// Read geometry, not the foreshortened glyphs on those faces.
export function observeRightFlowers(frame) {
  const data = frame?.data ?? frame?.rgb;
  if (frame?.width !== width || frame.height !== height || data?.length !== width * height * 3) return null;
  const bands = Array.from({ length: checkedSlots }, (_, slot) => {
    const rect = [966 - slot * 4, 466 - slot * 7, 9, 3];
    const white = fraction(data, rect, pale);
    if (white >= 0.96) return 'present';
    return white <= 0.04 && fraction(data, rect, felt) >= 0.96 ? 'empty' : 'unknown';
  });
  const prefix = bands.findIndex(value => value !== 'present');
  const rim = fraction(data, [972, 476, 13, 3], orange);
  const count = prefix >= 0 && prefix <= supportedCount && bands[prefix] === 'empty' &&
    !bands.slice(prefix + 1).includes('present') && (prefix === 0 ? rim <= 0.05 : rim >= 0.9) ? prefix : null;
  const slots = Array.from({ length: count ?? 0 }, (_, slot) => ({
    slot, bounds: [966 - slot * 4, 465 - slot * 7, 22, 15], tile: null,
  }));
  return {
    visibleCount: count,
    flowerDisplay: count === null ? null : count > 0,
    flowers: count === null ? null : slots.map(slot => slot.tile),
    slots,
  };
}
