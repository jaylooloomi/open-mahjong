import { open, readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';

const usage = 'node scripts/phase2-windows-dashboard.mjs --handle <HWND> --region <x,y,width,height> [--process-id <PID>] [--profile-source <MP4>] [--profile <MD>] [--calibration <JSON>] [--events <new.ndjson>] [--port <port>]';
const { values } = parseArgs({ options: {
  handle: { type: 'string' }, region: { type: 'string' }, 'process-id': { type: 'string' },
  'profile-source': { type: 'string' }, profile: { type: 'string' }, calibration: { type: 'string' }, events: { type: 'string' },
  port: { type: 'string' }, help: { type: 'boolean' },
} });

if (values.help) {
  console.log(usage);
} else {
  const handle = Number(values.handle);
  const processId = values['process-id'] === undefined ? 0 : Number(values['process-id']);
  const port = values.port === undefined ? undefined : Number(values.port);
  if (!Number.isSafeInteger(handle) || handle < 1 || !/^\d+,\d+,\d+,\d+$/u.test(values.region ?? '') ||
      port !== undefined && (!Number.isSafeInteger(port) || port < 0 || port > 65535)) throw new Error(usage);
  const [x, y, width, height] = values.region.split(',').map(Number);
  if (values['profile-source']) {
    const { prepareLocalProfiles } = await import('../src/phase1/prepare-profiles.mjs');
    await prepareLocalProfiles(values['profile-source']);
  }
  const { compileStrategyProfile } = await import('../src/phase2/phase2-strategy.mjs');
  const { serveWindowsDashboard } = await import('../src/phase2/windows-dashboard.mjs');
  const profile = values.profile === undefined ? undefined : await compileStrategyProfile(await readFile(values.profile, 'utf8'));
  const calibrationModel = values.calibration === undefined ? null : JSON.parse(await readFile(values.calibration, 'utf8'));
  const log = values.events === undefined ? null : await open(values.events, 'wx');
  const record = log ? entries => log.appendFile(entries.map(entry => JSON.stringify(entry)).join('\n') + '\n', 'utf8') : undefined;
  let dashboard;
  try {
    dashboard = await serveWindowsDashboard({ handle, processId, region: { x, y, width, height },
      profile, port, record, calibrationModel });
  } catch (error) {
    await log?.close();
    throw error;
  }
  console.log(dashboard.url);
  const stop = async () => {
    process.off('SIGINT', stop);
    try { await dashboard.close(); }
    finally { await log?.close(); }
  };
  process.on('SIGINT', stop);
}
