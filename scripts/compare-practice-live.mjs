import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';

const { positionals: [gamePath, monitorPath], values } = parseArgs({
  allowPositionals: true, options: {
    once: { type: 'boolean' }, 'through-settlement': { type: 'boolean' },
    'previous-monitor': { type: 'string', multiple: true },
    'turn-direction': { type: 'string', default: 'counterclockwise' },
  },
});
if (!gamePath || !monitorPath || !['clockwise', 'counterclockwise'].includes(values['turn-direction'])) {
  throw new Error('Usage: node scripts/compare-practice-live.mjs GAME.ndjson MONITOR.ndjson [--once | --through-settlement] [--previous-monitor OLD.ndjson] [--turn-direction clockwise]');
}

const seats = values['turn-direction'] === 'clockwise'
  ? ['bottom', 'left', 'top', 'right'] : ['bottom', 'right', 'top', 'left'];
const faces = [...['s', 'm', 'p'].flatMap(suit => Array.from({ length: 9 }, (_, i) => (i + 1) + suit)),
  'E', 'S', 'W', 'N', 'F', 'C', 'P'];
const graceMs = 8000;
const alerted = new Set();
let previousSummary;
const readRows = async path => {
  const text = await readFile(path, 'utf8');
  // Both journals append complete lines. Leave a partial last write for the next poll.
  return text.split('\n').slice(0, -1).filter(line => line.trim()).map(JSON.parse);
};

function gameActions(rows) {
  return rows.flatMap(row => {
    const d = row.details;
    if (row.type === 'discard') return [{ seat: seats[d.seat], action: 'discard', tiles: [faces[d.face]], at: Date.parse(row.at), id: row.seq, turn: row.turn }];
    if (row.type === 'kong.committed') return [{ seat: seats[d.seat], action: 'kong', tiles: Array(4).fill(faces[d.face]), at: Date.parse(row.at), id: row.seq, turn: row.turn }];
    if (row.type !== 'hands.state' || d.action !== 'claim') return [];
    const action = d.claim === 8 ? 'peng' : d.claim === 16 ? 'kong' : [4, 5, 6].includes(d.claim) ? 'chi' : null;
    const meld = d.hands?.find(hand => hand.seat === d.seat)?.melds?.at(-1);
    return action && meld ? [{ seat: seats[d.seat], action, tiles: meld.tiles.map(face => faces[face]), at: Date.parse(row.at), id: row.seq, turn: row.turn }] : [];
  });
}

function compatible(a, b) {
  if (a.seat !== b.seat || a.action !== b.action || Math.abs(a.at - b.at) > graceMs ||
      a.tiles.length !== b.tiles.length) return false;
  const remaining = a.tiles.slice();
  for (const tile of b.tiles.filter(Boolean)) {
    const i = remaining.indexOf(tile);
    if (i < 0) return false;
    remaining.splice(i, 1);
  }
  return remaining.length === 0 || a.action === 'kong';
}

async function check() {
  const [game, ...segments] = await Promise.all([gamePath, ...(values['previous-monitor'] ?? []), monitorPath].map(readRows));
  const monitor = segments.flatMap(rows => rows.some(row => row.type === 'replay-event')
    ? rows.filter(row => row.type === 'replay-event') : rows.filter(row => row.type === 'table-event'));
  const start = game.findLast(r => r.type === 'round.start');
  if (!start) return;
  const gameStart = Date.parse(start.at);
  const monitorStart = monitor.findLast(r => r.event.type === 'round-start' &&
    Math.abs(Date.parse(r.at) - gameStart) < graceMs);
  if (!monitorStart) {
    const message = { status: 'waiting-for-matching-round', gameRound: start.round };
    if (JSON.stringify(message) !== previousSummary) console.log(JSON.stringify(message));
    previousSummary = JSON.stringify(message);
    return;
  }
  const round = monitorStart.event.roundId;
  const expected = gameActions(game.filter(r => r.round === start.round && r.seq >= start.seq));
  const actual = monitor.filter(r => r.event.roundId === round &&
    r.sessionId === monitorStart.sessionId && Date.parse(r.at) >= gameStart - graceMs &&
    ['discard', 'meld-action'].includes(r.event.type) && seats.includes(r.event.position))
    .map(r => ({ id: r.event.id, seat: r.event.position, action: r.event.action,
      tiles: r.event.tiles ?? [], at: Date.parse(r.at) }));
  const unique = [...new Map(actual.map(item => [item.id, item])).values()];
  const used = new Set();
  const paired = expected.map(action => {
    const nearest = unique.filter(event => !used.has(event.id) && compatible(action, event))
      .sort((a, b) => Math.abs(a.at - action.at) - Math.abs(b.at - action.at))[0];
    if (nearest) used.add(nearest.id);
    return [action, nearest];
  });
  const now = Date.now();
  const missing = paired.filter(([action, event]) => !event && now - action.at >= graceMs).map(([action]) => action);
  const extra = unique.filter(event => !used.has(event.id) && now - event.at >= graceMs);
  for (const [kind, entries] of [['missing', missing], ['unexpected', extra]]) {
    for (const entry of entries) {
      const key = JSON.stringify([start.session, start.round, kind, entry.id]);
      if (alerted.has(key)) continue;
      alerted.add(key);
      console.log(JSON.stringify({ status: 'difference', kind, gameRound: start.round, monitorRound: round, ...entry }));
    }
  }
  const settled = game.some(r => r.round === start.round && ['round.score', 'round.draw'].includes(r.type));
  const summary = JSON.stringify({ status: 'comparison', gameRound: start.round, monitorRound: round,
    matched: used.size, missing: missing.length, unexpected: extra.length,
    pending: expected.length - used.size - missing.length,
    settled });
  if (summary !== previousSummary) console.log(summary);
  previousSummary = summary;
  return settled && expected.length === used.size + missing.length;
}

do {
  const complete = await check();
  if (values.once || values['through-settlement'] && complete) break;
  await new Promise(resolve => setTimeout(resolve, 1500));
} while (true);
