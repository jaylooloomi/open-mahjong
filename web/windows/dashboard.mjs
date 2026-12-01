import { mountOpponentSeatOverlay, mountOpponentWaitsPanel } from '../phase2/phase2-opponent-waits-panel.mjs';
import { mountPanelLayout } from '../shared/panel-layout.mjs';
import { captureBlockLabel, mountLiveEventStream } from './live-events.mjs';

const $ = id => document.getElementById(id);
const unknown = '未知';
const requestTimeoutMs = 5000;
const honors = { E: '東', S: '南', W: '西', N: '北', C: '中', F: '發', P: '白' };
const suits = { m: '萬', p: '筒', s: '索' };
const seatNames = { bottom: '底家', left: '左家', top: '對家', right: '右家' };
const modes = { offense: '偏進攻', defense: '偏防守' };
const riskLevels = { low: '低', medium: '中', moderate: '中', high: '高', severe: '很高', critical: '很高' };
const seatEvidence = {
  'passed-win': '畫面有過水證據', 'visible-wait': '候選牌符合可確認的牌形等待',
  'visible-non-wait': '候選牌未列在可確認的牌形等待',
  'visible-blocked-shape': '可見牌數排除成牌形狀',
  'declared-and-compatible-shape': '有宣告，且可見牌數無法排除牌形', 'reading-discard': '牌河可見同牌',
};
const refusedReasons = {
  'already-clicked': '此回合已點擊一次。', 'click-deadline-passed': '候選畫面已過期，等待新影格。',
  'click-frame-pixels-changed': '目標畫面已改變，正在重驗。',
  'click-target-not-current': '目標未在前景或位置已改變。',
  'window-click-target-unavailable': '這個視窗目前無法接收無障礙點擊。',
  'window-click-not-delivered': '視窗未收到無障礙點擊。',
  'window-click-unconfirmed': '本回合的無障礙點擊結果無法確認。',
};
const tileText = tile => honors[tile] ?? (tile && suits[tile[1]] ? tile[0] + suits[tile[1]] : tile ?? unknown);
const estimateText = (value, calibrated) => calibrated === true && Number.isFinite(value) && value >= 0 && value <= 1
  ? `估計 ${(value * 100).toFixed(1)}%` : null;
const riskText = risk => {
  const level = riskLevels[risk?.level] ?? unknown;
  const estimate = estimateText(risk?.probability, risk?.calibrated);
  return estimate ? [level === unknown ? null : level, estimate].filter(Boolean).join(' · ') : level;
};
const offenseText = offense => offense
  ? [Number.isFinite(offense.ukeire) && `受入 ${offense.ukeire}`,
    Number.isFinite(offense.shanten) && `${offense.shanten} 向聽`].filter(Boolean).join(' · ') || unknown : unknown;
const recommendationSlots = (decision, kind) => {
  const group = decision?.recommendationGroups?.[kind];
  if (Array.isArray(group)) return group;
  const slot = kind === 'overall' ? decision?.recommendedSlotId : decision?.recommendations?.[kind];
  return slot ? [slot] : [];
};
const setText = (id, content) => { if ($(id).textContent !== content) $(id).textContent = content; };
const node = (tag, content) => Object.assign(document.createElement(tag), { textContent: content });
const canvas = globalThis.document?.getElementById('board');
const graphics = canvas?.getContext('2d');
const waitHost = globalThis.document?.getElementById('opponent-waits');
const waitPanel = waitHost ? mountOpponentWaitsPanel(waitHost, { formatTile: tileText }) : null;
const seatOverlay = globalThis.document?.getElementById('opponent-seat-overlay');
const setSeatOverlay = seatOverlay ? mountOpponentSeatOverlay(seatOverlay, { formatTile: tileText }) : null;
const eventHost = globalThis.document?.getElementById('live-events');
const eventStream = eventHost ? mountLiveEventStream(eventHost, { formatTile: tileText }) : null;
let config;
let preferenceKey;
let connection = null;
let reconnectTimer = null;
let latest = null;
let painted = null;
let fetchPreview = null;
let expiryTimer = null;
let previousRows = '';
let previousMarkers = null;
let pendingControl = null;
let inspectedSlot = null;
let currentTurn = null;
let previousDetail = '';
let displayedWaits = null;

export function describeCandidateDetails(candidate) {
  return {
    opponents: (candidate.dealInRisk?.bySeat ?? []).map(seat => {
      const readiness = seat.tenpai;
      const readinessLabel = { ready: '已聽牌', 'not-ready': '未聽牌', declared: '已宣告聽牌' }[readiness?.state];
      const waits = readiness?.waits;
      const observed = [readinessLabel ?? '聽牌狀態未知',
        Array.isArray(waits) ? `牌形等待 ${waits.map(tileText).join('、') || '無'}` : '牌形等待未知',
        riskLevels[seat.level] ? '放槍風險 ' + riskLevels[seat.level] : null].filter(Boolean);
      const chanceOfReadiness = estimateText(readiness?.probability, readiness?.calibrated);
      const chanceOfWaiting = estimateText(readiness?.waitProbability, readiness?.waitCalibrated);
      const chanceOfDealIn = estimateText(seat.probability, seat.calibrated);
      const estimates = [chanceOfReadiness && '聽牌 ' + chanceOfReadiness,
        chanceOfWaiting && `等 ${tileText(candidate.tile)} ${chanceOfWaiting}`,
        chanceOfDealIn && '放槍 ' + chanceOfDealIn].filter(Boolean);
      const evidence = (seat.evidence ?? []).map(reason => seatEvidence[reason] ?? '其他牌局證據');
      return { seat: seatNames[seat.position] ?? unknown, observed, estimates, evidence };
    }),
    reasons: candidate.reasons ?? [],
  };
}

export function describeNextStrategy(strategy, result) {
  if (!strategy) return '';
  const ownResultKnown = ['win', 'loss'].includes(result?.selfResult) || result?.outcome === 'draw' ||
    Number.isFinite(result?.netDelta) && result.netDelta < 0;
  return [`下局${modes[strategy.nextMode] ?? unknown}`, strategy.nextReason,
    ownResultKnown && Number.isSafeInteger(strategy.nextWinningStreak) ? `連勝 ${strategy.nextWinningStreak}` : null,
    strategy.requestedStyle && strategy.requestedStyle !== strategy.styleName ? `下一手使用「${strategy.requestedStyle}」` : null]
    .filter(Boolean).join(' · ');
}

export function describeCapture(state) {
  const waiting = '等待可出牌的畫面。';
  if (state?.status === 'reconnecting') return {
    label: '面板連線中斷 · 正在重連', waiting: '收到新的牌桌畫面後會繼續分析。',
  };
  if (state?.status === 'blocked') return { label: captureBlockLabel(state.blocked), waiting };
  if (state?.status === 'selecting') return { label: '正在框選牌桌', waiting };
  if (state?.paused) return { label: '擷取已暫停', waiting };
  if (state?.status !== 'live') return { label: '等待擷取', waiting };
  if (state.observation === 'settlement') return { label: '畫面擷取中 · 結算畫面', waiting: '本局結算中。' };
  if (state.observation !== 'table') return {
    label: '畫面擷取中 · 牌桌尚未辨識', waiting: '等待辨識牌桌後開始分析。',
    hint: '確認預覽包含完整牌桌和下方手牌。若畫面被裁切，請重新框選。',
  };
  const label = `已定位牌桌 · 目標在${state.foreground ? '前景' : '背景'}`;
  const turn = state.turn;
  if (!turn?.activeSeat) return { label, waiting: '已定位牌桌，等待確認輪次。' };
  if (turn.activeSeat !== turn.selfSeat) return { label, waiting: `目前輪到${seatNames[turn.activeSeat]}，等待你的回合。` };
  if (turn.canDiscard !== true) return { label, waiting: '目前輪到你，等待確認可出牌。' };
  return { label, waiting: '目前輪到你，等待確認可出牌的牌位。' };
}

export function describeBoardEvidence(evidence) {
  const { remainingTiles, hand, rivers } = evidence ?? {};
  const count = coverage => coverage.seen === 0 ? '0 張' : `${coverage.read}/${coverage.seen} 張`;
  return {
    remaining: Number.isSafeInteger(remainingTiles) ? `${remainingTiles} 張` : unknown,
    hand: hand ? count(hand) : unknown,
    rivers: rivers?.map(({ position, coverage }) => {
      const seat = position === 'bottom' ? '我' : seatNames[position];
      const label = coverage?.partial ? `已辨識 ${coverage.read} 張` : coverage ? count(coverage) : unknown;
      return `${seat} ${label}`;
    }).join(' · ') || unknown,
  };
}

function renderMarkers(state) {
  const overlay = $('markers');
  const decision = state?.decision;
  const recommendedSlots = new Set(recommendationSlots(decision, 'overall'));
  const slots = new Map(state?.turn?.candidateSlots?.map(slot => [slot.id, slot]) ?? []);
  const entries = decision?.candidates.flatMap(candidate => {
    const slot = slots.get(candidate.slotId);
    return slot?.bounds ? [{ ...slot, risk: riskText(candidate.dealInRisk), recommended: recommendedSlots.has(slot.id),
      primary: slot.id === decision.recommendedSlotId }] : [];
  });
  const key = painted && entries?.length ? JSON.stringify([decision.geometryVersion, entries]) : null;
  if (key === previousMarkers) return;
  if (key === null || state.preview?.index !== painted.index) {
    previousMarkers = null;
    overlay.replaceChildren();
    return;
  }
  previousMarkers = key;
  overlay.replaceChildren(...entries.map(({ bounds, id, risk, recommended, primary }) => {
    const [x, y, width, height] = bounds;
    const marker = document.createElement('div');
    marker.className = 'phase2-marker';
    marker.dataset.slotId = id;
    if (recommended) marker.dataset.recommended = '';
    if (primary) {
      marker.dataset.primary = '';
      const center = (x + width / 2) / painted.width;
      if (center < .07) marker.dataset.edge = 'left';
      if (center > .93) marker.dataset.edge = 'right';
    }
    marker.style.left = x / painted.width * 100 + '%';
    marker.style.top = y / painted.height * 100 + '%';
    marker.style.width = width / painted.width * 100 + '%';
    marker.style.height = height / painted.height * 100 + '%';
    if (!recommended || primary) marker.append(node('span', (primary ? '推薦 · ' : '') + risk));
    return marker;
  }));
}

function renderRows(decision, waiting) {
  const turn = decision ? JSON.stringify([decision.runId, decision.roundId, decision.turnId]) : null;
  if (turn !== currentTurn) {
    currentTurn = turn;
    inspectedSlot = null;
  }
  const recommendedSlots = new Set(recommendationSlots(decision, 'overall'));
  const key = turn + JSON.stringify(decision?.candidates.map(candidate => [candidate.slotId, candidate.tile,
    offenseText(candidate.offense), candidate.dealInRisk, candidate.nextSeatImpact]) ?? null) +
    (decision ? JSON.stringify([...recommendedSlots]) : waiting);
  if (key === previousRows) return;
  previousRows = key;
  if (!decision) {
    const row = node('tr', '');
    const cell = node('td', waiting);
    cell.colSpan = 4;
    row.append(cell);
    $('candidates').replaceChildren(row);
    return;
  }
  $('candidates').replaceChildren(...decision.candidates.map((candidate, index) => {
    const row = document.createElement('tr');
    row.dataset.slotId = candidate.slotId;
    row.title = candidate.reasons.join('\n');
    if (recommendedSlots.has(candidate.slotId)) row.className = 'first-choice';
    const risk = node('td', riskText(candidate.dealInRisk));
    const inspect = node('button', '詳情');
    inspect.type = 'button';
    inspect.className = 'candidate-inspect';
    inspect.dataset.inspectSlot = candidate.slotId;
    inspect.setAttribute('aria-label', `第 ${index + 1} 張 ${tileText(candidate.tile)} 的詳情`);
    inspect.setAttribute('aria-controls', 'candidate-detail');
    inspect.setAttribute('aria-expanded', String(inspectedSlot === candidate.slotId));
    risk.append(inspect);
    row.append(node('td', `${index + 1} · ${tileText(candidate.tile)}`), node('td', offenseText(candidate.offense)),
      risk, node('td', riskText(candidate.nextSeatImpact)));
    return row;
  }));
}

function renderCandidateDetail(decision) {
  const selection = decision?.candidates.find(candidate => candidate.slotId === inspectedSlot);
  $('candidate-detail').hidden = !selection;
  for (const button of $('candidates').querySelectorAll('[data-inspect-slot]'))
    button.setAttribute('aria-expanded', String(selection?.slotId === button.dataset.inspectSlot));
  if (!selection) {
    previousDetail = '';
    return;
  }
  const detail = describeCandidateDetails(selection);
  const key = JSON.stringify([selection.slotId, selection.tile, detail]);
  if (key === previousDetail) return;
  previousDetail = key;
  setText('candidate-detail-title', `${tileText(selection.tile)} · 候選詳情`);
  $('candidate-detail-seats').replaceChildren(...detail.opponents.flatMap(opponent => {
    const content = document.createElement('dd');
    content.append(node('p', opponent.observed.join(' · ')));
    if (opponent.estimates.length) content.append(node('p', opponent.estimates.join(' · ')));
    content.append(node('p', '依據 ' + (opponent.evidence.join(' · ') || '未知')));
    return [node('dt', opponent.seat), content];
  }));
  $('candidate-detail-reasons').replaceChildren(...(detail.reasons.length ? detail.reasons : ['推薦依據未知'])
    .map(reason => node('li', reason)));
}

function showDecision(state, { waiting } = describeCapture(state)) {
  const decision = state?.decision;
  renderRows(decision, waiting);
  renderCandidateDetail(decision);
  const find = id => decision?.candidates.find(candidate => candidate.slotId === id);
  const choice = find(decision?.recommendedSlotId);
  const faces = kind => {
    const tiles = new Set();
    for (const id of recommendationSlots(decision, kind)) {
      const candidate = find(id);
      if (candidate) tiles.add(tileText(candidate.tile));
    }
    return [...tiles].join('、') || unknown;
  };
  setText('recommendation', `總推薦　${faces('overall')}`);
  setText('categories', decision?.recommendations || decision?.recommendationGroups ? [
    `攻守兼顧 ${faces('balanced')}`,
    `進攻 ${faces('attack')}`,
    `防守 ${faces('defense')}`,
  ].join('　') : '');
  setText('reasons', choice?.reasons.join('　') ?? '');
  renderMarkers(state);
}

async function paint() {
  if (fetchPreview) return;
  const preview = latest?.preview;
  if (!preview || painted?.index === preview.index) return;
  const report = latest.opponentWaits;
  const abort = new AbortController();
  fetchPreview = abort;
  try {
    const response = await fetch(`/preview/${preview.index}`, {
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(requestTimeoutMs)]),
    });
    if (!response.ok) throw new Error('影格暫時無法顯示。');
    const rgb = new Uint8Array(await response.arrayBuffer());
    if (!latest?.preview || abort.signal.aborted) return;
    if (rgb.length !== preview.width * preview.height * 3) throw new Error('影格尺寸不符。');
    const rgba = new Uint8ClampedArray(preview.width * preview.height * 4);
    for (let source = 0, target = 0; source < rgb.length; source += 3, target += 4) {
      rgba[target] = rgb[source];
      rgba[target + 1] = rgb[source + 1];
      rgba[target + 2] = rgb[source + 2];
      rgba[target + 3] = 255;
    }
    if (canvas.width !== preview.width || canvas.height !== preview.height) {
      canvas.width = preview.width;
      canvas.height = preview.height;
      $('stage').style.setProperty('--capture-ratio', preview.width / preview.height);
    }
    graphics.putImageData(new ImageData(rgba, preview.width, preview.height), 0, 0);
    painted = preview;
    canvas.dataset.frame = String(preview.index);
    $('empty-view').hidden = true;
    setSeatOverlay?.(latest.opponentWaits ? report : null);
    renderMarkers(latest);
  } catch {
    if (!abort.signal.aborted && latest?.preview?.index === preview.index) {
      painted = null;
      setSeatOverlay?.(null);
      renderMarkers(latest);
      setText('empty-view', '影格暫時無法顯示。');
      $('empty-view').hidden = false;
    }
  } finally {
    fetchPreview = null;
    if (latest?.preview && latest.preview.index !== preview.index) void paint();
  }
}

function render(state) {
  latest = state;
  eventStream?.update(state?.eventSequence, config?.key);
  const report = state?.opponentWaits;
  if (!report) setSeatOverlay?.(null);
  const waitKey = report ? JSON.stringify([report.runId, report.roundId, report.source.frameIndex, report.source.timeMs]) : null;
  if (waitKey !== displayedWaits) {
    displayedWaits = waitKey;
    waitPanel?.setReport(report ?? null);
    waitPanel?.setVisible(report != null);
  }
  const status = $('state');
  status.dataset.status = state?.status ?? 'waiting';
  status.dataset.observation = state?.observation ?? '';
  const capture = describeCapture(state);
  setText('state', capture.label);
  setText('target-status', capture.hint ?? {
    selected: '已選取牌桌，從建議模式開始。', cancelled: '已取消框選。', failed: '請重新框選有效的牌桌範圍。',
  }[state?.selectionNotice] ?? '');
  const control = $('auto');
  if (!pendingControl) control.checked = state?.armed === true;
  const observing = state?.controller && state.status === 'live' && !state.paused;
  control.disabled = pendingControl || !observing || state.journalFailed === true;
  const autoSwitch = control.labels[0];
  if (control.disabled) {
    autoSwitch.title = pendingControl ? '正在套用控制設定。'
      : state?.controller === false ? '另一個分頁正在控制。'
      : state?.journalFailed ? '事件紀錄無法寫入，請重新啟動並使用可寫入的紀錄檔。'
      : capture.label;
  } else {
    autoSwitch.removeAttribute('title');
  }
  const targetOverlay = $('target-overlay');
  if (!pendingControl) targetOverlay.checked = state?.overlay?.enabled === true;
  targetOverlay.disabled = pendingControl || !observing;
  setText('overlay-status', state?.overlay?.visible ? `原視窗顯示 ${state.overlay.markers} 個標註。`
    : state?.overlay?.enabled ? state.paused ? '原視窗標註已暫停。' : '等待目標視窗的有效牌位。'
      : state?.overlay?.reason ? '原視窗標註暫時無法使用。' : '');
  const controlsBlocked = pendingControl || !state?.controller || state.status === 'selecting';
  const keepCursor = $('keep-cursor');
  if (!pendingControl) keepCursor.checked = state?.clickMode !== 'pointer';
  keepCursor.disabled = controlsBlocked;
  $('pause').disabled = $('select-target').disabled = controlsBlocked;
  $('mode').disabled = $('style').disabled = controlsBlocked || !state.strategy;
  setText('pause', state?.paused ? '繼續擷取' : '暫停擷取');
  setText('control-status', state?.status === 'reconnecting' ? '等待面板重新連線。' :
    state?.controller === false ? '另一個分頁正在控制。' : state?.journalFailed
    ? '事件紀錄無法寫入。建議可繼續查看，代點需重新啟動並使用可寫入的紀錄檔。' : state?.armed
    ? state.foreground ? '已開啟。' + (refusedReasons[state.refusal] ?? '只有目前可驗證的出牌機會才會點擊。')
      : '已開啟。請切回目標視窗。'
    : '由你出牌。自動點擊已關閉。');
  const remaining = state?.status === 'live' ? state.turn?.countdownSeconds : null;
  setText('countdown', Number.isInteger(remaining) ? remaining + ' 秒' : unknown);
  setText('turn', seatNames[state?.turn?.activeSeat] ?? unknown);
  const evidence = describeBoardEvidence(state?.boardEvidence);
  setText('remaining-tiles', evidence.remaining);
  setText('hand-evidence', evidence.hand);
  setText('river-evidence', evidence.rivers);
  const strategy = state?.strategy;
  if (!pendingControl) {
    $('mode').value = strategy?.mode ?? 'offense';
    if (strategy) $('style').value = strategy.requestedStyle;
  }
  setText('strategy', strategy ? `${strategy.styleName} · ${modes[strategy.mode]}` : unknown);
  setText('strategy-reason', strategy?.reason ?? '');
  setText('strategy-next', describeNextStrategy(strategy, state?.lastResult));
  const source = state?.source;
  setText('source', source ? `影格 ${source.frameIndex} · ${(source.timeMs / 1000).toFixed(2)} 秒` : '等待影格');
  const action = state?.lastAction;
  setText('action', action ? `${tileText(action.tile)} · ${action.turnId} · 影格 ${action.frameIndex}` : '尚未點擊');
  const result = state?.lastResult;
  setText('result', result?.outcome === 'draw' ? '流局' : result?.outcome === 'win'
    ? `胡牌${Number.isFinite(result.netDelta) ? ` · 本人 ${result.netDelta}` : ''}` : unknown);
  clearTimeout(expiryTimer);
  showDecision(state, capture);
  if (state?.decision && state.validMs > 0) {
    expiryTimer = setTimeout(() => {
      if (latest === state) {
        latest = { ...state, decision: null };
        showDecision(latest);
      }
    }, state.validMs);
  }
  if (!state?.preview) {
    fetchPreview?.abort();
    painted = null;
    setSeatOverlay?.(null);
    $('empty-view').hidden = false;
    setText('empty-view', status.textContent);
  } else {
    void paint();
  }
}

async function command(active, commandName, value, timeoutMs) {
  const signal = timeoutMs === null ? active.abort.signal :
    AbortSignal.any([active.abort.signal, AbortSignal.timeout(timeoutMs)]);
  const response = await fetch(active.endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
    body: JSON.stringify({ command: commandName, ...(typeof value === 'boolean' ? { enabled: value } : { value }) }) });
  if (!response.ok) throw new Error('控制暫時無法使用。');
  return response.json();
}

async function control(commandName, value) {
  const active = connection;
  if (pendingControl || !active?.endpoint) return;
  const request = {};
  pendingControl = request;
  for (const id of ['auto', 'keep-cursor', 'target-overlay', 'pause', 'select-target', 'mode', 'style']) $(id).disabled = true;
  let error;
  try {
    // Reselection stays open for the user and ends when the connection is released.
    const timeoutMs = commandName === 'select-target' ? null : commandName === 'overlay' ? 17000 : requestTimeoutMs;
    const ack = await command(active, commandName, value, timeoutMs);
    if (pendingControl !== request) return;
    if (latest && ack && latest.revision <= ack.revision) latest = ack;
    if (ack && commandName === 'style') {
      try { localStorage.setItem(preferenceKey, value); } catch { /* The live selection still applies. */ }
    }
  } catch (failure) {
    if (failure.name === 'TimeoutError') reconnect(active);
    error = failure;
  } finally {
    if (pendingControl === request) {
      pendingControl = null;
      render(latest);
      if (error) setText('control-status', error.message);
    }
  }
}

async function connect() {
  if (connection || document.hidden) return;
  const active = { abort: new AbortController(), stream: null, endpoint: null, lastUpdate: 0, heartbeat: false };
  connection = active;
  try {
    const response = await fetch('/config', { signal: AbortSignal.any([
      active.abort.signal, AbortSignal.timeout(requestTimeoutMs),
    ]) });
    if (!response.ok) throw new Error('讀取面板設定失敗。');
    const nextConfig = await response.json();
    if (connection !== active) return;
    config = nextConfig;
    $('select-target').hidden = !config.canReselect;
    preferenceKey = 'open-mahjong.phase2.style.' + config.strategy.profileVersion;
    $('style').replaceChildren(...config.strategy.styles.map(name => Object.assign(node('option', name), { value: name })));
    $('style-picker').hidden = config.strategy.styles.length < 2;
    const query = new URLSearchParams({ key: config.key, id: crypto.randomUUID() });
    try {
      const saved = localStorage.getItem(preferenceKey);
      if (config.strategy.styles.includes(saved)) query.set('style', saved);
    } catch { /* Local storage can be unavailable in a restricted browser. */ }
    active.endpoint = `/control?${query}`;
    active.lastUpdate = performance.now();
    active.stream = new EventSource(`/stream?${query}`);
    active.stream.onmessage = event => {
      if (connection !== active) return;
      const state = JSON.parse(event.data);
      active.lastUpdate = performance.now();
      if (state.controller === false && state.status === 'waiting') reconnect(active);
      else render(state);
    };
    active.stream.onerror = () => reconnect(active);
  } catch {
    reconnect(active);
  }
}

function reconnect(active) {
  if (connection !== active) return;
  leave({ status: 'reconnecting' });
  reconnectTimer = setTimeout(connect, 500);
}

function leave(state = null) {
  clearTimeout(reconnectTimer);
  reconnectTimer = null;
  const active = connection;
  if (!active) return;
  connection = null;
  pendingControl = null;
  eventStream?.pause();
  active.abort.abort();
  if (active.stream) {
    active.stream.close();
    navigator.sendBeacon(active.endpoint, new Blob(['{"command":"release"}'], { type: 'application/json' }));
  }
  render(state);
}

function maintainConnection() {
  const active = connection;
  if (!active?.stream || document.hidden) return;
  if (performance.now() - active.lastUpdate > config.leaseMs * 2) {
    reconnect(active);
    return;
  }
  if (!latest?.controller || active.heartbeat) return;
  active.heartbeat = true;
  void command(active, 'heartbeat', undefined, config.leaseMs).catch(() => reconnect(active)).finally(() => {
    active.heartbeat = false;
  });
}

async function launchLayout() {
  let initialLayout;
  try {
    const response = await fetch('/layout', { signal: AbortSignal.timeout(requestTimeoutMs) });
    if (response.ok) initialLayout = await response.json();
  } catch { /* The editor can start with the default layout. */ }
  mountPanelLayout({
    grid: $('dashboard-layout'),
    toolbar: $('layout-toolbar'),
    initialLayout,
    async onSave(layout) {
      const response = await fetch('/layout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(layout),
        signal: AbortSignal.timeout(requestTimeoutMs),
      });
      if (!response.ok) throw new Error('儲存布局失敗。');
    },
  });
}

function launch() {
  $('auto').addEventListener('change', event => void control('auto', event.target.checked));
  $('keep-cursor').addEventListener('change', event => void control('click-mode', event.target.checked ? 'window' : 'pointer'));
  $('target-overlay').addEventListener('change', event => void control('overlay', event.target.checked));
  $('pause').addEventListener('click', () => void control('pause', !latest?.paused));
  $('select-target').addEventListener('click', () => void control('select-target'));
  $('mode').addEventListener('change', event => void control('mode', event.target.value));
  $('style').addEventListener('change', event => void control('style', event.target.value));
  $('candidates').addEventListener('click', event => {
    const button = event.target.closest('button[data-inspect-slot]');
    if (!button || !latest?.decision) return;
    const slot = button.dataset.inspectSlot;
    inspectedSlot = inspectedSlot === slot ? null : slot;
    renderCandidateDetail(latest.decision);
    if (inspectedSlot) $('candidate-detail-title').focus();
  });
  $('candidate-detail-close').addEventListener('click', () => {
    const button = [...$('candidates').querySelectorAll('button[data-inspect-slot]')]
      .find(item => item.dataset.inspectSlot === inspectedSlot);
    inspectedSlot = null;
    renderCandidateDetail(latest?.decision);
    button?.focus();
  });
  setInterval(maintainConnection, 1000);
  window.addEventListener('pagehide', () => leave());
  document.addEventListener('visibilitychange', () => document.hidden ? leave() : void connect());
  void launchLayout();
  void connect();
}

if (canvas) launch();
