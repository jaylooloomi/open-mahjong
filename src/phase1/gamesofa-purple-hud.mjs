const cyan = (r, g, b) => g > 120 && b > 120 && r < Math.min(g, b) * 0.74;
const dark = (r, g, b) => r < 70 && g < 85 && b < 100;
const red = (r, g, b) => r > 170 && r > g + 95 && r > b + 95;
const gold = (r, g, b) => r > 178 && g > 114 && g > b + 75 && r > g;
const directions = Array.from({ length: 16 }, (_, index) => [Math.cos(index * Math.PI / 8), Math.sin(index * Math.PI / 8)]);
const clocks = [
  ['bottom', 473, 246, 378], ['left', 245, 212, 282],
  ['top', 473, 155, 216], ['right', 703, 212, 282],
];

export function readGamesofaPurpleWall(frame, matchDigit) {
  if (![650, 654, 687].every(x => frame.pixel(x, 12, dark))) return null;
  const runs = [];
  let left = null;
  for (let x = 651; x <= 688; x++) {
    let bright = 0;
    for (let y = 13; y <= 41; y++) bright += Number(frame.pixel(x, y, cyan));
    if (x !== 688 && bright >= 2) left ??= x;
    else if (left !== null) {
      runs.push([left, 13, x - left, 29]);
      left = null;
    }
  }
  if (runs.length === 0 || runs.length > 2 || runs.some(([, , width]) => width < 4 || width > 16)) return null;
  const digits = runs.map(bounds => matchDigit(frame, bounds, 'cyan'));
  if (digits.some(digit => typeof digit !== 'string' || !/^\d$/u.test(digit))) return null;
  const count = Number(digits.join(''));
  return count <= 80 ? count : null;
}

function clockScore(frame, x, y) {
  if (!frame.pixel(x + 17, y, red) || !frame.pixel(x - 17, y, red)) return 0;
  let inner = 0;
  let outer = 0;
  for (const [dx, dy] of directions) {
    inner += Number(frame.pixel(x + dx * 21, y + dy * 21, red));
    outer += Number([27, 29, 31].some(radius => frame.pixel(x + dx * radius, y + dy * radius, gold)));
  }
  return inner >= 13 && outer >= 12 ? inner + outer : 0;
}

export function readGamesofaPurpleClock(frame, matchDigit) {
  const found = [];
  for (const [position, center, firstRow, lastRow] of clocks) {
    let best = null;
    for (let y = firstRow; y <= lastRow; y += 2) {
      for (let x = center - 9; x <= center + 9; x += 2) {
        const score = clockScore(frame, x, y);
        if (score > (best?.score ?? 0)) best = { x, y, score };
      }
    }
    if (best) found.push({ position, ...best });
  }
  if (found.length !== 1) return { activeSeat: null, countdownSeconds: null };
  const { position, x, y } = found[0];
  const digit = matchDigit(frame, [x - 15, y - 19, 31, 38], 'white');
  return { activeSeat: position,
    countdownSeconds: typeof digit === 'string' && /^\d$/u.test(digit) ? Number(digit) : null };
}
