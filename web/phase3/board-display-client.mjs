import { mountBoardDisplay } from './board-display.mjs';
import { mountPanelLayout } from './panel-layout.mjs';

const root = document.getElementById('board-display');
const messages = new EventSource('./events');
let current = null;

async function command(state) {
  try {
    const response = await fetch('./control', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(state) });
    if (!response.ok) throw new Error((await response.json()).error);
  } catch (error) {
    if (current) paint({ ...current, status: 'paused', blockedReason: error.message });
  }
}

const panel = mountBoardDisplay(root, {
  onMode: mode => command({ mode }),
  onAuto: autoEnabled => command({ autoEnabled }),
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

  const measureCards = new ResizeObserver(entries => {
    for (const { target, borderBoxSize } of entries) {
      const height = borderBoxSize[0].blockSize;
      grid.style.setProperty(`--${target.dataset.layoutPanel}-card-height`, `${height}px`);
    }
  });
  for (const card of [comparison, waits]) measureCards.observe(card, { box: 'border-box' });

  async function loadLayout() {
    try {
      const response = await fetch('./layout', { signal: AbortSignal.timeout(2500) });
      return response.ok ? await response.json() : null;
    } catch { return null; }
  }
  void loadLayout().then(initialLayout => mountPanelLayout({ grid, toolbar, initialLayout,
    async onSave(layout) {
      const response = await fetch('./layout', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(layout), signal: AbortSignal.timeout(3000) });
      if (!response.ok) throw new Error('無法儲存布局，請再試一次。');
    },
  }));
}

setupLayout();

function paint(model) {
  current = model;
  panel.render(model, model.frameIndex === null ? null : './frame/' + model.frameIndex + '.bmp');
}

messages.onmessage = message => paint(JSON.parse(message.data));
messages.onerror = () => {
  if (current) paint({ ...current, status: 'paused', blockedReason: '即時來源已中斷', decision: null,
    frameIndex: null, board: null, overlay: null });
};

window.addEventListener('pagehide', () => messages.close());
