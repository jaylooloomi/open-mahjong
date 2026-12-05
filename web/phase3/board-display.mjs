const unknown = '未知';
const seats = new Map([['left', '左家'], ['top', '對家'], ['right', '右家'], ['bottom', '我']]);
const downstreamSeat = direction => direction === 'clockwise' ? 'left' : 'right';
const honors = { E: '東風', S: '南風', W: '西風', N: '北風', C: '紅中', F: '發財', P: '白板' };
const suits = { m: '萬', p: '筒', s: '條' };
const honorFaces = { E: 0x1f000, S: 0x1f001, W: 0x1f002, N: 0x1f003, C: 0x1f004, F: 0x1f005, P: 0x1f006 };
const suitFaces = { m: 0x1f007, s: 0x1f010, p: 0x1f019 };
const honorColumns = { E: 0, S: 1, W: 2, N: 3, F: 5, C: 6, P: 7 };
const suitRows = { s: 0, m: 1, p: 2 };
const ranksByDiscard = ['1', '12', '123', '12347', '23578', '36789', '789', '89', '9'];
const pressureRanks = ['', '1', '12', '123', '2378', '789', '89', '9', ''];

export function publicEdgeMarks(counts) {
  const marked = new Set();
  for (const suit of Object.keys(suits)) {
    for (const [outer, adjacent, inner] of [[1, 2, 3], [9, 8, 7]]) {
      if ((counts.get(inner + suit) === 3 || counts.get(adjacent + suit) === 3)
          && counts.get(outer + suit) > 0) marked.add(outer + suit);
      if (counts.get(inner + suit) === 3 && counts.get(adjacent + suit) > 0)
        marked.add(adjacent + suit);
    }
  }

  return marked;
}

export function remainingSuitLines(tiles) {
  const available = new Set(tiles);
  return Object.keys(suits).flatMap(suit =>
    ['147', '258', '369'].map(ranks =>
      [...ranks].map(rank => rank + suit).filter(tile => available.has(tile)))
      .filter(line => line.length).sort((left, right) => left[0].localeCompare(right[0]))
  );
}

export const practiceOverlayDefaultPositions = Object.freeze({
  left: Object.freeze([0.14979735494880547, 0.233122]),
  top: Object.freeze([0.3839285714285714, 0.17363481228668942]),
  right: Object.freeze([0.617454138225256, 0.233122]),
  bottom: Object.freeze([0.3839285714285714, 0.28775510204081634]),
});

export const practiceOverlayWidth = 182 / 784;
export const practiceOverlayHeight = 88 / 784;

export function fitPracticeOverlayPosition(x, y) {
  const width = practiceOverlayWidth;
  const height = practiceOverlayHeight;
  const left = Math.max(.11, Math.min(.89 - width, x));
  let top = Math.max(.11, Math.min(.89 - height, y));
  const aboveRiver = .40 - height;
  if (top > aboveRiver && top < .72) {
    top = top - aboveRiver <= .72 - top ? aboveRiver : .72;
  }
  return [left, top];
}

export function findFreePracticeOverlayPosition(x, y, occupied) {
  const [left, top] = fitPracticeOverlayPosition(x, y);
  const width = practiceOverlayWidth;
  const height = practiceOverlayHeight;
  const xs = [left, .11, .89 - width, ...occupied.flatMap(([otherX]) => [otherX - width, otherX + width])];
  const ys = [top, .11, .40 - height, .72, .89 - height,
    ...occupied.flatMap(([, otherY]) => [otherY - height, otherY + height])];
  let best;
  let distance = Infinity;
  for (const candidateX of xs) {
    for (const candidateY of ys) {
      const [nextX, nextY] = fitPracticeOverlayPosition(candidateX, candidateY);
      if (occupied.some(([otherX, otherY]) =>
        Math.abs(nextX - otherX) < width - 1e-9 && Math.abs(nextY - otherY) < height - 1e-9)) continue;
      const nextDistance = (nextX - left) ** 2 + (nextY - top) ** 2;
      if (nextDistance >= distance) continue;
      best = [nextX, nextY];
      distance = nextDistance;
    }
  }
  return best;
}

export function practiceSuitLineSummaries(model) {
  const seats = model.seats ?? [];
  const byPosition = new Map(seats.map(seat => [seat.position, seat]));
  const counts = Array.isArray(model.publicTileCounts) ? new Map(model.publicTileCounts)
    : publicTileCounts(model.visibleRiverFaces, seats);
  const publicTiles = publicThreeTiles(model.visibleRiverFaces, seats, counts);
  const edge = publicEdgeMarks(counts);
  const ownKongs = new Set((byPosition.get('bottom')?.activity ?? []).filter(entry =>
    entry.kind === 'kong' && entry.kongKind === 'concealed' && entry.tiles?.length === 4 &&
    entry.tiles[0] && entry.tiles.every(tile => tile === entry.tiles[0])).map(entry => entry.tiles[0]));
  const downstream = downstreamSeat(model.turnDirection);
  const upstream = downstream === 'right' ? 'left' : 'right';
  return [[downstream, '下家'], ['top', '對家'], [upstream, '上家'], ['bottom', '自己']]
    .map(([position, name]) => {
      const entries = byPosition.get(position)?.activity ?? [];
      const confirmed = new Set(entries.filter(entry => entry.kind === 'discard').flatMap(entry => entry.tiles ?? []));
      const previous = model.roundId === 'round-1' ? model.previousDiscards?.[position] ?? [] : [];
      const thrown = new Set([...confirmed, ...previous.filter(entry => entry.kind === 'discard').flatMap(entry => entry.tiles ?? [])]);
      const passed = new Set(entries.filter(entry => entry.kind === 'pass').flatMap(entry => entry.tiles ?? []));
      const sandwich = sandwichInference(confirmed, publicTiles);
      const projected = discardInference(thrown);
      const passLine = passLineInference(confirmed, passed, [...sandwich, ...edge], publicTiles);
      const excluded = new Set([...projected, ...passed, ...publicTiles, ...sandwich, ...edge, ...passLine, ...ownKongs]);
      const available = Object.keys(suits).flatMap(suit => [...'123456789'].map(rank => rank + suit))
        .filter(tile => !excluded.has(tile));
      return { position, name, lines: remainingSuitLines(available) };
    });
}

export function practiceTileMarks(model) {
  const tableSeats = model.seats ?? [];
  const bySeat = new Map(tableSeats.map(seat => [seat.position, seat]));
  const downstream = downstreamSeat(model.turnDirection);
  const upstream = downstream === 'right' ? 'left' : 'right';
  const visibleCounts = Array.isArray(model.publicTileCounts)
    ? new Map(model.publicTileCounts) : publicTileCounts(model.visibleRiverFaces, tableSeats);
  const publicHonors = new Map();
  const sharedMarks = new Set();
  const exposedHonors = new Set();
  const publicTiles = publicThreeTiles(model.visibleRiverFaces, tableSeats, visibleCounts);
  const exactlyThree = new Set([...publicTiles].filter(tile => visibleCounts.get(tile) === 3));
  const exhausted = new Set([...visibleCounts].filter(([, count]) => count === 4).map(([tile]) => tile));
  for (const position of [downstream, 'top', upstream, 'bottom']) {
    for (const entry of array(bySeat.get(position)?.activity)) {
      const tile = entry?.tiles?.[0];
      if (!['E', 'S', 'W', 'N', 'C', 'F', 'P'].includes(tile)) continue;
      if (entry.kind === 'discard') {
        publicHonors.set(tile, (publicHonors.get(tile) ?? 0) + 1);
      }
    if (entry.kind === 'peng' && entry.tiles.length === 3 && entry.tiles.every(face => face === tile)) exposedHonors.add(tile);
    }
  }
  for (const [tile, count] of publicHonors) if (count >= 2) sharedMarks.add(tile);
  const publicEdge = Array.isArray(model.publicTileCounts) ? publicEdgeMarks(visibleCounts) : new Set();
  const ownConcealedKongs = new Set(array(bySeat.get('bottom')?.activity).filter(entry =>
    entry.kind === 'kong' && entry.kongKind === 'concealed' && entry.tiles?.length === 4 &&
    entry.tiles[0] && entry.tiles.every(tile => tile === entry.tiles[0])).map(entry => entry.tiles[0]));
  const allTiles = [...Object.keys(suits).flatMap(suit => [...'123456789'].map(rank => rank + suit)), 'E', 'S', 'W', 'N', 'C', 'F', 'P'];
  return Object.fromEntries([downstream, 'top', upstream, 'bottom'].map(position => {
    const entries = array(bySeat.get(position ?? 'bottom')?.activity)
      .filter(entry => entry && ['discard', 'chi', 'peng', 'kong', 'pass'].includes(entry.kind));
    const previous = model.roundId === 'round-1' ? array(model.previousDiscards?.[position ?? 'bottom']) : [];
    const ordered = [...previous, ...entries];
    const thrown = new Set(ordered.filter(entry => entry.kind === 'discard').flatMap(entry => array(entry.tiles)));
    const passed = new Set(entries.filter(entry => entry.kind === 'pass').flatMap(entry => array(entry.tiles)));
    const eaten = new Set(entries.filter(entry => entry.kind === 'chi').flatMap(entry => array(entry.tiles)));
    const confirmedDiscards = new Set(entries.filter(entry => entry.kind === 'discard').flatMap(entry => array(entry.tiles)));
    const sandwiched = sandwichInference(confirmedDiscards, publicTiles);
    const passedLine = passLineInference(confirmedDiscards, passed, [...sandwiched, ...publicEdge], publicTiles);
    const pressured = new Set();
    const marked = discardInference(thrown, sharedMarks, pressured);
    return [position, Object.fromEntries(allTiles.map(tile => {
      const discarded = thrown.has(tile);
      const pressure = pressured.has(tile);
      const exposed = exposedHonors.has(tile);
      const sharedDiscard = sharedMarks.has(tile);
      const sandwich = sandwiched.has(tile);
      const edge = publicEdge.has(tile);
      const ownKong = ownConcealedKongs.has(tile);
      const allVisible = exhausted.has(tile) || ownKong;
      const countMark = ownKong ? '4' : discarded ? null : allVisible ? '4' : exactlyThree.has(tile) ? '3' : null;
      const darkened = discarded || pressure || sandwich || edge || allVisible || exactlyThree.has(tile) || exposed || sharedDiscard;
      const inferred = (marked.has(tile) || passedLine.has(tile)) && !darkened;
      const crossed = passed.has(tile);
      const highlighted = eaten.has(tile);
      return [tile, { discarded, pressure, exposed, sharedDiscard, sandwich, edge, ownKong, allVisible, countMark, darkened, inferred, crossed, highlighted, passedLine: passedLine.has(tile) }];
    }))];
  }));
}

export function highestOpponentLineEstimate(tile, opponentLines) {
  if (!tile) return null;
  const estimates = opponentLines.filter(lines => lines.some(line => line.includes(tile)))
    .map(lines => Math.round(100 / lines.length));
  return Math.max(0, ...estimates);
}

export const suspectedTenpaiLabel = '疑似听牌';

export function showsSuspectedTenpai(lines) {
  return lines.length > 0 && 100 / lines.length >= 25;
}

export function discardInference(thrown, sharedMarks = [], pressured = new Set()) {
  const marked = new Set([...thrown, ...sharedMarks]);
  for (const tile of thrown) {
    const match = /^([1-9])([mps])$/.exec(tile);
    if (!match) continue;
    const [, rank, suit] = match;
    for (const projected of ranksByDiscard[Number(rank) - 1]) marked.add(projected + suit);
    for (const projected of pressureRanks[Number(rank) - 1]) pressured.add(projected + suit);
    const lower = Number(rank);
    if (lower <= 3 && thrown.has((lower + 6) + suit)) marked.add((lower + 3) + suit);
  }
  return marked;
}

export function publicTileCounts(river, seats) {
  const counts = new Map();
  const publicMelds = seats.flatMap(seat => {
    const concealed = new Set((seat?.activity ?? [])
      .filter(entry => entry.kongKind === 'concealed').map(entry => entry.tiles[0]));
    return (seat?.melds ?? []).filter(group => !(group.length === 4 && concealed.has(group[0]))).flat();
  });
  const visible = [...(river ?? []), ...publicMelds];
  for (const tile of visible) {
    if (/^(?:[1-9][mps]|[ESWNCFP])$/u.test(tile)) counts.set(tile, (counts.get(tile) ?? 0) + 1);
  }
  return counts;
}

export function publicThreeTiles(river, seats, counts = publicTileCounts(river, seats)) {
  return new Set([...counts].filter(([, count]) => count >= 3 && count <= 4).map(([tile]) => tile));
}

export function sandwichInference(discards, publicTiles = new Set()) {
  const marked = new Set();
  for (const tile of publicTiles) {
    const rank = Number(tile[0]);
    const suit = tile[1];
    if (!suits[suit]) continue;
    for (const [edge, step] of [[1, 1], [9, -1]]) {
      const distance = Math.abs(rank - edge);
      if (distance < 1 || distance > 4) continue;
      const segment = Array.from({ length: distance }, (_, index) => edge + step * index);
      if (segment.some(face => Math.abs(face - rank) <= 3 && discards.has(face + suit))) {
        for (const face of segment) marked.add(face + suit);
      }
    }
  }
  for (const suit of Object.keys(suits)) {
    for (let lower = 1; lower <= 7; lower++) {
      for (let upper = lower + 2; upper <= Math.min(9, lower + 6); upper++) {
        const low = lower + suit;
        const high = upper + suit;
        const gap = upper - lower - 1;
        const hasDiscardEndpoint = discards.has(low) && (discards.has(high) || publicTiles.has(high)) ||
          publicTiles.has(low) && discards.has(high);
        if (!hasDiscardEndpoint) {
          if (gap <= 3 && publicTiles.has(low) && publicTiles.has(high)) {
            marked.add((lower + 1) + suit);
            marked.add((upper - 1) + suit);
          }
          continue;
        }
        const inset = gap <= 3 ? 1 : gap - 2;
        for (let middle = lower + inset; middle <= upper - inset; middle++) marked.add(middle + suit);
      }
    }
  }
  return marked;
}

export function passLineInference(discards, passed, otherBlackTiles = [], publicEndpoints = []) {
  const marked = new Set();
  const pressed = new Set();
  discardInference(discards, [], pressed);
  const blackTiles = new Set([...discards, ...pressed, ...otherBlackTiles, ...publicEndpoints]);
  const excluded = new Set([...blackTiles, ...passed]);
  const endpoints = [...new Set([...discards, ...publicEndpoints])].filter(tile => /^[1-9][mps]$/u.test(tile));
  for (const tile of passed) {
    if (!/^[1-9][mps]$/u.test(tile)) continue;
    const rank = Number(tile[0]);
    for (const endpoint of endpoints) {
      if (endpoint[1] !== tile[1] || !discards.has(endpoint) && blackTiles.has(tile)) continue;
      const edge = Number(endpoint[0]);
      const low = Math.min(rank, edge);
      const high = Math.max(rank, edge);
      if (high - low > 6) continue;
      for (let other = low + 1; other < high; other++) {
        const candidate = other + tile[1];
        if ((other - rank) % 3 === 0 && !excluded.has(candidate)) marked.add(candidate);
      }
    }
  }
  return marked;
}
const activityKinds = new Map([
  ['discard', ['捨牌', '打']], ['chi', ['吃牌', '吃']], ['peng', ['碰牌', '碰']], ['kong', ['槓牌', '槓']],
  ['pass', ['未吃 · 已看到輪到下家摸牌，前一張留在牌河', '未吃']], ['meld', ['副露', '露']], ['win', ['胡牌', '胡']],
]);
const riskLevels = { low: '低', medium: '中', high: '高', 'very-high': '極高' };
const recommendationKinds = [['balanced', '攻守兼顧'], ['attack', '進攻首選'], ['defense', '防守首選']];
const adviceStates = new Map([
  ['blocked', '擷取暫緩，等待可辨識畫面'],
  ['waiting-table', '等待辨識牌桌'],
  ['waiting-turn', '等待輪到我方出牌'],
  ['waiting-rack', '等待辨識完整手牌'],
  ['waiting-action', '請先完成目前的牌桌動作'],
  ['settlement', '本局已結算'],
  ['expired', '本巡建議已逾時'],
  ['expired-without-advice', '本巡逾時，未取得可用建議'],
  ['unknown', '尚未取得可用建議'],
]);
const lateRoundRemainingTiles = 16;
const minimumWaitGroupProbability = 0.20;
const statuses = {
  waiting: '等待畫面', observing: '擷取中', live: '擷取中', paused: '已暫停', disconnected: '連線中斷',
  stopped: '已停止', replay: '回放', ready: '可出牌', hidden: '未揭露', unavailable: '證據不足',
  'insufficient-evidence': '證據不足', 'evidence-insufficient': '證據不足', 'not-ready': '尚未聽牌',
  'not-tenpai': '尚未聽牌', 'equal-candidates': '分組均分', 'observed-waits': '牌型可證',
  sent: '已送出', confirmed: '已確認', refused: '已拒絕', unconfirmed: '未確認', pending: '等待確認',
  performed: '已送出', simulated: '模擬', observed: '已觀察', unknown,
  table: '牌桌已辨識', settlement: '結算',
};
const callNames = { chi: '吃', pon: '碰', peng: '碰', kong: '槓', hu: '胡' };
const captureStatuses = {
  required: '請先框選牌桌區域。', selecting: '從視窗清單選擇目標，拖曳框選後放開滑鼠。', selected: '已設定牌桌區域。',
  recovering: '正在重新定位牌桌。',
  cancelled: '已取消框選。', failed: '框選未完成，請重試。',
};
const liveCaptureReasons = new Map([
  ['capture-region-reselection-required', '視窗大小或縮放已改變。'],
  ['capture-region-not-on-one-monitor', '請將牌桌完整移到同一個螢幕。'],
  ['capture-region-occluded', '螢幕區域擷取因牌桌被遮住而暫停。請移開遮擋視窗，或在設定切換至 指定視窗。'],
  ['capture-geometry-changed', '視窗正在移動，等待位置穩定。'],
  ['window-not-foreground', '請把牌桌切到前景。'],
]);
const strategyModes = { offense: '偏進攻', defense: '偏防守' };
const inputRefusals = {
  'already-clicked': '這一巡已點牌。', 'click-deadline-passed': '候選畫面已過期，等待新影格。',
  'click-frame-pixels-changed': '目標畫面已變，正在重驗。', 'click-target-not-current': '目標不在前景或位置已變。',
  'window-click-target-unavailable': '目標視窗目前無法接收無障礙點擊。',
  'window-click-not-delivered': '目標視窗未收到無障礙點擊。', 'window-click-unconfirmed': '本巡尚無法確認點擊結果。',
};
const riskEvidence = {
  'passed-win': '有過水證據', 'visible-wait': '符合可確認的牌形等待', 'visible-non-wait': '未列在可確認的牌形等待',
  'visible-blocked-shape': '可見牌數排除成牌形狀', 'declared-and-compatible-shape': '已宣告且可見牌數未排除牌形',
  'reading-discard': '牌河可見同牌',
};

const array = value => Array.isArray(value) ? value : [];
const nonempty = value => typeof value === 'string' && value.trim() ? value.trim() : null;
const statusLabel = status => Object.hasOwn(statuses, status) ? statuses[status] : nonempty(status) ?? unknown;
const numberLabel = value => Number.isFinite(value) ? String(value) : unknown;

function tileLabel(tile) {
  if (Object.hasOwn(honors, tile)) return honors[tile];
  if (typeof tile === 'string' && /^[1-9][mps]$/u.test(tile)) return tile[0] + suits[tile[1]];
  if (typeof tile === 'string' && /^flower-[1-8]$/u.test(tile)) return '花' + tile.at(-1);
  return unknown;
}

function tileFace(tile) {
  if (Object.hasOwn(honorFaces, tile)) return String.fromCodePoint(honorFaces[tile]) + '\uFE0E';
  if (typeof tile === 'string' && /^[1-9][mps]$/u.test(tile)) return String.fromCodePoint(suitFaces[tile[1]] + Number(tile[0]) - 1);
  return null;
}

function tileSprite(tile) {
  if (Object.hasOwn(honorColumns, tile)) return [honorColumns[tile], 3];
  if (typeof tile !== 'string') return null;
  if (/^[1-9][mps]$/u.test(tile)) return [Number(tile[0]) - 1, suitRows[tile[1]]];
  if (/^flower-[1-8]$/u.test(tile)) return [Number(tile.at(-1)) - 1, 4];
  return null;
}

function tileGroup(tiles) {
  const values = array(tiles);
  const first = values[0];
  if (values.length > 1 && typeof first === 'string' && /^[1-9][mps]$/u.test(first) &&
      values.every(tile => typeof tile === 'string' && /^[1-9][mps]$/u.test(tile) && tile[1] === first[1])) {
    return values.map(tile => tile[0]).join('') + suits[first[1]];
  }
  return values.length ? values.map(tileLabel).join('、') : unknown;
}

function recommendations(decision, candidates, kind) {
  const primary = kind === 'overall' ? decision?.recommendedSlotId : decision?.recommendations?.[kind];
  const ids = decision?.recommendationGroups?.[kind] ?? [primary];
  return array(ids).flatMap(id => {
    const candidate = id != null && candidates.find(item => item.slotId === id);
    return candidate ? [candidate] : [];
  });
}

const distinctTiles = candidates => [...new Set(candidates.map(candidate => tileLabel(candidate.tile)))];

function percent(value) {
  if (!Number.isFinite(value) || value < 0 || value > 1) return unknown;
  if (value > 0 && value < 0.001) return '小於 0.1%';
  return (Math.round(value * 1000) / 10).toString() + '%';
}

function timestamp(ms) {
  if (!Number.isFinite(ms) || ms < 0) return unknown;
  const hundredths = Math.floor(ms / 10);
  const two = value => String(value).padStart(2, '0');
  return two(Math.floor(hundredths / 6000)) + ':' + two(Math.floor(hundredths / 100) % 60) + '.' + two(hundredths % 100);
}

export function ownTurnScopeLabel({ startObserved, ownTurns }) {
  if (!startObserved || !Number.isSafeInteger(ownTurns) || ownTurns < 1) return '遊戲巡數未知';
  const stage = ownTurns <= 5 ? '上巡' : ownTurns <= 10 ? '中巡' : '下巡';
  return `本人第 ${ownTurns} 巡（${stage}）`;
}

function scopeLabel(value, unit, pattern) {
  if (Number.isSafeInteger(value) && value >= 0) return '第 ' + value + ' ' + unit;
  const id = nonempty(value);
  const ordinal = id ? pattern.exec(id)?.[1] : null;
  return ordinal !== null && ordinal !== undefined ? '第 ' + ordinal + ' ' + unit : id ?? unit + unknown;
}

function slotLabel(id) {
  const value = nonempty(id);
  const ordinal = value ? /^(?:web-tile-|tile-|slot[- ]?|#)?(\d+)$/iu.exec(value)?.[1] : null;
  return ordinal ? '#' + ordinal : value ?? unknown;
}

function riskLabel(value) {
  const level = Object.hasOwn(riskLevels, value?.level) ? riskLevels[value.level] : null;
  const chance = value?.calibrated === true ? percent(value.probability) : unknown;
  return [level, chance === unknown ? null : chance].filter(Boolean).join(' · ') || unknown;
}

function impactLabel(value) {
  if (typeof value === 'string') return statusLabel(value);
  const likelihood = riskLabel(value);
  const calls = array(value?.possibleCalls).map(call => Object.hasOwn(callNames, call) ? callNames[call] : null).filter(Boolean);
  if (calls.length) return (likelihood === unknown ? '可能' : likelihood + ' · ') + calls.join('／');
  return likelihood;
}

function reasons(candidate) {
  return array(candidate?.reasons).map(nonempty).filter(Boolean).join(' ');
}

function validBounds(bounds, width, height) {
  return Array.isArray(bounds) && bounds.length === 4 && bounds.every(Number.isFinite) &&
    bounds[0] >= 0 && bounds[1] >= 0 && bounds[2] > 0 && bounds[3] > 0 &&
    bounds[0] + bounds[2] <= width && bounds[1] + bounds[3] <= height;
}

function markBounds(bounds, board) {
  if (!board || !validBounds(bounds, board[0] + board[2], board[1] + board[3]) ||
      bounds[0] < board[0] || bounds[1] < board[1]) return null;
  return [(bounds[0] - board[0]) / board[2] * 100, (bounds[1] - board[1]) / board[3] * 100,
    bounds[2] / board[2] * 100, bounds[3] / board[3] * 100];
}

/**
 * Render the live board or a recorded model in the same interface.
 * The host provides the image in the model's capture coordinates.
 */
export function mountBoardDisplay(root, {
  onMode, onAuto, onCapturePaused, onSelectTarget, onClickMode, onOverlay, onStrategyMode, onStrategyStyle,
  onPracticePreference, onPracticeOverlay, onRestartMonitoring, onCaptureMode, onReplayEvent, readOnly = false,
} = {}) {
  const doc = root.ownerDocument;
  const canControlCapture = !readOnly && typeof onCapturePaused === 'function' && typeof onSelectTarget === 'function';
  const canShowWindows = !readOnly && [onClickMode, onOverlay, onStrategyMode, onStrategyStyle].some(handler => typeof handler === 'function');
  root.classList.add('board-display');
  root.innerHTML = `
    <header class="display-header">
      <div><div class="display-brand">Open Mahjong</div><h1>即時牌桌</h1></div>
      <div class="display-controls">
        <div class="display-modes" role="group" aria-label="顯示位置">
          <button type="button" class="display-mode" data-mode-choice="attached">貼牌桌</button>
          <button type="button" class="display-mode" data-mode-choice="side">側邊板</button>
        </div>
        <label class="display-auto"><input type="checkbox" ${readOnly ? '' : 'role="switch" '}data-board-auto> 自動點牌</label>
        ${!readOnly && onPracticeOverlay ? '<label class="display-auto"><input type="checkbox" role="switch" data-practice-overlay disabled> 原遊戲浮標</label>' : ''}
        ${canControlCapture ? `<div class="display-capture-controls" role="group" aria-label="視窗擷取控制" hidden>
          <button type="button" class="display-capture-control" data-capture-pause disabled>暫停擷取</button>
          <button type="button" class="display-capture-control" data-capture-select disabled>重新框選</button>
          ${onRestartMonitoring ? '<button type="button" class="display-capture-control" data-capture-restart disabled>重新開始</button>' : ''}
          ${onCaptureMode ? `<div class="display-modes" role="group" aria-label="擷取方式" data-capture-mode>
            <button type="button" class="display-mode" data-capture-mode-choice="screen" disabled>螢幕區域</button>
            <button type="button" class="display-mode" data-capture-mode-choice="window" disabled>指定視窗</button>
          </div>` : ''}
        </div>` : ''}
        ${canShowWindows ? `<div class="display-windows-input" role="group" aria-label="視窗點擊與標註" hidden>
          <label class="display-auto" title="無障礙點擊保留實體游標位置。"><input type="checkbox" role="switch" data-windows-cursor disabled> 保留游標</label>
          <label class="display-auto"><input type="checkbox" role="switch" data-windows-overlay disabled> 標註原視窗</label>
        </div>` : ''}
      </div>
    </header>
    <div class="display-status" aria-label="擷取狀態">
      <strong data-board-status></strong>
      <span data-board-scope></span>
      <time data-board-clock></time>
      ${readOnly ? '' : '<div class="display-status-detail">'}
      <span class="display-blocked" data-board-blocked hidden></span>
      ${canControlCapture ? '<span class="display-capture-notice" data-capture-notice role="status" hidden></span>' : ''}
      ${canShowWindows ? `<div class="display-windows-evidence" data-windows-evidence hidden></div>
      <span class="display-capture-notice" data-windows-notice role="status" hidden></span>` : ''}
      ${readOnly ? '' : '</div>'}
    </div>
    <div class="display-layout">
      <div class="display-board-column">
        <section class="display-preview" aria-label="牌桌影像">
          <img class="display-image" alt="擷取到的牌桌畫面" data-board-image draggable="false" hidden>
          <div class="display-preview-empty">等待牌桌畫面</div>
          <div class="display-annotations" aria-hidden="true"></div>
        </section>
        <section class="display-panel display-our-waits" aria-label="四家手牌分析">
          <div class="display-heading"><h2>四家手牌分析</h2></div>
          <div data-board-suit-lines style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:.5rem"></div>
        </section>
        <section class="display-panel display-stream">
          <div class="display-heading"><h2>即時事件流</h2><small>最新在上</small></div>
          <ol class="display-events" tabindex="0" aria-label="牌局事件"></ol>
        </section>
      </div>
      <div class="display-side">
        <section class="display-panel display-decision"${!readOnly && onPracticePreference ? ' data-split-advice' : ''}>
          <div class="display-discard-advice">
          <div class="display-heading display-advice-heading"><h2>總推薦</h2>${readOnly ? '<small data-board-deadline></small>' : ''}
          ${!readOnly && onPracticePreference ? `<div class="display-strategy"><div class="display-strategy-controls">
            <label>打法 <select data-practice-preference disabled><option value="offense">偏進攻</option><option value="balanced">均衡</option><option value="defense">偏保守</option></select></label>
          </div></div>` : ''}
          </div>
          ${canShowWindows ? `<div class="display-strategy" data-windows-strategy hidden>
            <div class="display-strategy-controls">
              <label>攻守 <select data-windows-strategy-mode disabled><option value="offense">偏進攻</option><option value="defense">偏防守</option></select></label>
              <label hidden>打法 <select data-windows-style disabled></select></label>
            </div>
            <p class="display-strategy-notes" data-windows-strategy-notes hidden></p>
          </div>` : ''}
          <div class="display-hero">
            <div class="display-recommended-tiles"></div>
            <div><div class="display-choice"></div><small data-recommended-slot></small></div>
          </div>
          <p class="display-reason"></p>
          ${readOnly ? '' : '<small data-board-last-advice hidden></small>'}
          <div class="display-pills"></div>
          ${canShowWindows ? `<details class="display-risk-details" data-windows-risk-details hidden>
            <summary></summary><ul></ul>
          </details>` : ''}
          </div>
          <section class="display-claim-advice" data-claim-advice hidden aria-label="當前進牌建議">
            <div class="display-heading"><h3>當前進牌建議</h3></div>
            <div class="display-hero">
              <div class="display-tile" data-claim-badge></div>
              <div><div class="display-choice" data-claim-choice></div><small data-claim-summary></small></div>
            </div>
            <ul class="display-reason display-claim-options" data-claim-options></ul>
          </section>
        </section>
        ${readOnly ? `<details class="display-panel display-comparison" open>
          <summary>全部候選牌位 <small data-candidate-count></small></summary>` :
          `<section class="display-panel display-comparison" aria-labelledby="display-candidate-heading">
          <div class="display-heading"><h2 id="display-candidate-heading">全部候選牌位</h2><small data-candidate-count></small></div>`}
          <div class="display-table-wrap" tabindex="0" role="region" aria-label="候選牌位比較">
            <table aria-label="全部實體候選牌位">
              <thead><tr>
                <th scope="col">牌位</th><th scope="col">向聽</th><th scope="col">受入</th>
                <th scope="col">放槍</th><th scope="col">下家</th><th scope="col" class="display-reason-heading">理由</th>
              </tr></thead>
              <tbody></tbody>
            </table>
          </div>
        ${readOnly ? '</details>' : '</section>'}
        <section class="display-panel display-analysis">
          <div class="display-heading"><h2>四家分析</h2><small data-board-analysis-state>等牌組推估</small>
            ${readOnly ? '' : '<button type="button" class="display-analysis-hint" data-analysis-hint aria-label="牌面標記說明" title="牌面標記說明">!</button>'}
          </div>
          ${readOnly ? '' : `<dialog class="display-panel display-analysis-legend" data-analysis-legend aria-labelledby="display-analysis-legend-heading">
            <form method="dialog">
              <h3 id="display-analysis-legend-heading">牌面標記說明</h3>
              <button class="display-settings-close" aria-label="關閉牌面標記說明"><span aria-hidden="true">×</span></button>
            </form>
            <ul></ul>
          </dialog>`}
          <div class="display-seats"${readOnly ? '' : ' tabindex="0" role="region" aria-label="四家分析明細"'}></div>
        </section>
      </div>
    </div>`;

  const query = selector => root.querySelector(selector);
  let replaySessionId;
  let replayRequest;
  const replayDialog = onReplayEvent && doc.createElement('dialog');
  if (replayDialog) {
    replayDialog.className = 'display-panel display-analysis-legend display-event-replay';
    replayDialog.setAttribute('aria-labelledby', 'display-event-replay-title');
    replayDialog.innerHTML = '<form method="dialog"><h3 id="display-event-replay-title">事件快照</h3><button class="display-settings-close" aria-label="關閉事件快照"><span aria-hidden="true">×</span></button></form><div data-replay-content aria-live="polite"></div>';
    replayDialog.addEventListener('close', () => replayRequest?.abort());
    root.append(replayDialog);
  }

  async function showReplay(sessionId, eventId) {
    replayRequest?.abort();
    const request = new AbortController();
    replayRequest = request;
    const content = replayDialog.querySelector('[data-replay-content]');
    content.textContent = '載入事件快照…';
    if (!replayDialog.open) replayDialog.showModal();
    try {
      const snapshot = await onReplayEvent(sessionId, eventId, request.signal);
      if (request.signal.aborted) return;
      if (!snapshot) {
        content.textContent = '這筆事件沒有可回放的快照。';
        return;
      }
      const { event, state, seats, decision, historical, recomputed, analysis, ownHand } = snapshot;
      const eventLabel = event.label?.replaceAll('本人', '自己').replace(/^(輪到)?我/u, (_, prefix = '') => prefix + '自己');
      const heading = node('h4', [timestamp(event.timeMs), eventLabel].filter(Boolean).join(' · '));
      const cards = node('div', undefined, 'display-replay-seats');
      const markerCards = node('div', undefined, 'display-replay-seats');
      for (const position of ['right', 'top', 'left', 'bottom']) {
        const seat = seats.find(item => item.position === position);
        const card = node('section');
        card.append(node('h4', position === 'bottom' ? '自己' : seatHeading(position, state.turnDirection)));
        const hand = seat?.hand;
        if (position !== 'bottom' && Array.isArray(hand) || position === 'bottom' && !ownHand) {
          const tiles = node('div', undefined, 'display-replay-hand');
          if (hand?.length) tiles.append(...hand.map(tile => {
            const icon = tileIcon(tile);
            icon.removeAttribute('aria-hidden');
            return icon;
          }));
          else tiles.textContent = '手牌未知';
          card.append(tiles);
        }
        for (const action of array(seat?.activity)) {
          const kind = activityKinds.get(action.kind)?.[0] ?? '動作';
          card.append(node('div', kind + ' ' + array(action.tiles).map(tileLabel).join('、')));
        }
        if (!seat?.activity?.length) card.append(node('div', '無已確認動作'));
        const marks = analysis?.table?.[position]?.marks;
        if (marks) {
          const markerCard = node('section');
          markerCard.append(node('h4', position === 'bottom' ? '自己' : seatHeading(position, state.turnDirection)));
          for (const action of array(seat?.activity)) {
            const kind = activityKinds.get(action.kind)?.[0] ?? '動作';
            markerCard.append(node('div', kind + ' ' + array(action.tiles).map(tileLabel).join('、')));
          }
          for (const [label, tiles] of [
            ['萬', [...'123456789'].map(rank => rank + 'm')],
            ['筒', [...'123456789'].map(rank => rank + 'p')],
            ['條', [...'123456789'].map(rank => rank + 's')],
            ['三元', ['C', 'F', 'P']],
            ['四風', ['E', 'S', 'W', 'N']],
          ]) {
            markerCard.append(node('strong', label));
            const row = node('div', undefined, 'display-replay-hand');
            for (const tile of tiles) {
              const mark = marks[tile] ?? {};
              const cell = node('span', undefined, 'display-inference-group display-replay-inference-tile');
              cell.toggleAttribute('data-inference-marked', Boolean(mark.black));
              cell.toggleAttribute('data-inference-eaten', Boolean(mark.eaten));
              cell.toggleAttribute('data-inference-passed', mark.cross === 'red');
              cell.toggleAttribute('data-inference-estimated', mark.cross === 'gray');
              if (mark.count) cell.dataset.inferenceCount = mark.count;
              const marker = mark.black ? mark.count ? '公開' + mark.count + '張' : '黑底'
                : mark.cross === 'red' ? '紅叉' : mark.cross === 'gray' ? '灰叉' : mark.eaten ? '吃牌' : '';
              cell.title = [tileLabel(tile), marker].filter(Boolean).join(' · ');
              cell.setAttribute('role', 'img');
              cell.setAttribute('aria-label', cell.title);
              cell.append(tileIcon(tile));
              row.append(cell);
            }
            markerCard.append(row);
          }
          markerCards.append(markerCard);
        }
        cards.append(card);
      }
      const restored = recommendations(decision, array(decision?.candidates), 'overall');
      const rerun = recomputed?.discard;
      const rerunFaces = recommendations(rerun, array(rerun?.candidates), 'overall');
      const claim = state.claimAdvice;
      const callLabels = { chi: '吃', peng: '碰', kong: '槓', pass: '過', hu: '胡牌', 'self-draw': '自摸' };
      const replayAdvice = node('div', undefined, 'display-replay-advice');
      replayAdvice.append(
        node('h4', '當時建議與重算'),
        node('div', (historical ? '當時出牌參考' : '當時出牌建議') + ' · ' + (distinctTiles(restored).join('、') || '未知')),
        node('div', '當時進牌建議 · ' + (claim?.recommendedVariant || callLabels[claim?.recommended] || '未知')),
        node('div', '重算出牌 · ' + (distinctTiles(rerunFaces).join('、') || '未知')),
        node('div', '重算進牌 · ' + (recomputed?.claim?.recommendedVariant || callLabels[recomputed?.claim?.recommended] || '未知')),
      );
      const candidateList = node('details', undefined, 'display-replay-candidates');
      candidateList.append(node('summary', '查看當時候選與可選動作'));
      const candidates = decision?.candidates ?? [];
      for (const candidate of candidates) {
        candidateList.append(node('div', [tileLabel(candidate.tile), slotLabel(candidate.slotId),
          candidate.offense && candidate.offense.shanten + ' 進聽',
          candidate.offense && '受入上限 ' + candidate.offense.ukeire + ' 張',
        ].filter(Boolean).join(' · ')));
      }
      const options = array(snapshot.observedOptions).filter(option => option.state === 'enabled' && option.label);
      if (options.length) candidateList.append(node('div', '畫面選項 · ' + options.map(option => option.label).join('、')));
      if (!candidates.length && !options.length) candidateList.append(node('div', '這筆事件沒有記錄候選或可選動作。'));
      replayAdvice.append(candidateList);
      const ownCard = node('section', undefined, 'display-replay-advice');
      if (ownHand) {
        ownCard.append(node('h4', '自己牌況'));
        const addRack = (label, tiles, empty) => {
          const row = node('div', undefined, 'display-replay-hand');
          row.append(node('strong', label));
          if (tiles?.length) row.append(...tiles.map(tile => {
            const icon = tileIcon(tile);
            icon.removeAttribute('aria-hidden');
            return icon;
          }));
          else row.append(node('span', empty));
          ownCard.append(row);
        };
        addRack('手牌', ownHand.concealed, '手牌未知');
        const kongs = ownHand.concealedKongs ?? [];
        for (const group of ownHand.melds ?? []) {
          const concealed = group?.length === 4 && kongs.some(kong => group.every((tile, index) => tile === kong[index]));
          if (!concealed) addRack('副露', group, '牌面未知');
        }
        for (const group of kongs) addRack('暗槓', group, '牌面未知');
        if (!ownHand.melds?.length && !kongs.length) {
          ownCard.append(node('div', ownHand.melds === null ? '副露狀態未知' : '無副露或暗槓'));
        }
      }
      const original = [heading, replayAdvice, ...(ownHand ? [ownCard] : []), node('h4', '當時手牌與動作'), cards];
      if (analysis) {
        const hands = node('div', undefined, 'display-replay-seats');
        for (const { name, lines, estimate, suspectedTenpai } of analysis.hands) {
          const section = node('section');
          section.append(node('h4', [name === '本人' || name === '我' ? '自己' : name,
            suspectedTenpai && suspectedTenpaiLabel].filter(Boolean).join(' · ')),
            node('div', '剩 ' + lines.length + ' 路' + (estimate === null ? '' : ' · 每路 ' + estimate + '%')));
          for (const line of lines) section.append(node('div', line.map(tileLabel).join('、')));
          hands.append(section);
        }
        content.replaceChildren(...original, node('h4', '四家分析'), markerCards,
          node('h4', '四家手牌分析'), hands);
      } else {
        content.replaceChildren(...original);
      }
    } catch {
      if (!request.signal.aborted) content.textContent = '無法讀取事件快照。';
    }
  }
  const analysisLegend = query('[data-analysis-legend]');
  if (analysisLegend) {
    const examples = [
      ['6p', ['marked'], '黑底', '已捨出、公開三張或四張、符合上下壓或夾擊，或同種字牌已捨兩張或被碰出。捨五會把同花色的二、三、七、八也標黑。夾擊的同花色兩端之間，隔一到三張全標黑，隔四張標中央兩張，隔五張標正中一張。數字標在實際公開三張或四張的牌上。同花色兩端各公開至少三張時，中間隔一或兩張都標黑，隔三張只標靠兩端的兩張。公開至少三張的牌與同側邊張之間，若該段最多四張，且該家捨過距它三格以內的牌，整段標黑。'],
      ['2p', ['passed'], '紅叉', '監控記到這家未吃這張牌。同時有推估時，優先顯示紅叉。'],
      ['3p', ['estimated'], '白底＋灰叉', '同路推估。例如捨六筒，推三筒。未吃延伸以同一家、同花色的已確認未吃和實際捨牌為兩端，中間隔一到五種時，區間內同路且非黑底、非紅叉的牌加灰叉。'],
    ];
    const list = analysisLegend.querySelector('ul');
    for (const [tile, marks, title, description] of examples) {
      const row = node('li');
      const face = node('span', undefined, 'display-inference-group');
      for (const mark of marks) face.setAttribute('data-inference-' + mark, '');
      face.append(tileIcon(tile));
      const label = node('div');
      label.append(node('strong', title), node('p', description));
      row.append(face, label);
      list.append(row);
    }
    query('[data-analysis-hint]').addEventListener('click', () => analysisLegend.showModal());
  }
  const modeButtons = [...root.querySelectorAll('[data-mode-choice]')];
  const auto = query('[data-board-auto]');
  const captureButtons = query('.display-capture-controls');
  const pauseCapture = query('[data-capture-pause]');
  const selectCapture = query('[data-capture-select]');
  const captureNotice = query('[data-capture-notice]');
  const windowsInput = query('.display-windows-input');
  const keepCursor = query('[data-windows-cursor]');
  const targetOverlay = query('[data-windows-overlay]');
  const windowsEvidence = query('[data-windows-evidence]');
  const windowsNotice = query('[data-windows-notice]');
  const strategyBox = query('[data-windows-strategy]');
  const strategyMode = query('[data-windows-strategy-mode]');
  const strategyStyle = query('[data-windows-style]');
  const strategyNotes = query('[data-windows-strategy-notes]');
  const riskDetails = query('[data-windows-risk-details]');
  const blocked = query('[data-board-blocked]');
  const image = query('[data-board-image]');
  const preview = query('.display-preview');
  const emptyPreview = query('.display-preview-empty');
  const annotations = query('.display-annotations');
  const comparison = query('.display-comparison tbody');
  const seatList = query('.display-seats');
  const events = query('.display-events');
  const pills = query('.display-decision .display-pills');
  const suitLineSummary = query('[data-board-suit-lines]');
  let suitLineSummaryKey;
  let opponentLines = [];
  const recommendedTiles = query('.display-recommended-tiles');
  const lastAdvice = query('[data-board-last-advice]');
  const analysisState = query('[data-board-analysis-state]');
  let mode = 'attached';
  let autoEnabled = false;
  let capturePaused = false;
  let windowsSnapshot;
  let turnDirection;
  let stylesKey;
  let riskKey;
  const seatAnchors = new Map();
  let slotHighlights = new Map();
  let callout;
  const renderedSeats = new Map();
  const seatActivities = new Map();
  let seatsRenderKey;
  let renderedEvents = new Map();
  let decisionKey;
  let claimTile;
  let claimOptionsKey;
  let comparisonKey;
  let candidatesById = new Map();
  let selectedCandidate;
  let inspecting = null;
  let hovering = null;
  let lastTurn = null;
  if (readOnly) query('h1').textContent = '牌局回放';

  function node(tag, text, className) {
    const item = doc.createElement(tag);
    if (text !== undefined) item.textContent = text;
    if (className) item.className = className;
    return item;
  }

  function setText(item, value) {
    if (item.textContent !== value) item.textContent = value;
  }

  function seatHeading(position, direction) {
    if (readOnly || position === 'top' || position === 'bottom') return seats.get(position);
    return position === downstreamSeat(direction) ? '下家' : '上家';
  }

  function seatWaitDisplay(seat, remainingTiles) {
    const available = array(seat?.groups);
    const lateRound = Number.isSafeInteger(remainingTiles) && remainingTiles > 0 && remainingTiles <= lateRoundRemainingTiles;
    const groups = readOnly ? available : lateRound ? available.filter(group =>
      Number.isFinite(group?.probability) && group.probability >= minimumWaitGroupProbability && group.probability <= 1) : [];
    const basis = seat?.status ?? seat?.basis;
    return { groups, status: !readOnly && !groups.length && basis === 'equal-candidates' ? null : statusLabel(basis) };
  }

  function showWindows(state, { controlsLocked, captureUnavailable, error }) {
    if (!windowsInput) return;
    const clickMode = state?.clickMode;
    const overlay = state?.overlay;
    const overlayEnabled = state?.overlayEnabled ?? overlay?.enabled;
    const hasCursor = typeof onClickMode === 'function' && ['window', 'pointer'].includes(clickMode);
    const hasOverlay = typeof onOverlay === 'function' && typeof overlayEnabled === 'boolean';
    windowsInput.hidden = !hasCursor && !hasOverlay;
    keepCursor.parentElement.hidden = !hasCursor;
    keepCursor.checked = clickMode === 'window';
    keepCursor.disabled = !hasCursor || controlsLocked;
    targetOverlay.parentElement.hidden = !hasOverlay;
    targetOverlay.checked = overlayEnabled === true;
    targetOverlay.disabled = !hasOverlay || controlsLocked || captureUnavailable || state?.observing === false;

    const strategy = state?.strategy;
    const selectableMode = typeof onStrategyMode === 'function' && Object.hasOwn(strategyModes, strategy?.mode);
    const styles = array(state?.styles).map(nonempty).filter(Boolean);
    const selectableStyle = typeof onStrategyStyle === 'function' && styles.length > 0;
    strategyBox.hidden = !strategy && !selectableStyle;
    strategyMode.parentElement.hidden = !selectableMode;
    strategyMode.disabled = !selectableMode || controlsLocked;
    strategyMode.value = strategy?.mode ?? '';
    strategyStyle.parentElement.hidden = !selectableStyle;
    strategyStyle.disabled = !selectableStyle || controlsLocked;
    const nextStylesKey = JSON.stringify(styles);
    if (nextStylesKey !== stylesKey) {
      stylesKey = nextStylesKey;
      strategyStyle.replaceChildren(...styles.map(style => {
        const option = node('option', style);
        option.value = style;
        return option;
      }));
    }
    strategyStyle.value = strategy?.requestedStyle ?? strategy?.styleName ?? styles[0] ?? '';
    const nextMode = strategyModes[strategy?.nextMode];
    const notes = [nonempty(strategy?.styleName), nonempty(strategy?.reason), nextMode ? '下局' + nextMode : null,
      nonempty(strategy?.nextReason)].filter(Boolean);
    const strategyText = [...new Set(notes)].join(' · ');
    if (strategyNotes.textContent !== strategyText) strategyNotes.textContent = strategyText;
    strategyNotes.hidden = !notes.length;

    const evidence = state?.boardEvidence;
    const count = coverage => Number.isSafeInteger(coverage?.read) && Number.isSafeInteger(coverage?.seen)
      ? (coverage.partial ? '已辨識 ' + coverage.read + ' 張' : coverage.read + '/' + coverage.seen + ' 張') : unknown;
    const rivers = array(evidence?.rivers).flatMap(river => {
      if (!seats.has(river?.position)) return [];
      const label = count(river.coverage);
      return label === unknown ? [] : [seatHeading(river.position, turnDirection) + ' ' + label];
    });
    const result = state?.lastResult;
    const outcome = { draw: '流局', win: '胡牌' }[result?.outcome];
    const activeSeat = state?.activeSeat ?? state?.turn?.activeSeat;
    const countdown = state?.countdownSeconds ?? state?.turn?.countdownSeconds;
    const rows = [
      typeof state?.foreground === 'boolean' && !captureUnavailable && state.observing !== false ? '目標在' + (state.foreground ? '前景' : '背景') : null,
      seats.has(activeSeat) ? '輪到' + seatHeading(activeSeat, turnDirection) : null,
      Number.isSafeInteger(countdown) ? '畫面倒數 ' + countdown + ' 秒' : null,
      Number.isSafeInteger(evidence?.remainingTiles) ? '牌牆剩餘 ' + evidence.remainingTiles + ' 張' : null,
      evidence?.hand ? '手牌辨識 ' + count(evidence.hand) : null,
      rivers.length ? '牌河 ' + rivers.join('／') : null,
      outcome ? '最近結算 ' + outcome + (Number.isFinite(result.netDelta) ? ' · 本人 ' + result.netDelta : '') : null,
      overlay?.visible && Number.isSafeInteger(overlay.markers) ? '原視窗標註 ' + overlay.markers + ' 個' : null,
    ].filter(Boolean);
    const evidenceKey = JSON.stringify(rows);
    if (windowsEvidence.dataset.key !== evidenceKey) {
      windowsEvidence.dataset.key = evidenceKey;
      windowsEvidence.replaceChildren(...rows.map(value => node('span', value)));
    }
    windowsEvidence.hidden = !rows.length;

    const refusal = nonempty(state?.refusedReason) ?? nonempty(state?.refusal);
    const notice = !state ? null : nonempty(error) ?? (state.journalFailed ? '事件紀錄無法寫入。' :
      state.controller === false ? '另一個分頁正在控制。' : refusal ? inputRefusals[refusal] ?? refusal : null);
    if (windowsNotice.textContent !== (notice ?? '')) windowsNotice.textContent = notice ?? '';
    windowsNotice.hidden = notice === null;
  }

  function showCandidateRisk(candidate) {
    if (!riskDetails) return;
    const opponents = windowsSnapshot ? array(candidate?.dealInRisk?.bySeat).filter(seat => seats.has(seat?.position)) : [];
    riskDetails.hidden = !opponents.length;
    if (!opponents.length) return;
    const labels = opponents.map(({ position, evidence, tenpai, ...risk }) => {
      const ready = { ready: '已聽牌', 'not-ready': '未聽牌', declared: '已宣告聽牌' }[tenpai?.state] ?? '聽牌狀態未知';
      const waits = Array.isArray(tenpai?.waits) ? tenpai.waits.map(tileLabel).join('、') || '無' : unknown;
      return { seat: seatHeading(position, turnDirection), detail: [ready, '牌形等待 ' + waits, '放槍 ' + riskLabel(risk),
        ...array(evidence).map(value => riskEvidence[value]).filter(Boolean)].join(' · ') };
    });
    const title = tileLabel(candidate.tile) + ' ' + slotLabel(candidate.slotId) + ' · 放槍明細';
    const key = JSON.stringify([title, labels]);
    if (riskKey === key) return;
    riskKey = key;
    riskDetails.querySelector('summary').textContent = title;
    riskDetails.querySelector('ul').replaceChildren(...labels.map(({ seat, detail }) => {
      const item = node('li', undefined);
      item.append(node('strong', seat), node('span', detail));
      return item;
    }));
  }

  for (const button of modeButtons) {
    button.disabled = readOnly || typeof onMode !== 'function';
    if (!button.disabled) button.addEventListener('click', () => {
      const choice = button.dataset.modeChoice;
      if (mode !== choice) onMode(choice);
    });
  }
  pauseCapture?.addEventListener('click', () => {
    if (!pauseCapture.disabled) onCapturePaused(!capturePaused);
  });
  selectCapture?.addEventListener('click', () => {
    if (!selectCapture.disabled) onSelectTarget();
  });
  keepCursor?.addEventListener('change', () => onClickMode?.(keepCursor.checked ? 'window' : 'pointer'));
  targetOverlay?.addEventListener('change', () => onOverlay?.(targetOverlay.checked));
  strategyMode?.addEventListener('change', () => onStrategyMode?.(strategyMode.value));
  strategyStyle?.addEventListener('change', () => onStrategyStyle?.(strategyStyle.value));
  const practicePreference = query('[data-practice-preference]');
  const practiceOverlay = query('[data-practice-overlay]');
  practicePreference?.addEventListener('change', () => onPracticePreference(practicePreference.value));
  practiceOverlay?.addEventListener('change', () => onPracticeOverlay(practiceOverlay.checked));
  const restartMonitoring = query('[data-capture-restart]');
  restartMonitoring?.addEventListener('click', () => onRestartMonitoring());
  const captureModeButtons = [...root.querySelectorAll('[data-capture-mode-choice]')];
  for (const button of captureModeButtons) button.addEventListener('click', () => {
    if (button.getAttribute('aria-pressed') !== 'true') onCaptureMode(button.dataset.captureModeChoice);
  });
  auto.disabled = readOnly || typeof onAuto !== 'function';
  if (!auto.disabled) auto.addEventListener('change', () => {
    const requested = auto.checked;
    auto.checked = autoEnabled;
    if (requested !== autoEnabled) onAuto(requested);
  });

  function drawPreview(model, imageUrl, bySeat, recommended) {
    const dimsKnown = Number.isFinite(model.width) && model.width > 0 && Number.isFinite(model.height) && model.height > 0;
    const board = dimsKnown && validBounds(model.board, model.width, model.height) ? model.board : null;
    const crop = board ?? (dimsKnown ? [0, 0, model.width, model.height] : [0, 0, 1, 1]);
    const hasImage = typeof imageUrl === 'string' && imageUrl.length > 0;
    const [x, y, w, h] = crop;
    preview.style.aspectRatio = w + ' / ' + h;
    preview.style.setProperty('--preview-aspect', String(w / h));
    image.hidden = !hasImage;
    emptyPreview.hidden = hasImage;
    if (hasImage) {
      if (image.getAttribute('src') !== imageUrl) image.src = imageUrl;
    } else image.removeAttribute('src');
    Object.assign(image.style, {
      left: -x / w * 100 + '%', top: -y / h * 100 + '%',
      width: (dimsKnown ? model.width / w : 1) * 100 + '%',
      height: (dimsKnown ? model.height / h : 1) * 100 + '%',
    });

    const labels = [];
    const nextHighlights = new Map();
    if (hasImage && board && mode === 'attached') {
      for (const position of seats.keys()) {
        if (position === 'bottom') continue;
        const seat = bySeat.get(position);
        const { groups, status } = seatWaitDisplay(seat, model.remainingTiles);
        const group = groups[0];
        let anchor = seatAnchors.get(position);
        if (!anchor) {
          anchor = node('div', undefined, 'display-anchor');
          anchor.dataset.seat = position;
          anchor.append(node('strong'), node('span'));
          seatAnchors.set(position, anchor);
        }
        const count = groups.length > 1 ? ' · 共 ' + groups.length + ' 組' : '';
        const hint = group ? tileGroup(group.tiles) + count : status ?? '';
        setText(anchor.firstElementChild, seatHeading(position, model.turnDirection));
        setText(anchor.lastElementChild, hint);
        if (anchor.lastElementChild.hidden !== !hint) anchor.lastElementChild.hidden = !hint;
        labels.push(anchor);
      }
      let calloutBounds;
      for (const candidate of recommended) {
        const bounds = markBounds(candidate.bounds, board);
        if (!bounds) continue;
        const [xPercent, yPercent, widthPercent, heightPercent] = bounds;
        let highlight = slotHighlights.get(candidate.slotId);
        if (!highlight) {
          highlight = node('span', undefined, 'display-highlight');
          highlight.dataset.slotId = candidate.slotId;
        }
        Object.assign(highlight.style, {
          left: xPercent + '%', top: yPercent + '%', width: widthPercent + '%', height: heightPercent + '%',
        });
        labels.push(highlight);
        nextHighlights.set(candidate.slotId, highlight);
        calloutBounds ??= bounds;
      }
      if (calloutBounds) {
        const [xPercent, yPercent, widthPercent] = calloutBounds;
        const text = recommended.length > 1 ? '並列推薦' : '推薦打 ' + tileLabel(recommended[0].tile);
        callout ??= node('span', undefined, 'display-anchor display-callout');
        setText(callout, text);
        Object.assign(callout.style, {
          left: Math.max(13, Math.min(87, xPercent + widthPercent / 2)) + '%', top: yPercent + '%',
        });
        labels.push(callout);
      }
    }
    slotHighlights = nextHighlights;
    labels.forEach((label, index) => {
      if (annotations.children[index] !== label) annotations.insertBefore(label, annotations.children[index] ?? null);
    });
    while (annotations.childElementCount > labels.length) annotations.lastElementChild.remove();
  }

  function showDecision(model, decision, candidates, displayed) {
    const selected = displayed[0];
    const remaining = model.remainingMs;
    if (readOnly) setText(query('[data-board-deadline]'), Number.isFinite(remaining)
      ? '剩 ' + (Math.ceil(Math.max(0, remaining) / 100) / 10).toFixed(1) + ' 秒' : '出牌時限未知');
    const names = selected ? distinctTiles(displayed) : ['—'];
    const faces = [...new Set(displayed.map(candidate => candidate.tile))];
    const tied = displayed.length > 1;
    const listening = displayed.filter(candidate => candidate.offense?.shanten === 0);
    const waitsLabel = [...new Set(listening.map(candidate => {
      const waits = array(candidate.offense.improvements).filter(item => item.shanten === -1);
      return tileLabel(candidate.tile) + ' → ' + waits.map(item => tileLabel(item.tile)).join('、') +
        '（最多 ' + candidate.offense.ukeire + ' 張，風險' + riskLabel(candidate.dealInRisk) + '）';
    }))].join('　');
    const stateLabel = !readOnly && model.adviceState !== 'expired' ? adviceStates.get(model.adviceState) : null;
    const slots = !readOnly && selected ? '' : selected ? '牌位 ' + displayed.map(item => slotLabel(item.slotId)).join(' · ')
      : stateLabel ?? (decision?.eligible === false ? '尚不可出牌' : '等待可判斷的牌局資料');
    const heldReasons = candidates.length && candidates.every(candidate => candidate.legal !== 'valid')
      ? [...new Set(candidates.map(reasons).filter(Boolean))] : [];
    const reason = selected ? reasons(selected) || '推薦理由未知' : heldReasons.length === 1 ? heldReasons[0] : '';
    const tags = recommendationKinds.map(([kind, label]) => {
      const choices = recommendations(decision, candidates, kind);
      const faces = distinctTiles(choices).join('、');
      const detail = choices.length === 1 ? faces + ' ' + slotLabel(choices[0].slotId) : faces || unknown;
      return label + '｜' + detail;
    });
    const action = model.action;
    if (action) tags.unshift((nonempty(action.label) ?? '點牌') + ' · ' + statusLabel(action.status));
    const estimates = faces.map(tile => highestOpponentLineEstimate(tile, opponentLines));
    const nextDecisionKey = JSON.stringify([names, tied, slots, reason, tags, waitsLabel, estimates]);
    if (nextDecisionKey !== decisionKey) {
      decisionKey = nextDecisionKey;
      recommendedTiles.replaceChildren(...(!readOnly && selected ? faces.map((tile, index) => {
        const item = node('div', undefined, 'display-recommended-item');
        const card = node('span', undefined, 'display-tile');
        card.setAttribute('role', 'img');
        card.setAttribute('aria-label', tileLabel(tile));
        card.append(tileIcon(tile));
        item.append(card);
        const estimate = estimates[index];
        if (estimate !== null) {
          const risk = node('span', '槍 ' + estimate + '%', 'display-recommended-risk');
          risk.setAttribute('aria-label', tileLabel(tile) + '放槍估計 ' + estimate + '%');
          item.append(risk);
        }
        return item;
      }) : names.map(name => node('span', name, 'display-tile'))));
      query('.display-hero').toggleAttribute('data-tied', tied);
      const choice = query('.display-choice');
      choice.textContent = readOnly ? (tied ? '並列推薦' : selected ? '打 ' + names[0] : unknown) : '';
      if (readOnly && waitsLabel) {
        const badge = node('span', '聽', 'display-pill display-listening-label');
        choice.prepend(badge);
      }
      query('[data-recommended-slot]').textContent = slots;
      query('.display-reason').textContent = [waitsLabel, reason].filter(Boolean).join(' ');
      pills.replaceChildren(...tags.map(tag => node('span', tag, 'display-pill')));
    }
    if (lastAdvice) {
      lastAdvice.hidden = true;
    }

    const recommendedIds = new Set(displayed.map(candidate => candidate.slotId));
    const orderedCandidates = [...displayed, ...candidates.filter(candidate => !recommendedIds.has(candidate.slotId))];
    const entries = orderedCandidates.map(candidate => ({ id: candidate.slotId, tile: tileLabel(candidate.tile),
      recommended: recommendedIds.has(candidate.slotId), metrics: [numberLabel(candidate.offense?.shanten),
        numberLabel(candidate.offense?.ukeire), riskLabel(candidate.dealInRisk), impactLabel(candidate.nextSeatImpact)],
      detail: reasons(candidate) || unknown }));
    const groups = new Map();
    for (const entry of entries) {
      const key = JSON.stringify([entry.tile, entry.metrics, entry.detail, entry.tile === unknown ? entry.id : null]);
      const group = groups.get(key);
      if (group) {
        group.ids.push(entry.id);
        group.recommended ||= entry.recommended;
      } else groups.set(key, { ...entry, ids: [entry.id] });
    }
    setText(query('[data-candidate-count]'), Array.isArray(decision?.candidates)
      ? groups.size + ' 列' : unknown);
    const claimActions = array(model.claimAdvice?.available).map(action => ({ chi: '吃', peng: '碰', kong: '槓' })[action]).filter(Boolean);
    const waitingMessage = model.adviceState !== 'waiting-action' ? '候選牌位未知'
      : model.claimAdvice?.selectingSequence ? '等待選擇吃牌組合'
        : claimActions.length ? '等待選擇' + claimActions.join('、') + '或過'
          : '等待完成目前的牌桌動作';
    const nextComparisonKey = JSON.stringify([waitingMessage, ...groups.values()]);
    if (nextComparisonKey === comparisonKey) return;
    comparisonKey = nextComparisonKey;
    hovering = null;
    const rows = [...groups.values()].flatMap(({ id, ids, tile, recommended, metrics, detail }) => {
      const row = node('tr');
      if (id != null) row.dataset.slotId = String(id);
      row.dataset.recommended = String(recommended);
      const heading = node('th');
      heading.scope = 'row';
      heading.append(node('span', tile + ' '));
      for (const slot of ids) {
        const inspect = node('button', undefined, 'display-inspect-slot');
        inspect.type = 'button';
        inspect.append(node('small', slotLabel(slot)));
        inspect.setAttribute('aria-label', tile + ' ' + slotLabel(slot));
        inspect.addEventListener('click', () => { inspecting = slot; showSelectedCandidateRisk(); });
        inspect.addEventListener('pointerenter', () => { hovering = slot; showSelectedCandidateRisk(); });
        heading.append(inspect);
      }
      row.addEventListener('pointerleave', () => { hovering = null; showSelectedCandidateRisk(); });

      row.append(heading, ...metrics.map(metric => node('td', metric)), node('td', detail, 'display-candidate-detail'));
      if (readOnly) return [row];
      const note = node('tr', undefined, 'display-candidate-note');
      note.dataset.recommended = row.dataset.recommended;
      const noteCell = node('td', detail);
      noteCell.colSpan = 5;
      noteCell.setAttribute('aria-label', '理由：' + detail);
      note.append(noteCell);
      return [row, note];
    });
    if (!rows.length) {
      const blank = node('td', waitingMessage);
      blank.colSpan = 6;
      const row = node('tr');
      row.append(blank);
      rows.push(row);
    }
    comparison.replaceChildren(...rows);
  }

  function showSelectedCandidateRisk() {
    const candidate = candidatesById.get(inspecting ?? hovering) ?? selectedCandidate;
    showCandidateRisk(candidate);
  }

  function showSeat(name, seat, waits, position = null) {
    const publicView = position === null;
    const handOnly = !readOnly && position === 'bottom';
    const card = node('article', undefined, publicView ? 'display-seat display-public' : 'display-seat');
    if (!publicView) card.dataset.seatPosition = position;
    const heading = readOnly ? card : node('header', undefined, 'display-seat-heading');
    const body = readOnly ? card : node('div', undefined, 'display-seat-data');
    heading.append(node('h3', name));
    if (!handOnly && waits.status && waits.status !== unknown && (readOnly || !publicView || waits.groups.length)) {
      heading.append(node('small', waits.status));
    }
    if (!publicView && readOnly) {
      const hand = Array.isArray(seat?.hand) ? seat.hand.map(tileLabel).join('、') || '0 張' : unknown;
      const melds = Array.isArray(seat?.melds) ? seat.melds.map(group => array(group).map(tileLabel).join('、')).join('／') || '0 組' : unknown;
      const facts = readOnly ? card : node('div', undefined, 'display-seat-facts');
      facts.append(node('small', '手牌 ' + hand), node('small', '副露 ' + melds + ' · 捨牌 ' + numberLabel(seat?.discardCount)));
      if (!readOnly) body.append(facts);
    } else if (position === 'bottom' && array(seat?.hand).length) {
      const hand = node('div', undefined, 'display-seat-facts display-seat-hand');
      hand.append(node('small', '手牌'));
      const faces = node('span', undefined, 'display-public-wait-faces');
      for (const tile of seat.hand) {
        const icon = tileIcon(tile);
        icon.removeAttribute('aria-hidden');
        icon.setAttribute('role', 'img');
        icon.setAttribute('aria-label', tileLabel(tile));
        faces.append(icon);
      }
      hand.append(faces);
      if (Number.isInteger(seat.shanten)) {
        const state = seat.shanten < 0 ? '成牌' : seat.shanten === 0
          ? (seat.hand.length % 3 === 2 ? '可聽牌' : '已聽牌') : seat.shanten + ' 進聽';
        hand.append(node('small', '（' + state + '）'));
      }
      body.append(hand);
    }
    const list = node('ul', undefined, 'display-waits');
    for (const group of handOnly ? [] : waits.groups) {
      const line = node('li');
      const name = tileGroup(group?.tiles);
      const probability = percent(group?.probability);
      if (!readOnly && publicView) {
        const faces = node('span', undefined, 'display-public-wait-faces');
        faces.append(...array(group?.tiles).map(tileIcon));
        line.className = 'display-public-wait';
        line.title = name + ' · 推估 ' + probability;
        line.setAttribute('aria-label', line.title);
        line.append(faces);
      } else line.append(node('span', name));
      line.append(node('span', probability));
      list.append(line);
    }
    if (list.childElementCount) body.append(list);
    if (!readOnly && !handOnly) {
      let activity = seatActivities.get(position);
      if (!activity) {
        const list = node('ol', undefined, 'display-seat-activity');
        list.tabIndex = 0;
        list.hidden = true;
        const discardRow = node('div', undefined, 'display-seat-facts display-discard-row');
        discardRow.hidden = true;
        discardRow.append(node('small', '捨牌'), list);
        const inference = node('div', undefined, 'display-seat-facts display-discard-row display-inference');
        inference.append(node('small', '斷牌'));
        const cells = node('div', undefined, 'display-inference-cells');
        inference.append(cells);
        for (const [title, code, honorTitle, honors] of [
          ['萬', 'm', '三元', ['C', 'F', 'P']],
          ['筒', 'p', '四風', ['E', 'S', 'W', 'N']],
          ['條', 's'],
        ]) {
          const row = node('div', undefined, 'display-inference-line');
          row.append(inferenceSuit(title, [...'123456789'].map(rank => rank + code)));
          if (honors) row.append(inferenceSuit(honorTitle, honors));
          cells.append(row);
        }
        function inferenceSuit(title, tiles) {
          const suit = node('span', undefined, 'display-inference-suit');
          suit.append(node('small', title));
          for (const tile of tiles) {
            const cell = node('span', undefined, 'display-inference-group');
            cell.dataset.inferenceTile = tile;
            cell.title = tileLabel(tile);
            cell.append(tileIcon(tile));
            suit.append(cell);
          }
          return suit;
        }
        activity = { list, rows: new Map(), scope: undefined, discardRow, inference, cells };
        seatActivities.set(position, activity);
      }
      const label = name + '動作順序，由早到晚';
      if (activity.list.getAttribute('aria-label') !== label) activity.list.setAttribute('aria-label', label);
      body.append(activity.discardRow, activity.inference);
    }
    if (!readOnly) card.append(heading, body);
    return card;
  }

  function showSeats(model, bySeat) {
    setText(analysisState, model.analysisPaused ? '暫停 · 上次分析' : '等牌組推估');
    const tableSeats = [...bySeat.values()];
    const visibleCounts = Array.isArray(model.publicTileCounts)
      ? new Map(model.publicTileCounts) : publicTileCounts(model.visibleRiverFaces, tableSeats);
    const scope = JSON.stringify([model.sessionId ?? model.runId, model.roundId]);
    const seatRenderState = seat => {
      const { status, groups } = seatWaitDisplay(seat, model.remainingTiles);
      return [seat?.position, status, seat?.hand, seat?.shanten,
        readOnly ? [seat?.melds, seat?.discardCount] : null,
        groups.map(group => [tileGroup(group?.tiles), percent(group?.probability)]), seat?.activity];
    };
    const renderKey = JSON.stringify([scope, model.turnDirection, tableSeats.map(seatRenderState),
      seatRenderState(model.publicView), [...visibleCounts].sort(), model.previousDiscards]);
    if (renderKey === seatsRenderKey) return;
    seatsRenderKey = renderKey;
    function cardFor(position, name, seat) {
      const waits = seatWaitDisplay(seat, model.remainingTiles);
      const key = JSON.stringify([name, waits.status, seat?.hand, seat?.shanten,
        readOnly ? [seat?.melds, seat?.discardCount] : null,
        waits.groups.map(group => [tileGroup(group?.tiles), percent(group?.probability)])]);
      const previous = renderedSeats.get(position);
      if (previous?.key === key) return previous.card;
      const card = showSeat(name, seat, waits, position);
      previous?.card.replaceWith(card);
      renderedSeats.set(position, { key, card });
      return card;
    }

    const downstream = downstreamSeat(model.turnDirection);
    const upstream = downstream === 'right' ? 'left' : 'right';
    const focused = doc.activeElement;
    const activityScroll = new Map([...seatActivities].map(([position, { list }]) => [position, {
      left: list.scrollLeft,
      atEnd: list.scrollLeft >= list.scrollWidth - list.clientWidth - 2,
    }]));
    const positions = readOnly ? [...seats.keys(), null] : [downstream, 'top', upstream, null, 'bottom'];
    const cards = positions.map(position => {
      if (position === null) return cardFor(null, readOnly ? '別人怎麼讀我' : '自己', model.publicView);
      const name = !readOnly && position === 'bottom' ? '本人' : seatHeading(position, model.turnDirection);
      return cardFor(position, name, bySeat.get(position));
    });
    cards.forEach((card, index) => {
      if (seatList.children[index] !== card) seatList.insertBefore(card, seatList.children[index] ?? null);
    });
    const tileMarks = practiceTileMarks(model);
    for (const [position, activity] of seatActivities) {
      const entries = array(bySeat.get(position ?? 'bottom')?.activity)
        .filter(entry => entry && ['discard', 'chi', 'peng', 'kong', 'pass'].includes(entry.kind));
      const previous = model.roundId === 'round-1' ? array(model.previousDiscards?.[position ?? 'bottom']) : [];
      const ordered = [...previous, ...entries];
      activity.discardRow.hidden = ordered.length === 0;
      showSeatActivity(activity, scope, ordered, activityScroll.get(position));
      const marks = tileMarks[position ?? 'bottom'];
      const inferenceKey = JSON.stringify(marks);
      if (activity.inferenceKey === inferenceKey) continue;
      activity.inferenceKey = inferenceKey;
      for (const cell of activity.cells.querySelectorAll('[data-inference-tile]')) {
        const tile = cell.dataset.inferenceTile;
        const { discarded, pressure, exposed, sharedDiscard, sandwich, edge, ownKong, allVisible,
          countMark, darkened, inferred, crossed, highlighted, passedLine } = marks[tile] ?? {};
        cell.toggleAttribute('data-inference-eaten', highlighted);
        cell.toggleAttribute('data-inference-passed', crossed && !darkened);
        cell.toggleAttribute('data-inference-marked', darkened);
        cell.toggleAttribute('data-inference-estimated', inferred);
        if (countMark) cell.dataset.inferenceCount = countMark;
        else delete cell.dataset.inferenceCount;
        cell.setAttribute('aria-label', [tileLabel(tile), highlighted && '吃牌', crossed && '未吃',
          inferred && (passedLine ? '未吃同路推估' : '斷牌推估'), !discarded && pressure && '上下壓推估',
          !discarded && edge && '公開牌邊段推估', !discarded && sandwich && '夾擊或邊段推估', countMark === '3' && '已公開三張', ownKong && '本人暗槓四張', !ownKong && allVisible && '已公開四張',
          exposed && '字牌已被碰出', sharedDiscard && !discarded && '同種字牌已捨兩張',
          discarded && '已捨牌'].filter(Boolean).join('，'));
      }
      if (focused === activity.list && doc.activeElement !== focused && !activity.list.hidden)
        activity.list.focus({ preventScroll: true });
    }
    const summaries = practiceSuitLineSummaries(model);
    const summaryKey = JSON.stringify(summaries);
    if (summaryKey !== suitLineSummaryKey) {
      suitLineSummaryKey = summaryKey;
      opponentLines = summaries.slice(0, 3).map(summary => summary.lines);
      suitLineSummary.replaceChildren(...summaries.map(({ name, lines }) => {
        const section = node('section');
        const heading = node('div');
        heading.style.cssText = 'display:flex;align-items:center;gap:4px;min-width:0;white-space:nowrap';
        heading.append(node('strong', name));
        if (showsSuspectedTenpai(lines)) {
          const badge = node('span', suspectedTenpaiLabel);
          badge.style.cssText = 'display:inline-block;padding:0 4px;border-radius:4px;background:#594825;color:#ffe2a0;font-size:.78em;line-height:1.4';
          heading.append(badge);
        }
        section.append(heading, node('div', '剩 ' + lines.length + ' 路'));
        for (const line of lines) {
          section.append(node('div', line.map(tileLabel).join('、') + ' · 放槍估計 ' + Math.round(100 / lines.length) + '%'));
        }
        return section;
      }));
    }
  }

  function tileIcon(tile) {
    const face = node('span', undefined, 'display-activity-tile');
    const glyph = tileFace(tile);
    const sprite = tileSprite(tile);
    const name = tileLabel(tile);
    face.title = name === unknown ? '未知牌' : name;
    face.setAttribute('aria-hidden', 'true');
    if (glyph) face.append(node('span', glyph, 'display-activity-glyph'));
    face.append(node('span', name === unknown ? '？' : name, 'display-activity-tile-name'));
    if (sprite) {
      const artwork = node('span', undefined, 'display-activity-artwork');
      artwork.style.backgroundPosition = `${sprite[0] / 8 * 100}% ${sprite[1] / 4 * 100}%`;
      face.append(artwork);
    }
    return face;
  }

  function showSeatActivity(state, scope, activity, scroll) {
    const { list, rows } = state;
    const entries = array(activity).filter(Boolean);
    list.hidden = !entries.length;
    const followLatest = scope !== state.scope || scroll?.atEnd !== false;
    const nextRows = new Map();
    entries.forEach((entry, index) => {
      const tiles = array(entry.tiles);
      const key = JSON.stringify([entry.id ?? index, entry.roundId, entry.kind, entry.timeMs, tiles]);
      let ticket = rows.get(key);
      if (!ticket) {
        const [action, symbol] = activityKinds.get(entry.kind) ?? ['未知動作', '？'];
        const time = timestamp(entry.timeMs);
        const names = tiles.map(tile => {
          const name = tileLabel(tile);
          return name === unknown ? '未知牌' : name;
        });
        ticket = node('li', undefined, 'display-activity-ticket');
        if (entry.kind === 'chi') ticket.dataset.activityChi = '';
        const origin = entry.id?.startsWith('previous/') ? ['前次監控紀錄'] : [];
        ticket.title = origin.concat(time === unknown ? '時間未知' : time, action, names).join(' · ');
        ticket.setAttribute('aria-label', ticket.title);
        if (entry.kind !== 'discard' || !tiles.length) {
          const badge = node('span', symbol, 'display-activity-action');
          badge.setAttribute('aria-hidden', 'true');
          ticket.append(badge);
        }
        ticket.append(...tiles.map(tileIcon));
      }
      if (list.children[index] !== ticket) list.insertBefore(ticket, list.children[index] ?? null);
      nextRows.set(key, ticket);
    });
    for (const [key, ticket] of rows) if (!nextRows.has(key)) ticket.remove();
    state.rows = nextRows;
    state.scope = scope;
    if (!list.hidden) list.scrollLeft = followLatest ? list.scrollWidth : scroll.left;
  }

  function showEvents(stream) {
    const ordered = array(stream).filter(Boolean).sort((a, b) =>
      Number.isSafeInteger(a.sequence) && Number.isSafeInteger(b.sequence) ? b.sequence - a.sequence :
        (Number.isFinite(b.timeMs) ? b.timeMs : -1) - (Number.isFinite(a.timeMs) ? a.timeMs : -1));
    const nextEvents = new Map();
    (ordered.length ? ordered : [null]).forEach((event, index) => {
      const id = event?.id == null ? null : String(event.id);
      const uniqueId = id !== null && !nextEvents.has('event-' + id) ? 'event-' + id : 'position-' + index;
      const label = event ? nonempty(event.label) ?? statusLabel(event.type) : '尚無事件';
      const time = event ? timestamp(event.timeMs) : null;
      const note = nonempty(event?.detail) ? !readOnly && liveCaptureReasons.get(event.detail) || event.detail : null;
      const canReplay = replayDialog && replaySessionId && Number.isSafeInteger(event?.id);
      const key = JSON.stringify([id, label, time, note, canReplay ? replaySessionId : null]);
      const previous = renderedEvents.get(uniqueId);
      let row = previous?.row;
      if (previous?.key !== key) {
        row = node('li');
        if (event) {
          if (id !== null) row.dataset.eventId = id;
          const detail = node('div');
          detail.append(node('strong', label));
          if (note) detail.append(node('small', note));
          if (canReplay) {
            const session = replaySessionId;
            const link = node('button', '查看快照', 'display-event-replay-button');
            link.type = 'button';
            link.addEventListener('click', () => void showReplay(session, event.id));
            detail.append(link);
          }
          row.append(node('time', time), detail);
        } else row.textContent = label;
      }
      if (previous?.row !== row) previous?.row.remove();
      if (events.children[index] !== row) events.insertBefore(row, events.children[index] ?? null);
      nextEvents.set(uniqueId, { key, row });
    });
    for (const [id, { row }] of renderedEvents) {
      if (nextEvents.get(id)?.row !== row) row.remove();
    }
    renderedEvents = nextEvents;
  }

  function render(model = {}, imageUrl, { capturePending = false, captureError = null } = {}) {
    model ??= {};
    mode = model.mode === 'side' ? 'side' : 'attached';
    turnDirection = model.turnDirection;
    windowsSnapshot = canShowWindows && model.windowsControls;
    const controls = model.captureControls;
    const captureAvailable = canControlCapture && typeof controls?.paused === 'boolean' && typeof controls?.selecting === 'boolean';
    capturePaused = captureAvailable && controls.paused;
    const selecting = captureAvailable && controls.selecting;
    const selectionStatus = nonempty(controls?.targetSelectionStatus);
    const needsTarget = captureAvailable && (selectionStatus === 'required' || controls.hasTarget === false);
    const controlsLocked = capturePending || selecting || Boolean(windowsSnapshot &&
      (windowsSnapshot.controller !== true || windowsSnapshot.selecting === true));
    const captureUnavailable = capturePaused || needsTarget;
    if (restartMonitoring) restartMonitoring.disabled = !captureAvailable || controlsLocked || needsTarget;
    for (const button of captureModeButtons) {
      button.setAttribute('aria-pressed', String(button.dataset.captureModeChoice === (model.practiceControls?.captureMode ?? 'screen')));
      button.disabled = !captureAvailable || controlsLocked || needsTarget;
    }
    if (practicePreference) {
      practicePreference.value = model.practiceControls?.strategyPreference ?? 'balanced';
      practicePreference.disabled = !model.practiceControls || controlsLocked || needsTarget;
    }
    if (practiceOverlay) {
      practiceOverlay.checked = model.practiceControls?.overlayEnabled === true;
      practiceOverlay.disabled = !model.practiceControls || controlsLocked;
    }
    if (captureButtons) {
      captureButtons.hidden = !captureAvailable;
      selectCapture.hidden = captureAvailable && controls.canReselect === false;
      selectCapture.disabled = !captureAvailable || controlsLocked || selectCapture.hidden;
      pauseCapture.disabled = !captureAvailable || controlsLocked || needsTarget;
      pauseCapture.textContent = capturePaused ? '繼續擷取' : '暫停擷取';
      selectCapture.textContent = selecting ? '框選中…' : needsTarget ? '框選牌桌' : '重新框選';
      const selectionNotice = Object.hasOwn(captureStatuses, selectionStatus) ? captureStatuses[selectionStatus] : selectionStatus;
      const notice = captureAvailable ? (windowsSnapshot ? selectionNotice : nonempty(captureError) ?? selectionNotice) : null;
      if (captureNotice.textContent !== (notice ?? '')) captureNotice.textContent = notice ?? '';
      captureNotice.hidden = notice === null;
    }
    showWindows(windowsSnapshot, { controlsLocked, captureUnavailable, error: captureError });
    autoEnabled = model.autoEnabled === true;
    auto.disabled = readOnly || typeof onAuto !== 'function' || model.autoAllowed === false || controlsLocked || captureUnavailable || windowsSnapshot?.journalFailed === true;
    if (!readOnly) auto.parentElement.title = capturePaused || selecting ? '擷取恢復後才能開啟自動點牌。'
      : nonempty(model.autoHint) ?? (auto.disabled ? '此工作階段未啟用自動點牌。' : '');
    root.dataset.mode = mode;
    for (const button of modeButtons) button.setAttribute('aria-pressed', String(button.dataset.modeChoice === mode));
    auto.checked = autoEnabled;
    const holdReason = nonempty(model.blockedReason);
    const backgroundPreview = !readOnly && model.frameIndex != null && model.board && holdReason === 'window-not-foreground';
    query('[data-board-status]').textContent = holdReason === 'capture-region-occluded' && !readOnly
      ? '牌桌遭遮擋' : backgroundPreview ? '牌桌已辨識（背景）' : statusLabel(model.headerStatus ?? model.status);
    blocked.textContent = holdReason && !backgroundPreview
      ? '暫緩操作 · ' + (!readOnly && liveCaptureReasons.get(holdReason) || statusLabel(holdReason)) : '';
    blocked.hidden = !holdReason || backgroundPreview;
    const scope = scopeLabel(model.roundId, '局', /(?:round-?|\/r)(\d+)$/iu);
    query('[data-board-scope]').textContent = model.roundScope
      ? '監控' + scope + ' · ' + ownTurnScopeLabel(model.roundScope)
      : scope + ' · ' + scopeLabel(model.turnId, '巡', /(?:turn-?|[-/]t)(\d+)$/iu);
    const clock = timestamp(model.sourceTimeMs);
    query('[data-board-clock]').textContent = clock + ' · 影格 ' + numberLabel(model.frameIndex);

    replaySessionId = model.sessionId;
    showEvents(!readOnly && model.roundId
      ? array(model.events).filter(event => event.roundId === model.roundId)
      : model.events);
    // Unrecognized frames can update the status and timeline without replacing
    // the last confirmed cards or disturbing interactions in the comparison.
    if (!readOnly && model.retainBoardContent) return;

    const bySeat = new Map(array(model.seats).filter(Boolean).map(seat => [seat.position, seat]));
    const currentCandidates = array(model.decision?.candidates).filter(Boolean);
    const recommended = model.decision?.eligible === false ? [] : recommendations(model.decision, currentCandidates, 'overall');
    const previous = !readOnly && !recommended.length ? model.lastPreviewDecision : null;
    const previousCandidates = array(previous?.candidates).filter(Boolean);
    const previousChoices = recommendations(previous, previousCandidates, 'overall');
    const saved = previousChoices.length > 0;
    const candidates = saved ? previousCandidates : currentCandidates;
    const displayed = saved ? previousChoices : recommended;
    selectedCandidate = displayed[0];
    candidatesById = new Map(candidates.filter(candidate => candidate.slotId != null).map(candidate => [candidate.slotId, candidate]));
    if (model.turnId !== lastTurn) { inspecting = null; hovering = null; lastTurn = model.turnId; }
    drawPreview(model, imageUrl, bySeat, recommended);
    showSeats(model, bySeat);
    showDecision(model, saved ? previous : model.decision, candidates, displayed);
    const claimPanel = query('[data-claim-advice]');
    const claim = model.claimAdvice;
    claimPanel.hidden = !claim && !claimPanel.parentElement.hasAttribute('data-split-advice');
    const labels = { chi: '吃', peng: '碰', kong: '槓', pass: '過', hu: '胡牌', 'self-draw': '自摸' };
    const badge = query('[data-claim-badge]');
    const optionList = query('[data-claim-options]');
    const face = claim?.tile ?? null;
    if (claimTile !== face) {
      claimTile = face;
      badge.replaceChildren(face ? tileIcon(face) : doc.createTextNode('—'));
    }
    if (claim) {
      const action = labels[claim.recommended];
      const win = ['hu', 'self-draw'].includes(claim.recommended);
      setText(query('[data-claim-choice]'), claim.recommendedVariant ? '建議選 ' + claim.recommendedVariant : action ? '建議' + action
        : claim.options.length ? '請手動確認' : '等待辨識');
      setText(query('[data-claim-summary]'), [
        win ? (claim.tile ? '和牌牌面：' + tileLabel(claim.tile) : '已辨識遊戲提示，牌面待確認')
          : claim.tile && '可叫牌：' + tileLabel(claim.tile),
        !win && (claim.options.length ? '放槍風險未評估' : '等待確認手牌與可叫的牌'),
      ].filter(Boolean).join(' · '));
      const lines = claim.options.map(option => [
        claim.selectingSequence && option.variant ? '選 ' + option.variant : labels[option.action],
        !claim.selectingSequence && option.group?.map(tileLabel).join(' '),
        option.discard && '打' + tileLabel(option.discard),
        option.shanten === 0 ? (option.waits?.length ? '聽' + option.waits.map(tileLabel).join('、') : '聽牌')
          : option.shanten + ' 進聽',
        option.replacement ? '補牌進步估計 ' + Math.round(100 * option.replacement.improvingCopies /
          option.replacement.possibleCopies) + '%' :
          option.replacementPending ? '待補牌' : '受入上限 ' + option.ukeire + ' 張',
      ].filter(Boolean).join(' · '));
      const highlighted = claim.recommendedIndices ?? [];
      const key = JSON.stringify([lines, highlighted]);
      if (key !== claimOptionsKey) {
        claimOptionsKey = key;
        optionList.replaceChildren(...lines.map((line, index) => {
          const row = node('li', line);
          if (highlighted.includes(index)) {
            row.dataset.claimRecommended = '';
            row.setAttribute('aria-label', (highlighted.length > 1 ? '並列首選：' : '首選：') + line);
          }
          return row;
        }));
      }
    } else {
      setText(query('[data-claim-choice]'), '等待進牌機會');
      setText(query('[data-claim-summary]'), '');
      if (claimOptionsKey !== undefined) {
        claimOptionsKey = undefined;
        optionList.replaceChildren();
      }
    }
    showSelectedCandidateRisk();
  }

  render();
  return { render };
}
