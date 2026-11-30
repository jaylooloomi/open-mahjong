import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { openWindowsEventJournal } from '../src/phase2/windows-event-journal.mjs';
import { isWindowsCaptureRegion, isWindowsWindowHandle } from '../src/phase2/windows-source.mjs';
import { createPracticeWindowLive } from '../src/phase3/practice-live.mjs';
import { readPracticeMelds } from '../src/phase3/practice-melds.mjs';
import { createPracticeObservationReader } from '../src/phase3/practice-observation.mjs';

const { values } = parseArgs({ options: {
  handle: { type: 'string' }, region: { type: 'string' }, pid: { type: 'string' }, seconds: { type: 'string' },
  output: { type: 'string' }, help: { type: 'boolean' }, auto: { type: 'boolean' }, 'gate-report': { type: 'string' },
} });
if (values.help) {
  console.log('Usage: node scripts/phase3-windows-practice.mjs --handle <HWND> --region <x,y,w,h> [--pid <PID>] [--seconds <number>] [--output <new-directory>] [--auto --gate-report <file>]');
  console.log('Observes the selected Windows practice table by default. Automatic input requires passing the first six acceptance checks.');
  process.exit(0);
}

const handle = Number(values.handle);
const coordinates = values.region?.split(',').map(Number) ?? [];
const [x, y, width, height] = coordinates;
const region = { x, y, width, height };
const processId = Number(values.pid ?? 0);
const seconds = Number(values.seconds ?? 20);
assert.ok(isWindowsWindowHandle(handle) && coordinates.length === 4 && isWindowsCaptureRegion(region),
  'Specify the selected practice window and physical-pixel client capture region.');
assert.ok(Number.isSafeInteger(processId) && processId >= 0 && Number.isFinite(seconds) && seconds > 0 && seconds <= 1200,
  'Invalid process identity or capture duration.');
const automatic = values.auto === true;
if (automatic) {
  assert.ok(values['gate-report'], 'Automatic input needs the verified screenshot and advice checks.');
  const gate = JSON.parse(await readFile(resolve(values['gate-report']), 'utf8'));
  assert.ok(gate.version === 1 && Array.from({ length: 6 }, (_, index) => `P3-0${index + 1}`)
    .every(key => gate.checks?.[key]?.status === 'passed'), 'Automatic input stays off until the first six checks pass.');
}

const output = resolve(values.output ?? join('output', 'phase3-windows-practice', new Date().toISOString().replace(/[:.]/gu, '-')));
const frames = join(output, 'frames');
await mkdir(frames, { recursive: true });
const journal = await openWindowsEventJournal(join(output, 'frames.ndjson'));
let live;
let captured = 0;
let snapshots = 0;
let advice = 0;
let sent = 0;
let stopped = false;
let failure;
const stop = () => { stopped = true; };
process.once('SIGINT', stop);

try {
  await journal.record([{ type: 'native.start', source: automatic ? 'windows-physical-practice' : 'windows-physical-practice-observation',
    at: new Date().toISOString() }], { durable: true });
  live = createPracticeWindowLive({ handle, region, processId, observe: createPracticeObservationReader({ readMelds: readPracticeMelds }),
    recordActionIntent: intent => journal.record([{ type: 'action-intent', at: new Date().toISOString(), intent }], { durable: true }) });
  live.setAutoEnabled(automatic);
  const end = performance.now() + seconds * 1000;
  const observedTurns = new Set();
  let previous = null;
  while (!stopped && performance.now() < end) {
    const { frame, view, table, river, decision, intent, action, events } = await live.tick();
    captured++;
    if (action?.performed) sent++;
    if (decision && !observedTurns.has(table.turnId)) {
      observedTurns.add(table.turnId);
      advice++;
    }
    const key = JSON.stringify([view.family, view.controls, table.state.activeSeat, table.state.remainingTiles,
      table.state.seats.map(seat => [seat.hand, seat.melds]), river, table.turn.canDiscard]);
    if (key !== previous || events.some(event => event.type !== 'table') || action?.intentId) {
      const image = `frames/${String(frame.frameIndex).padStart(6, '0')}.ppm`;
      const data = Buffer.concat([Buffer.from(`P6\n${frame.width} ${frame.height}\n255\n`), frame.data]);
      await writeFile(join(output, image), data, { flag: 'wx' });
      const board = view.board;
      const savedFrame = { index: frame.frameIndex, observedAtMs: frame.observedAtMs, source: frame.geometry, image,
        sha256: createHash('sha256').update(data).digest('hex'), board: board ? [board.x, board.y, board.width, board.height] : null };
      await journal.record([{ type: 'frame', frame: savedFrame, view, river, events, decision, intent },
        ...(action?.intentId ? [{ type: 'action-outcome', at: new Date().toISOString(), action, frame: savedFrame }] : [])],
        { durable: Boolean(action?.intentId) });
      snapshots++;
    }
    if (action?.inputStatus === 'unconfirmed') throw new Error('Windows did not confirm the input transport; automatic input stopped.');
    previous = key;
    await setTimeout(75);
  }
} catch (error) {
  failure = error.message;
  process.exitCode = 1;
} finally {
  process.removeListener('SIGINT', stop);
  live?.close();
  await journal.record([{ type: 'native.end', at: new Date().toISOString(), failure: failure ?? null }], { durable: true });
  await journal.close();
  const summary = { source: automatic ? 'windows-physical-practice' : 'windows-physical-practice-observation', captured, snapshots, advice, sent,
    failure: failure ?? null };
  await writeFile(join(output, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ ...summary, output }));
}
