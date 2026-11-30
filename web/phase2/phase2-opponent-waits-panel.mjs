const unknown = '未知';
const honor = { E: '東', S: '南', W: '西', N: '北', C: '中', F: '發', P: '白' };
const suits = { m: '萬', p: '筒', s: '索' };
const seats = { bottom: '底家', right: '右家', top: '對家', left: '左家' };
const opponentPositions = ['left', 'top', 'right'];

const defaultTileLabel = tile => honor[tile] ?? (tile && suits[tile[1]] ? tile[0] + suits[tile[1]] : unknown);

function defaultTimestamp(number) {
  const seconds = Math.floor(number / 1000);
  return String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0');
}

function waitValue(entry) {
  const value = entry?.estimatedProbability;
  return Number.isFinite(value) && value >= 0 && value <= 1 ? value : null;
}

function waitRate(value) {
  return value > 0 && value < .001 ? '小於 0.1%' : (value * 100).toFixed(1) + '%';
}

function waitLabel(entry, rank) {
  const value = waitValue(entry);
  switch (entry?.probabilityKind) {
    case 'shape-model':
      if (value === 0) return '不符合目前牌型假設';
      if (value !== null) return `${waitRate(value)} · 若已聽牌的推估`;
      break;
    case 'calibrated':
      if (value !== null) return `${waitRate(value)} · 校準估計`;
      break;
    case 'observed-shape':
      if (value === 1) return '牌型可證 · 等此牌';
      if (value === 0) return '牌型可證 · 未等此牌';
      break;
  }
  return Number.isFinite(entry?.priority) && entry.priority > 0 ? `相對排名 ${rank}` : unknown;
}

function sortWaitTiles(tiles) {
  const ranked = Array.isArray(tiles) ? tiles.slice() : [];
  const priority = entry => Number.isFinite(entry.priority) ? entry.priority : waitValue(entry) ?? -Infinity;
  return ranked.sort((first, second) => {
    const firstPriority = priority(first);
    const secondPriority = priority(second);
    return firstPriority === secondPriority ? 0 : secondPriority - firstPriority;
  });
}

const topWaits = tiles => tiles.filter(entry => (waitValue(entry) ?? entry.priority ?? 0) > 0).slice(0, 3);
const observedNotReady = tiles => tiles.length > 0 &&
  tiles.every(entry => entry.probabilityKind === 'observed-shape' && waitValue(entry) === 0);

function waitGroups(seat, publicOnly = false) {
  const report = seat?.waitGroups;
  if (!report || (publicOnly && report.basis !== 'equal-candidates')) return null;
  const observed = report.basis === 'observed-waits';
  const equal = report.basis === 'equal-candidates';
  const groups = observed || equal ? report.groups ?? [] : [];
  const entries = groups.map(({ id, tiles, share }) => ({
    id, tiles, rate: equal && Number.isFinite(share) && share >= 0 && share <= 1 ? waitRate(share) : '',
  }));
  const kind = observed ? entries.length ? '牌型可證' : '牌型未聽牌'
    : equal && entries.length ? '分組均分' : '證據不足';
  return { entries, kind, equal: equal && entries.length > 0 };
}

function groupTileLabel(tiles, formatTile, compact = false) {
  const labels = tiles.map(tile => {
    const label = formatTile(tile);
    return label === tile[0] + '索' ? tile[0] + '條' : label;
  });
  if (compact && tiles.length > 1 && suits[tiles[0][1]]) {
    const suffix = labels[0].slice(1);
    if (suffix && labels.every((label, index) => label === tiles[index][0] + suffix)) {
      return tiles.map(tile => tile[0]).join('') + suffix;
    }
  }
  return labels.join('、');
}

function legacySeatSummary(tiles) {
  const top = topWaits(tiles);
  const kinds = new Set(top.map(entry => entry.probabilityKind));
  const kind = kinds.has('shape-model') ? '若已聽牌' : kinds.has('calibrated') ? '校準估計'
    : kinds.has('observed-shape') ? '牌型可證' : top.length ? '相對排名'
      : observedNotReady(tiles) ? '牌型未聽牌' : '證據不足';
  const entries = top.map(entry => {
    const value = waitValue(entry);
    const rate = ['shape-model', 'calibrated'].includes(entry.probabilityKind) && value !== null
      ? value > 0 && value < .001 ? '<0.1%' : waitRate(value) : '';
    return { tile: entry.tile, rate };
  });
  return { kind, entries };
}

export function mountOpponentSeatOverlay(root, { formatTile = defaultTileLabel } = {}) {
  const document = root.ownerDocument;
  function element(tag, className, text) {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
  }

  const cards = opponentPositions.map(position => {
    const card = element('section', 'phase2-seat-wait', '');
    card.dataset.position = position;
    card.setAttribute('aria-label', seats[position] + '可能等牌');
    const title = element('strong', 'phase2-seat-wait-title', seats[position]);
    const kind = element('span', 'phase2-seat-wait-kind', '');
    const list = element('ul', 'phase2-seat-wait-list', '');
    card.append(title, kind, list);
    return { card, kind, list, position, key: null };
  });
  root.replaceChildren(...cards.map(({ card }) => card));

  return function setReport(report) {
    root.hidden = report?.roundId == null ||
      [report.event, ...(report.events ?? [])].some(event => ['gap', 'settlement'].includes(event?.type));
    if (root.hidden) return;
    for (const panel of cards) {
      const seat = report.seats?.find(entry => entry.position === panel.position);
      const grouped = waitGroups(seat);
      const legacy = grouped ? null : legacySeatSummary(sortWaitTiles(seat?.tiles));
      const entries = grouped?.entries ?? legacy.entries;
      const groupRate = grouped?.equal ? entries[0].rate : '';
      const kind = groupRate ? `${entries.length}組 · 各${groupRate}` : grouped?.kind ?? legacy.kind;
      const key = JSON.stringify([Boolean(grouped), kind, entries]);
      if (key === panel.key) continue;
      panel.key = key;
      panel.card.classList.toggle('phase2-seat-wait-grouped', Boolean(grouped));
      panel.kind.textContent = kind;
      panel.list.hidden = entries.length === 0;
      panel.list.replaceChildren(...entries.map(({ id, tile, tiles, rate }) => {
        const row = element('li', 'phase2-seat-wait-entry', '');
        if (tiles) {
          row.dataset.waitGroup = id;
          row.title = groupTileLabel(tiles, formatTile);
        } else {
          row.dataset.tile = tile;
        }
        const label = tiles ? groupTileLabel(tiles, formatTile, true) : formatTile(tile);
        row.append(element('span', 'phase2-seat-wait-tile', label));
        if (rate && !groupRate) row.append(element('strong', 'phase2-seat-wait-rate', rate));
        return row;
      }));
    }
  };
}

function waitEventLabel(event, tileLabel, timestamp) {
  if (!event || !Number.isFinite(event.timeMs) || event.timeMs < 0) return '等待確認牌局事件。';
  const action = { discard: '捨', draw: '摸', chi: '吃', pon: '碰', kong: '槓', meld: '副露', settlement: '結算' }[event.type];
  const details = [seats[event.position], action && (event.tile ? action + tileLabel(event.tile) : action)].filter(Boolean);
  return [timestamp(event.timeMs), details.length ? details.join(' ') : '最新事件'].join(' · ');
}

export function mountOpponentWaitsPanel(root, { formatTile: tileLabel = defaultTileLabel, formatTime: timestamp = defaultTimestamp } = {}) {
  const document = root.ownerDocument;
  root.innerHTML = `
    <section id="phase2-opponent-waits" class="phase2-opponent-waits" aria-labelledby="phase2-opponent-waits-title" hidden>
      <h3 id="phase2-opponent-waits-title">三家可能等牌</h3>
      <p id="phase2-opponent-waits-event" class="phase2-wait-event"></p>
      <div id="phase2-opponent-waits-seats" class="phase2-wait-seats"></div>
    </section>
    <section id="phase2-self-read" class="phase2-opponent-waits" aria-labelledby="phase2-self-read-title" hidden>
      <h3 id="phase2-self-read-title">別人怎麼讀我</h3>
      <p class="phase2-wait-scope">左家、對家、右家可見的共同牌桌資訊</p>
      <p id="phase2-self-read-event" class="phase2-wait-event"></p>
      <div id="phase2-self-read-waits" class="phase2-wait-seats"></div>
    </section>
  `;
  const section = root.querySelector('#phase2-opponent-waits');
  const eventLabel = section.querySelector('#phase2-opponent-waits-event');
  const seatList = section.querySelector('#phase2-opponent-waits-seats');
  const selfReadSection = root.querySelector('#phase2-self-read');
  const selfReadEvent = selfReadSection.querySelector('#phase2-self-read-event');
  const listeners = new AbortController();
  const listen = (target, type, callback) => target.addEventListener(type, callback, { signal: listeners.signal });
  let visible = true;
  let opponentWaits = null;

  function node(tag, value) {
    const element = document.createElement(tag);
    if (value !== undefined) element.textContent = value;
    return element;
  }

  function createWaitPanel(listRoot, position, title, listLabel) {
    const detail = node('details');
    detail.dataset.position = position;
    const summary = node('summary');
    const cue = node('span', '證據不足');
    cue.className = 'phase2-wait-cue';
    summary.append(node('strong', title), cue);
    const count = node('p');
    count.className = 'phase2-wait-count';
    const groups = node('div');
    groups.className = 'phase2-wait-groups';
    groups.hidden = true;
    const groupNote = node('p');
    groupNote.className = 'phase2-wait-count';
    const groupList = node('ul');
    groupList.className = 'phase2-wait-group-list';
    groupList.setAttribute('aria-label', title + '的等牌組合');
    groups.append(groupNote, groupList);
    const list = node('ul');
    list.className = 'phase2-wait-list';
    list.setAttribute('aria-label', listLabel);
    detail.append(summary, count, groups, list);
    listRoot.append(detail);
    const panel = { position, detail, cue, count, groups, groupNote, groupList, list,
      seat: null, tiles: null, grouped: null, renderedKey: null, renderedGroupKey: null };
    listen(detail, 'toggle', () => renderWaitDetail(panel));
    return panel;
  }

  const waitPanels = opponentPositions.map(position =>
    createWaitPanel(seatList, position, seats[position], seats[position] + '的 34 種可能等牌'));
  const selfReadPanel = createWaitPanel(selfReadSection.querySelector('#phase2-self-read-waits'), 'bottom',
    '公開推估', '從公開牌桌資訊推估我的 34 種可能等牌');

  function renderWaitGroups(panel) {
    const grouped = panel.grouped;
    const key = JSON.stringify(grouped);
    if (panel.renderedGroupKey === key) return;
    panel.renderedGroupKey = key;
    panel.groups.hidden = !grouped;
    panel.groupNote.textContent = grouped?.equal ? '假設已聽牌，各候選組合等權，百分比為組合占比。' : grouped?.kind ?? '';
    panel.groupList.replaceChildren(...(grouped?.entries ?? []).map(({ id, tiles, rate }) => {
      const row = node('li');
      row.dataset.waitGroup = id;
      row.append(node('strong', groupTileLabel(tiles, tileLabel)));
      if (rate) row.append(node('span', rate));
      return row;
    }));
  }

  function renderWaitDetail(panel) {
    if (!panel.detail.open || !panel.tiles) return;
    renderWaitGroups(panel);
    const entries = panel.tiles.map((entry, index) => ({
      tile: entry.tile, label: waitLabel(entry, index + 1),
      reasons: Array.isArray(entry.evidence) ? entry.evidence : [],
    }));
    const key = JSON.stringify(entries);
    if (panel.renderedKey === key) return;
    panel.renderedKey = key;
    const rows = entries.map(({ tile, label, reasons }) => {
      const row = node('li');
      row.dataset.tile = tile;
      row.append(node('strong', tileLabel(tile)), node('span', label));
      if (reasons.length) row.append(node('small', reasons.join(' · ')));
      return row;
    });
    panel.list.replaceChildren(...rows);
  }

  function updateVisibility() {
    section.hidden = !opponentWaits || !visible;
    selfReadSection.hidden = !selfReadPanel.seat || !visible;
  }

  function updateWaitPanel(panel, seat, publicOnly = false) {
    if (seat === panel.seat && panel.tiles) return;
    panel.seat = seat;
    const tiles = Array.isArray(seat?.tiles) ? seat.tiles : [];
    // This panel represents what observers can infer. Never display an exact self-shape result here.
    panel.tiles = sortWaitTiles(publicOnly
      ? tiles.map(entry => entry.probabilityKind === 'observed-shape' ? { tile: entry.tile } : entry)
      : tiles);
    panel.grouped = waitGroups(seat, publicOnly);
    const top = topWaits(panel.tiles);
    const shortlist = top.map(entry => {
      const value = waitValue(entry);
      const showRate = entry.probabilityKind === 'shape-model' || entry.probabilityKind === 'calibrated';
      return tileLabel(entry.tile) + (showRate && value !== null ? ' ' + waitRate(value) : '');
    }).join('、');
    const kinds = new Set(top.map(entry => entry.probabilityKind));
    const condition = kinds.has('shape-model') ? ' · 若已聽牌的推估'
      : kinds.has('calibrated') ? ' · 校準估計' : kinds.has('observed-shape') ? ' · 牌型可證' : '';
    const observedNone = observedNotReady(panel.tiles);
    let summary = shortlist ? shortlist + condition : observedNone ? '牌型未聽牌' : '證據不足';
    if (panel.grouped) {
      const { entries, kind } = panel.grouped;
      const [first] = entries;
      const count = entries.length > 1 ? ` 等 ${entries.length} 組` : '';
      summary = first ? [groupTileLabel(first.tiles, tileLabel), first.rate].filter(Boolean).join(' ') + count + ' · ' + kind : kind;
    }
    if (panel.cue.textContent !== summary) panel.cue.textContent = summary;
    const count = Number.isInteger(seat?.evidenceCount) ? `已確認 ${seat.evidenceCount} 筆出牌或副露證據` : '';
    panel.count.hidden = count === '';
    if (panel.count.textContent !== count) panel.count.textContent = count;
    renderWaitDetail(panel);
  }

  function setReport(report) {
    if (report === opponentWaits) return;
    opponentWaits = report;
    const selfRead = report?.selfRead;
    const publicSelf = selfRead?.target === 'bottom' && selfRead.visibility === 'public-only' ? selfRead : null;
    updateWaitPanel(selfReadPanel, publicSelf, true);
    const visibleEvent = publicSelf?.event ?? (publicSelf?.source ? { timeMs: publicSelf.source.timeMs } : null);
    const publicLabel = visibleEvent ? waitEventLabel(visibleEvent, tileLabel, timestamp) : '';
    if (selfReadEvent.textContent !== publicLabel) selfReadEvent.textContent = publicLabel;
    updateVisibility();
    if (!report) return;
    const sourceEvent = waitEventLabel(report.event, tileLabel, timestamp);
    if (eventLabel.textContent !== sourceEvent) eventLabel.textContent = sourceEvent;
    for (const panel of waitPanels) {
      const seat = report.seats?.find(entry => entry.position === panel.position) ?? null;
      updateWaitPanel(panel, seat);
    }
  }

  return Object.freeze({
    setReport,
    setVisible(value) {
      if (visible === (value === true)) return;
      visible = value === true;
      updateVisibility();
    },
    dispose() {
      listeners.abort();
      root.replaceChildren();
    },
  });
}
