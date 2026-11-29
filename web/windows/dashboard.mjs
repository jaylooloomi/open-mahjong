const $ = id => document.getElementById(id);
const unknown = '未知';
const honors = { E: '東', S: '南', W: '西', N: '北', C: '中', F: '發', P: '白' };
const suits = { m: '萬', p: '筒', s: '索' };
const seatNames = { bottom: '底家', left: '左家', top: '對家', right: '右家' };
const modes = { offense: '偏進攻', defense: '偏防守' };
const riskLevels = { low: '低', medium: '中', moderate: '中', high: '高', severe: '很高', critical: '很高' };
const blockedReasons = {
  'window-identity-changed': '找不到選定的視窗', 'window-hidden-or-minimized': '視窗已隱藏或最小化',
  'capture-region-occluded': '擷取範圍被其他視窗蓋住', 'capture-region-not-on-one-monitor': '擷取範圍移出單一螢幕',
  'capture-region-outside-client': '擷取範圍超出視窗', 'capture-geometry-changed': '擷取中視窗位置改變',
};
const refusedReasons = {
  'already-clicked': '此回合已點擊一次。', 'click-deadline-passed': '候選畫面已過期，等待新影格。',
  'click-frame-pixels-changed': '目標畫面已改變，正在重驗。',
  'click-target-not-current': '目標未在前景或位置已改變。',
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
const setText = (id, content) => { if ($(id).textContent !== content) $(id).textContent = content; };
const node = (tag, content) => Object.assign(document.createElement(tag), { textContent: content });
const canvas = $('board');
const graphics = canvas.getContext('2d');
let stream;
let endpoint;
let latest = null;
let painted = null;
let fetchPreview = null;
let expiryTimer = null;
let previousRows = '';
let previousMarkers = null;
let pendingControl = false;

function renderMarkers(state) {
  const overlay = $('markers');
  const decision = state?.decision;
  const slots = new Map(state?.turn?.candidateSlots?.map(slot => [slot.id, slot]) ?? []);
  const entries = decision?.candidates.flatMap(candidate => {
    const slot = slots.get(candidate.slotId);
    return slot?.bounds ? [{ ...slot, risk: riskText(candidate.dealInRisk), primary: slot.id === decision.recommendedSlotId }] : [];
  });
  const key = painted && entries?.length ? JSON.stringify([decision.geometryVersion, entries]) : null;
  if (key === previousMarkers) return;
  if (key === null || state.preview?.index !== painted.index) {
    previousMarkers = null;
    overlay.replaceChildren();
    return;
  }
  previousMarkers = key;
  overlay.replaceChildren(...entries.map(({ bounds, id, risk, primary }) => {
    const [x, y, width, height] = bounds;
    const marker = document.createElement('div');
    marker.className = 'phase2-marker';
    marker.dataset.slotId = id;
    if (primary) {
      marker.dataset.recommended = '';
      const center = (x + width / 2) / painted.width;
      if (center < .07) marker.dataset.edge = 'left';
      if (center > .93) marker.dataset.edge = 'right';
    }
    marker.style.left = x / painted.width * 100 + '%';
    marker.style.top = y / painted.height * 100 + '%';
    marker.style.width = width / painted.width * 100 + '%';
    marker.style.height = height / painted.height * 100 + '%';
    marker.append(node('span', (primary ? '推薦 · ' : '') + risk));
    return marker;
  }));
}

function renderRows(decision) {
  const key = JSON.stringify(decision?.candidates.map(candidate => [candidate.slotId, candidate.tile,
    offenseText(candidate.offense), candidate.dealInRisk, candidate.nextSeatImpact]) ?? null) +
    (decision?.recommendedSlotId ?? '');
  if (key === previousRows) return;
  previousRows = key;
  if (!decision) {
    const row = node('tr', '');
    const cell = node('td', '等待可出牌的畫面。');
    cell.colSpan = 4;
    row.append(cell);
    $('candidates').replaceChildren(row);
    return;
  }
  $('candidates').replaceChildren(...decision.candidates.map((candidate, index) => {
    const row = document.createElement('tr');
    row.dataset.slotId = candidate.slotId;
    row.title = candidate.reasons.join('\n');
    if (candidate.slotId === decision.recommendedSlotId) row.className = 'first-choice';
    const risk = node('td', riskText(candidate.dealInRisk));
    const perSeat = candidate.dealInRisk?.bySeat?.map(seat => {
      const readiness = seat.tenpai;
      const estimate = estimateText(readiness?.probability, readiness?.calibrated);
      const wait = estimateText(readiness?.waitProbability, readiness?.waitCalibrated);
      const known = readiness?.state === 'ready' ? '已聽牌' : readiness?.state === 'not-ready' ? '未聽牌' :
        readiness?.state === 'declared' ? '已宣告聽牌' : null;
      const danger = riskText(seat);
      return known || estimate || wait || danger !== unknown ? [
        seatNames[seat.position], known ?? (estimate && '聽牌 ' + estimate),
        wait && '等' + tileText(candidate.tile) + ' ' + wait, danger !== unknown && '放槍 ' + danger,
      ].filter(Boolean).join(' · ') : null;
    }).filter(Boolean) ?? [];
    if (perSeat.length > 0) {
      const details = document.createElement('details');
      details.append(node('summary', '各家'), ...perSeat.map(line => node('p', line)));
      risk.append(details);
    }
    row.append(node('td', `${index + 1} · ${tileText(candidate.tile)}`), node('td', offenseText(candidate.offense)),
      risk, node('td', riskText(candidate.nextSeatImpact)));
    return row;
  }));
}

function showDecision(state) {
  const decision = state?.decision;
  renderRows(decision);
  const find = id => decision?.candidates.find(candidate => candidate.slotId === id);
  const choice = find(decision?.recommendedSlotId);
  setText('recommendation', `總推薦　${tileText(choice?.tile)}`);
  const choices = decision?.recommendations;
  setText('categories', choices ? [
    `攻守兼顧 ${tileText(find(choices.balanced)?.tile)}`,
    `進攻 ${tileText(find(choices.attack)?.tile)}`,
    `防守 ${tileText(find(choices.defense)?.tile)}`,
  ].join('　') : '');
  setText('reasons', choice?.reasons.join('　') ?? '');
  renderMarkers(state);
}

async function paint() {
  if (fetchPreview) return;
  const preview = latest?.preview;
  if (!preview || painted?.index === preview.index) return;
  const abort = new AbortController();
  fetchPreview = abort;
  try {
    const response = await fetch(`/preview/${preview.index}`, { signal: abort.signal });
    if (!response.ok) return;
    const rgb = new Uint8Array(await response.arrayBuffer());
    if (!latest?.preview || abort.signal.aborted || rgb.length !== preview.width * preview.height * 3) return;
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
      $('stage').style.aspectRatio = `${preview.width} / ${preview.height}`;
    }
    graphics.putImageData(new ImageData(rgba, preview.width, preview.height), 0, 0);
    painted = preview;
    canvas.dataset.frame = String(preview.index);
    $('empty-view').hidden = true;
    renderMarkers(latest);
  } catch {
    if (!abort.signal.aborted) $('empty-view').hidden = false;
  } finally {
    fetchPreview = null;
  }
}

function render(state) {
  latest = state;
  const status = $('state');
  status.dataset.status = state?.status ?? 'waiting';
  const liveLabel = state?.foreground ? '監看中 · 目標在前景' : '監看中 · 目標在背景';
  setText('state', state?.status === 'live' ? liveLabel : state?.status === 'blocked' ?
    blockedReasons[state.blocked] ?? '擷取中斷' : state?.paused ? '擷取已暫停' : '等待擷取');
  const control = $('auto');
  if (!pendingControl) control.checked = state?.armed === true;
  control.disabled = pendingControl || !(state?.controller && state.status === 'live' && !state.paused);
  $('pause').disabled = pendingControl || !state?.controller;
  $('mode').disabled = $('style').disabled = pendingControl || !state?.controller || !state.strategy;
  setText('pause', state?.paused ? '繼續擷取' : '暫停擷取');
  setText('control-status', state?.controller === false ? '另一個分頁正在控制。' : state?.armed
    ? state.foreground ? '已開啟。' + (refusedReasons[state.refusal] ?? '只有目前可驗證的出牌機會才會點擊。')
      : '已開啟。請切回目標視窗。'
    : '由你出牌。自動點擊已關閉。');
  const remaining = state?.status === 'live' ? state.turn?.countdownSeconds : null;
  setText('countdown', Number.isInteger(remaining) ? remaining + ' 秒' : unknown);
  setText('turn', seatNames[state?.turn?.activeSeat] ?? unknown);
  const strategy = state?.strategy;
  if (!pendingControl) {
    $('mode').value = strategy?.mode ?? 'offense';
    if (strategy) $('style').value = strategy.requestedStyle;
  }
  setText('strategy', strategy ? `${strategy.styleName} · ${modes[strategy.mode]}` : unknown);
  setText('strategy-reason', strategy?.reason ?? '');
  const changes = strategy?.requestedStyle !== strategy?.styleName ? `下一手使用「${strategy.requestedStyle}」。` : '';
  setText('strategy-next', strategy ? `下局${modes[strategy.nextMode]} · ${strategy.nextReason}${changes}` : '');
  const source = state?.source;
  setText('source', source ? `影格 ${source.frameIndex} · ${(source.timeMs / 1000).toFixed(2)} 秒` : '等待影格');
  const action = state?.lastAction;
  setText('action', action ? `${tileText(action.tile)} · ${action.turnId} · 影格 ${action.frameIndex}` : '尚未點擊');
  const result = state?.lastResult;
  setText('result', result?.outcome === 'draw' ? '流局' : result?.outcome === 'win'
    ? `胡牌${Number.isFinite(result.netDelta) ? ` · 本人 ${result.netDelta}` : ''}` : unknown);
  clearTimeout(expiryTimer);
  showDecision(state);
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
    $('empty-view').hidden = false;
    setText('empty-view', status.textContent);
  } else {
    void paint();
  }
}

async function command(commandName, value) {
  if (!endpoint) return;
  const response = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ command: commandName, ...(typeof value === 'boolean' ? { enabled: value } : { value }) }) });
  if (!response.ok) throw new Error('控制暫時無法使用。');
  return response.json();
}

async function control(commandName, value) {
  if (pendingControl) return;
  pendingControl = true;
  for (const id of ['auto', 'pause', 'mode', 'style']) $(id).disabled = true;
  let error;
  try {
    const ack = await command(commandName, value);
    if (latest && ack && latest.revision <= ack.revision) latest = ack;
    if (ack && commandName === 'style') {
      try { localStorage.setItem(preferenceKey, value); } catch { /* The live selection still applies. */ }
    }
  } catch (failure) {
    error = failure;
  } finally {
    pendingControl = false;
    render(latest);
    if (error) setText('control-status', error.message);
  }
}

$('auto').addEventListener('change', event => void control('auto', event.target.checked));
$('pause').addEventListener('click', () => void control('pause', !latest?.paused));
$('mode').addEventListener('change', event => void control('mode', event.target.value));
$('style').addEventListener('change', event => void control('style', event.target.value));
const config = await (await fetch('/config')).json();
const preferenceKey = 'open-mahjong.phase2.style.' + config.strategy.profileVersion;
$('style').replaceChildren(...config.strategy.styles.map(name => Object.assign(node('option', name), { value: name })));
$('style-picker').hidden = config.strategy.styles.length < 2;
function connect() {
  if (stream || document.hidden) return;
  const query = new URLSearchParams({ key: config.key, id: crypto.randomUUID() });
  try {
    const saved = localStorage.getItem(preferenceKey);
    if (config.strategy.styles.includes(saved)) query.set('style', saved);
  } catch { /* Local storage can be unavailable in a restricted browser. */ }
  endpoint = `/control?${query}`;
  stream = new EventSource(`/stream?${query}`);
  stream.onmessage = event => render(JSON.parse(event.data));
  stream.onerror = () => {
    leave();
    setTimeout(connect, 500);
  };
}

function leave() {
  if (!stream) return;
  navigator.sendBeacon(endpoint, new Blob(['{"command":"release"}'], { type: 'application/json' }));
  stream.close();
  stream = null;
  endpoint = null;
  render(null);
}

setInterval(() => {
  if (latest?.controller && !document.hidden) void command('heartbeat').catch(() => {});
}, Math.floor(config.leaseMs / 3));
window.addEventListener('pagehide', leave);
document.addEventListener('visibilitychange', () => document.hidden ? leave() : connect());
connect();
