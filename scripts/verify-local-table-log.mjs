import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const tileFaces = [...'smp'].flatMap(suit => Array.from({ length: 9 }, (_, rank) => `${rank + 1}${suit}`))
  .concat([...'ESWNFCP']);
const faceNumber = value => typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
const seatNumber = value => Number.isInteger(value) && value >= 0 && value < 4;
const positiveInteger = value => Number.isSafeInteger(value) && value > 0;
const maximumProofLagMs = 5000;
const maximumCursorSampleGapMs = 500;

export function parseNdjson(text, name) {
  return text.split(/\r?\n/).flatMap((line, index) => {
    if (!line.trim()) return [];
    try { return [JSON.parse(line)]; }
    catch { throw new Error(`${name}, line ${index + 1}: invalid JSON`); }
  });
}

function inspectCursor(samples, actions) {
  let previousTime = -1;
  for (const sample of samples) {
    if (!positiveInteger(sample?.t) || sample.t <= previousTime || typeof sample.m !== 'boolean') {
      throw new Error('Cursor samples must have increasing epoch milliseconds (t) and movement flags (m).');
    }
    previousTime = sample.t;
  }
  const windows = actions.map(action => {
    const start = Date.parse(action.dispatchedAt);
    const end = Date.parse(action.discardedAt);
    const first = samples.findLastIndex(sample => sample.t <= start);
    const last = samples.findIndex(sample => sample.t > end);
    if (first < 0 || last < 0) return { dispatchSeq: action.dispatchSeq, status: 'coverage-missing' };
    const interval = samples.slice(first, last + 1);
    const hasGap = interval.some((sample, index) => index > 0 && sample.t - interval[index - 1].t > maximumCursorSampleGapMs);
    if (hasGap) return { dispatchSeq: action.dispatchSeq, status: 'coverage-missing' };
    const moved = interval.slice(1).some(sample => sample.m);
    return { dispatchSeq: action.dispatchSeq, status: moved ? 'movement-observed-cause-unknown' : 'no-movement-observed',
      coveredFrom: interval[0].t, coveredTo: interval.at(-1).t };
  });
  return { samples: samples.length, maximumGapMs: maximumCursorSampleGapMs, windows };
}

export function verifyLocalTableLog(rows, { cursorSamples } = {}) {
  const errors = [];
  const actions = [];
  const outcomes = [];
  const dispatches = new Set();
  const engineDiscards = new Set();
  const roundStarts = new Set();
  const settlementRounds = new Set();
  const session = rows[0]?.session ?? null;
  let lastAt = -Infinity;
  let round = null;
  let turn = null;
  let turnSeat = null;
  let enabled = false;
  let discardWait = false;
  let visibleSlots = 0;
  let pending = null;
  let win = null;

  for (const [index, row] of rows.entries()) {
    const at = Date.parse(row?.at);
    if (!session || row?.session !== session || row.seq !== index + 1 || !Number.isFinite(at) || at < lastAt ||
        typeof row.type !== 'string' || !row.details || typeof row.details !== 'object' || Array.isArray(row.details)) {
      errors.push(`Line ${index + 1}: invalid session, sequence, timestamp, or details.`);
      break;
    }
    lastAt = at;
    const { type, details, seq } = row;
    const sameTurn = row.round === round && row.turn === turn;
    const fail = message => errors.push(`Record ${seq}: ${message}`);
    if (['error', 'rejection', 'auto.error', 'browser.error'].includes(type)) fail(`browser or automation error (${type}).`);
    if (pending && (!sameTurn || type === 'game.pause' || type === 'page.exit' || type === 'auto.toggle')) {
      fail(`automatic dispatch ${pending.seq} ended before its matched discard.`);
      pending = null;
    }
    if (type === 'auto.toggle') enabled = details.enabled === true;
    if (type === 'round.start') {
      if (!positiveInteger(row.round) || roundStarts.has(row.round) || win || round !== null && !settlementRounds.has(round)) {
        fail('round starts without a valid previous settlement.');
      }
      round = row.round;
      roundStarts.add(round);
      turn = null;
      turnSeat = null;
      discardWait = false;
      visibleSlots = 0;
    }
    if (type === 'turn.start') {
      if (!roundStarts.has(row.round) || row.round !== round || settlementRounds.has(round) ||
          !positiveInteger(row.turn) || turn !== null && row.turn <= turn || !seatNumber(details.seat)) fail('invalid turn start.');
      turn = row.turn;
      turnSeat = details.seat;
      discardWait = false;
      visibleSlots = 0;
    }
    if (type === 'discard.wait') discardWait = sameTurn && turnSeat === 0 && details.seat === 0;
    if (type === 'ui.state') {
      visibleSlots = sameTurn && details.wait === 'your-discard' && String(details.activeSeat) === '0' &&
        positiveInteger(details.discardable) ? details.discardable : 0;
    }
    if (type === 'auto.dispatch') {
      const key = `${row.round}/${row.turn}`;
      if (!enabled || !sameTurn || !discardWait || visibleSlots === 0 || !roundStarts.has(round) || settlementRounds.has(round) ||
          turnSeat !== 0 || pending || dispatches.has(key)) {
        fail('stale, ineligible, or duplicate automatic dispatch.');
      } else if (details.mode !== 'tab-element' || !tileFaces.includes(details.tile) || typeof details.slot !== 'string' ||
          !/^\d+$/.test(details.slot) || Number(details.slot) >= visibleSlots) {
        fail('invalid automatic dispatch mode, tile, or slot.');
      } else {
        pending = { ...row, clicked: false };
      }
      dispatches.add(key);
    }
    if (type === 'ui.click' && details.trusted === false) {
      if (!pending || pending.clicked || pending.seq + 1 !== seq || at - Date.parse(pending.at) > maximumProofLagMs ||
          details.wait !== 'your-discard' || details.selectable !== true ||
          tileFaces[faceNumber(details.face)] !== pending.details.tile) fail('programmatic click lacks a matching live dispatch.');
      else pending.clicked = true;
    }
    if (type === 'ui.click' && details.trusted !== false && pending) fail('additional input appeared before the automatic discard.');
    if (type === 'discard') {
      const key = `${row.round}/${row.turn}`;
      if (!sameTurn || turnSeat !== details.seat || !tileFaces[faceNumber(details.face)] ||
          settlementRounds.has(round) || engineDiscards.has(key)) fail('stale, invalid, or duplicate engine discard.');
      engineDiscards.add(key);
      discardWait = false;
      visibleSlots = 0;
      if (pending) {
        if (!pending.clicked || details.seat !== 0 || tileFaces[faceNumber(details.face)] !== pending.details.tile ||
            at - Date.parse(pending.at) > maximumProofLagMs) fail('automatic dispatch did not match the exact engine discard.');
        else actions.push({ round, turn, tile: pending.details.tile, face: faceNumber(details.face), slot: pending.details.slot,
          dispatchSeq: pending.seq, discardSeq: seq, dispatchedAt: pending.at, discardedAt: row.at });
        pending = null;
      }
    }
    if (type === 'round.win') {
      if (!sameTurn || win || settlementRounds.has(round) || !seatNumber(details.winner) ||
          !(details.from === null || (seatNumber(details.from) && details.from !== details.winner))) fail('invalid or duplicate win.');
      else win = row;
    }
    if (type === 'round.score') {
      const amounts = details.adjustments;
      if (!sameTurn || settlementRounds.has(round) || win?.round !== round || win?.turn !== turn ||
          !Array.isArray(amounts) || amounts.length !== 4 || !amounts.every(Number.isSafeInteger) ||
          amounts.reduce((sum, amount) => sum + amount, 0) !== 0 || amounts[win.details.winner] <= 0) fail('score lacks a valid win or total.');
      else {
        outcomes.push({ round, turn, outcome: 'win', winner: win.details.winner, from: win.details.from, adjustments: amounts, seq });
        settlementRounds.add(round);
        win = null;
      }
    }
    if (type === 'round.draw') {
      if (!sameTurn || !roundStarts.has(round) || settlementRounds.has(round) || win || details.remaining !== 0) {
        fail('invalid or duplicate draw.');
      } else {
        outcomes.push({ round, turn, outcome: 'draw', seq });
        settlementRounds.add(round);
      }
    }
  }

  if (rows[0]?.type !== 'session.start') errors.push('Recording lacks its session start.');
  if (pending) errors.push(`Automatic dispatch ${pending.seq} has no matching discard.`);
  if (!actions.length) errors.push('No automatic discard was verified.');
  for (const actionRound of new Set(actions.map(action => action.round))) {
    if (!settlementRounds.has(actionRound)) errors.push(`Round ${actionRound} has no verified settlement.`);
  }
  if (round === null || !settlementRounds.has(round) || win) errors.push('Recording ends without a final score or draw.');
  const cursor = cursorSamples === undefined ? null : inspectCursor(cursorSamples, actions);
  if (cursor?.windows.some(window => window.status !== 'no-movement-observed')) {
    errors.push('Cursor sampling could not confirm stationary samples across each matched dispatch interval.');
  }
  return { passed: errors.length === 0, session, rows: rows.length, automaticDiscards: actions, outcomes, cursor, errors };
}

async function main([file, option, cursorFile, ...extra]) {
  if (!file || extra.length || (option !== undefined && (option !== '--cursor' || !cursorFile))) {
    throw new Error('Usage: node scripts/verify-local-table-log.mjs <table.ndjson> [--cursor <samples.ndjson>]');
  }
  const [rawLog, rawCursor] = await Promise.all([readFile(file, 'utf8'), cursorFile ? readFile(cursorFile, 'utf8') : null]);
  const cursorSamples = rawCursor === null ? undefined : parseNdjson(rawCursor, cursorFile);
  const report = verifyLocalTableLog(parseNdjson(rawLog, file), { cursorSamples });
  console.log(JSON.stringify(report, null, 2));
  if (!report.passed) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
