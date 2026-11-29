const centerY = 490;
const cancelX = 1035;

const layouts = [
  { name: 'standard', slots: [[137, ['吃']], [317, ['碰']], [497, ['槓']], [676, ['聽']], [856, ['胡', '自摸']]] },
  { name: 'ready', slots: [[137, ['吃']], [283, ['碰']], [430, ['槓']], [575, ['聽']], [889, ['胡', '自摸']]] },
  { name: 'supplement', slots: [[710, ['補聽']], [889, ['補槓']]] },
];

// Aggregate stroke density profiles, not glyph images. They contain only
// normalized aspect ratio, horizontal/vertical ink totals, and coarse density.
const glyphProfiles = [
  ['吃',[108,12,63,81,33,46,62,35,40,46,17,27,56,67,25,46,40,19,58,58,48,44,35,33,25,50,21,54,21,68,67,50,42,57,46,75,33,68,17,54,4,50,38,21,17,0,46,54,71]],
  ['吃',[108,12,62,81,37,46,62,35,40,42,15,27,56,65,25,46,40,19,58,58,48,44,35,31,25,50,17,54,21,68,75,50,42,57,46,75,33,68,17,54,4,46,33,21,13,0,46,54,71]],
  ['吃',[104,22,65,54,37,58,52,35,44,27,21,42,44,63,24,44,36,16,52,61,48,42,36,28,20,57,23,54,17,57,75,29,21,57,25,89,42,79,17,54,0,25,38,11,25,0,33,75,67]],
  ['碰',[108,33,50,48,52,37,63,62,62,58,46,40,65,42,73,35,52,21,50,79,48,50,75,48,33,68,21,32,42,32,25,75,67,68,38,57,33,54,75,61,58,39,46,68,54,32,42,79,58]],
  ['碰',[113,44,46,63,48,41,67,65,65,61,48,35,61,39,83,33,58,28,54,98,52,67,71,56,19,61,43,39,38,36,36,89,63,64,39,71,38,68,64,71,54,54,46,71,46,18,36,86,54]],
  ['槓',[104,26,41,56,91,37,54,68,72,56,41,43,26,27,65,98,27,14,71,67,56,55,65,73,13,37,11,49,30,79,61,86,67,54,29,54,46,77,54,83,63,61,18,61,54,43,32,18,46]],
  ['槓',[104,25,41,56,89,39,54,68,70,54,43,41,26,27,67,96,25,14,73,65,54,55,67,73,10,37,11,49,27,79,61,86,63,61,25,54,46,77,51,83,63,57,21,61,54,39,36,11,50]],
  ['槓',[108,44,22,83,52,61,57,61,72,56,41,41,28,25,72,98,26,13,68,68,58,57,70,76,12,43,11,57,30,79,54,71,67,61,36,79,63,79,46,79,63,61,18,61,54,39,36,18,46]],
  ['聽',[108,53,54,65,59,61,63,61,56,46,56,76,22,35,80,44,64,67,42,56,68,71,48,56,38,54,57,63,37,57,61,79,50,68,64,61,54,32,57,79,67,46,61,64,29,43,54,50,50]],
  ['聽',[108,52,54,59,65,65,61,50,59,43,54,69,33,36,84,44,66,68,40,48,70,67,48,52,36,51,57,66,33,57,64,71,54,71,64,61,54,50,61,57,50,43,54,64,29,39,57,54,54]],
  ['胡',[100,23,50,73,63,50,37,67,60,42,58,27,19,21,46,50,62,46,35,42,71,31,38,65,75,14,27,43,53,75,83,61,54,18,33,50,75,54,67,57,80,57,67,43,33,0,8,29,58]],
  ['胡',[100,23,48,76,62,50,40,70,68,52,58,46,34,36,40,66,48,48,34,30,78,44,40,66,90,26,13,40,53,82,79,54,58,32,21,54,75,64,67,63,83,54,58,54,54,21,29,42,71]],
  ['胡',[100,23,42,73,63,48,37,64,60,46,65,44,29,23,44,52,67,48,46,27,77,38,37,63,90,14,30,31,50,79,83,54,58,14,38,46,75,49,73,51,80,54,79,43,50,18,21,43,67]],
  ['取消',[207,22,38,14,34,31,21,34,34,31,34,31,14,43,25,38,39,38,0,7,17,39,17,21,50,42,24,19,24,44,14,0,36,25,29,29,21,42,38,19,38,44,36,29,21,19,21,29,21]],
  ['取消',[207,22,38,14,38,31,24,33,31,28,38,28,14,43,25,36,36,40,0,7,17,43,21,14,46,42,24,19,24,44,14,7,36,25,36,29,21,42,33,19,33,44,36,29,21,13,21,29,21]],
  ['自摸',[200,28,48,53,39,49,58,43,39,75,29,49,48,63,45,50,40,57,0,43,27,40,51,55,48,48,15,28,60,47,33,50,43,73,47,40,47,40,30,45,48,47,33,23,73,73,47,37,37]],
  ['補聽',[200,21,56,60,43,61,63,66,51,50,44,49,10,51,18,60,70,52,30,45,53,42,50,53,47,23,48,48,38,43,47,47,57,53,63,57,73,70,63,48,55,43,57,40,43,30,37,40,37]],
  ['補聽',[216,28,49,56,45,59,63,63,66,48,44,45,39,34,47,49,77,55,30,35,64,40,54,61,47,18,55,40,43,42,43,53,57,55,57,57,80,76,67,53,60,39,60,40,47,36,43,50,43]],
  ['補槓',[211,29,41,78,41,55,44,70,60,54,48,35,40,53,21,56,70,54,33,21,74,16,63,51,56,23,53,20,45,33,53,60,67,53,57,30,50,77,67,50,73,47,57,30,73,40,40,27,40]],
  ['補槓',[200,23,44,58,41,49,45,71,56,50,41,39,8,54,20,58,66,52,28,21,70,10,56,43,47,20,45,18,50,53,43,47,43,50,63,33,43,75,65,50,65,43,53,23,57,27,30,23,33]],
];

const white = (r, g, b) => Math.min(r, g, b) > 164 && Math.max(r, g, b) - Math.min(r, g, b) < 53;
const orangeRed = (r, g, b) => r > 140 && r > g * 1.48 && r > b * 1.8;

function palette(r, g, b) {
  if (r > 144 && r > g + 53 && g > b + 15 && b < 125) return 'orange';
  if (b > 128 && g > r + 38 && b > r + 54) return 'blue';
  if (g > 125 && g > r + 52 && g > b + 32) return 'green';
  if (r > 135 && b > 65 && r > g + 55 && b > g + 32) return 'pink';
  if (Math.min(r, g, b) >= 29 && Math.max(r, g, b) <= 140 && Math.max(r, g, b) - Math.min(r, g, b) < 45) return 'grey';
  return null;
}

const skinSamples = [[-34, 0], [34, 0], [-27, -27], [27, -27], [-27, 27], [27, 27], [-14, -33], [14, -33], [0, 34]];
function buttonSurface(frame, center) {
  const counts = { orange: 0, blue: 0, green: 0, pink: 0, grey: 0 };
  for (const [dx, dy] of skinSamples) {
    const value = frame.pixel(center + dx, centerY + dy, palette);
    if (value) counts[value]++;
  }
  const active = Object.entries(counts).slice(0, 4).sort((a, b) => b[1] - a[1]);
  if (active[0][1] >= 4 && active[1][1] < 3) return true;
  if (counts.grey >= 5 && active[0][1] < 3) return false;
  return null;
}

function profileCounts(size) {
  return { ink: new Uint16Array(size), samples: new Uint16Array(size) };
}

function rates({ ink, samples }) {
  return Array.from(ink, (value, i) => samples[i] ? Math.round(value * 100 / samples[i]) : 0);
}

function describeActionGlyph(frame, center, control = false) {
  const width = control ? 84 : 90;
  const height = control ? 40 : 62;
  const x0 = center - width / 2;
  const y0 = centerY - height / 2;
  const columns = width / 2;
  const rows = height / 2;
  const mask = new Uint8Array(columns * rows);
  let left = columns, top = rows, right = -1, bottom = -1;
  let count = 0;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++) {
      if (!frame.pixel(x0 + x * 2, y0 + y * 2, white)) continue;
      mask[y * columns + x] = 1;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      count++;
    }
  }
  const glyphWidth = right - left + 1;
  const glyphHeight = bottom - top + 1;
  if (count < 65 || glyphWidth < 16 || glyphHeight < 10 ||
    Math.abs(left + right - columns) > 10 || Math.abs(top + bottom - rows) > 9 ||
    glyphWidth > columns - 3 || glyphHeight > rows - 2) return null;

  const horizontal = profileCounts(12);
  const vertical = profileCounts(12);
  const blocks = profileCounts(24);
  for (let y = 0; y < glyphHeight; y++) {
    const row = Math.floor(y * 12 / glyphHeight);
    for (let x = 0; x < glyphWidth; x++) {
      const col = Math.floor(x * 12 / glyphWidth);
      const block = Math.floor(row / 2) * 4 + Math.floor(col / 3);
      const ink = mask[(top + y) * columns + left + x];
      horizontal.samples[row]++;
      vertical.samples[col]++;
      blocks.samples[block]++;
      horizontal.ink[row] += ink;
      vertical.ink[col] += ink;
      blocks.ink[block] += ink;
    }
  }
  return [Math.round(glyphWidth * 100 / glyphHeight), ...rates(horizontal), ...rates(vertical), ...rates(blocks)];
}

function profileDistance(current, reference) {
  const widthError = Math.abs(current[0] - reference[0]);
  if (widthError > 40) return Infinity;
  let sum = widthError * 3;
  for (let i = 1; i < current.length; i++) sum += Math.abs(current[i] - reference[i]);
  return sum / current.length;
}

function glyphMatch(current) {
  if (!current) return null;
  const nearest = new Map();
  for (const [label, reference] of glyphProfiles) {
    const score = profileDistance(current, reference);
    if (score < (nearest.get(label) ?? Infinity)) nearest.set(label, score);
  }
  const [[label = null, score = Infinity] = [], [, second = Infinity] = []] = [...nearest].sort((a, b) => a[1] - b[1]);
  return score <= 14 && second - score >= 3 ? { label, score } : null;
}

function controlEvidence(frame) {
  let count = 0;
  for (const y of [476, 503]) {
    for (let x = 995; x <= 1075; x += 10) {
      if (frame.pixel(x, y, orangeRed)) count++;
    }
  }
  const surface = count >= 11;
  const button = surface && glyphMatch(describeActionGlyph(frame, cancelX, true))?.label === '取消'
    ? { label: '取消', enabled: true, bounds: frame.bounds(984, 465, 104, 49), kind: 'control' }
    : null;
  return { surface, button };
}

function rowEvidence(frame) {
  let segments = 0;
  for (let x = 150; x < 1010; x += 35) {
    if (frame.pixel(x, 427, (r, g, b) => r >= g && r > b + 13)) segments++;
  }
  return segments >= 7;
}

export function observeActionPrompts(frame) {
  const { surface, button: cancel } = controlEvidence(frame);
  const row = rowEvidence(frame);
  const unknownTray = () => ({ visible: true, bounds: frame.bounds(84, 426, 1005, 120), labels: null,
    buttons: cancel ? [cancel] : [], layout: null });
  if (!row) return cancel ? unknownTray() : null;
  // During tray animation or occlusion, one landmark may disappear before the
  // buttons are gone. Independent evidence may block discards, never enable an
  // action or classify the tray as the optional ready-only layout.
  if (!cancel && surface) return unknownTray();
  const candidates = new Map();
  function identify(center) {
    if (!candidates.has(center)) {
      const enabled = buttonSurface(frame, center);
      const hit = glyphMatch(describeActionGlyph(frame, center));
      candidates.set(center, { enabled, hit });
    }
    return candidates.get(center);
  }

  const ranked = layouts.map(layout => {
    let known = 0;
    let conflicts = 0;
    const buttons = layout.slots.map(([center, expected]) => {
      const { hit, enabled } = identify(center);
      const matched = Boolean(hit && expected.includes(hit.label));
      if (matched) known++;
      else if (hit) conflicts++;
      return {
        label: matched ? hit.label : null,
        enabled: matched ? enabled : null,
        bounds: frame.bounds(center - 52, centerY - 53, 104, 106),
        kind: 'action',
      };
    });
    return { layout, buttons, known, rating: known - conflicts * 2 };
  }).sort((a, b) => b.rating - a.rating);

  const [best, runnerUp] = ranked;
  if (!cancel) {
    return ranked.some(layout => layout.buttons.some(button => button.label !== null && button.enabled !== null))
      ? unknownTray() : null;
  }
  if (best.known < 1 || best.rating <= runnerUp.rating) {
    return unknownTray();
  }
  const labels = best.buttons.filter(button => button.enabled === true).map(button => button.label);
  const unknown = best.buttons.filter(button => button.label === null || button.enabled === null).length;
  return {
    visible: true,
    bounds: frame.bounds(84, 426, 1005, 120),
    labels: labels.length || !unknown ? labels : null,
    buttons: [...best.buttons, cancel],
    layout: best.layout.name,
  };
}
