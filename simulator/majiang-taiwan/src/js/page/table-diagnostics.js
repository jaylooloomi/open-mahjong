// Gameplay and UI emit independently so a click can be correlated with the
// engine accepting it, a turn advancing, or an outstanding decision.
const session = crypto.randomUUID();
const storageKey = 'majiang-table-log:' + session;
const outboxPrefix = 'majiang-table-pending:';
const outboxKey = outboxPrefix + session;
const board = document.querySelector('main.board');
const instruction = board.querySelector('.turn-instruction');
const limit = 2000;
const batchSize = 16;
const records = [];
let sequence = 0;
let persisted = 0;
let outboxPersisted = 0;
let delivered = 0;
let sending = false;
let round = null;
let turn = null;
let lastState = '';
const sink = document.querySelector('meta[name="local-game-journal"]')?.content;
const exportButton = document.querySelector('#export-table-log');
const journalWarning = document.createElement('span');
journalWarning.setAttribute('role', 'status');
exportButton.after(journalWarning);
let snapshotWarning = '';
let deliveryWarning = '';
let storageWarning = '';
const previousOutboxes = new Map();
try {
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith(outboxPrefix) || key === outboxKey) continue;
    const rows = JSON.parse(localStorage.getItem(key));
    if (Array.isArray(rows) && rows.length) previousOutboxes.set(key, rows);
  }
} catch {
  storageWarning = '無法讀取待補寫的牌局日誌。';
}

function showJournalWarning() {
  const text = [snapshotWarning, deliveryWarning, storageWarning].filter(Boolean).join(' ');
  if (journalWarning.textContent !== text) journalWarning.textContent = text;
}

function log(type, details = {}) {
  records.push({ session, seq: ++sequence, at: new Date().toISOString(), round, turn, type, details });
  while (records.length > limit && (!sink || records[0].seq <= delivered)) records.shift();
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

function storeOutbox(key, rows) {
  try {
    if (rows.length) localStorage.setItem(key, JSON.stringify(rows));
    else localStorage.removeItem(key);
    if (key === outboxKey) outboxPersisted = sequence;
    storageWarning = '';
  } catch {
    storageWarning = '瀏覽器無法保存待補寫日誌，請保留這個分頁。';
  }
  showJournalWarning();
}

function outgoingBatch(rows) {
  const encoder = new TextEncoder();
  let size = 2;
  const batch = [];
  for (const row of rows.slice(0, batchSize)) {
    const bytes = encoder.encode(JSON.stringify(row)).byteLength;
    if (batch.length && size + 1 + bytes > 60_000) break;
    size += bytes + 1;
    batch.push(row);
  }
  return batch;
}

async function flush() {
  const pending = records.filter(record => record.seq > delivered);
  if (sink && outboxPersisted !== sequence) storeOutbox(outboxKey, pending);
  persist();
  if (!sink || sending) return;
  const previous = !pending.length && previousOutboxes.entries().next().value;
  const rows = previous ? previous[1] : pending;
  if (!rows.length) return;
  const batch = outgoingBatch(rows);
  if (!previous && batch[0]?.seq !== delivered + 1) {
    deliveryWarning = `牌局日誌跳號：缺少第 ${delivered + 1} 筆。`;
    showJournalWarning();
    return;
  }
  sending = true;
  try {
    const response = await fetch(sink, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(batch), signal: AbortSignal.timeout(3000) });
    if (response.ok) {
      if (previous) {
        const [key] = previous;
        const remaining = rows.slice(batch.length);
        if (remaining.length) previousOutboxes.set(key, remaining);
        else previousOutboxes.delete(key);
        storeOutbox(key, remaining);
      } else {
        delivered = batch.at(-1).seq;
        storeOutbox(outboxKey, records.filter(record => record.seq > delivered));
      }
      deliveryWarning = '';
      showJournalWarning();
      sending = false;
      if (delivered < sequence || previousOutboxes.size) void flush();
      return;
    }
    const reason = await response.text();
    deliveryWarning = reason.startsWith('Journal sequence gap:')
      ? '牌局日誌跳號，後續紀錄暫留在瀏覽器。'
      : '牌局日誌寫入失敗，正在重試。';
  } catch {
    deliveryWarning = '牌局日誌寫入逾時或連線中斷，正在重試。';
  }
  showJournalWarning();
  sending = false;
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
  const hands = detail.details?.hands;
  if (hands?.length !== 4 || ![0, 1, 2, 3].every(seat => hands.some(hand => hand.seat === seat &&
      Array.isArray(hand.concealed) && Array.isArray(hand.melds) && Array.isArray(hand.flowers)))) {
    snapshotWarning = `第 ${sequence} 筆遊戲事件缺少完整四家快照。`;
    log('journal.integrity', { eventSeq: sequence, eventType: detail.type, reason: 'incomplete-hands' });
    showJournalWarning();
  }
  void flush();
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
  const pending = records.filter(record => record.seq > delivered);
  if (sink) storeOutbox(outboxKey, pending);
  const batch = outgoingBatch(pending);
  if (sink && batch.length) navigator.sendBeacon(sink, new Blob([JSON.stringify(batch)], { type: 'application/json' }));
});
new MutationObserver(update).observe(board, { subtree: true, attributes: true, childList: true, characterData: true });
exportButton.addEventListener('click', () => {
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
window.addEventListener('online', () => void flush());
setInterval(() => { if (turn !== null) log('heartbeat', visibleState()); }, 10000);
