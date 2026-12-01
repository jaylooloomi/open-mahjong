const unknown = '未知';
const seats = new Map([['left', '左家'], ['top', '對家'], ['right', '右家'], ['bottom', '我']]);
const liveSeatOrder = ['top', 'left', 'right', 'bottom'];
const honors = { E: '東風', S: '南風', W: '西風', N: '北風', C: '紅中', F: '發財', P: '白板' };
const suits = { m: '萬', p: '筒', s: '條' };
const riskLevels = { low: '低', medium: '中', high: '高', 'very-high': '極高' };
const recommendationKinds = [['balanced', '攻守兼顧'], ['attack', '進攻首選'], ['defense', '防守首選']];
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
export function mountBoardDisplay(root, { onMode, onAuto, readOnly = false } = {}) {
  const doc = root.ownerDocument;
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
      </div>
    </header>
    <div class="display-status" aria-label="擷取狀態">
      <strong data-board-status></strong>
      <span data-board-scope></span>
      <time data-board-clock></time>
      <span class="display-blocked" data-board-blocked hidden></span>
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
          <div class="display-hero">
            <div class="display-recommended-tiles"></div>
            <div><div class="display-choice"></div><small data-recommended-slot></small></div>
          </div>
          <p class="display-reason"></p>
          <div class="display-pills"></div>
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
          <div class="display-heading"><h2>四家分析</h2><small>等牌組推估</small></div>
          <div class="display-seats"${readOnly ? '' : ' tabindex="0" role="region" aria-label="四家分析明細"'}></div>
        </section>
      </div>
    </div>`;

  const query = selector => root.querySelector(selector);
  const modeButtons = [...root.querySelectorAll('[data-mode-choice]')];
  const auto = query('[data-board-auto]');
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
  let mode = 'attached';
  let autoEnabled = false;
  let inspecting = null;
  let lastTurn = null;
  if (readOnly) query('h1').textContent = '牌局回放';

  function node(tag, text, className) {
    const item = doc.createElement(tag);
    if (text !== undefined) item.textContent = text;
    if (className) item.className = className;
    return item;
  }

  function seatHeading(position, direction) {
    if (readOnly || position === 'top' || position === 'bottom') return seats.get(position);
    const downstream = direction === 'clockwise' ? 'left' : 'right';
    return position === downstream ? '下家' : '上家';
  }

  for (const button of modeButtons) {
    button.disabled = readOnly || typeof onMode !== 'function';
    if (!button.disabled) button.addEventListener('click', () => {
      const choice = button.dataset.modeChoice;
      if (mode !== choice) onMode(choice);
    });
  }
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
    if (hasImage && board && mode === 'attached') {
      for (const position of seats.keys()) {
        if (position === 'bottom') continue;
        const seat = bySeat.get(position);
        const groups = array(seat?.groups);
        const group = groups[0];
        const anchor = node('div', undefined, 'display-anchor');
        anchor.dataset.seat = position;
        const count = groups.length > 1 ? ' · 共 ' + groups.length + ' 組' : '';
        const hint = group ? tileGroup(group.tiles) + count : statusLabel(seat?.status ?? seat?.basis);
        anchor.append(node('strong', seatHeading(position, model.turnDirection)), node('span', hint));
        labels.push(anchor);
      }
      let calloutBounds;
      for (const candidate of recommended) {
        const bounds = markBounds(candidate.bounds, board);
        if (!bounds) continue;
        const [xPercent, yPercent, widthPercent, heightPercent] = bounds;
        const highlight = node('span', undefined, 'display-highlight');
        highlight.dataset.slotId = candidate.slotId;
        Object.assign(highlight.style, {
          left: xPercent + '%', top: yPercent + '%', width: widthPercent + '%', height: heightPercent + '%',
        });
        labels.push(highlight);
        calloutBounds ??= bounds;
      }
      if (calloutBounds) {
        const [xPercent, yPercent, widthPercent] = calloutBounds;
        const text = recommended.length > 1 ? '並列推薦' : '推薦打 ' + tileLabel(recommended[0].tile);
        const callout = node('span', text, 'display-anchor display-callout');
        Object.assign(callout.style, {
          left: Math.max(13, Math.min(87, xPercent + widthPercent / 2)) + '%', top: yPercent + '%',
        });
        labels.push(callout);
      }
    }
    annotations.replaceChildren(...labels);
  }

  function showDecision(model, candidates, recommended) {
    const decision = model.decision;
    const selected = recommended[0];
    const remaining = model.remainingMs;
    query('[data-board-deadline]').textContent = Number.isFinite(remaining)
      ? '剩 ' + (Math.ceil(Math.max(0, remaining) / 100) / 10).toFixed(1) + ' 秒' : '出牌時限未知';
    const names = selected ? distinctTiles(recommended) : ['—'];
    query('.display-recommended-tiles').replaceChildren(...names.map(name => node('span', name, 'display-tile')));
    query('.display-hero').toggleAttribute('data-tied', recommended.length > 1);
    query('.display-choice').textContent = recommended.length > 1 ? '並列推薦' : selected ? '打 ' + names[0] : unknown;
    query('[data-recommended-slot]').textContent = selected ? '牌位 ' + recommended.map(item => slotLabel(item.slotId)).join(' · ')
      : decision?.eligible === false ? '尚不可出牌' : '等待可判斷的牌局資料';
    query('.display-reason').textContent = selected ? reasons(selected) || '推薦理由未知' : '';
    const tags = recommendationKinds.map(([kind, label]) => {
      const choices = recommendations(decision, candidates, kind);
      const faces = distinctTiles(choices).join('、');
      const detail = choices.length === 1 ? faces + ' ' + slotLabel(choices[0].slotId) : faces || unknown;
      return node('span', label + '｜' + detail, 'display-pill');
    });
    const action = model.action;
    if (action) tags.unshift(node('span', (nonempty(action.label) ?? '點牌') + ' · ' + statusLabel(action.status), 'display-pill'));
    pills.replaceChildren(...tags);

    query('[data-candidate-count]').textContent = Array.isArray(decision?.candidates) ? candidates.length + ' 個' : unknown;
    const recommendedIds = new Set(recommended.map(candidate => candidate.slotId));
    const orderedCandidates = [...recommended, ...candidates.filter(candidate => !recommendedIds.has(candidate.slotId))];
    const rows = orderedCandidates.flatMap(candidate => {
      const row = node('tr');
      if (candidate.slotId != null) row.dataset.slotId = String(candidate.slotId);
      row.dataset.recommended = String(recommendedIds.has(candidate.slotId));
      const heading = node('th');
      heading.scope = 'row';
      const inspect = node('button', undefined, 'display-inspect-slot');
      inspect.type = 'button';
      inspect.append(node('span', tileLabel(candidate.tile) + ' '), node('small', slotLabel(candidate.slotId)));
      inspect.addEventListener('click', () => { inspecting = candidate.slotId; showOwnWaits(candidate); });
      row.addEventListener('pointerenter', () => { if (!inspecting) showOwnWaits(candidate); });
      row.addEventListener('pointerleave', () => { if (!inspecting) showOwnWaits(selected); });
      heading.append(inspect);
      const detail = reasons(candidate) || unknown;
      row.append(heading, node('td', numberLabel(candidate.offense?.shanten)), node('td', numberLabel(candidate.offense?.ukeire)),
        node('td', riskLabel(candidate.dealInRisk)), node('td', impactLabel(candidate.nextSeatImpact)),
        node('td', detail, 'display-candidate-detail'));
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

  function showOwnWaits(candidate) {
    ownWaitTitle.textContent = candidate ? '打 ' + tileLabel(candidate.tile) + ' ' + slotLabel(candidate.slotId) : '等待候選牌';
    const waits = candidate?.waits;
    const values = Array.isArray(waits) ? waits.map(({ tile, remaining }) =>
      node('span', tileLabel(tile) + (Number.isSafeInteger(remaining) ? ' ×' + remaining : ''), 'display-pill')) : [];
    if (!values.length) values.push(node('span', Array.isArray(waits) ? '尚未聽牌' : unknown, 'display-pill'));
    ownWaitTiles.replaceChildren(...values);
  }

  function showSeat(name, seat, position = null) {
    const publicView = position === null;
    const card = node('article', undefined, publicView ? 'display-seat display-public' : 'display-seat');
    if (!publicView) card.dataset.seatPosition = position;
    card.append(node('h3', name), node('small', statusLabel(seat?.status ?? seat?.basis)));
    if (!publicView) {
      const hand = Array.isArray(seat?.hand) ? seat.hand.map(tileLabel).join('、') || '0 張' : unknown;
      const melds = Array.isArray(seat?.melds) ? seat.melds.map(group => array(group).map(tileLabel).join('、')).join('／') || '0 組' : unknown;
      card.append(node('small', '手牌 ' + hand), node('small', '副露 ' + melds + ' · 捨牌 ' + numberLabel(seat?.discardCount)));
    }
    const list = node('ul', undefined, 'display-waits');
    for (const group of array(seat?.groups)) {
      const line = node('li');
      line.append(node('span', tileGroup(group?.tiles)), node('span', percent(group?.probability)));
      list.append(line);
    }
    if (list.childElementCount) card.append(list);
    return card;
  }

  function showEvents(stream) {
    const ordered = array(stream).filter(Boolean).slice().sort((a, b) =>
      (Number.isFinite(b.timeMs) ? b.timeMs : -1) - (Number.isFinite(a.timeMs) ? a.timeMs : -1));
    const rows = ordered.map(event => {
      const row = node('li');
      if (event.id != null) row.dataset.eventId = String(event.id);
      const detail = node('div');
      detail.append(node('strong', nonempty(event.label) ?? statusLabel(event.type)));
      if (nonempty(event.detail)) detail.append(node('small', event.detail));
      row.append(node('time', timestamp(event.timeMs)), detail);
      return row;
    });
    if (!rows.length) rows.push(node('li', '尚無事件'));
    const scrollTop = events.scrollTop;
    events.replaceChildren(...rows);
    if (scrollTop) events.scrollTop = scrollTop;
  }

  function render(model = {}, imageUrl) {
    model ??= {};
    mode = model.mode === 'side' ? 'side' : 'attached';
    autoEnabled = model.autoEnabled === true;
    auto.disabled = readOnly || typeof onAuto !== 'function' || model.autoAllowed === false;
    if (!readOnly) auto.parentElement.title = nonempty(model.autoHint) ?? (auto.disabled ? '此工作階段未啟用自動點牌。' : '');
    root.dataset.mode = mode;
    for (const button of modeButtons) button.setAttribute('aria-pressed', String(button.dataset.modeChoice === mode));
    auto.checked = autoEnabled;
    query('[data-board-status]').textContent = statusLabel(model.status);
    const holdReason = nonempty(model.blockedReason);
    blocked.textContent = holdReason ? '暫緩操作 · ' + statusLabel(holdReason) : '';
    blocked.hidden = !holdReason;
    query('[data-board-scope]').textContent = scopeLabel(model.roundId, '局', /(?:round-?|\/r)(\d+)$/iu) +
      ' · ' + scopeLabel(model.turnId, '巡', /(?:turn-?|[-/]t)(\d+)$/iu);
    const clock = timestamp(model.sourceTimeMs);
    query('[data-board-clock]').textContent = clock + ' · 影格 ' + numberLabel(model.frameIndex);

    const bySeat = new Map(array(model.seats).filter(Boolean).map(seat => [seat.position, seat]));
    const candidates = array(model.decision?.candidates).filter(Boolean);
    const recommended = model.decision?.eligible === false ? [] : recommendations(model.decision, candidates, 'overall');
    const selected = recommended[0];
    if (model.turnId !== lastTurn) { inspecting = null; lastTurn = model.turnId; }
    drawPreview(model, imageUrl, bySeat, recommended);
    showDecision(model, candidates, recommended);
    showOwnWaits(candidates.find(candidate => candidate.slotId === inspecting) ?? selected);
    const seatOrder = readOnly ? seats.keys() : liveSeatOrder;
    seatList.replaceChildren(...Array.from(seatOrder, position =>
      showSeat(seatHeading(position, model.turnDirection), bySeat.get(position), position)),
    showSeat('別人怎麼讀我', model.publicView));
    showEvents(model.events);
  }

  render();
  return { render };
}
