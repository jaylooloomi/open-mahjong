const lanes = {
  bottom: { x: 241, y: 411, direction: 1 },
  left: { x: 213, y: 340, direction: 1 },
  top: { x: 241, y: 201, direction: 1 },
  right: { x: 655, y: 271, direction: -1 },
};

const tilePitch = 27.7;
const maximumFirstRow = 15;
const whiteFace = (r, g, b) => Math.min(r, g, b) >= 172 && Math.max(r, g, b) - Math.min(r, g, b) <= 40;
const yellowBase = (r, g, b) => r >= 150 && g >= 150 && b <= Math.min(r, g) - 25;
const greenFelt = (r, g, b) => g >= 55 && g > r + 35 && g > b + 30;

function share(view, x, y, width, height, predicate) {
  let hits = 0;
  for (let dy = 0; dy < height; dy++) {
    for (let dx = 0; dx < width; dx++) hits += Number(view.pixel(x + dx, y + dy, predicate));
  }
  return hits / (width * height);
}

function readFace(view, x, y, matchTile) {
  const boxes = [[3, 5, 22, 33], [3, 4, 21, 32], [2, 4, 24, 35], [4, 5, 20, 33], [2, 6, 24, 33]];
  const labels = boxes.map(([dx, dy, width, height]) => matchTile(view, [x + dx, y + dy, width, height])).filter(Boolean);
  return labels.length >= 2 && labels.every(label => label === labels[0]) ? labels[0] : null;
}

function readSlot(view, x, y, matchTile) {
  const top = share(view, x + 4, y + 2, 20, 3, whiteFace);
  const sides = Math.min(share(view, x + 2, y + 7, 3, 29, whiteFace),
    share(view, x + 23, y + 7, 3, 29, whiteFace));
  const base = share(view, x + 4, y + 39, 20, 4, yellowBase);
  const present = top >= 0.54 && sides >= 0.30 && base >= 0.50;
  const empty = !present && share(view, x + 4, y + 3, 20, 37, greenFelt) >= 0.97;
  return { present, empty, tile: present ? readFace(view, x, y, matchTile) : null };
}

export function readTwmjRivers(view, matchTile) {
  return Object.fromEntries(Object.entries(lanes).map(([position, { x, y, direction }]) => {
    const slots = Array.from({ length: maximumFirstRow }, (_, i) =>
      readSlot(view, Math.round(x + direction * i * tilePitch), y, matchTile));
    const lastPresent = slots.findLastIndex(slot => slot.present);
    const discards = lastPresent < 0 ? null : slots.slice(0, lastPresent + 1).map(slot => slot.tile);
    // Only the first row is calibrated. Earlier tiles may have been claimed.
    return [position, { discards, issue: 'unknown', slots }];
  }));
}
