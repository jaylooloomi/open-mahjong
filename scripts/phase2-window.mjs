import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { setTimeout } from 'node:timers/promises';
import { isWindowsWindowHandle } from '../src/phase2/windows-source.mjs';

const usage = 'node scripts/phase2-window.mjs --handle=<HWND> --region <x,y,width,height> [--process-id <PID>] [--profile-source <MP4>] [--profile <MD>] [--calibration <JSON>] [--frames <n>] [--auto-click]';
const { values } = parseArgs({ options: {
  handle: { type: 'string' }, region: { type: 'string' }, 'process-id': { type: 'string' },
  'profile-source': { type: 'string' }, profile: { type: 'string' }, calibration: { type: 'string' }, frames: { type: 'string' },
  'auto-click': { type: 'boolean' }, help: { type: 'boolean' },
} });

if (values.help) {
  console.log(usage);
} else {
  const handle = Number(values.handle);
  const processId = values['process-id'] ? Number(values['process-id']) : 0;
  const frames = values.frames === undefined ? Infinity : Number(values.frames);
  if (!values.region || !/^\d+,\d+,\d+,\d+$/u.test(values.region) || !isWindowsWindowHandle(handle) ||
      values.frames !== undefined && (!Number.isSafeInteger(frames) || frames < 1)) throw new Error(usage);
  const [x, y, width, height] = values.region.split(',').map(Number);
  if (values['profile-source']) {
    const { prepareLocalProfiles } = await import('../src/phase1/prepare-profiles.mjs');
    await prepareLocalProfiles(values['profile-source']);
  }
  const { compileStrategyProfile } = await import('../src/phase2/phase2-strategy.mjs');
  const { createWindowsPhaseTwoLive } = await import('../src/phase2/windows-live.mjs');
  const profile = values.profile && await compileStrategyProfile(await readFile(values.profile, 'utf8')) || undefined;
  const calibrationModel = values.calibration === undefined ? null : JSON.parse(await readFile(values.calibration, 'utf8'));
  const live = createWindowsPhaseTwoLive({ handle, processId, region: { x, y, width, height }, profile, calibrationModel });
  live.setAutoEnabled(values['auto-click']);
  let stopped = false;
  const stop = () => { stopped = true; live.setAutoEnabled(false); };
  process.on('SIGINT', stop);
  try {
    for (let count = 0; count < frames && !stopped; count++) {
      const { frame, messages, decision, action, blocked, armed, opponentWaitUpdate } = await live.tick();
      const table = messages.at(-1);
      console.log(JSON.stringify({ frameIndex: frame?.frameIndex ?? null, blocked, armed,
        source: table.source, geometry: table.geometry, turn: table.turn, events: messages.slice(0, -1),
        decision, action, opponentWaitUpdate }));
      if (!stopped && count + 1 < frames) await setTimeout(120);
    }
  } finally {
    process.off('SIGINT', stop);
    live.close();
  }
}
