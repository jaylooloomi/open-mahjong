import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { readPhaseTwoDecision } from '../src/phase2/phase2-contract.mjs';
import { parseNdjson } from './verify-local-table-log.mjs';

const source = 'windows-physical-practice-observation';
const adviceLimitMs = 5000;
const gapReasons = new Set(['capture-region-occluded', 'capture-geometry-changed', 'window-not-foreground']);
const tileFaces = [...'smp'].flatMap(suit => Array.from({ length: 9 }, (_, rank) => `${rank + 1}${suit}`))
  .concat([...'ESWNFCP']);
const recommendationNames = ['balanced', 'attack', 'defense'];
const time = value => typeof value === 'string' ? Date.parse(value) : NaN;
const id = value => typeof value === 'string' && value.trim().length > 0;
const index = value => Number.isSafeInteger(value) && value >= 0;
const positive = value => index(value) && value > 0;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isImagePath = value => typeof value === 'string' && /^frames\/\d+\.ppm$/u.test(value);
const sameTurn = (a, b) => a.round === b.round && a.turn === b.turn;

function browserSlots(details) {
  if (!Array.isArray(details.discardSlots) || details.discardSlots.length !== details.discardable ||
      details.discardSlots.length < 1 || details.discardSlots.length > 17) return null;
  const seen = new Set();
  const slots = [];
  for (const item of details.discardSlots) {
    if (!index(item?.slot) || item.slot >= 17 || seen.has(item.slot) ||
        !index(item.face) || item.face >= tileFaces.length) return null;
    seen.add(item.slot);
    slots.push({ slotId: `web-tile-${item.slot + 1}`, tile: tileFaces[item.face] });
  }
  return slots.sort((a, b) => a.slotId.localeCompare(b.slotId, 'en', { numeric: true }));
}

function inspectBrowser(rows, errors) {
  const session = rows[0]?.session;
  const windows = [];
  let lastAt = -Infinity;
  let current = null;
  let ownWait = null;
  const close = (row, at) => {
    windows.push({ ...current, closedAt: at, closedSeq: row.seq });
    current = null;
  };
  if (!id(session) || rows[0]?.type !== 'session.start') errors.push('Missing independent practice table session.');
  for (const [i, row] of rows.entries()) {
    const at = time(row?.at);
    if (!id(row?.type) || row.session !== session || row.seq !== i + 1 || !record(row.details) ||
        !Number.isFinite(at) || at < lastAt) {
      errors.push(`Invalid or non-contiguous browser evidence at row ${i + 1}.`);
      break;
    }
    lastAt = at;
    if (['error', 'rejection', 'browser.error', 'auto.dispatch'].includes(row.type))
      errors.push(`Unexpected browser error or competing automation at row ${row.seq}.`);

    if (current && (!sameTurn(row, current) || ['discard', 'round.win', 'round.draw', 'page.exit'].includes(row.type)))
      close(row, at);
    if (ownWait && (!sameTurn(row, ownWait) || ['discard', 'round.win', 'round.draw', 'page.exit'].includes(row.type)))
      ownWait = null;
    if (row.type === 'discard.wait' && row.details.seat === 0) ownWait = row;
    if (row.type !== 'ui.state') continue;
    const { wait, activeSeat } = row.details;
    const hasWindow = wait === 'your-discard' && activeSeat === '0';
    const slots = hasWindow ? browserSlots(row.details) : null;
    if (hasWindow && (!slots || !positive(row.round) || !positive(row.turn) || !ownWait || !sameTurn(row, ownWait))) {
      errors.push(`Browser row ${row.seq} does not show an independent legal discard window.`);
    }
    if (current && (!slots || !isDeepStrictEqual(current.slots, slots))) close(row, at);
    if (!current && slots && ownWait && sameTurn(row, ownWait)) {
      current = { round: row.round, turn: row.turn, openSeq: row.seq, openedAt: at, slots };
    }
  }
  if (current) windows.push({ ...current, closedAt: null, closedSeq: null });
  return { session, windows };
}

async function inspectWindows(rows, readImage, errors) {
  const first = rows[0];
  const last = rows.at(-1);
  const startedAt = time(first?.at);
  const finishedAt = time(last?.at);
  if (first?.type !== 'native.start' || first.source !== source || last?.type !== 'native.end' ||
      !Number.isFinite(startedAt) || !Number.isFinite(finishedAt) || startedAt >= finishedAt || last.failure) {
    errors.push('Expected a completed, read-only Windows practice capture with real timestamps.');
  }
  const frames = [];
  const gaps = [];
  let previousFrame = -1;
  let previousAt = startedAt;
  let previousObservedAt = startedAt;
  let pendingGapUntil = null;
  let processId;
  for (const row of rows.slice(1, -1)) {
    const at = time(row?.at);
    if (row?.type === 'capture-gap') {
      const from = time(row.from);
      const until = time(row.until);
      if (!Number.isFinite(at) || at < previousAt || at > finishedAt || from !== previousObservedAt ||
          !Number.isFinite(until) || until <= from || until > at || pendingGapUntil !== null ||
          !Array.isArray(row.reasons) || row.reasons.length === 0 || !row.reasons.every(reason => gapReasons.has(reason)) ||
          new Set(row.reasons).size !== row.reasons.length || row.action != null || row.decision != null) {
        errors.push('Read-only Windows capture contains an invalid recovery gap.');
        continue;
      }
      gaps.push({ from, until, reasons: row.reasons });
      pendingGapUntil = until;
      previousAt = at;
      continue;
    }
    if (row?.type !== 'frame' || (row.action !== undefined && row.action !== null)) {
      errors.push('Read-only Windows capture contains an action or a non-frame record.');
      continue;
    }
    const { frame } = row;
    const observedAt = time(frame?.observedAt);
    const geometry = frame?.source;
    if (!Number.isFinite(at) || !Number.isFinite(observedAt) || observedAt < previousObservedAt ||
        at < previousAt || observedAt > at || at > finishedAt ||
        !index(frame?.index) || frame.index <= previousFrame || !positive(geometry?.processId) ||
        !id(geometry.version) || !positive(geometry.width) || !positive(geometry.height) || geometry.foreground !== true ||
        !isImagePath(frame.image) || !Array.isArray(row.events)) {
      errors.push(`Windows frame ${frame?.index ?? 'unknown'} has invalid time, geometry, or provenance.`);
      continue;
    }
    if (pendingGapUntil !== null && observedAt !== pendingGapUntil)
      errors.push(`Windows capture gap is not closed by recovered frame ${frame.index}.`);
    pendingGapUntil = null;
    processId ??= geometry.processId;
    if (processId !== geometry.processId) errors.push(`Windows frame ${frame.index} came from a different process.`);
    previousAt = at;
    previousObservedAt = observedAt;
    previousFrame = frame.index;
    let bytes;
    try { bytes = await readImage(frame.image); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const header = Buffer.from(`P6\n${geometry.width} ${geometry.height}\n255\n`);
    if (!Buffer.isBuffer(bytes) || bytes.length !== header.length + geometry.width * geometry.height * 3 ||
        !bytes.subarray(0, header.length).equals(header) ||
        createHash('sha256').update(bytes).digest('hex') !== frame.sha256) {
      errors.push(`Windows frame ${frame.index} lacks its matching lossless PPM image.`);
      continue;
    }
    frames.push({ frame, observedAt, at, decision: row.decision, table: row.events.findLast(event => event?.type === 'table') });
  }
  if (pendingGapUntil !== null && pendingGapUntil !== finishedAt)
    errors.push('Windows capture gap is not closed by the end of the observation.');
  if (!frames.length) errors.push('No Windows evidence frames were verified.');
  return { startedAt, finishedAt, frames, gaps };
}

function validAdvice(entry, window) {
  const { decision, table, frame } = entry;
  if (!record(decision) || !record(table) || frame.source.foreground !== true ||
      decision.sourceFrameIndex !== frame.index || decision.geometryVersion !== frame.source.version ||
      table.geometry?.width !== frame.source.width || table.geometry?.height !== frame.source.height ||
      !id(decision.strategyReason) || !record(decision.recommendations)) return false;
  try { readPhaseTwoDecision(decision, table); }
  catch { return false; }
  // The independent journal uses epoch milliseconds. Allow the rounding of
  // its two clock readings, but not processing purportedly before completion.
  if (Number.isFinite(frame.observedAtMs) && frame.observedAtMs !== table.observedAtMs ||
      decision.computedAtMs - table.observedAtMs > entry.at - entry.observedAt + 2) return false;
  const legal = new Set(window.slots.map(slot => slot.slotId));
  const selected = [decision.recommendedSlotId, ...recommendationNames.map(name => decision.recommendations[name])];
  if (!selected.every(slot => slot === null || legal.has(slot))) return false;
  const described = [];
  for (const candidate of decision.candidates) {
    const captured = table.turn.candidateSlots.find(slot => slot.id === candidate.slotId);
    if (candidate.legal !== 'valid' || !tileFaces.includes(candidate.tile) ||
        candidate.tile !== captured?.tile || !candidate.reasons.length) return false;
    described.push({ slotId: candidate.slotId, tile: candidate.tile });
  }
  described.sort((a, b) => a.slotId.localeCompare(b.slotId, 'en', { numeric: true }));
  return isDeepStrictEqual(described, window.slots);
}

export async function verifyWindowsPracticeAdvice({ tableRows, windowsRows, readImage, minimumWindows = 1 }) {
  if (!positive(minimumWindows) || typeof readImage !== 'function')
    throw new TypeError('At least one independently witnessed window and a frame reader are required.');
  const errors = [];
  const browser = inspectBrowser(tableRows, errors);
  const capture = await inspectWindows(windowsRows, readImage, errors);
  const { startedAt, finishedAt, frames, gaps } = capture;
  const windows = browser.windows.filter(window => window.openedAt < finishedAt &&
    (window.closedAt === null || window.closedAt > startedAt));
  const proofs = windows.map(window => {
    const limit = Math.min(window.openedAt + adviceLimitMs, window.closedAt ?? Infinity);
    if (window.openedAt < startedAt || Math.min(window.closedAt ?? Infinity, window.openedAt + adviceLimitMs) > finishedAt) {
      errors.push(`Browser window at row ${window.openSeq} is only partly covered by the Windows recording.`);
    }
    const interrupted = gaps.some(gap => gap.from < limit && gap.until > window.openedAt);
    if (interrupted) errors.push(`Browser window at row ${window.openSeq} overlaps a Windows capture gap.`);
    return { ...window, limit, interrupted, adviceFrameIndex: null, adviceAt: null, latencyMs: null };
  });
  for (const entry of frames.filter(frame => frame.decision !== null && frame.decision !== undefined)) {
    const window = proofs.find(proof => entry.observedAt >= proof.openedAt && entry.observedAt < (proof.closedAt ?? Infinity));
    if (!window || entry.at > window.openedAt + adviceLimitMs || entry.at >= (window.closedAt ?? Infinity)) {
      errors.push(`Windows frame ${entry.frame.index} gave advice outside its independent legal time window.`);
      continue;
    }
    if (window.interrupted) continue;
    if (!validAdvice(entry, window)) {
      errors.push(`Windows frame ${entry.frame.index} did not compare the exact legal physical slots with valid recommendations.`);
      continue;
    }
    if (window.adviceFrameIndex === null) {
      window.adviceFrameIndex = entry.frame.index;
      window.adviceAt = entry.at;
      window.latencyMs = entry.at - window.openedAt;
    }
  }
  for (const window of proofs) {
    if (window.adviceFrameIndex === null) errors.push(`No timely complete advice for browser window at row ${window.openSeq}.`);
  }
  if (proofs.length < minimumWindows)
    errors.push(`Expected ${minimumWindows} independently witnessed discard window(s); found ${proofs.length}.`);
  return { version: 1, source, passed: errors.length === 0, session: browser.session, frames: frames.length,
    captureGaps: gaps, windows: proofs, errors };
}

async function main() {
  const { values } = parseArgs({ options: {
    table: { type: 'string' }, native: { type: 'string' }, 'frames-dir': { type: 'string' },
    'minimum-windows': { type: 'string' }, report: { type: 'string' }, help: { type: 'boolean' },
  } });
  const usage = 'Usage: node scripts/phase3-verify-windows-advice.mjs --table <table.ndjson> --native <frames.ndjson> --frames-dir <native-output> [--minimum-windows <count>] [--report <file.json>]';
  if (values.help) return console.log(usage);
  if (![values.table, values.native, values['frames-dir']].every(id)) throw new Error(usage);
  const [tableRows, windowsRows] = await Promise.all([values.table, values.native]
    .map(async file => parseNdjson(await readFile(file, 'utf8'), file)));
  const result = await verifyWindowsPracticeAdvice({ tableRows, windowsRows,
    readImage: path => readFile(resolve(values['frames-dir'], path)), minimumWindows: Number(values['minimum-windows'] ?? 1) });
  const summary = JSON.stringify(result, null, 2) + '\n';
  if (values.report) await writeFile(values.report, summary, { flag: 'wx' });
  console.log(summary.trimEnd());
  if (!result.passed) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main().catch(error => { console.error(error.message); process.exitCode = 1; });
