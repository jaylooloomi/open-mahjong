// The side hands are shown along opposing diagonals. These ranges describe the
// rendered extent of rows of backs, based on counted tiles in the source layout.
// Counts are measured from the end of the orange strip, not inferred from melds.
const profiles = {
  left: {
    direction: 1, centerAt: y => 139 + (457 - y) * 0.67,
    scan: [200, 469], expectedFixedEdge: [450, 469],
    variableEdge: [[205, 220, 16], [233, 252, 13], [273, 295, 10], [319, 342, 7]],
    draw: [98, 483, 34, 42], flower: [307, 244, 34, 27],
    meldBands: [[202, 232], [241, 270], [283, 313], [335, 370], [390, 421]],
    bounds: [98, 194, 244, 331],
  },
  right: {
    direction: -1, centerAt: y => 860 + (y - 239) * 0.67,
    scan: [228, 490], expectedFixedEdge: [225, 246],
    variableEdge: [[471, 488, 16], [411, 435, 13], [356, 381, 10], [312, 342, 7]],
    draw: [826, 190, 27, 48], flower: [960, 452, 33, 32],
    meldBands: [[468, 497], [402, 438], [345, 375], [297, 325], [253, 281]],
    bounds: [826, 190, 239, 327],
  },
};

const orange = (r, g, b) => r > 95 && r > g + 14 && g > b + 23 && g > 53;
const pale = (r, g, b) => Math.min(r, g, b) > 125 && Math.max(r, g, b) - Math.min(r, g, b) < 54;
const dimPale = (r, g, b) => Math.min(r, g, b) > 79 && Math.max(r, g, b) - Math.min(r, g, b) < 44;
const felt = (r, g, b) => g > r + 12 && g > b + 12;
const offsets = [0, 4, 8, 12];

function boxFraction(frame, box, predicate, step = 3) {
  const [left, top, width, height] = box;
  let count = 0;
  let samples = 0;
  for (let y = top; y < top + height; y += step) {
    for (let x = left; x < left + width; x += step) {
      if (frame.pixel(x, y, predicate)) count++;
      samples++;
    }
  }
  return count / samples;
}

function measureBacks(frame, profile, left) {
  const [from, to] = profile.scan;
  let first = null;
  let last = null;
  let longestGap = 0;
  for (let y = from; y <= to; y += 3) {
    const axis = profile.centerAt(y);
    let painted = 0;
    for (const dx of offsets) {
      if (frame.pixel(axis + profile.direction * dx, y, orange)) painted++;
    }
    if (painted < 3) continue;
    if (first === null) first = y;
    if (last !== null) longestGap = Math.max(longestGap, y - last);
    last = y;
  }
  if (first === null || last - first < 72 || longestGap > 21) return null;
  const fixed = left ? last : first;
  const [fixedFrom, fixedTo] = profile.expectedFixedEdge;
  if (fixed < fixedFrom || fixed > fixedTo) return null;
  const edge = left ? first : last;
  const calibrated = profile.variableEdge.find(([start, end]) => edge >= start && edge <= end);
  if (!calibrated) return null;

  // A currently drawn tile is visibly detached from the row at a second anchor.
  const drawColor = boxFraction(frame, profile.draw, orange);
  const drawWhite = boxFraction(frame, profile.draw, pale);
  if (drawColor >= 0.40 && drawWhite >= 0.075) return { base: calibrated[2], detached: 1 };
  if (drawColor >= 0.22 || drawWhite >= 0.14) return null;
  return { base: calibrated[2], detached: 0 };
}

function meldGroupCount(frame, profile) {
  let groups = 0;
  let backSeen = false;
  for (const [from, to] of profile.meldBands) {
    let samples = 0;
    let faces = 0;
    let backs = 0;
    for (let y = from; y <= to; y += 3) {
      const axis = profile.centerAt(y);
      for (let offset = 0; offset <= 12; offset += 3) {
        const x = axis + profile.direction * offset;
        if (frame.pixel(x, y, dimPale)) faces++;
        if (frame.pixel(x, y, orange)) backs++;
        samples++;
      }
    }
    if (faces / samples >= 0.54 && backs / samples <= 0.21) {
      if (backSeen) return null;
      groups++;
    } else if (backs / samples >= 0.44 && faces / samples <= 0.34) {
      backSeen = true;
    } else if (!backSeen) {
      return null;
    }
  }
  return backSeen ? groups : null;
}

function flowerPresence(frame, profile) {
  const face = boxFraction(frame, profile.flower, pale, 2);
  const cloth = boxFraction(frame, profile.flower, felt, 2);
  const rim = boxFraction(frame, profile.flower, orange, 2);
  if (face >= 0.13 && cloth >= 0.28 && cloth <= 0.77 && rim >= 0.02) return true;
  if (face <= 0.08 && cloth >= 0.80) return false;
  return null;
}

export function observeSidePanels(frame, position) {
  const profile = profiles[position];
  if (!profile) return null;
  const visibleBacks = measureBacks(frame, profile, position === 'left');
  const visibleMeldGroups = meldGroupCount(frame, profile);
  const flowerDisplay = flowerPresence(frame, profile);
  // A dim panel can falsely shorten an orange row. For short rows also require
  // independently seen face-up groups where the orange body has ended.
  const backEdgeConfirmed = visibleBacks && (visibleBacks.base === 16 ||
    (visibleMeldGroups !== null && visibleBacks.base + 3 * visibleMeldGroups === 16));
  return {
    concealedCount: backEdgeConfirmed ? visibleBacks.base + visibleBacks.detached : null,
    // Seeing a group or a flower pane does not identify its labels or how many
    // tiles are stacked in it. Expose what can be measured without filling them in.
    melds: visibleMeldGroups === 0 ? [] : null,
    flowers: flowerDisplay === false ? [] : null,
    visibleMeldGroups,
    flowerDisplay,
    bounds: frame.bounds(...profile.bounds),
  };
}
