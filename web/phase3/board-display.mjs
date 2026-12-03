const unknown = '未知';
const seats = new Map([['left', '左家'], ['top', '對家'], ['right', '右家'], ['bottom', '我']]);
const downstreamSeat = direction => direction === 'clockwise' ? 'left' : 'right';
const honors = { E: '東風', S: '南風', W: '西風', N: '北風', C: '紅中', F: '發財', P: '白板' };
const suits = { m: '萬', p: '筒', s: '條' };
const honorFaces = { E: 0x1f000, S: 0x1f001, W: 0x1f002, N: 0x1f003, C: 0x1f004, F: 0x1f005, P: 0x1f006 };
const suitFaces = { m: 0x1f007, s: 0x1f010, p: 0x1f019 };
const honorColumns = { E: 0, S: 1, W: 2, N: 3, F: 5, C: 6, P: 7 };
const suitRows = { s: 0, m: 1, p: 2 };
const activityKinds = new Map([
  ['discard', ['捨牌', '打']], ['chi', ['吃牌', '吃']], ['peng', ['碰牌', '碰']], ['kong', ['槓牌', '槓']],
  ['pass', ['未吃 · 已看到上家正常摸牌，前一張留在牌河', '未吃']], ['meld', ['副露', '露']], ['win', ['胡牌', '胡']],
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
  ['capture-region-occluded', 'A · 螢幕區域擷取因牌桌被遮住而暫停。請移開遮擋視窗，或在設定切換至 B · 指定視窗。'],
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
  onMode, onAuto, onCapturePaused, onSelectTarget, onClickMode, onOverlay, onStrategyMode, onStrategyStyle, readOnly = false,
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
        ${canControlCapture ? `<div class="display-capture-controls" role="group" aria-label="視窗擷取控制" hidden>
          <button type="button" class="display-capture-control" data-capture-pause disabled>暫停擷取</button>
          <button type="button" class="display-capture-control" data-capture-select disabled>重新框選</button>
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
        <section class="display-panel display-our-waits" aria-label="出牌後的聽張">
          <div class="display-heading"><h2>出牌後的聽張</h2><small data-board-own-waits></small></div>
          <div class="display-pills" data-board-own-tiles></div>
        </section>
        <section class="display-panel display-stream">
          <div class="display-heading"><h2>即時事件流</h2><small>最新在上</small></div>
          <ol class="display-events" tabindex="0" aria-label="牌局事件"></ol>
        </section>
      </div>
      <div class="display-side">
        <section class="display-panel display-decision">
          <div class="display-heading"><h2>總推薦</h2><small data-board-deadline></small></div>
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
          <div class="display-heading"><h2>四家分析</h2><small data-board-analysis-state>等牌組推估</small></div>
          <div class="display-seats"${readOnly ? '' : ' tabindex="0" role="region" aria-label="四家分析明細"'}></div>
        </section>
      </div>
    </div>`;

  const query = selector => root.querySelector(selector);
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
  const ownWaitTitle = query('[data-board-own-waits]');
  const ownWaitTiles = query('[data-board-own-tiles]');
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
  let renderedEvents = new Map();
  let decisionKey;
  let comparisonKey;
  let ownWaitsKey;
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
    const rivers = array(evidence?.rivers).filter(river => seats.has(river?.position)).map(({ position, coverage }) =>
      seatHeading(position, turnDirection) + ' ' + count(coverage));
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
      rivers.some(label => !label.endsWith(unknown)) ? '牌河 ' + rivers.join('／') : null,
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

  function showDecision(model, candidates, recommended) {
    const decision = model.decision;
    const previous = !readOnly && !recommended.length ? model.lastPreviewDecision : null;
    const previousChoices = recommendations(previous, array(previous?.candidates), 'overall');
    const saved = previousChoices.length > 0 &&
      (['expired', 'waiting-rack'].includes(model.adviceState) || model.analysisPaused === true);
    const displayed = saved ? previousChoices : recommended;
    const selected = displayed[0];
    const remaining = model.remainingMs;
    setText(query('[data-board-deadline]'), Number.isFinite(remaining)
      ? '剩 ' + (Math.ceil(Math.max(0, remaining) / 100) / 10).toFixed(1) + ' 秒' : '出牌時限未知');
    const names = selected ? distinctTiles(displayed) : ['—'];
    const tied = displayed.length > 1;
    const stateLabel = !readOnly ? adviceStates.get(model.adviceState) : null;
    const slots = saved ? stateLabel : selected ? '牌位 ' + recommended.map(item => slotLabel(item.slotId)).join(' · ')
      : stateLabel ?? (decision?.eligible === false ? '尚不可出牌' : '等待可判斷的牌局資料');
    const reason = selected ? reasons(selected) || '推薦理由未知' : '';
    const tags = recommendationKinds.map(([kind, label]) => {
      const choices = recommendations(decision, candidates, kind);
      const faces = distinctTiles(choices).join('、');
      const detail = choices.length === 1 ? faces + ' ' + slotLabel(choices[0].slotId) : faces || unknown;
      return label + '｜' + detail;
    });
    const action = model.action;
    if (action) tags.unshift((nonempty(action.label) ?? '點牌') + ' · ' + statusLabel(action.status));
    const nextDecisionKey = JSON.stringify([names, tied, saved, slots, reason, tags]);
    if (nextDecisionKey !== decisionKey) {
      decisionKey = nextDecisionKey;
      recommendedTiles.replaceChildren(...names.map(name => node('span', name, 'display-tile')));
      query('.display-hero').toggleAttribute('data-tied', tied);
      query('.display-choice').textContent = saved ? '本巡最後建議' : tied ? '並列推薦' : selected ? '打 ' + names[0] : unknown;
      query('[data-recommended-slot]').textContent = slots;
      query('.display-reason').textContent = reason;
      pills.replaceChildren(...tags.map(tag => node('span', tag, 'display-pill')));
    }
    if (lastAdvice) {
      const showPrevious = !saved && previousChoices.length > 0;
      setText(lastAdvice, showPrevious ? '上次建議 · ' + distinctTiles(previousChoices).join('、') : '');
      lastAdvice.hidden = !showPrevious;
    }

    setText(query('[data-candidate-count]'), Array.isArray(decision?.candidates) ? candidates.length + ' 個' : unknown);
    const recommendedIds = new Set(recommended.map(candidate => candidate.slotId));
    const orderedCandidates = [...recommended, ...candidates.filter(candidate => !recommendedIds.has(candidate.slotId))];
    const entries = orderedCandidates.map(candidate => ({ id: candidate.slotId, tile: tileLabel(candidate.tile),
      recommended: recommendedIds.has(candidate.slotId), metrics: [numberLabel(candidate.offense?.shanten),
        numberLabel(candidate.offense?.ukeire), riskLabel(candidate.dealInRisk), impactLabel(candidate.nextSeatImpact)],
      detail: reasons(candidate) || unknown }));
    const nextComparisonKey = JSON.stringify(entries);
    if (nextComparisonKey === comparisonKey) return;
    comparisonKey = nextComparisonKey;
    hovering = null;
    const rows = entries.flatMap(({ id, tile, recommended, metrics, detail }) => {
      const row = node('tr');
      if (id != null) row.dataset.slotId = String(id);
      row.dataset.recommended = String(recommended);
      const heading = node('th');
      heading.scope = 'row';
      const inspect = node('button', undefined, 'display-inspect-slot');
      inspect.type = 'button';
      inspect.append(node('span', tile + ' '), node('small', slotLabel(id)));
      inspect.addEventListener('click', () => { inspecting = id; showOwnWaits(); });
      row.addEventListener('pointerenter', () => { hovering = id; showOwnWaits(); });
      row.addEventListener('pointerleave', () => { hovering = null; showOwnWaits(); });
      heading.append(inspect);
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
      const blank = node('td', '候選牌位未知');
      blank.colSpan = 6;
      const row = node('tr');
      row.append(blank);
      rows.push(row);
    }
    comparison.replaceChildren(...rows);
  }

  function showOwnWaits() {
    const candidate = candidatesById.get(inspecting ?? hovering) ?? selectedCandidate;
    setText(ownWaitTitle, candidate ? '打 ' + tileLabel(candidate.tile) + ' ' + slotLabel(candidate.slotId) : '等待候選牌');
    const waits = candidate?.waits;
    const values = Array.isArray(waits) ? waits.map(({ tile, remaining }) =>
      tileLabel(tile) + (Number.isSafeInteger(remaining) ? ' ×' + remaining : '')) : [];
    if (!values.length) values.push(Array.isArray(waits) ? '尚未聽牌' : unknown);
    const key = JSON.stringify(values);
    if (key !== ownWaitsKey) {
      ownWaitsKey = key;
      ownWaitTiles.replaceChildren(...values.map(value => node('span', value, 'display-pill')));
    }
    showCandidateRisk(candidate);
  }

  function showSeat(name, seat, waits, position = null) {
    const publicView = position === null;
    const card = node('article', undefined, publicView ? 'display-seat display-public' : 'display-seat');
    if (!publicView) card.dataset.seatPosition = position;
    const heading = readOnly ? card : node('header', undefined, 'display-seat-heading');
    const body = readOnly ? card : node('div', undefined, 'display-seat-data');
    heading.append(node('h3', name));
    if (waits.status) heading.append(node('small', waits.status));
    else if (!readOnly && publicView) heading.append(node('small', '尚無可顯示的推估'));
    if (!publicView) {
      const hand = Array.isArray(seat?.hand) ? seat.hand.map(tileLabel).join('、') || '0 張' : unknown;
      const melds = Array.isArray(seat?.melds) ? seat.melds.map(group => array(group).map(tileLabel).join('、')).join('／') || '0 組' : unknown;
      const facts = readOnly ? card : node('div', undefined, 'display-seat-facts');
      facts.append(node('small', '手牌 ' + hand), node('small', '副露 ' + melds + ' · 捨牌 ' + numberLabel(seat?.discardCount)));
      if (!readOnly) body.append(facts);
    }
    const list = node('ul', undefined, 'display-waits');
    for (const group of waits.groups) {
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
    if (!readOnly && !publicView) {
      let activity = seatActivities.get(position);
      if (!activity) {
        const list = node('ol', undefined, 'display-seat-activity');
        list.tabIndex = 0;
        list.hidden = true;
        activity = { list, rows: new Map(), scope: undefined };
        seatActivities.set(position, activity);
      }
      const label = (position === 'bottom' ? '我的動作' : name + '動作') + '，依時間由早到晚';
      if (activity.list.getAttribute('aria-label') !== label) activity.list.setAttribute('aria-label', label);
      body.append(activity.list);
    }
    if (!readOnly) card.append(heading, body);
    return card;
  }

  function showSeats(model, bySeat) {
    setText(analysisState, model.analysisPaused ? '暫停 · 上次分析' : '等牌組推估');
    function cardFor(position, name, seat) {
      const waits = seatWaitDisplay(seat, model.remainingTiles);
      const key = JSON.stringify([name, waits.status, seat?.hand, seat?.melds, seat?.discardCount,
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
      if (position === null) return cardFor(null, '別人怎麼讀我', model.publicView);
      const name = !readOnly && position === 'bottom' ? '真實的我' : seatHeading(position, model.turnDirection);
      return cardFor(position, name, bySeat.get(position));
    });
    cards.forEach((card, index) => {
      if (seatList.children[index] !== card) seatList.insertBefore(card, seatList.children[index] ?? null);
    });
    const scope = JSON.stringify([model.runId, model.roundId]);
    for (const [position, activity] of seatActivities) {
      showSeatActivity(activity, scope, bySeat.get(position)?.activity, activityScroll.get(position));
      if (focused === activity.list && doc.activeElement !== focused && !activity.list.hidden)
        activity.list.focus({ preventScroll: true });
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
        const [action, symbol] = entry.kind === 'meld' && !Number.isFinite(entry.timeMs) ? ['已見副露，時間未知', '已露']
          : activityKinds.get(entry.kind) ?? ['未知動作', '？'];
        const time = timestamp(entry.timeMs);
        const names = tiles.map(tile => {
          const name = tileLabel(tile);
          return name === unknown ? '未知牌' : name;
        });
        ticket = node('li', undefined, 'display-activity-ticket');
        ticket.title = (time === unknown ? [] : [time]).concat(action, names).join(' · ');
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
      const key = JSON.stringify([id, label, time, note]);
      const previous = renderedEvents.get(uniqueId);
      let row = previous?.row;
      if (previous?.key !== key) {
        row = node('li');
        if (event) {
          if (id !== null) row.dataset.eventId = id;
          const detail = node('div');
          detail.append(node('strong', label));
          if (note) detail.append(node('small', note));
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
    query('[data-board-status]').textContent = holdReason === 'capture-region-occluded' && !readOnly
      ? '牌桌遭遮擋' : statusLabel(model.status);
    const holdReason = nonempty(model.blockedReason);
    blocked.textContent = holdReason ? '暫緩操作 · ' + (!readOnly && liveCaptureReasons.get(holdReason) || statusLabel(holdReason)) : '';
    blocked.hidden = !holdReason;
    query('[data-board-scope]').textContent = scopeLabel(model.roundId, '局', /(?:round-?|\/r)(\d+)$/iu) +
      ' · ' + scopeLabel(model.turnId, '巡', /(?:turn-?|[-/]t)(\d+)$/iu);
    const clock = timestamp(model.sourceTimeMs);
    query('[data-board-clock]').textContent = clock + ' · 影格 ' + numberLabel(model.frameIndex);

    const bySeat = new Map(array(model.seats).filter(Boolean).map(seat => [seat.position, seat]));
    const candidates = array(model.decision?.candidates).filter(Boolean);
    const recommended = model.decision?.eligible === false ? [] : recommendations(model.decision, candidates, 'overall');
    selectedCandidate = recommended[0];
    candidatesById = new Map(candidates.filter(candidate => candidate.slotId != null).map(candidate => [candidate.slotId, candidate]));
    if (model.turnId !== lastTurn) { inspecting = null; hovering = null; lastTurn = model.turnId; }
    drawPreview(model, imageUrl, bySeat, recommended);
    showDecision(model, candidates, recommended);
    showOwnWaits();
    showSeats(model, bySeat);
    showEvents(model.events);
  }

  render();
  return { render };
}
