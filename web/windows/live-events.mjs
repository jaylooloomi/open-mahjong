const seatLabels = { bottom: '我', left: '左家', top: '對家', right: '右家' };
const blockedReasons = {
  'window-identity-changed': '找不到選定的視窗', 'window-hidden-or-minimized': '視窗已隱藏或最小化',
  'capture-region-reselection-required': '視窗大小或顯示比例已變，請重新框選。',
  'capture-region-occluded': '擷取範圍被其他視窗蓋住', 'capture-region-not-on-one-monitor': '擷取範圍移出單一螢幕',
  'capture-region-outside-client': '擷取範圍超出視窗', 'capture-geometry-changed': '擷取中視窗位置改變',
};

export const captureBlockLabel = reason => blockedReasons[reason] ?? '擷取中斷';

export function describeLiveEvent(event, formatTile) {
  const seat = seatLabels[event.position] ?? '座位未知';
  switch (event.type) {
  case 'target': return { label: '已重新框選牌桌' };
  case 'round-start': {
    const number = /^round-(\d+)$/u.exec(event.roundId)?.[1];
    return { label: number ? `開始追蹤第 ${number} 局` : '開始追蹤牌局',
      detail: event.historyComplete === false ? '從當下可見牌桌開始，先前出牌順序未知' : null };
  }
  case 'discard': return {
    label: `${seat}捨牌 ${event.tile ? formatTile(event.tile) : '牌面未知'}${event.refinement ? '（補辨識）' : ''}`,
    detail: [event.evidence === 'river' ? '牌河辨識' : event.evidence === 'animation' ? '捨牌動畫' : null,
      event.ordering === 'unknown' ? '順序未確認' : null].filter(Boolean).join(' · '),
  };
  case 'settlement': return {
    label: event.outcome === 'draw' ? '本局流局' : event.outcome === 'win' ? '本局胡牌' : '本局結算',
    detail: [event.selfResult === 'win' ? '本人勝' : event.selfResult === 'loss' ? '本人敗' : null,
      Number.isSafeInteger(event.netDelta) ? `本人 ${event.netDelta > 0 ? '+' : ''}${event.netDelta}` : null].filter(Boolean).join(' · '),
  };
  case 'gap': return { label: event.status === 'close' ? '牌局證據已恢復' : '牌局資料有缺口' };
  case 'active-seat': return { label: event.position === 'bottom' ? '輪到你' : `輪到${seat}` };
  case 'countdown': return { label: `${seat}倒數 ${event.countdownSeconds} 秒` };
  case 'wall-count': return { label: `牌牆剩餘 ${event.remainingTiles} 張` };
  case 'meld': return { label: `${seat}副露 ${event.count} 組` };
  case 'river-evidence': return {
    label: `${seat}牌河辨識 ${event.knownCount} 張`, detail: event.tiles?.map(formatTile).join('、'),
  };
  case 'capture': return { label: event.status === 'blocked' ? captureBlockLabel(event.reason)
    : event.status === 'unrecognized' ? '已擷取畫面，等待辨識牌桌' : '畫面擷取中' };
  default: return { label: '牌局事件' };
  }
}

function eventTimestamp(timeMs) {
  if (!Number.isFinite(timeMs) || timeMs < 0) return '—';
  const seconds = Math.floor(timeMs / 1000);
  const minutes = String(Math.floor(seconds / 60)).padStart(2, '0');
  return `${minutes}:${String(seconds % 60).padStart(2, '0')}.${Math.floor(timeMs % 1000 / 100)}`;
}

export function mountLiveEventStream(root, { formatTile }) {
  const document = root.ownerDocument;
  const list = root.querySelector('ol');
  const status = root.querySelector('.native-event-status');
  let key;
  let cursor = 0;
  let latest = 0;
  let request = null;
  let retry = null;

  function setStatus(message) {
    status.hidden = !message;
    if (status.textContent !== message) status.textContent = message;
  }

  function prepend(events) {
    const { scrollTop, scrollHeight } = list;
    const batch = document.createDocumentFragment();
    for (let index = events.length - 1; index >= 0; index--) {
      const event = events[index];
      const line = document.createElement('li');
      line.dataset.eventSequence = String(event.seq);
      const time = document.createElement('span');
      time.className = 'native-event-time';
      time.textContent = eventTimestamp(event.timeMs);
      if (Number.isSafeInteger(event.frameIndex)) time.title = `影格 ${event.frameIndex}`;
      const caption = document.createElement('div');
      const { label, detail } = describeLiveEvent(event, formatTile);
      caption.textContent = label;
      if (detail) {
        const explanation = document.createElement('small');
        explanation.textContent = detail;
        caption.append(explanation);
      }
      line.append(time, caption);
      batch.append(line);
    }
    list.prepend(batch);
    list.hidden = false;
    list.scrollTop = scrollTop > 0 ? scrollTop + list.scrollHeight - scrollHeight : 0;
  }

  async function readAvailable() {
    if (request || retry || cursor >= latest) return;
    const controller = new AbortController();
    request = controller;
    try {
      while (!controller.signal.aborted && cursor < latest) {
        const query = new URLSearchParams({ key, after: String(cursor) });
        const response = await fetch(`/events?${query}`, { signal: controller.signal });
        if (!response.ok) throw new Error('Timeline unavailable');
        const page = await response.json();
        if (controller.signal.aborted) return;
        let lastSequence = cursor;
        const events = [];
        for (const event of page.events) {
          if (!Number.isSafeInteger(event.seq) || event.seq <= lastSequence) continue;
          events.push(event);
          lastSequence = event.seq;
        }
        if (events.length === 0) throw new Error('Timeline has no next page');
        prepend(events);
        cursor = lastSequence;
        if (Number.isSafeInteger(page.latest)) latest = Math.max(latest, page.latest);
      }
      setStatus('');
    } catch {
      if (!controller.signal.aborted) {
        setStatus('事件流暫時無法同步，稍後重試。');
        retry = setTimeout(() => {
          retry = null;
          void readAvailable();
        }, 800);
      }
    } finally {
      if (request === controller) request = null;
    }
  }

  function pause() {
    request?.abort();
    request = null;
    clearTimeout(retry);
    retry = null;
  }

  return Object.freeze({
    update(sequence, sessionKey) {
      if (!Number.isSafeInteger(sequence) || sequence < 0 || !sessionKey) return;
      if (key !== sessionKey) {
        pause();
        key = sessionKey;
        cursor = latest = 0;
        list.hidden = true;
        list.replaceChildren();
      }
      latest = Math.max(latest, sequence);
      if (cursor === 0 && !request && !retry) setStatus(latest ? '正在讀取即時事件。' : '等待可辨識的牌局事件。');
      void readAvailable();
    },
    pause,
  });
}
