// The table displays a raised face inside a dark disk with a narrow gold rim.
// Seat zones are in the same normalized table coordinates as the tile readers.
const seatZones = [
  { position: 'bottom', left: 474, right: 674, top: 458, bottom: 548 },
  { position: 'left', left: 175, right: 311, top: 275, bottom: 386 },
  { position: 'top', left: 466, right: 702, top: 150, bottom: 252 },
  { position: 'right', left: 839, right: 964, top: 274, bottom: 386 },
];
const angles = [[1, 0], [0.707, 0.707], [0, 1], [-0.707, 0.707], [-1, 0], [-0.707, -0.707], [0, -1], [0.707, -0.707]];
const radii = [33, 41, 49, 57, 65, 73, 81];
const drifts = [0, -2, 2, -4, 4, -6, 6, -8, 8];
const pale = (r, g, b) => Math.min(r, g, b) >= 167 && Math.max(r, g, b) - Math.min(r, g, b) < 36;
const dark = (r, g, b) => Math.max(r, g, b) <= 101;
const gold = (r, g, b) => r >= 192 && g >= 124 && r >= g && g >= b + 15 && r >= b + 37;

function examine(frame, x, y, r) {
  const dx = r * 0.35;
  const dy = r * 0.53;
  // The white plate gives four broadly neutral interior corners, unlike countdown text.
  const light = Number(frame.pixel(x - dx, y - dy, pale)) + Number(frame.pixel(x + dx, y - dy, pale)) +
    Number(frame.pixel(x - dx, y + dy, pale)) + Number(frame.pixel(x + dx, y + dy, pale));
  if (light < 3) return 0;

  const shell = r * 0.75;
  if (!frame.pixel(x - shell, y, dark) || !frame.pixel(x + shell, y, dark)) return 0;
  // Different animation frames change apparent radius. Require a repeated radial arc
  // close to the disk edge and spatially separate from the pale tile face.
  let hits = 0;
  let penalty = 0;
  for (const [ux, uy] of angles) {
    for (const drift of drifts) {
      const distance = r + drift;
      if (frame.pixel(x + ux * distance, y + uy * distance, gold)) {
        hits++;
        penalty += Math.abs(drift);
        break;
      }
    }
  }
  return hits >= 6 ? hits * 100 + light * 11 - penalty : 0;
}

export function findDiscardAnimation(frame) {
  const candidates = [];
  for (const zone of seatZones) {
    let best = null;
    for (let y = zone.top; y <= zone.bottom; y += 8) {
      for (let x = zone.left; x <= zone.right; x += 8) {
        if (!frame.pixel(x - 12, y - 15, pale) && !frame.pixel(x + 12, y - 15, pale)) continue;
        for (const radius of radii) {
          const score = examine(frame, x, y, radius);
          if (score && (!best || score > best.score)) best = { x, y, radius, score };
        }
      }
    }
    if (!best) continue;
    // Refine the candidate once, so glyph extraction avoids the edges of the plate.
    let chosen = best;
    for (let y = best.y - 6; y <= best.y + 6; y += 2) {
      for (let x = best.x - 6; x <= best.x + 6; x += 2) {
        for (const radius of [best.radius - 3, best.radius, best.radius + 3]) {
          const score = examine(frame, x, y, radius);
          if (score > chosen.score) chosen = { x, y, radius, score };
        }
      }
    }
    if (chosen.score >= 700) candidates.push({ ...chosen, position: zone.position });
  }
  if (candidates.length !== 1) return null;
  const [{ x, y, radius, position }] = candidates;
  const tileWidth = Math.round(radius * 1.02);
  const tileHeight = Math.round(radius * 1.25);
  return {
    position,
    positionInFrame: frame.bounds(x - radius, y - radius, radius * 2, radius * 2),
    tileRect: [Math.round(x - tileWidth / 2), Math.round(y - tileHeight / 2), tileWidth, tileHeight],
  };
}
