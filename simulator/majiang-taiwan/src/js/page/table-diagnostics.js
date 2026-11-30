// Gameplay and UI emit independently so a click can be correlated with the
// engine accepting it, a turn advancing, or an outstanding decision.
const session = crypto.randomUUID();
const storageKey = 'majiang-table-log:' + session;
const board = document.querySelector('main.board');
const instruction = board.querySelector('.turn-instruction');
const limit = 2000;
const records = [];
let sequence = 0;
let persisted = 0;
let delivered = 0;
let sending = false;
let round = null;
let turn = null;
let lastState = '';
const sink = document.querySelector('meta[name="local-game-journal"]')?.content;

function log(type, details = {}) {
  records.push({ session, seq: ++sequence, at: new Date().toISOString(), round, turn, type, details });
  if (records.length > limit) records.shift();
}

function persist() {
  if (persisted === sequence) return;
  try {
    const recent = JSON.parse(localStorage.getItem('majiang-log-sessions') || '[]');
    if (!recent.includes(session)) {
      recent.push(session);
      while (recent.length > 3) localStorage.removeItem('majiang-table-log:' + recent.shift());
      localStorage.setItem('majiang-log-sessions', JSON.stringify(recent));
    }
    localStorage.setItem(storageKey, JSON.stringify(records));
    persisted = sequence;
  } catch { /* The live session remains available for download. */ }
}

async function flush() {
  persist();
  if (!sink || sending || delivered === sequence) return;
  const batch = records.filter(record => record.seq > delivered).slice(0, 60);
  sending = true;
  try {
    const response = await fetch(sink, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(batch), signal: AbortSignal.timeout(3000) });
    if (response.ok) delivered = batch.at(-1).seq;
  } catch { /* Keep the same sequence numbers for a later retry. */ }
  finally { sending = false; }
}

function visibleState() {
  const dialog = board.querySelector('.modal:not(.hidden)');
  const activeSeat = board.querySelector('.player.active')?.id ?? null;
  const choices = [...board.querySelectorAll('.claim-options button:enabled')].map(el => el.textContent.trim());
  const disabled = [...board.querySelectorAll('.claim-options button:disabled')].map(el => ({ label: el.textContent.trim(), reason: el.title }));
  const rack = [...board.querySelectorAll('.player:first-child > game-tile:not([locked], [bonus], [hidden])')];
  const discardSlots = rack.flatMap((tile, slot) => tile.classList.contains('selectable')
    ? [{ slot, face: Number(tile.getAttribute('tile')) }] : []);
  const discardable = discardSlots.length;
  const readySelection = board.querySelector('.ready-button:not([hidden])')?.getAttribute('aria-pressed') === 'true';
  const paused = !!board.querySelector('.discards.paused');
  const wait = paused ? 'paused' : dialog ? 'dialog' : choices.length ? 'claim' :
    activeSeat === '0' && discardable ? 'your-discard' : activeSeat !== null ? 'turn-processing' : 'starting';
  return { wait, activeSeat, discardable, discardSlots, readySelection, choices, disabled, dialog: dialog?.querySelector('h1,h2,h3')?.textContent ?? null,
    remaining: board.querySelector('.wall.data')?.textContent.trim() };
}

function update() {
  const state = visibleState();
  const serialized = JSON.stringify(state);
  if (serialized === lastState) return;
  lastState = serialized;
  log('ui.state', state);
  const message = state.wait === 'your-discard' ? '輪到你，請點一張可選的手牌打出' :
    state.wait === 'paused' ? '牌局暫停，返回遊戲視窗即可繼續' : '';
  if (instruction.textContent !== message) instruction.textContent = message;
}
window.addEventListener('majiang:game-event', ({ detail }) => {
  round = detail.round;
  turn = detail.turn;
  log(detail.type, detail.details);
});
window.addEventListener('majiang:audio-event', ({ detail }) => log(detail.type, detail.details));
board.addEventListener('click', event => {
  const choice = event.target.closest('button');
  const tile = event.target.closest('.player:first-child > game-tile, .discards > game-tile');
  if (!choice && !tile) return;
  const { x, y, width, height } = board.getBoundingClientRect();
  const ownRack = tile?.matches('.player:first-child > game-tile:not([locked], [bonus], [hidden])')
    ? [...tile.parentElement.querySelectorAll(':scope > game-tile:not([locked], [bonus], [hidden])')] : [];
  log('ui.click', { label: (choice?.getAttribute('aria-label') ?? choice?.textContent)?.trim(), face: tile?.getAttribute('tile'),
    selectable: tile?.classList.contains('selectable'), trusted: event.isTrusted, wait: visibleState().wait,
    boardPoint: [event.clientX - x, event.clientY - y], boardSize: [width, height], slot: ownRack.indexOf(tile) });
}, true);
window.addEventListener('error', e => log('error', { message: String(e.message).slice(0, 400),
  file: e.filename?.split('/').at(-1)?.split('?')[0], line: e.lineno, column: e.colno }));
window.addEventListener('unhandledrejection', e => log('rejection', { message: String(e.reason?.message ?? e.reason).slice(0, 400) }));
for (const type of ['blur', 'focus']) window.addEventListener(type, () => log('page.' + type));
document.addEventListener('visibilitychange', () => { log('page.visibility', { hidden: document.hidden }); void flush(); });
window.addEventListener('pagehide', () => {
  log('page.exit');
  persist();
  const batch = records.filter(record => record.seq > delivered).slice(0, 60);
  if (sink && batch.length) navigator.sendBeacon(sink, new Blob([JSON.stringify(batch)], { type: 'application/json' }));
});
new MutationObserver(update).observe(board, { subtree: true, attributes: true, childList: true, characterData: true });
document.querySelector('#export-table-log').addEventListener('click', () => {
  persist();
  let history = records;
  try {
    const sessions = JSON.parse(localStorage.getItem('majiang-log-sessions') || '[]');
    history = sessions.filter(id => id !== session).flatMap(id =>
      JSON.parse(localStorage.getItem('majiang-table-log:' + id) || '[]')).concat(records);
  } catch { /* Use the active session. */ }
  const data = new Blob([history.map(row => JSON.stringify(row)).join('\n') + '\n'], { type: 'application/x-ndjson' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(data);
  link.download = 'majiang-' + session + '.ndjson';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
});
log('session.start', { version: 1 });
update();
setInterval(flush, 800);
setInterval(() => { if (turn !== null) log('heartbeat', visibleState()); }, 10000);
