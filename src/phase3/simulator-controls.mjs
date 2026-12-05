import { controlGlyphs } from './simulator-control-glyphs.mjs';

const boardPixels = 784;
const rims = new Set([0x173b32, 0x1a2a45, 0x327832]);
const activeFill = 0xf9e7be;
const disabledFill = 0x423b36;
const readyFill = 0x25390d;
const cancelFill = 0x5b420e;
const menuPrimary = 0xf4d496;
const menuSecondary = 0x243632;
const modalFill = 0x1b292b;
const buttonColors = new Set([activeFill, disabledFill, readyFill, cancelFill, menuPrimary, menuSecondary]);
const glyphWidth = 28;
const glyphHeight = 14;
const glyphSize = glyphWidth * glyphHeight;

function rgbFrame(frame) {
  const rgb = frame?.rgb ?? frame?.data;
  if (!Number.isInteger(frame?.width) || !Number.isInteger(frame?.height) ||
      frame.width < 1 || frame.height < 1 || rgb?.length !== frame.width * frame.height * 3) return null;
  return rgb;
}

function pixel(rgb, index) {
  const offset = 3 * index;
  return (rgb[offset] << 16) | (rgb[offset + 1] << 8) | rgb[offset + 2];
}

function compatibleBounds(frame, board) {
  return [board?.x, board?.y, board?.width, board?.height].every(Number.isInteger) &&
    board.x >= 0 && board.y >= 0 && board.width >= 470 && board.width <= 1570 &&
    Math.abs(board.height - board.width) <= 3 &&
    board.x + board.width <= frame.width && board.y + board.height <= frame.height;
}

export function confirmsSimulatorBoardRim(frame, board) {
  const rgb = rgbFrame(frame);
  if (!rgb || !compatibleBounds(frame, board)) return false;
  const { x, y, width, height } = board;
  const inset = Math.max(3, Math.round(width * .008));
  const points = [.18, .32, .5, .68, .82].map(fraction => Math.round(width * fraction));
  const sides = [
    points.map(offset => [x + offset, y + inset]),
    points.map(offset => [x + offset, y + height - 1 - inset]),
    points.map(offset => [x + inset, y + offset]),
    points.map(offset => [x + width - 1 - inset, y + offset]),
  ];
  return sides.filter(side => side.filter(([sx, sy]) => rims.has(pixel(rgb, sy * frame.width + sx))).length >= 4).length >= 3;
}

/**
 * Find the square playing surface from its solid outer rim. The regular local
 * game has no calibration marks, and no window title or page data is needed.
 */
export function locateSimulatorBoard(frame) {
  const rgb = rgbFrame(frame);
  if (!rgb || frame.width < 470 || frame.height < 470) return null;
  const proposals = new Map();
  for (let y = 0; y < frame.height; y += 12) {
    const bands = [];
    for (let x = 0; x < frame.width;) {
      const start = x;
      const color = pixel(rgb, y * frame.width + x++);
      if (!rims.has(color)) continue;
      while (x < frame.width && pixel(rgb, y * frame.width + x) === color) x++;
      if (x - start >= 14) bands.push({ start, end: x, color });
    }
    for (const left of bands) {
      for (const right of bands) {
        const width = right.end - left.start;
        const scale = width / boardPixels;
        if (width < 470 || width > 1570 || left.color !== right.color || right.start <= left.end ||
            left.end - left.start < 19 * scale || right.end - right.start < 19 * scale ||
            left.end - left.start > 85 * scale || right.end - right.start > 85 * scale) continue;
        const key = [left.start, width, left.color].join(',');
        const proposal = proposals.get(key) ?? { x: left.start, width, color: left.color, rows: [] };
        proposal.rows.push(y);
        proposals.set(key, proposal);
      }
    }
  }
  const boards = [];
  for (const { x, width, color, rows } of proposals.values()) {
    if (rows.length < 2) continue;
    const scale = width / boardPixels;
    const left = x + Math.max(2, Math.round(5 * scale));
    const right = x + width - Math.max(3, Math.round(6 * scale));
    const edge = y => y >= 0 && y < frame.height &&
      pixel(rgb, y * frame.width + left) === color && pixel(rgb, y * frame.width + right) === color;
    let first = rows.find(edge);
    let last = rows.findLast(edge);
    if (first === undefined || last === undefined) continue;
    // A flower row can interrupt one side of the rim without changing the
    // table boundary. Look past up to one tile-height of interrupted rim.
    const rimGap = Math.ceil(40 * scale);
    const trace = (start, step) => {
      let end = start;
      for (let y = start + step; y >= 0 && y < frame.height && Math.abs(y - end) <= rimGap; y += step) {
        if (edge(y)) end = y;
      }
      return end;
    };
    first = trace(first, -1);
    last = trace(last, 1);
    const y = Math.round((first + last + 1 - width) / 2);
    const board = { x, y, width, height: width };
    if (!compatibleBounds(frame, board) || Math.abs(last - first + 1 - width) > 18 * scale) continue;
    const sideSamples = [0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8].filter(at => edge(y + Math.round(at * width))).length;
    if (sideSamples < 6) continue;
    boards.push(board);
  }
  if (!boards.length) return null;
  boards.sort((a, b) => b.width - a.width);
  const [first, ...other] = boards;
  const centerOffset = (board, axis) => Math.abs(board[axis] + board.width / 2 - (first[axis] + first.width / 2));
  if (other.some(board => centerOffset(board, 'x') > first.width * 0.06 || centerOffset(board, 'y') > first.width * 0.06)) return null;
  return first;
}

function localPixels(frame, rgb, board) {
  const pixels = new Uint32Array(boardPixels * boardPixels);
  const scale = board.width / boardPixels;
  for (let y = 0; y < boardPixels; y++) {
    const offset = (board.y + Math.min(board.height - 1, Math.floor((y + 0.5) * scale))) * frame.width + board.x;
    for (let x = 0; x < boardPixels; x++) {
      pixels[y * boardPixels + x] = pixel(rgb, offset + Math.floor((x + 0.5) * scale));
    }
  }
  return pixels;
}

function extractButtons(pixels) {
  const w = boardPixels;
  const visited = new Uint8Array(pixels.length);
  const stack = new Int32Array(pixels.length);
  const buttons = [];
  let modalSamples = 0;
  for (let y = 100; y < 708; y++) {
    for (let x = 64; x < w - 64; x++) {
      const index = y * w + x;
      const color = pixels[index];
      if ((x % 8 === 0) && (y % 8 === 0) && color === modalFill) modalSamples++;
      if (visited[index] || !buttonColors.has(color)) continue;
      let count = 1;
      let size = 0;
      let minX = x;
      let minY = y;
      let maxX = x;
      let maxY = y;
      stack[0] = index;
      visited[index] = 1;
      const add = next => {
        if (!visited[next] && pixels[next] === color) {
          visited[next] = 1;
          stack[count++] = next;
        }
      };
      while (count) {
        const point = stack[--count];
        const row = Math.floor(point / w);
        const column = point - row * w;
        size++;
        minX = Math.min(minX, column);
        maxX = Math.max(maxX, column);
        minY = Math.min(minY, row);
        maxY = Math.max(maxY, row);
        if (column > 0) add(point - 1);
        if (column < w - 1) add(point + 1);
        if (row > 0) add(point - w);
        if (row < w - 1) add(point + w);
      }
      const width = maxX - minX + 1;
      const height = maxY - minY + 1;
      if (width < 24 || width > 660 || height < 22 || height > 52 || size / (width * height) < 0.66) continue;
      buttons.push({ x: minX, y: minY, width, height, color });
    }
  }
  return { buttons, covered: modalSamples >= 200 };
}

const inkColors = new Map([
  [activeFill, [0x241903, 0x842619]], [disabledFill, [0xb2a89f]],
  [readyFill, [0xfff4c8]], [cancelFill, [0xfff4c8]],
  [menuPrimary, [0x25271d]], [menuSecondary, [0xfaf5e9]],
]);

function rgbDistance(a, b) {
  return Math.abs((a >>> 16) - (b >>> 16)) + Math.abs(((a >>> 8) & 255) - ((b >>> 8) & 255)) + Math.abs((a & 255) - (b & 255));
}

// Used by the calibration test to derive compact signatures from lossless
// screenshots of the local buttons. Origins and bounds are already normalized.
export function controlGlyphSignature(pixels, bounds) {
  const { x, y, width, height, color } = bounds;
  const inks = inkColors.get(color);
  if (!inks) return null;
  const foreground = inks.map(ink => [ink, rgbDistance(color, ink) * 0.53]);
  let xMin = x + width;
  let xMax = -1;
  let yMin = y + height;
  let yMax = -1;
  const ink = new Uint8Array(width * height);
  for (let row = 3; row < height - 3; row++) {
    for (let col = 4; col < width - 4; col++) {
      const at = pixels[(y + row) * boardPixels + x + col];
      if (!foreground.some(([ink, threshold]) => rgbDistance(at, ink) <= threshold)) continue;
      ink[row * width + col] = 1;
      xMin = Math.min(xMin, col);
      xMax = Math.max(xMax, col);
      yMin = Math.min(yMin, row);
      yMax = Math.max(yMax, row);
    }
  }
  const inkWidth = xMax - xMin + 1;
  const inkHeight = yMax - yMin + 1;
  if (inkWidth < 6 || inkHeight < 7 || inkHeight > 22 || inkWidth > 220) return null;
  const signature = new Uint8Array(glyphSize);
  for (let row = 0; row < glyphHeight; row++) {
    for (let col = 0; col < glyphWidth; col++) {
      const left = xMin + Math.floor(col * inkWidth / glyphWidth);
      const right = xMin + Math.ceil((col + 1) * inkWidth / glyphWidth);
      const top = yMin + Math.floor(row * inkHeight / glyphHeight);
      const bottom = yMin + Math.ceil((row + 1) * inkHeight / glyphHeight);
      let black = 0;
      for (let yy = top; yy < bottom; yy++) {
        for (let xx = left; xx < right; xx++) black += ink[yy * width + xx];
      }
      signature[row * glyphWidth + col] = Math.round(255 * black / ((right - left) * (bottom - top)));
    }
  }
  return { width: inkWidth, height: inkHeight, signature };
}

function glyphError(reference, observed) {
  const differences = Int16Array.from(reference, (value, index) => value - observed[index]);
  const raw = differences.reduce((sum, difference) => sum + Math.abs(difference), 0) / (255 * glyphSize);
  let pooled = 0;
  for (let y = 1; y < glyphHeight - 1; y++) {
    for (let x = 1; x < glyphWidth - 1; x++) {
      let sum = 0;
      for (let yy = y - 1; yy <= y + 1; yy++) {
        for (let xx = x - 1; xx <= x + 1; xx++) sum += differences[yy * glyphWidth + xx];
      }
      pooled += Math.abs(sum);
    }
  }
  // Nearby samples compensate for subpixel font placement when Windows
  // captures the same Chinese glyph at a different device scale.
  const smoothed = pooled / (9 * 255 * (glyphWidth - 2) * (glyphHeight - 2));
  return (raw + smoothed) / 2;
}

function classify(pixels, bounds, allowed, { maxError = 0.22, minGap = 0.024 } = {}) {
  const glyph = controlGlyphSignature(pixels, bounds);
  if (!glyph) return null;
  const candidates = new Map();
  for (const [label, width, height, reference] of controlGlyphs) {
    if (!allowed.includes(label) || Math.abs(glyph.height - height) > 5 ||
        Math.abs(glyph.width - width) > Math.max(6, width * 0.2)) continue;
    const loss = glyphError(reference, glyph.signature);
    candidates.set(label, Math.min(candidates.get(label) ?? 1, loss));
  }
  const [first, second] = [...candidates].sort((a, b) => a[1] - b[1]);
  if (!first || first[1] > maxError || second && second[1] - first[1] < minGap) return null;
  return { label: first[0], confidence: Math.round((1 - first[1]) * 100) / 100 };
}

const textActions = new Map([
  ['我要打麻將！', 'play'], ['看電腦自動打', 'watch'], ['遊戲設定', 'settings'], ['外觀主題', 'theme'],
  ['開始', 'start'], ['吃', 'chi'], ['碰', 'peng'], ['槓', 'kong'], ['胡', 'hu'],
  ['自摸', 'hu'], ['胡了！', 'hu'], ['我胡了', 'hu'], ['過', 'pass'], ['不，我還能更大...', 'pass'], ['取消', 'back'],
  ['聽牌', 'ting'], ['取消聽牌', 'cancel-ting'], ['打牌', 'confirm-discard'], ['返回', 'back'], ['打下一局', 'next-round'],
]);
const mainMenu = ['我要打麻將！', '看電腦自動打', '遊戲設定', '外觀主題'];
const calls = ['吃', '碰', '槓', '胡', '過'];
const readyLabels = ['聽牌', '取消聽牌', '打牌', '槓'];
const kongVariant = /^(?:暗槓|補槓) /u;
const lowerLabels = ['開始', '打下一局', '胡', '自摸', '胡了！', '我胡了', '過', '不，我還能更大...', '取消', '返回', '對子',
  '聽牌', '取消聽牌', '打牌', ...calls,
  ...new Set(controlGlyphs.map(([label]) => label).filter(label => /^\d{3}[萬條筒]$/u.test(label) || kongVariant.test(label)))];

function clearButtonPoint(pixels, { x, y, width, height, color }) {
  const atX = x + Math.floor(width / 2);
  // The lower solid area is away from antialiased labels and rounded corners.
  const atY = y + height - 5;
  for (let row = atY - 2; row <= atY + 2; row++) {
    for (let col = atX - 2; col <= atX + 2; col++) {
      if (pixels[row * boardPixels + col] !== color) return null;
    }
  }
  return { x: atX, y: atY };
}

function outputControl(pixels, board, bounds, match) {
  const scale = board.width / boardPixels;
  const x = board.x + Math.round(bounds.x * scale);
  const y = board.y + Math.round(bounds.y * scale);
  const width = Math.round((bounds.x + bounds.width) * scale) - (x - board.x);
  const height = Math.round((bounds.y + bounds.height) * scale) - (y - board.y);
  const hit = match && bounds.color !== disabledFill ? clearButtonPoint(pixels, bounds) : null;
  const state = bounds.color === disabledFill ? 'disabled' : hit ? 'enabled' : 'unknown';
  return {
    action: match ? textActions.get(match.label) ?? 'claim-variant' : 'unknown',
    label: match?.label ?? null,
    state,
    confidence: match?.confidence ?? null,
    bounds: { x, y, width, height },
    clickPoint: hit ? { x: board.x + Math.round(hit.x * scale), y: board.y + Math.round(hit.y * scale) } : null,
  };
}

function validMenu(boxes) {
  return boxes.length === 4 && boxes.every((box, index) => box.width >= 305 && box.width <= 340 &&
    box.height >= 33 && box.height <= 45 && Math.abs(box.x - boxes[0].x) <= 2 &&
    box.color === (index === 0 ? menuPrimary : menuSecondary) &&
    (!index || Math.abs(box.y - boxes[index - 1].y - (index === 2 ? 86 : 50)) <= 6));
}

function menuBoxes(buttons) {
  const rows = [];
  for (const box of buttons.filter(b => b.color === menuPrimary || b.color === menuSecondary)
    .sort((a, b) => a.y - b.y || a.x - b.x)) {
    const row = rows.at(-1);
    const gap = row ? box.x - row.x - row.width : Infinity;
    if (row?.color === menuSecondary && box.color === menuSecondary && row.y === box.y &&
        row.height === box.height && gap >= 0 && gap <= 75 && box.x + box.width - row.x <= 340) {
      row.width = box.x + box.width - row.x;
      row.interrupted = true;
    } else rows.push({ ...box });
  }
  return rows;
}

function stableClaimRow(boxes) {
  return boxes.length === 5 && boxes.every((box, index) => box.width >= 36 && box.width <= 46 &&
    box.height >= 29 && box.height <= 41 && Math.abs(box.y - boxes[0].y) <= 2 &&
    (!index || Math.abs(box.x - boxes[index - 1].x - 48) <= 5));
}

/**
 * Read the standard local simulator's rendered buttons. Bounds are conservative
 * fill rectangles in capture coordinates. Unsupported or ambiguous contents
 * never produce a click point.
 */
export function locateSimulatorControls(frame, { board: selected } = {}) {
  const rgb = rgbFrame(frame);
  if (!rgb) return { family: 'unknown', board: null, controls: [] };
  const board = selected ?? locateSimulatorBoard(frame);
  if (!compatibleBounds(frame, board)) return { family: 'unknown', board: null, controls: [] };
  const pixels = localPixels(frame, rgb, board);
  const { buttons, covered } = extractButtons(pixels);
  const menu = menuBoxes(buttons);
  if (validMenu(menu)) {
    const controls = menu.map((bounds, i) => outputControl(pixels, board, bounds,
      bounds.interrupted ? null : classify(pixels, bounds, [mainMenu[i]])));
    // A cursor can obscure a secondary label while all four button shapes
    // still identify the lobby. Keep the obscured control unclickable.
    if (controls.every(control => control.state === 'enabled') ||
        covered && controls[0].state === 'enabled' && controls.filter(control => control.label).length >= 3)
      return { family: 'menu', board, controls };
  }
  if (covered) return { family: 'obscured', board, controls: [] };

  const lit = buttons.filter(b => b.color === activeFill || b.color === disabledFill);
  const settlement = lit.filter(b => b.color === activeFill && b.width >= 395 && b.y >= 380);
  if (settlement.length === 1) {
    const match = classify(pixels, settlement[0], ['打下一局']);
    if (match) return { family: 'settlement', board, controls: [outputControl(pixels, board, settlement[0], match)] };
  }
  const row = lit.filter(b => b.y >= 570 && b.y + b.height <= 674 && b.width <= 240).sort((a, b) => a.x - b.x);
  if (stableClaimRow(row)) {
    const controls = row.map((bounds, i) => {
      // A complete row gives a second independent check on the action. Allow
      // more raster variation only when the best glyph is unambiguously the
      // action at this position.
      const glyph = classify(pixels, bounds, calls, { maxError: 0.27, minGap: 0.055 });
      const match = glyph?.label === calls[i] ? glyph : null;
      const control = outputControl(pixels, board, bounds, match);
      return match || bounds.color !== disabledFill ? control : { ...control, action: textActions.get(calls[i]), label: calls[i] };
    });
    if (controls.at(-1).state === 'enabled') return { family: 'claim', board, controls };
  }
  if (row.length && row.every(box => Math.abs(box.y - row[0].y) <= 7)) {
    const controls = row.map(bounds => outputControl(pixels, board, bounds, classify(pixels, bounds, lowerLabels)));
    const names = controls.map(control => control.action);
    if (controls.length === 1 && names[0] === 'start') return { family: 'start', board, controls };
    if (controls.length === 1 && names[0] === 'next-round') return { family: 'settlement', board, controls };
    if (controls.length === 1 && ['ting', 'cancel-ting', 'confirm-discard'].includes(names[0])) {
      return { family: 'table', board, controls };
    }
    if (names.includes('back') && (names.includes('pass') || controls.some(control => kongVariant.test(control.label ?? '')))) {
      return { family: 'variants', board, controls: controls.map(control => control.action === 'peng'
        ? { ...control, action: 'claim-variant' } : control) };
    }
    const selfDrawDeclaration = controls.length === 2 && controls.some(control => control.label === '自摸') &&
      controls.some(control => control.label === '取消');
    if (selfDrawDeclaration || names.includes('hu') && names.includes('pass')) return { family: 'win-choice', board, controls };
    return { family: 'unknown', board, controls: [] };
  }
  const ready = buttons.filter(b => (b.color === readyFill || b.color === cancelFill) &&
    b.y >= 590 && b.y + b.height <= 681 && b.width <= 90);
  const controls = ready.map(bounds => outputControl(pixels, board, bounds, classify(pixels, bounds, readyLabels)));
  return { family: 'table', board, controls };
}
