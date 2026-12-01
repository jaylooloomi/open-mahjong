import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { openWindowsEventJournal } from '../src/phase2/windows-event-journal.mjs';
import { isWindowsCaptureRegion, isWindowsWindowHandle } from '../src/phase2/windows-source.mjs';
import { createPracticeControlExercise } from '../src/phase3/practice-control-exercise.mjs';
import { createPracticeWindowLive, locateWindowsPracticeTarget } from '../src/phase3/practice-live.mjs';
import { readPracticeMelds } from '../src/phase3/practice-melds.mjs';
import { createPracticeObservationReader } from '../src/phase3/practice-observation.mjs';

const { values } = parseArgs({ options: {
  handle: { type: 'string' }, region: { type: 'string' }, pid: { type: 'string' }, seconds: { type: 'string' },
  output: { type: 'string' }, help: { type: 'boolean' }, auto: { type: 'boolean' }, rounds: { type: 'string' },
  'gate-report': { type: 'string' }, exercise: { type: 'string' },
} });
if (values.help) {
  console.log('Usage: node scripts/phase3-windows-practice.mjs [--handle <HWND> --region <x,y,w,h> [--pid <PID>]] [--seconds <number>] [--output <new-directory>] [--auto --gate-report <file> [--rounds <count> | --exercise <sequence.json>]]');
  console.log('Observes the selected Windows practice table by default. Automatic input requires passing the first six acceptance checks.');
  process.exit(0);
}

const handle = Number(values.handle);
const coordinates = values.region?.split(',').map(Number) ?? [];
const [x, y, width, height] = coordinates;
const region = { x, y, width, height };
const processId = Number(values.pid ?? 0);
const automatic = values.auto === true;
const seconds = Number(values.seconds ?? (automatic ? 300 : 20));
const roundLimit = Number(values.rounds ?? 1);
assert.ok(values.exercise === undefined || automatic && values.rounds === undefined,
  'Use a control exercise with --auto and without a round limit.');
const exercise = values.exercise === undefined ? null : createPracticeControlExercise(JSON.parse(await readFile(resolve(values.exercise), 'utf8')));
const explicitTarget = values.handle !== undefined || values.region !== undefined || values.pid !== undefined;
if (explicitTarget || automatic) assert.ok(isWindowsWindowHandle(handle) && coordinates.length === 4 && isWindowsCaptureRegion(region),
  'Specify the selected practice window and physical-pixel client capture region for this run.');
assert.ok(Number.isSafeInteger(processId) && processId >= 0 && Number.isFinite(seconds) && seconds > 0 && seconds <= 1200,
  'Invalid process identity or capture duration.');
if (automatic) {
  assert.ok(Number.isSafeInteger(roundLimit) && roundLimit >= 1 && roundLimit <= 4, 'Specify a bounded number of practice rounds.');
  assert.ok(values['gate-report'], 'Automatic input needs the verified screenshot and advice checks.');
  const gate = JSON.parse(await readFile(resolve(values['gate-report']), 'utf8'));
  assert.ok(gate.version === 1 && Array.from({ length: 6 }, (_, index) => `P3-0${index + 1}`)
    .every(key => gate.checks?.[key]?.status === 'passed'), 'Automatic input stays off until the first six checks pass.');
}

const output = resolve(values.output ?? join('output', 'phase3-windows-practice', new Date().toISOString().replace(/[:.]/gu, '-')));
const frames = join(output, 'frames');
await mkdir(frames, { recursive: true });
const journal = await openWindowsEventJournal(join(output, 'frames.ndjson'));
const transientObservationFailures = new Set(['capture-region-occluded', 'capture-geometry-changed']);
const observationGapReasons = new Set();
let live;
let captured = 0;
let snapshots = 0;
let advice = 0;
let sent = 0;
let captureGaps = 0;
let lastEvidenceAt;
const settlements = new Set();
let stopped = false;
let failure;
const stop = () => { stopped = true; };
process.once('SIGINT', stop);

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
  await journal.record([{ type: 'native.start', source: automatic ? 'windows-physical-practice' : 'windows-physical-practice-observation',
    at: lastEvidenceAt, ...(automatic ? { practiceMode: exercise ? 'exercise' : 'autonomous' } : {}) }], { durable: true });
  live = createPracticeWindowLive({ ...target, observe: createPracticeObservationReader({ readMelds: readPracticeMelds }), exercise,
    recordActionIntent: intent => journal.record([{ type: 'action-intent', at: new Date().toISOString(), intent }], { durable: true }) });
  live.setAutoEnabled(automatic);
  const end = performance.now() + seconds * 1000;
  const observedTurns = new Set();
  let previous = null;
  while (!stopped && performance.now() < end) {
    let result;
    try { result = await live.tick(); }
    catch (error) {
      if (automatic || !transientObservationFailures.has(error.message)) throw error;
      observationGapReasons.add(error.message);
      await setTimeout(75);
      continue;
    }
    const { frame, view, table, river, decision, intent, action, events } = result;
    if (!automatic && frame.geometry.foreground !== true) {
      observationGapReasons.add('window-not-foreground');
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
    if (action?.performed) sent++;
    const firstAdvice = decision && !observedTurns.has(table.turnId);
    if (firstAdvice) {
      observedTurns.add(table.turnId);
      advice++;
    }
    const inputBlock = automatic && action?.performed === false && !action.intentId ? action.reason ?? null : null;
    const key = JSON.stringify([view.family, view.controls, table.state.activeSeat, table.state.remainingTiles,
      table.state.seats.map(seat => [seat.hand, seat.melds]), river, table.turn.canDiscard, inputBlock]);
    if (key !== previous || firstAdvice || events.some(event => event.type !== 'table') || action?.intentId) {
      const image = `frames/${String(frame.frameIndex).padStart(6, '0')}.ppm`;
      const data = Buffer.concat([Buffer.from(`P6\n${frame.width} ${frame.height}\n255\n`), frame.data]);
      await writeFile(join(output, image), data, { flag: 'wx' });
      const board = view.board;
      const savedFrame = { index: frame.frameIndex, observedAtMs: frame.observedAtMs, source: frame.geometry, image,
        observedAt,
        sha256: createHash('sha256').update(data).digest('hex'), board: board ? [board.x, board.y, board.width, board.height] : null };
      await journal.record([{ type: 'frame', at: availableAt, frame: savedFrame, view, river, events, decision, intent,
        ...(inputBlock && { inputBlock }) },
        ...(action?.intentId ? [{ type: 'action-outcome', at: new Date().toISOString(), action, frame: savedFrame }] : [])],
        { durable: Boolean(action?.intentId) });
      lastEvidenceAt = observedAt;
      snapshots++;
    }
    if (action?.inputStatus === 'unconfirmed') throw new Error('Windows did not confirm the input transport; automatic input stopped.');
    for (const event of events) if (event.type === 'settlement') settlements.add(event.roundId);
    if (exercise ? exercise.progress().complete : automatic && settlements.size >= roundLimit) break;
    previous = key;
    await setTimeout(75);
  }
  if (exercise && !exercise.progress().complete) throw new Error('The practice control exercise did not send every requested step.');
  if (!exercise && automatic && settlements.size < roundLimit) throw new Error('The requested practice rounds did not reach visible settlement.');
} catch (error) {
  failure = error.message;
  process.exitCode = 1;
} finally {
  process.removeListener('SIGINT', stop);
  live?.close();
  const finishedAt = new Date().toISOString();
  await closeObservationGap(finishedAt, finishedAt);
  await journal.record([{ type: 'native.end', at: finishedAt, failure: failure ?? null }], { durable: true });
  await journal.close();
  const summary = { source: automatic ? 'windows-physical-practice' : 'windows-physical-practice-observation', captured, snapshots, advice, sent,
    completedRounds: settlements.size, ...(exercise ? { exercise: exercise.progress() } : {}),
    ...(!automatic && { captureGaps }),
    failure: failure ?? null };
  await writeFile(join(output, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ ...summary, output }));
}
