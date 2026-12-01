import { mountBoardDisplay } from './board-display.mjs';
import { mountPanelLayout } from './panel-layout.mjs';

const root = document.getElementById('board-display');
const windowsBoard = location.pathname === '/board/';
let current = null;
let capturePending = false;
let captureError = null;
let windowsConnection = null;
let windowsDisplayMode = 'attached';
let lastLivePreview = null;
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
});

function setupLayout() {
  root.classList.add('live-board-display');
  const toolbar = document.createElement('div');
  root.querySelector('.display-controls').append(toolbar);
  const grid = root.querySelector('.display-layout');
  const comparison = grid.querySelector('.display-comparison');
  const waits = grid.querySelector('.display-our-waits');
  grid.id = 'live-board-layout';
  grid.querySelector('.display-decision h2').textContent = '本巡出牌建議';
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
    panel('waits', '出牌後的聽張', waits));
  middle.append(panel('advice', '本巡出牌建議', grid.querySelector('.display-decision')),
    panel('analysis', '四家分析', grid.querySelector('.display-analysis')));
  side.append(panel('candidates', '全部候選牌位', comparison),
    panel('events', '即時事件流', grid.querySelector('.display-stream')));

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

setupLayout();

function paint(model) {
  if (windowsBoard) model = { ...model, mode: windowsDisplayMode };
  current = model;
  let previewFrame = model.frameIndex;
  if (model.captureControls?.hasTarget && !model.captureControls.selecting && !model.captureControls.paused &&
      model.status === 'table' && model.runId && model.board && model.frameIndex != null) {
    const { runId, frameIndex, width, height, board, turnDirection, remainingTiles, seats, publicView, decision } = model;
    lastLivePreview = { runId, frameIndex, width, height, board, turnDirection, remainingTiles, seats, publicView,
      decision: decision ?? model.lastPreviewDecision };
  } else if (lastLivePreview && model.captureControls?.hasTarget && !model.captureControls.selecting &&
      model.runId === lastLivePreview.runId && (model.status === 'unknown' ||
        model.status === 'paused' && temporaryCapturePauses.has(model.blockedReason))) {
    const { frameIndex, width, height, board, turnDirection, remainingTiles, seats, publicView, decision } = lastLivePreview;
    previewFrame ??= frameIndex;
    model = { ...model, width, height, board, turnDirection, remainingTiles, seats, publicView, analysisPaused: true,
      lastPreviewDecision: decision, decision: null };
  } else {
    lastLivePreview = null;
  }
  panel.render(model, previewFrame == null ? null : './frame/' + previewFrame + '.bmp', { capturePending, captureError });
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
