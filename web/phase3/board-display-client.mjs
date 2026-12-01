import { mountBoardDisplay } from './board-display.mjs';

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
