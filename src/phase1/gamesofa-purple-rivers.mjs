const lanes = {
  bottom: { x: 207, y: 334, step: 29.7, length: 11 },
  left: { x: 257, y: 233, step: 29.7, length: 7, secondRow: true },
  top: { x: 595, y: 166, step: -29.7, length: 10 },
  right: { x: 663, y: 233, step: -29.7, length: 7, secondRow: true },
};

const pale = (r, g, b) => Math.min(r, g, b) >= 150 && Math.max(r, g, b) - Math.min(r, g, b) <= 33;
const blue = (r, g, b) => b >= 162 && b > r + 54 && b > g + 24 && g > r + 22;
const felt = (r, g, b) => r >= 125 && r >= g + 17 && b >= g + 28 && Math.abs(r - b) < 45;

function share(frame, x, y, width, height, color) {
  let count = 0;
  for (let row = y; row < y + height; row++) {
    for (let column = x; column < x + width; column++) count += Number(frame.pixel(column, row, color));
  }
  return count / (width * height);
}

function readFace(frame, x, y, matchTile) {
  const crops = [[3, 3, 24, 27], [4, 4, 22, 26], [3, 5, 24, 26], [2, 6, 26, 25],
    [3, 7, 24, 24], [3, 4, 24, 28], [4, 3, 22, 24], [3, 3, 24, 24]];
  const matches = crops.map(([dx, dy, width, height]) => matchTile(frame, [x + dx, y + dy, width, height])).filter(Boolean);
  // Slightly different sampling can occur across DPI levels. An ambiguous or
  // visually occluded face is left unknown even if its body can be confirmed.
  return matches.length >= 2 && matches.every(match => match === matches[0]) ? matches[0] : null;
}

function readSlot(frame, x, y, matchTile, secondRow) {
  const top = share(frame, x + 4, y + 2, 21, 3, pale);
  const side = Math.min(share(frame, x + 1, y + 7, 3, 22, pale), share(frame, x + 25, y + 7, 3, 22, pale));
  const rim = share(frame, x + 3, y + 37, 23, 7, blue);
  const start = secondRow ? 14 : 3;
  const empty = (secondRow || top < 0.08) && side < 0.08 && rim < 0.08 &&
    share(frame, x + 4, y + start, 22, 41 - start, felt) >= 0.94;
  // The player's own flowers can cover a discard's rim. The two vertical
  // borders and a continuous white top still establish the physical slot.
  const present = (top >= 0.32 && side >= 0.22 && rim >= 0.25) ||
    (top >= 0.5 && side >= 0.3 && share(frame, x + 4, y + 4, 21, 22, felt) < 0.12);
  return { empty, present, tile: present ? readFace(frame, x, y, matchTile) : null };
}

export function readGamesofaPurpleRivers(frame, matchTile) {
  return Object.fromEntries(Object.entries(lanes).map(([position, { x, y, step, length, secondRow }]) => {
    const row = offset => Array.from({ length }, (_, index) => readSlot(frame,
      Math.round(x + index * step), y + offset, matchTile, offset > 0));
    const slots = row(0);
    if (secondRow) {
      const firstRowFull = slots.at(-1).present && slots.filter(slot => slot.present).length >= length - 1;
      const next = firstRowFull ? row(33) : Array.from({ length }, () => ({ empty: false, present: false, tile: null }));
      slots.push(...next);
    }
    const lastPresent = slots.findLastIndex(slot => slot.present);
    // A visible river cannot establish complete discard history from a
    // single image, particularly where interleaved reactions cover slots.
    const discards = lastPresent < 0 ? null : slots.slice(0, lastPresent + 1).map(slot => slot.tile);
    return [position, { discards, issue: 'unknown', slots }];
  }));
}
