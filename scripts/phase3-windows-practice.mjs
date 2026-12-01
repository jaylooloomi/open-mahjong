import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { openWindowsEventJournal } from '../src/phase2/windows-event-journal.mjs';
import { isWindowsCaptureRegion, isWindowsWindowHandle } from '../src/phase2/windows-source.mjs';
import { createPracticeControlExercise } from '../src/phase3/practice-control-exercise.mjs';
import { createPracticeDisplayModel } from '../src/phase3/practice-display-model.mjs';
import { createPracticeDisplayOverlay } from '../src/phase3/practice-display-overlay.mjs';
import { servePracticeDisplay } from '../src/phase3/practice-display-server.mjs';
import { createPracticeWindowLive, locateWindowsPracticeTarget } from '../src/phase3/practice-live.mjs';
import { readPracticeMelds } from '../src/phase3/practice-melds.mjs';
import { openPracticeMonitorLog } from '../src/phase3/practice-monitor-log.mjs';
import { runPracticeMonitor } from '../src/phase3/practice-monitor.mjs';
import { createPracticeObservationReader } from '../src/phase3/practice-observation.mjs';
import { chooseWindowsTarget } from './windows-target-picker.mjs';

const captureTargetMs = 100;

const { values } = parseArgs({ options: {
  handle: { type: 'string' }, region: { type: 'string' }, pid: { type: 'string' }, seconds: { type: 'string' },
  output: { type: 'string' }, help: { type: 'boolean' }, auto: { type: 'boolean' }, rounds: { type: 'string' },
  'gate-report': { type: 'string' }, exercise: { type: 'string' },
  'board-display': { type: 'boolean' }, 'display-port': { type: 'string' }, 'display-mode': { type: 'string' },
  'allow-auto': { type: 'boolean' }, pick: { type: 'boolean' },
} });
if (values.help) {
  console.log('Usage: node scripts/phase3-windows-practice.mjs [--handle <HWND> --region <x,y,w,h> [--pid <PID>]] [--seconds <number>] [--output <new-directory>] [--auto --gate-report <file> [--rounds <count> | --exercise <sequence.json>]]');
  console.log('Observes the selected Windows practice table by default. Automatic input requires passing the first six acceptance checks.');
  console.log('--board-display starts the private local board-first panel and records display.ndjson. --display-mode side starts with the separate panel.');
  console.log('--allow-auto permits the panel to arm input using the same prerequisites as --auto, with input initially disabled.');
  console.log('--board-display --pick opens the board panel without a source. Select a window region in the panel. This mode watches only, records monitor.ndjson, and runs until Ctrl+C unless --seconds is supplied.');
  process.exit(0);
}

const handle = Number(values.handle);
const coordinates = values.region?.split(',').map(Number) ?? [];
const [x, y, width, height] = coordinates;
const region = { x, y, width, height };
const processId = Number(values.pid ?? 0);
let automatic = values.auto === true;
const autoAllowed = automatic || values['allow-auto'] === true;
const boardDisplay = values['board-display'] === true;
const pick = values.pick === true;
const displayPort = Number(values['display-port'] ?? 0);
const displayMode = values['display-mode'] ?? 'attached';
const seconds = pick && values.seconds === undefined ? null : Number(values.seconds ?? (boardDisplay ? 1200 : automatic ? 300 : 20));
const explicitTarget = values.handle !== undefined || values.region !== undefined || values.pid !== undefined;
assert.ok(!pick || boardDisplay && !explicitTarget && !autoAllowed && values['gate-report'] === undefined &&
  values.exercise === undefined && values.rounds === undefined,
  '--pick requires --board-display and cannot be combined with a fixed source or automatic input options.');
const roundLimit = Number(values.rounds ?? 1);
assert.ok(values.exercise === undefined || automatic && values.rounds === undefined,
  'Use a control exercise with --auto and without a round limit.');
const exercise = values.exercise === undefined ? null : createPracticeControlExercise(JSON.parse(await readFile(resolve(values.exercise), 'utf8')));
if (explicitTarget || autoAllowed) assert.ok(isWindowsWindowHandle(handle) && coordinates.length === 4 && isWindowsCaptureRegion(region),
  'Specify the selected practice window and physical-pixel client capture region for this run.');
assert.ok(Number.isInteger(displayPort) && displayPort >= 0 && displayPort <= 65535 && ['attached', 'side'].includes(displayMode) &&
  (boardDisplay || values['display-port'] === undefined && values['display-mode'] === undefined && values['allow-auto'] === undefined),
  'Display options require --board-display and a valid mode or port.');
assert.ok(Number.isSafeInteger(processId) && processId >= 0 &&
  (seconds === null || Number.isFinite(seconds) && seconds > 0 && seconds <= 1200),
  'Invalid process identity or capture duration.');
if (autoAllowed) {
  assert.ok(Number.isSafeInteger(roundLimit) && roundLimit >= 1 && roundLimit <= 4, 'Specify a bounded number of practice rounds.');
  assert.ok(values['gate-report'], 'Automatic input needs the verified screenshot and advice checks.');
  const gate = JSON.parse(await readFile(resolve(values['gate-report']), 'utf8'));
  assert.ok(gate.version === 1 && Array.from({ length: 6 }, (_, index) => `P3-0${index + 1}`)
    .every(key => gate.checks?.[key]?.status === 'passed'), 'Automatic input stays off until the first six checks pass.');
}

const output = resolve(values.output ?? join('output', 'phase3-windows-practice', new Date().toISOString().replace(/[:.]/gu, '-')));
if (pick) {
  const log = await openPracticeMonitorLog(output);
  const stop = new AbortController();
  const signal = seconds === null ? stop.signal : AbortSignal.any([stop.signal, AbortSignal.timeout(Math.ceil(seconds * 1000))]);
  const interrupt = () => stop.abort();
  process.once('SIGINT', interrupt);
  try {
    await runPracticeMonitor({ log, signal, chooseTarget: chooseWindowsTarget, displayPort, displayMode,
      onReady: urls => console.log(JSON.stringify({ ...urls, output })),
      openTarget: (target, options) => createPracticeWindowLive({ ...target, ...options,
        observe: createPracticeObservationReader({ readMelds: readPracticeMelds }) }),
    });
  } finally {
    process.removeListener('SIGINT', interrupt);
  }
  process.exit(0);
}
const frames = join(output, 'frames');
await mkdir(frames, { recursive: true });
const journal = await openWindowsEventJournal(join(output, 'frames.ndjson'));
const displayJournal = boardDisplay ? await openWindowsEventJournal(join(output, 'display.ndjson')) : null;
const display = boardDisplay ? createPracticeDisplayModel() : null;
const overlay = boardDisplay ? createPracticeDisplayOverlay() : null;
const transientObservationFailures = new Set(['capture-region-occluded', 'capture-geometry-changed']);
const observationGapReasons = new Set();
let live;
let panel;
let displaySource;
const displayRows = [];
let latestOverlay = null;
let captured = 0;
let snapshots = 0;
let advice = 0;
let sent = 0;
let captureGaps = 0;
let lastEvidenceAt;
let lastCaptureAtMs;
const captureIntervalsMs = [];
const settlements = new Set();
let stopped = false;
let failure;
const stop = () => { stopped = true; };
process.once('SIGINT', stop);

function show(model, frame = null, visual = null, trigger = 'observation') {
  const current = { ...model, overlay: visual, autoAllowed };
  latestOverlay = visual;
  panel.publish(current, frame);
  displayRows.push({ type: 'display', trigger, model: current });
  return current;
}

async function displayObservation(observation, source) {
  displaySource = source;
  const model = display.observe(observation);
  const visual = await overlay.update(source, observation, model);
  show(display.snapshot(), observation.frame, visual);
}

async function closeObservationGap(until, at) {
  if (!observationGapReasons.size) return;
  await journal.record([{ type: 'capture-gap', from: lastEvidenceAt, until, at,
    reasons: [...observationGapReasons] }], { durable: true });
  observationGapReasons.clear();
  captureGaps++;
}

try {
  const target = explicitTarget ? { handle, region, processId } : await locateWindowsPracticeTarget();
  lastEvidenceAt = new Date().toISOString();
  await journal.record([{ type: 'native.start', source: autoAllowed ? 'windows-physical-practice' : 'windows-physical-practice-observation',
    at: lastEvidenceAt, ...(autoAllowed ? { practiceMode: exercise ? 'exercise' : 'autonomous' } : {}) }], { durable: true });
  live = createPracticeWindowLive({ ...target, observe: createPracticeObservationReader({ readMelds: readPracticeMelds }), exercise,
    ...(boardDisplay && { onObservation: displayObservation }),
    recordActionIntent: intent => journal.record([{ type: 'action-intent', at: new Date().toISOString(), intent }], { durable: true }) });
  live.setAutoEnabled(automatic);
  if (display) {
    display.setMode(displayMode);
    const initial = { ...display.setAutoEnabled(automatic), autoAllowed };
    panel = await servePracticeDisplay({ port: displayPort, initial, async command(update) {
      if (stopped || !update || typeof update !== 'object' || Array.isArray(update) || Object.keys(update).length !== 1)
        throw new Error('Invalid board display command.');
      if (Object.hasOwn(update, 'mode')) {
        display.setMode(update.mode);
        const visual = update.mode === 'side' && displaySource ? await overlay.hide(displaySource) : null;
        show(display.snapshot(), null, visual, 'mode');
      } else if (typeof update.autoEnabled === 'boolean' && (!update.autoEnabled || autoAllowed)) {
        automatic = update.autoEnabled;
        live.setAutoEnabled(automatic);
        show(display.setAutoEnabled(automatic), null, latestOverlay, 'auto');
      } else throw new Error('Automatic input is unavailable in this session.');
      return { updated: true };
    } });
    const prepared = await live.prepareOverlay();
    if (!prepared.ready) console.warn(JSON.stringify({ overlay: prepared.reason ?? 'overlay-unavailable' }));
    console.log(JSON.stringify({ boardDisplay: panel.url, output }));
  }
  const end = performance.now() + seconds * 1000;
  const observedTurns = new Set();
  let previous = null;
  while (!stopped && performance.now() < end) {
    const startedAtMs = performance.now();
    let result;
    try { result = await live.tick(); }
    catch (error) {
      if (display) {
        if (displaySource) await overlay.hide(displaySource);
        show(display.block(error.message));
        await displayJournal.record(displayRows.splice(0));
      }
      if (automatic || !transientObservationFailures.has(error.message)) throw error;
      observationGapReasons.add(error.message);
      await setTimeout(75);
      continue;
    }
    const { frame, view, table, river, decision, intent, action, events } = result;
    if (!autoAllowed && frame.geometry.foreground !== true) {
      observationGapReasons.add('window-not-foreground');
      if (displayRows.length) await displayJournal.record(displayRows.splice(0));
      await setTimeout(75);
      continue;
    }
    const availableAt = new Date().toISOString();
    const observedAt = new Date(performance.timeOrigin + frame.observedAtMs).toISOString();
    if (observationGapReasons.size) {
      // The last saved capture is the latest point we can certify before a gap.
      await closeObservationGap(observedAt, availableAt);
      previous = null;
    }
    captured++;
    if (lastCaptureAtMs !== undefined) captureIntervalsMs.push(frame.observedAtMs - lastCaptureAtMs);
    lastCaptureAtMs = frame.observedAtMs;
    if (action?.performed) sent++;
    const firstAdvice = decision && !observedTurns.has(table.turnId);
    if (firstAdvice) {
      observedTurns.add(table.turnId);
      advice++;
    }
    const inputBlock = automatic && action?.performed === false && !action.intentId ? action.reason ?? null : null;
    const key = JSON.stringify([view.family, view.controls, table.state.activeSeat, table.state.remainingTiles,
      table.state.seats.map(seat => [seat.hand, seat.melds]), river, table.turn.canDiscard, inputBlock]);
    if (boardDisplay || key !== previous || firstAdvice || events.some(event => event.type !== 'table') || action?.intentId) {
      const image = `frames/${String(frame.frameIndex).padStart(6, '0')}.ppm`;
      const data = Buffer.concat([Buffer.from(`P6\n${frame.width} ${frame.height}\n255\n`), frame.data]);
      await writeFile(join(output, image), data, { flag: 'wx' });
      const board = view.board;
      const savedFrame = { index: frame.frameIndex, observedAtMs: frame.observedAtMs, source: frame.geometry, image,
        ...(boardDisplay && { overlayVisible: frame.overlayVisible === true }),
        observedAt,
        sha256: createHash('sha256').update(data).digest('hex'), board: board ? [board.x, board.y, board.width, board.height] : null };
      await journal.record([{ type: 'frame', at: availableAt, frame: savedFrame, view, river, events, decision, intent,
        ...(inputBlock && { inputBlock }) },
        ...(action?.intentId ? [{ type: 'action-outcome', at: new Date().toISOString(), action, frame: savedFrame }] : [])],
        { durable: Boolean(action?.intentId) });
      lastEvidenceAt = observedAt;
      snapshots++;
    }
    if (display) {
      if (action?.intentId) {
        const visual = action.performed ? await overlay.hide(displaySource, 'operation-sent') : latestOverlay;
        show(display.recordAction(action), frame, visual, 'action');
      }
      await displayJournal.record(displayRows.splice(0), { durable: Boolean(action?.intentId) });
    }
    if (action?.inputStatus === 'unconfirmed') throw new Error('Windows did not confirm the input transport; automatic input stopped.');
    for (const event of events) if (event.type === 'settlement') settlements.add(event.roundId);
    if (exercise ? exercise.progress().complete : automatic && settlements.size >= roundLimit) break;
    previous = key;
    const delay = captureTargetMs - (performance.now() - startedAtMs);
    if (delay > 0) await setTimeout(delay);
  }
  if (exercise && !exercise.progress().complete) throw new Error('The practice control exercise did not send every requested step.');
  if (!exercise && automatic && settlements.size < roundLimit) throw new Error('The requested practice rounds did not reach visible settlement.');
} catch (error) {
  failure = error.message;
  process.exitCode = 1;
} finally {
  process.removeListener('SIGINT', stop);
  stopped = true;
  if (overlay && displaySource) await overlay.hide(displaySource);
  live?.close();
  const finishedAt = new Date().toISOString();
  await closeObservationGap(finishedAt, finishedAt);
  await journal.record([{ type: 'native.end', at: finishedAt, failure: failure ?? null }], { durable: true });
  await journal.close();
  if (displayJournal) {
    if (displayRows.length) await displayJournal.record(displayRows.splice(0), { durable: true });
    await displayJournal.close();
  }
  if (panel) await panel.close();
  const intervals = captureIntervalsMs.sort((a, b) => a - b);
  const intervalPercentile = percentile => intervals.length ? Math.round(intervals[Math.ceil(intervals.length * percentile) - 1]) : null;
  const summary = { source: autoAllowed ? 'windows-physical-practice' : 'windows-physical-practice-observation', captured, snapshots, advice, sent,
    captureCadence: { targetIntervalMs: captureTargetMs, intervals: intervals.length,
      p50IntervalMs: intervalPercentile(.5), p95IntervalMs: intervalPercentile(.95), maxIntervalMs: intervalPercentile(1) },
    completedRounds: settlements.size, ...(exercise ? { exercise: exercise.progress() } : {}),
    ...(!automatic && { captureGaps }),
    failure: failure ?? null };
  await writeFile(join(output, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ ...summary, output }));
}
