const requestTimeoutMs = 5000;
const controlFields = {
  autoEnabled: ['auto', 'enabled'],
  capturePaused: ['pause', 'enabled'],
  selectTarget: ['select-target'],
  clickMode: ['click-mode', 'value'],
  overlayEnabled: ['overlay', 'enabled'],
  strategyMode: ['mode', 'value'],
  strategyStyle: ['style', 'value'],
};
const controlErrors = {
  'controller-origin-required': '另一個分頁正在控制。',
  'controller-released': '擷取控制連線已中斷。',
  'target-selection-in-progress': '框選完成後即可調整其他控制。',
  'action-journal-unavailable': '事件紀錄無法寫入，自動出牌暫時無法開啟。',
  'capture-not-live': '擷取恢復後即可使用此控制。',
};

export function connectWindowsBoard({ onModel, onDisconnect }) {
  let connection = null;
  let retry = null;
  let closed = false;
  let notified = false;

  async function post(active, body, timeoutMs) {
    const signal = timeoutMs === null ? active.abort.signal
      : AbortSignal.any([active.abort.signal, AbortSignal.timeout(timeoutMs)]);
    const response = await fetch(active.endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
    });
    const result = await response.json().catch(() => null);
    if (!response.ok) throw new Error(controlErrors[result?.error] ?? '控制暫時無法使用。');
    return result;
  }

  function leave(reason) {
    clearTimeout(retry);
    retry = null;
    const active = connection;
    if (!active) return;
    connection = null;
    if (active.stream) {
      if (active.controller) {
        try {
          navigator.sendBeacon(active.endpoint, new Blob(['{"command":"release"}'], { type: 'application/json' }));
        } catch { /* Closing the stream also releases its lease. */ }
      }
      active.stream.close();
    }
    active.abort.abort();
    if (reason && !notified) {
      notified = true;
      onDisconnect(reason);
    }
  }

  function reconnect(active) {
    if (connection !== active) return;
    leave('即時來源已中斷，正在重新連線。');
    if (!closed && !document.hidden) retry = setTimeout(() => void connect(), 500);
  }

  async function connect() {
    if (connection || closed || document.hidden) return;
    const active = { abort: new AbortController(), stream: null, controller: false, pending: null, heartbeat: false };
    connection = active;
    try {
      const response = await fetch('/config', { signal: AbortSignal.any([
        active.abort.signal, AbortSignal.timeout(requestTimeoutMs),
      ]) });
      if (!response.ok) throw new Error('無法讀取擷取控制設定。');
      const { key, leaseMs, strategy } = await response.json();
      if (connection !== active) return;
      if (typeof key !== 'string' || !Number.isFinite(leaseMs) || leaseMs <= 0 || !Array.isArray(strategy?.styles))
        throw new Error('擷取控制設定無效。');
      const query = new URLSearchParams({ key, id: crypto.randomUUID(), view: 'board' });
      active.preferenceKey = 'open-mahjong.phase2.style.' + strategy.profileVersion;
      try {
        const saved = localStorage.getItem(active.preferenceKey);
        if (strategy.styles.includes(saved)) query.set('style', saved);
      } catch { /* Style preferences are optional. */ }
      active.endpoint = '/control?' + query;
      active.leaseMs = leaseMs;
      active.lastUpdate = performance.now();
      active.stream = new EventSource('/stream?' + query);
      active.stream.onmessage = event => {
        if (connection !== active) return;
        let model;
        try { model = JSON.parse(event.data); }
        catch { return reconnect(active); }
        if (typeof model?.windowsControls?.controller !== 'boolean') return reconnect(active);
        active.lastUpdate = performance.now();
        active.controller = model.windowsControls.controller;
        if (!active.controller && (model.windowsControls.status ?? model.status) === 'waiting') return reconnect(active);
        notified = false;
        onModel(model);
      };
      active.stream.onerror = () => reconnect(active);
    } catch {
      reconnect(active);
    }
  }

  async function command(update) {
    const fields = Object.keys(update ?? {});
    const [field] = fields;
    if (fields.length !== 1 || !Object.hasOwn(controlFields, field)) throw new Error('這個擷取控制無法使用。');
    const [name, parameter] = controlFields[field];
    const value = update[field];
    if (parameter === 'enabled' ? typeof value !== 'boolean' : parameter ? typeof value !== 'string' : value !== true)
      throw new Error('擷取控制值無效。');
    const active = connection;
    if (!active?.endpoint || document.hidden) throw new Error('請等擷取控制重新連線。');
    if (!active.controller) throw new Error('另一個分頁正在控制。');
    if (active.pending) throw new Error('請等目前的擷取控制完成。');
    active.pending = name;
    try {
      await post(active, { command: name, ...(parameter && { [parameter]: value }) },
        name === 'select-target' ? null : name === 'overlay' ? 17000 : requestTimeoutMs);
      if (connection === active && name === 'style') {
        try { localStorage.setItem(active.preferenceKey, value); }
        catch { /* The live style remains in effect. */ }
      }
    } catch (error) {
      if (connection !== active) return;
      if (error.name === 'TimeoutError') reconnect(active);
      else throw error;
    } finally {
      active.pending = null;
      if (connection === active && document.hidden) leave('面板已隱藏，擷取控制已釋放。');
    }
  }

  const heartbeat = setInterval(() => {
    const active = connection;
    if (!active?.stream || document.hidden && active.pending !== 'select-target') return;
    if (performance.now() - active.lastUpdate > active.leaseMs * 2) return reconnect(active);
    if (!active.controller || active.heartbeat) return;
    active.heartbeat = true;
    void post(active, { command: 'heartbeat' }, active.leaseMs).catch(() => reconnect(active)).finally(() => {
      active.heartbeat = false;
    });
  }, 1000);

  function visibilityChanged() {
    if (!document.hidden) {
      void connect();
    } else if (connection?.pending !== 'select-target') {
      leave('面板已隱藏，擷取控制已釋放。');
    }
  }
  const pageHidden = () => leave();
  document.addEventListener('visibilitychange', visibilityChanged);
  window.addEventListener('pagehide', pageHidden);
  window.addEventListener('pageshow', visibilityChanged);
  void connect();
  return {
    command,
    close() {
      closed = true;
      clearInterval(heartbeat);
      document.removeEventListener('visibilitychange', visibilityChanged);
      window.removeEventListener('pagehide', pageHidden);
      window.removeEventListener('pageshow', visibilityChanged);
      leave();
    },
  };
}
