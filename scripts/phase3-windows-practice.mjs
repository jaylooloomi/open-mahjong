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
  output: { type: 'string' }, help: { type: 'boolean' },
} });
if (values.help) {
  console.log('Usage: node scripts/phase3-windows-practice.mjs --handle <HWND> --region <x,y,w,h> [--pid <PID>] [--seconds <number>] [--output <new-directory>]');
  console.log('Observes the selected Windows practice table, records frame evidence, and sends no mouse input.');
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
  live = createPracticeWindowLive({ handle, region, processId, observe: createPracticeObservationReader({ readMelds: readPracticeMelds }) });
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
    if (key !== previous || events.some(event => event.type !== 'table')) {
      const image = `frames/${String(frame.frameIndex).padStart(6, '0')}.ppm`;
      const data = Buffer.concat([Buffer.from(`P6\n${frame.width} ${frame.height}\n255\n`), frame.data]);
      await writeFile(join(output, image), data, { flag: 'wx' });
      await journal.record([{ frame: { index: frame.frameIndex, observedAtMs: frame.observedAtMs,
        source: frame.geometry, image, sha256: createHash('sha256').update(data).digest('hex') },
        view, river, events, decision, intent, action }]);
      snapshots++;
    }
    previous = key;
    await setTimeout(75);
  }
} catch (error) {
  failure = error.message;
  process.exitCode = 1;
} finally {
  process.removeListener('SIGINT', stop);
  live?.close();
  await journal.close();
  // A read-only Windows run is evidence of capture, never a full-round pass.
  const summary = { source: 'windows-physical-practice-observation', captured, snapshots, advice, sent,
    failure: failure ?? null };
  await writeFile(join(output, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ ...summary, output }));
}
