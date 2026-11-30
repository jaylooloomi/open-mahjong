// Accessibility input for the local, instrumented practice table. The decision
// sees only displayed public tiles and our rack. Claims always belong to the player.
const board = document.querySelector('main.board');
const faces = [...'smp'].flatMap(suit => Array.from({ length: 9 }, (_, i) => (i + 1) + suit)).concat([...'ESWNFCP']);
const label = document.createElement('label');
const toggle = document.createElement('input');
toggle.type = 'checkbox';
label.append(toggle, ' Open Mahjong 自動出牌（不移動滑鼠）');
document.querySelector('footer').prepend(label);
const runId = crypto.randomUUID();
let round, turn, timer, attempted, generation = 0;
function note(type, details) {
  window.dispatchEvent(new CustomEvent('majiang:game-event', { detail: { round, turn, type, details } }));
}
function slots() {
  if (!toggle.checked || turn == null || document.hidden ||
      board.querySelector('.claim-options,.modal:not(.hidden),.discards.paused,.ready-button[aria-pressed="true"],.ready-status[data-declared="true"]')) return [];
  return [...board.querySelectorAll('.player:first-child.active > game-tile.selectable:not([locked]):not([bonus])')];
}
const face = tile => faces[Number(tile.getAttribute('tile'))];
function publicSeats() {
  const clockwise = document.documentElement.dataset.turnDirection === 'clockwise';
  return ['bottom','left','top','right'].map((position, index) => {
    const id = clockwise ? index : [0,3,2,1][index];
    const rack = board.querySelectorAll('.player')[id];
    const melds = new Map();
    for (const tile of rack.querySelectorAll('game-tile[locked]:not([bonus])')) {
      const key = tile.getAttribute('locknum');
      if (!melds.has(key)) melds.set(key, []);
      melds.get(key).push(face(tile) ?? null);
    }
    return { position, hand: id === 0 ? [...rack.querySelectorAll('game-tile:not([locked]):not([bonus])')].map(face) : null,
      melds: [...melds.values()], flowers: null,
      discards: [...board.querySelectorAll('.discards game-tile[from="' + id + '"]')].map(face) };
  });
}
async function act() {
  const nodes = slots();
  const key = round + '/' + turn;
  if (!nodes.length || attempted === key) return;
  attempted = key;
  const epoch = generation;
  const time = performance.now();
  const candidateSlots = nodes.map((tile, i) => ({ id: String(i), tile: face(tile), bounds: null }));
  const table = { schemaVersion: 1, type: 'table', runId, matchId: runId, roundId: String(round), turnId: key,
    observedAtMs: time, availableAtMs: time, geometry: null,
    source: { mediaId: runId, timeMs: time, originalTimeMs: time, frameIndex: null, originalFrameIndex: null, snapshotSequence: null },
    state: { seats: publicSeats(), issues: [], turnDirection: document.documentElement.dataset.turnDirection },
    turn: { selfSeat: 'bottom', activeSeat: 'bottom', canDiscard: true, eligibleSinceMs: time,
      deadlineAtMs: time + 5000, countdownSeconds: null, candidateSlots } };
  try {
    const response = await fetch('/_open-mahjong/recommend', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(table), signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error(await response.text());
    const { id } = await response.json();
    const current = slots();
    if (epoch !== generation || key !== round + '/' + turn || current.length !== nodes.length ||
        !nodes.every((tile, i) => tile === current[i] && face(tile) === candidateSlots[i].tile)) return;
    if (id === null || !nodes[id]) { note('auto.wait', { reason: 'no-recommendation' }); return; }
    note('auto.dispatch', { mode: 'tab-element', tile: candidateSlots[id].tile, slot: id });
    nodes[id].click();
  } catch (error) { note('auto.error', { reason: String(error.message).slice(0, 200) }); }
}
function schedule() {
  clearTimeout(timer);
  timer = setTimeout(act, 100);
}
window.addEventListener('majiang:game-event', ({ detail }) => {
  if (detail.type === 'turn.start') { round = detail.round; turn = detail.turn; schedule(); }
});
toggle.addEventListener('change', () => {
  generation++;
  if (toggle.checked) attempted = null;
  note('auto.toggle', { enabled: toggle.checked });
  schedule();
});
document.addEventListener('visibilitychange', schedule);
new MutationObserver(schedule).observe(board, { subtree: true, childList: true, attributes: true });
