const portraitWidth = 24;
const portraitHeight = 29;

const faceBackground = (r, g, b) => r >= 160 && g >= 117 && b >= 111 && Math.max(r, g, b) - Math.min(r, g, b) < 85;
const orangeRim = (r, g, b) => r >= 169 && r > g + 25 && g > b + 50;
const redFelt = (r, g, b) => r > 65 && r > g + 55 && r > b + 35 && g < 92;
const redInk = (r, g, b) => r >= 125 && r > g + 38 && r > b + 36;
const blackInk = (r, g, b) => Math.max(r, g, b) < 108;

function circleOne(view, [left, top, width, height]) {
  const red = [];
  const green = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      view.pixel(left + x, top + y, (r, g, b) => {
        if (redInk(r, g, b)) red.push([x, y]);
        if (g >= 65 && g > r + 20 && g > b + 18) green.push([x, y]);
      });
    }
  }
  if (red.length < 18 || red.length > width * height * 0.10 || green.length < red.length * 2.2) return false;
  const x = red.reduce((sum, point) => sum + point[0], 0) / red.length;
  const y = red.reduce((sum, point) => sum + point[1], 0) / red.length;
  if (Math.abs(x - width / 2) > width * 0.16 || Math.abs(y - height / 2) > height * 0.16 ||
      red.some(([px, py]) => Math.abs(px - x) > width * 0.25 || Math.abs(py - y) > height * 0.23)) return false;
  const sides = [0, 0, 0, 0];
  for (const [px, py] of green) {
    const dx = (px - x) / width;
    const dy = (py - y) / height;
    if (Math.hypot(dx, dy) > 0.56) continue;
    if (Math.abs(dx) > Math.abs(dy)) sides[dx < 0 ? 0 : 1]++;
    else sides[dy < 0 ? 2 : 3]++;
  }
  return sides.every(count => count >= green.length * 0.12);
}

function simpleBottomCharacters(view, [x, y, width, height]) {
  const midpoint = Math.floor(height * 0.42);
  const redBottom = proportion(view, x + 2, y + midpoint, width - 4, height - midpoint, redInk);
  if (redBottom < 0.11 || redBottom > 0.42 || proportion(view, x + 2, y, width - 4, midpoint, redInk) > 0.065) return null;

  // The simple 萬 ranks have detached black strokes above the red 萬 glyph.
  // Require one or more thin horizontal bands and a broad bottom stroke.
  const strokes = [];
  let open = null;
  for (let row = 0; row < midpoint; row++) {
    const ink = proportion(view, x + 3, y + row, width - 6, 1, blackInk) * (width - 6);
    if (ink < 2) {
      open = null;
      continue;
    }
    if (open === null) {
      open = { depth: 0, width: 0 };
      strokes.push(open);
    }
    open.depth++;
    open.width = Math.max(open.width, ink);
  }
  if (strokes.length < 2 || strokes.length > 3 || strokes.some(stroke => stroke.depth > 4)) return null;
  const last = strokes.at(-1).width;
  if (last < width * 0.34 || strokes.slice(0, -1).some(stroke => stroke.width >= last * 0.86)) return null;
  return `${strokes.length}m`;
}

function proportion(view, x, y, width, height, predicate) {
  let seen = 0;
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) seen += Number(view.pixel(x + column, y + row, predicate));
  }
  return seen / (width * height);
}

// Each lane starts at the first discard position. The opposite seat's tiles
// are inverted, while the two side lanes share opposite perspective shears.
function horizontalTile(frame, position, index) {
  const bottom = position === 'bottom';
  const left = bottom ? 323 + index * 25.57 : 566 - index * 16.68;
  const top = bottom ? 466 : 292;
  const width = bottom ? 25 : 16;
  const height = bottom ? 32 : 21;
  const view = bottom ? frame : {
    pixel(x, y, classify) { return frame.pixel(2 * left + width - 1 - x, 2 * top + height - 1 - y, classify); },
  };
  const paleTop = proportion(frame, left + 3, top + 1, width - 6, 2, faceBackground);
  const orangeBase = proportion(frame, left + 3, top + height + (bottom ? 3 : 0), width - 6, 2, orangeRim);
  return {
    view,
    glyph: [left + 2, top + 1, width - 4, height - 3],
    highlights: [paleTop, orangeBase],
    bodyPresent: paleTop >= 0.48 && orangeBase >= 0.48,
    felt: proportion(frame, left + 3, top + 3, width - 6, height - 5, redFelt),
  };
}

function sideTile(frame, position, index) {
  const left = position === 'left';
  const centerX = (left ? 175.4 : 716.9) + index * (left ? 8.34 : 8.02);
  const centerY = left ? 428 - index * 10.08 : 351.8 + index * 10.13;
  const view = {
    pixel(x, y, classify) {
      const along = (x / (portraitWidth - 1) - 0.5) * 9.55;
      const across = (y / (portraitHeight - 1) - 0.5) * 23;
      return frame.pixel(centerX - along * 0.81 + (left ? -across : across), centerY + (left ? along : -along), classify);
    },
  };
  const paleTop = proportion(view, 2, 0, portraitWidth - 4, 3, faceBackground);
  const paleBottom = proportion(view, 2, portraitHeight - 3, portraitWidth - 4, 3, faceBackground);
  const orangeEdge = proportion(frame, centerX + (left ? 9 : -15), centerY - 2, 7, 11, orangeRim);
  return {
    view,
    glyph: [1, 1, portraitWidth - 2, portraitHeight - 2],
    highlights: [paleTop, paleBottom],
    bodyPresent: Math.min(paleTop, paleBottom) >= 0.47 && Math.max(paleTop, paleBottom) >= 0.66 && orangeEdge >= 0.035,
    felt: proportion(view, 3, 3, portraitWidth - 6, portraitHeight - 6, redFelt),
  };
}

function readLane(frame, position, matchTile) {
  const side = position === 'left' || position === 'right';
  const count = position === 'top' ? 10 : 12;
  const slots = [];
  for (let index = 0; index < count; index++) {
    const { view, glyph, highlights, felt, bodyPresent } = side ? sideTile(frame, position, index) : horizontalTile(frame, position, index);
    const empty = felt >= 0.92 && highlights[0] < 0.1 && highlights[1] < 0.12;
    let tile = null;
    if (!empty && Math.min(...highlights) >= 0.23) {
      const [x, y, width, height] = glyph;
      const original = matchTile(view, glyph);
      if (original && (matchTile(view, [x + 1, y + 1, width - 2, height - 2]) === original ||
          matchTile(view, [x, y + 1, width, height - 1]) === original)) tile = original;
      const simpleRank = position === 'bottom' ? simpleBottomCharacters(view, glyph) : null;
      if (simpleRank && (tile === null || tile.endsWith('m'))) tile = simpleRank;
      // Round 1筒 is a green ring with one red center. This survives the side
      // projection even when the compressed glyph does not identify it.
      if (side && tile === null && circleOne(view, glyph)) tile = '1p';
    }
    slots.push({ empty, tile, present: !empty && (bodyPresent || tile !== null) });
  }
  const end = slots.findLastIndex(slot => !slot.empty);
  if (end < 0) return { discards: null, issue: 'unknown', slots };
  const discards = slots.slice(0, end + 1).map(slot => slot.tile);
  // Later rows and transient overlays are outside the observed lane. Do not
  // turn a fully recognized first row into a claim of complete discard history.
  return { discards, issue: 'unknown', slots };
}

export function readGamesofaRivers(frame, matchTile) {
  return Object.fromEntries(['bottom', 'left', 'top', 'right'].map(position => [position, readLane(frame, position, matchTile)]));
}
