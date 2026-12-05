import { findFreePracticeOverlayPosition, mountBoardDisplay, practiceOverlayDefaultPositions, practiceOverlayHeight, practiceOverlayWidth, practiceSuitLineSummaries, showsSuspectedTenpai, suspectedTenpaiLabel } from './board-display.mjs';
import { mountPanelLayout } from './panel-layout.mjs';

const root = document.getElementById('board-display');
const windowsBoard = location.pathname === '/board/';
let current = null;
let capturePending = false;
let captureError = null;
let windowsConnection = null;
let windowsDisplayMode = 'attached';
let lastLivePreview = null;
let unknownSince = null;
let syncDebugRecording;
const temporaryCapturePauses = new Set(['capture-region-occluded', 'window-not-foreground', 'window-hidden-or-minimized',
  'capture-geometry-changed', 'overlay-pixels-still-present', '擷取已暫停。']);

async function sendCommand(state) {
  if (windowsBoard) {
    if (!windowsConnection) throw new Error('正在連接 Windows 監控。');
    return windowsConnection.command(state);
  }
  const response = await fetch('./control', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(state) });
  if (!response.ok) {
    const error = (await response.json().catch(() => null))?.error;
    throw new Error(typeof error === 'string' && error ? error : '無法連線到擷取控制。');
  }
}

async function command(state) {
  try {
    await sendCommand(state);
  } catch (error) {
    if (current) paint({ ...current, status: 'paused', blockedReason: error.message, adviceState: 'blocked', decision: null });
  }
}

async function captureCommand(state) {
  if (!current?.captureControls || current.captureControls.selecting || capturePending) return;
  capturePending = true;
  captureError = null;
  paint(current);
  try { await sendCommand(state); }
  catch (error) { captureError = '擷取控制失敗 · ' + error.message; }
  finally {
    capturePending = false;
    if (current) paint(current);
  }
}

const panel = mountBoardDisplay(root, {
  onMode(mode) {
    if (!windowsBoard) return command({ mode });
    windowsDisplayMode = mode;
    if (current) paint(current);
  },
  onAuto: autoEnabled => windowsBoard ? captureCommand({ autoEnabled }) : command({ autoEnabled }),
  onCapturePaused: capturePaused => captureCommand({ capturePaused }),
  onSelectTarget: () => captureCommand({ selectTarget: true }),
  onClickMode: clickMode => captureCommand({ clickMode }),
  onOverlay: overlayEnabled => captureCommand({ overlayEnabled }),
  onStrategyMode: strategyMode => captureCommand({ strategyMode }),
  onStrategyStyle: strategyStyle => captureCommand({ strategyStyle }),
  ...(!windowsBoard && {
    async onReplayEvent(sessionId, eventId, signal) {
      const response = await fetch('./replay/' + encodeURIComponent(sessionId) + '/' + eventId, { signal });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error('無法讀取事件快照。');
      return response.json();
    },
    onPracticePreference: strategyPreference => captureCommand({ strategyPreference }),
    onPracticeOverlay: overlayEnabled => captureCommand({ overlayEnabled }),
    onRestartMonitoring: () => captureCommand({ restartMonitoring: true }),
    onCaptureMode: captureMode => captureCommand({ captureMode }),
  }),
});

function addOverlayPositionEditor(container) {
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'display-capture-control';
  trigger.textContent = '浮標位置';
  container.append(trigger);

  const dialog = document.createElement('dialog');
  dialog.className = 'display-panel display-monitor-settings';
  dialog.style.width = 'min(92vw, 610px)';
  dialog.innerHTML = '<form method="dialog"><h2>浮標位置</h2><button class="display-settings-close" aria-label="關閉浮標位置">×</button></form>' +
    '<div data-overlay-stage aria-label="牌桌位置預覽"></div>' +
    '<div><button class="display-capture-control" type="button" data-reset>還原預設</button> <button class="display-capture-control" type="button" data-cancel>取消</button> ' +
    '<button class="display-capture-control" type="button" data-save>儲存位置</button></div><output role="status"></output>';
  root.append(dialog);
  const stage = dialog.querySelector('[data-overlay-stage]');
  const status = dialog.querySelector('output');
  const save = dialog.querySelector('[data-save]');
  stage.style.cssText = 'position:relative;aspect-ratio:1;overflow:hidden;background:#142c22;margin:.6rem 0';
  let draft = {};
  let hidden = new Set();
  function place(card, x, y) {
    const occupied = [...stage.children].filter(other => other !== card)
      .map(other => [parseFloat(other.style.left) / 100, parseFloat(other.style.top) / 100]);
    const fitted = findFreePracticeOverlayPosition(x, y, occupied);
    if (!fitted) return null;
    const [left, top] = fitted;
    card.style.left = left * 100 + '%';
    card.style.top = top * 100 + '%';
    return [left, top];
  }
  function draw() {
    stage.replaceChildren();
    for (const { position, name, lines } of practiceSuitLineSummaries(current ?? {})) {
      const card = document.createElement('div');
      card.tabIndex = 0;
      card.setAttribute('aria-label', name + '浮標，可用方向鍵移動');
      card.style.cssText = `box-sizing:border-box;position:absolute;width:${practiceOverlayWidth * 100}%;height:${practiceOverlayHeight * 100}%;background:#122c21f5;` +
        'border:1px solid #a39768;border-radius:5px;padding:2px 4px;color:#f4dc9d;cursor:grab;touch-action:none;user-select:none;overflow:hidden';
      const label = document.createElement('strong');
      label.textContent = name;
      label.style.cssText = 'display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;padding-right:20px';
      if (showsSuspectedTenpai(lines)) {
        const badge = document.createElement('span');
        badge.style.cssText = 'margin-left:4px;color:#ffd284;font-size:.75em';
        badge.textContent = suspectedTenpaiLabel;
        label.append(badge);
      } else {
        label.append(' · ' + lines.length + ' 路');
      }
      const eye = document.createElement('button');
      eye.type = 'button';
      eye.style.cssText = 'position:absolute;right:2px;top:2px;border:0;background:none;color:inherit;padding:2px;cursor:pointer';
      function updateEye() {
        const visible = !hidden.has(position);
        eye.setAttribute('aria-label', (visible ? '隱藏' : '顯示') + name + '浮標');
        eye.setAttribute('aria-pressed', String(visible));
        eye.title = eye.getAttribute('aria-label');
        label.style.opacity = visible ? '1' : '.5';
        eye.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">' +
          '<path d="M2 12s4-6 10-6 10 6 10 6-4 6-10 6S2 12 2 12Z"/><circle cx="12" cy="12" r="2.5"/>' +
          (visible ? '' : '<path d="M3 3l18 18"/>') + '</svg>';
      }
      eye.addEventListener('pointerdown', event => event.stopPropagation());
      eye.addEventListener('click', () => {
        if (hidden.has(position)) hidden.delete(position);
        else hidden.add(position);
        updateEye();
      });
      updateEye();
      card.append(label, eye);
      stage.append(card);
      draft[position] = place(card, ...(draft[position] ?? practiceOverlayDefaultPositions[position]));
      let origin;
      card.addEventListener('pointerdown', event => {
        card.setPointerCapture(event.pointerId);
        card.style.zIndex = '1';
        const box = card.getBoundingClientRect();
        origin = [event.clientX - box.left, event.clientY - box.top];
      });
      card.addEventListener('pointermove', event => {
        if (!origin) return;
        const area = stage.getBoundingClientRect();
        const x = (event.clientX - area.left - origin[0]) / area.width;
        const y = (event.clientY - area.top - origin[1]) / area.height;
        const neighbors = [...stage.children].filter(other => other !== card);
        const near = (value, candidates) => candidates.find(target => Math.abs(value - target) < .018) ?? value;
        const dockX = near(x, [(1 - practiceOverlayWidth) / 2, ...neighbors.map(other => parseFloat(other.style.left) / 100)]);
        const dockY = near(y, neighbors.map(other => parseFloat(other.style.top) / 100));
        card.style.outline = dockX !== x || dockY !== y ? '2px solid #f0cd87' : '';
        draft[position] = place(card, dockX, dockY) ?? draft[position];
      });
      for (const event of ['pointerup', 'pointercancel']) card.addEventListener(event, () => {
        origin = null;
        card.style.zIndex = '';
        card.style.outline = '';
      });
      card.addEventListener('keydown', event => {
        const movement = { ArrowLeft: [-.01, 0], ArrowRight: [.01, 0],
          ArrowUp: [0, -.01], ArrowDown: [0, .01] }[event.key];
        if (!movement) return;
        event.preventDefault();
        draft[position] = place(card, parseFloat(card.style.left) / 100 + movement[0],
          parseFloat(card.style.top) / 100 + movement[1]) ?? draft[position];
      });
    }
  }
  trigger.onclick = () => {
    draft = { ...current?.practiceControls?.overlayPositions };
    hidden = new Set(current?.practiceControls?.overlayHiddenSeats ?? []);
    status.textContent = '';
    const image = root.querySelector('[data-board-image]');
    const { board, width, height } = current ?? {};
    stage.style.backgroundImage = image?.src && board ? 'url("' + image.src + '")' : '';
    if (board && width && height) {
      stage.style.backgroundSize = (100 * width / board[2]) + '% ' + (100 * height / board[3]) + '%';
      stage.style.backgroundPosition = (100 * board[0] / Math.max(1, width - board[2])) + '% ' +
        (100 * board[1] / Math.max(1, height - board[3])) + '%';
    }
    dialog.showModal();
    draw();
  };
  dialog.querySelector('[data-reset]').onclick = () => { draft = {}; hidden.clear(); draw(); };
  dialog.querySelector('[data-cancel]').onclick = () => dialog.close();
  save.onclick = async () => {
    save.disabled = true;
    try {
      await sendCommand({ overlayPositions: { positions: draft, hidden: [...hidden] } });
      dialog.close();
    } catch (error) { status.textContent = error.message; }
    finally { save.disabled = false; }
  };
}

function setupLayout() {
  root.classList.add('live-board-display');
  const controls = root.querySelector('.display-controls');
  const toolbar = document.createElement('div');
  const settings = document.createElement('dialog');
  settings.className = 'display-panel display-monitor-settings';
  settings.innerHTML = '<form method="dialog"><h2>監控設定</h2><button class="display-settings-close" aria-label="關閉監控設定"><span aria-hidden="true">×</span></button></form>';
  const settingControls = document.createElement('div');
  settingControls.className = 'display-settings-stack';
  settings.append(settingControls);
  const openSettings = document.createElement('button');
  openSettings.type = 'button';
  openSettings.className = 'display-capture-control';
  openSettings.textContent = '設定';
  openSettings.addEventListener('click', () => settings.showModal());
  const pause = controls.querySelector('[data-capture-pause]');
  if (pause) controls.append(pause);
  function settingsRow(label) {
    const row = document.createElement('div');
    row.className = 'display-controls display-settings-row';
    row.setAttribute('role', 'group');
    const title = document.createElement('h3');
    title.className = 'display-settings-title';
    title.textContent = label;
    row.append(title);
    row.setAttribute('aria-label', label);
    return row;
  }
  const primary = settingsRow('擷取與操作');
  const display = settingsRow('顯示設定');
  const other = settingsRow('除錯與重置');
  if (!windowsBoard) addOverlayPositionEditor(display);
  for (const selector of ['[data-capture-mode]', '[data-capture-select]', '[data-board-auto]']) {
    const control = controls.querySelector(selector);
    if (control) primary.append(control.closest('label') ?? control);
  }
  for (const selector of ['.display-modes', '[data-practice-overlay]', '.display-windows-input']) {
    const control = controls.querySelector(selector);
    if (control) display.append(control.closest('label') ?? control);
  }
  const restart = controls.querySelector('[data-capture-restart]');
  display.append(toolbar);
  settingControls.append(primary, display, other);
  if (!windowsBoard) syncDebugRecording = setupBoardRecording(other);
  if (restart) other.append(restart);
  controls.append(openSettings, settings);
  const grid = root.querySelector('.display-layout');
  new MutationObserver(() => {
    if (grid.hasAttribute('data-layout-editing')) {
      settings.close();
      controls.insertBefore(toolbar, settings);
    } else display.append(toolbar);
  }).observe(grid, { attributes: true, attributeFilter: ['data-layout-editing'] });
  const comparison = grid.querySelector('.display-comparison');
  const waits = grid.querySelector('.display-our-waits');
  const events = grid.querySelector('.display-stream');
  events.dataset.layoutFixed = '';
  const toggleEvents = document.createElement('button');
  toggleEvents.type = 'button';
  toggleEvents.className = 'display-capture-control';
  toggleEvents.textContent = '即時事件流';
  events.id = 'live-board-events';
  toggleEvents.setAttribute('aria-controls', events.id);
  toggleEvents.setAttribute('aria-expanded', 'true');
  toggleEvents.addEventListener('click', () => {
    const collapsed = grid.toggleAttribute('data-events-collapsed');
    toggleEvents.setAttribute('aria-expanded', String(!collapsed));
  });
  openSettings.before(toggleEvents);
  grid.id = 'live-board-layout';
  grid.querySelector('.display-decision h2').textContent = '當前出牌建議';
  const main = grid.querySelector('.display-board-column');
  const middle = grid.querySelector('.display-side');
  const side = document.createElement('div');
  side.className = 'display-side';
  main.dataset.layoutLane = 'main';
  middle.dataset.layoutLane = 'middle';
  side.dataset.layoutLane = 'side';
  grid.dataset.liveLayout = '';
  grid.append(side);

  function panel(id, title, component) {
    component.dataset.layoutPanel = id;
    component.dataset.layoutTitle = title;
    return component;
  }
  main.append(panel('board', '牌桌', grid.querySelector('.display-preview')),
    panel('waits', '四家手牌分析', waits));
  middle.append(panel('advice', '當前出牌建議', grid.querySelector('.display-decision')),
    panel('analysis', '四家分析', grid.querySelector('.display-analysis')));
  side.append(panel('candidates', '全部候選牌位', comparison),
    panel('events', '即時事件流', events));

  new ResizeObserver(([{ borderBoxSize }]) => {
    grid.style.setProperty('--waits-card-height', `${borderBoxSize[0].blockSize}px`);
  }).observe(waits, { box: 'border-box' });

  async function loadLayout() {
    try {
      const response = await fetch('./layout', { signal: AbortSignal.timeout(2500) });
      return response.ok ? await response.json() : null;
    } catch { return null; }
  }
  void loadLayout().then(initialLayout => {
    mountPanelLayout({ grid, toolbar, initialLayout,
      async onSave(layout) {
        const response = await fetch('./layout', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(layout), signal: AbortSignal.timeout(3000) });
        if (!response.ok) throw new Error('無法儲存布局，請再試一次。');
      },
    });
    grid.dataset.layoutReady = '';
  });
}

function setupBoardRecording(toolbar) {
  if (typeof MediaRecorder !== 'function' || typeof HTMLCanvasElement.prototype.captureStream !== 'function') return;
  const image = root.querySelector('[data-board-image]');
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { alpha: false });
  const label = document.createElement('label');
  label.className = 'display-auto';
  const toggle = document.createElement('input');
  toggle.type = 'checkbox';
  toggle.setAttribute('role', 'switch');
  toggle.disabled = true;
  label.append(toggle, ' 除錯錄影');
  toolbar.append(label);
  const status = document.createElement('small');
  status.setAttribute('role', 'status');
  label.after(status);
  let recorder;
  let recordingScope;
  let saving = Promise.resolve();
  const drawable = () => !image.hidden && image.complete && image.naturalWidth > 0;
  const draw = () => context.drawImage(image, 0, 0, canvas.width, canvas.height);
  function syncRecording() {
    const scope = current?.roundId ? JSON.stringify([current.runId, current.roundId]) : null;
    const ended = current?.status === 'settlement';
    if (!toggle.checked || ended || scope && recordingScope !== scope) {
      if (recorder?.state === 'recording') recorder.stop();
    }
    if (!toggle.checked || ended || !scope || !drawable()) return;
    if (recorder?.state === 'recording') { draw(); return; }
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    draw();
    const stream = canvas.captureStream(15);
    const segment = new MediaRecorder(stream);
    const format = segment.mimeType.includes('mp4') ? 'mp4' : 'webm';
    const endpoint = './recording/' + crypto.randomUUID() + '.' + format;
    recordingScope = scope;
    recorder = segment;
    segment.addEventListener('dataavailable', ({ data }) => {
      if (!data.size) return;
      saving = saving.then(async () => {
        const response = await fetch(endpoint, { method: 'POST', body: data });
        if (!response.ok) throw new Error('錄影片段寫入失敗');
      }).catch(() => { status.textContent = '錄影儲存失敗'; });
    });
    segment.addEventListener('stop', () => {
      stream.getTracks().forEach(track => track.stop());
      if (recorder === segment) recorder = undefined;
    });
    segment.start(1000);
  }
  image.addEventListener('load', syncRecording);
  toggle.addEventListener('change', async () => {
    const enabled = toggle.checked;
    toggle.disabled = true;
    try {
      const response = await fetch('./recording-setting', { method: 'POST', body: String(enabled) });
      if (!response.ok) throw new Error('無法儲存設定');
      status.textContent = '';
    } catch {
      toggle.checked = !enabled;
      status.textContent = '錄影設定儲存失敗';
    } finally {
      toggle.disabled = false;
      syncRecording();
    }
  });
  void fetch('./recording-setting').then(async response => {
    if (!response.ok) return;
    toggle.checked = (await response.json()) === true;
    toggle.disabled = false;
    syncRecording();
  }).catch(() => {});
  return () => {
    const scope = current?.roundId && JSON.stringify([current.runId, current.roundId]);
    if (recorder?.state === 'recording' && (current?.status === 'settlement' || scope && scope !== recordingScope)) recorder.stop();
  };
}

setupLayout();

function paint(model) {
  if (windowsBoard) model = { ...model, mode: windowsDisplayMode };
  current = model;
  let previewFrame = model.frameIndex;
  if (model.status === 'unknown' && !model.blockedReason && model.captureControls?.hasTarget &&
      !model.captureControls.selecting && !model.captureControls.paused && model.runId &&
      lastLivePreview?.runId === model.runId && lastLivePreview.roundId === model.roundId) {
    unknownSince ??= performance.now();
    if (performance.now() - unknownSince < 1000) {
      model = { ...model, headerStatus: 'table', retainBoardContent: true };
    }
  } else {
    unknownSince = null;
  }
  if (model.captureControls?.hasTarget && !model.captureControls.selecting && !model.captureControls.paused &&
      model.status === 'table' && model.runId && model.board && model.frameIndex != null) {
    const { runId, frameIndex, width, height, board, turnDirection, remainingTiles, seats, publicView, decision } = model;
    lastLivePreview = { runId, roundId: model.roundId, turnId: model.turnId, frameIndex, width, height, board, turnDirection, remainingTiles, seats, publicView,
      visibleRiverFaces: model.visibleRiverFaces,
      decision: decision ?? model.lastPreviewDecision };
  } else if (lastLivePreview && model.captureControls?.hasTarget && !model.captureControls.selecting &&
      model.runId === lastLivePreview.runId && model.roundId === lastLivePreview.roundId &&
      (model.status === 'unknown' ||
        model.status === 'paused' && temporaryCapturePauses.has(model.blockedReason))) {
    const { frameIndex, width, height, board, turnDirection, remainingTiles, seats, publicView, decision } = lastLivePreview;
    previewFrame = frameIndex;
    model = { ...model, width, height, board, turnDirection, remainingTiles, seats, publicView, analysisPaused: true,
      visibleRiverFaces: lastLivePreview.visibleRiverFaces,
      lastPreviewDecision: model.lastPreviewDecision ?? (model.turnId === lastLivePreview.turnId ? decision : null), decision: null };
  } else {
    lastLivePreview = null;
  }
  panel.render(model, previewFrame == null ? null : './frame/' + previewFrame + '.bmp', { capturePending, captureError });
  syncDebugRecording?.();
}

function disconnect(reason = '即時來源已中斷') {
  paint({ ...current, status: 'disconnected', blockedReason: reason, decision: null, events: current?.events ?? [],
    frameIndex: null, board: null, overlay: null, captureControls: null, windowsControls: null, autoAllowed: false,
    autoEnabled: false });
}

if (windowsBoard) {
  const { connectWindowsBoard } = await import('./windows-board-transport.mjs');
  windowsConnection = connectWindowsBoard({ onModel: paint, onDisconnect: disconnect });
} else {
  const messages = new EventSource('./events');
  messages.onmessage = message => paint(JSON.parse(message.data));
  messages.onerror = () => disconnect();
  window.addEventListener('pagehide', () => messages.close());
}
