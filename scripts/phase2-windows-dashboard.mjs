import { open, readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { chooseWindowsTarget } from './windows-target-picker.mjs';

const usage = `npm run phase2:dashboard -- [--profile-source <MP4>] [--profile <MD>] [--calibration <JSON>] [--events <new.ndjson>] [--port <port>]
  不指定視窗即開啟框選工具。
  --list-windows 可列出可選視窗。
  --title <完整視窗標題> 或 --handle <HWND>，搭配 --region <x,y,width,height> 或 --whole-client。
  --handle <HWND> 可加 --process-id <PID> 核對視窗程序。`;
const { values } = parseArgs({ options: {
  handle: { type: 'string' }, region: { type: 'string' }, 'process-id': { type: 'string' },
  title: { type: 'string' }, 'whole-client': { type: 'boolean' }, 'list-windows': { type: 'boolean' },
  'profile-source': { type: 'string' }, profile: { type: 'string' }, calibration: { type: 'string' }, events: { type: 'string' },
  port: { type: 'string' }, help: { type: 'boolean' },
} });

async function main() {
  if (values.help) {
    console.log(usage);
    return;
  }
  const { listWindowsTargets, resolveWindowsTarget } = await import('../src/phase2/windows-target-selection.mjs');
  if (values['list-windows']) {
    if (Object.keys(values).length !== 1) throw new Error(usage);
    console.log(JSON.stringify(await listWindowsTargets(), null, 2));
    return;
  }
  const explicitTarget = values.handle !== undefined || values.title !== undefined;
  const shapeSpecified = values.region !== undefined || values['whole-client'] !== undefined;
  const port = values.port === undefined ? undefined : Number(values.port);
  if (!explicitTarget && (shapeSpecified || values['process-id'] !== undefined) ||
      values.region !== undefined && !/^\d+,\d+,\d+,\d+$/u.test(values.region) ||
      port !== undefined && (!Number.isSafeInteger(port) || port < 0 || port > 65535)) throw new Error(usage);
  let target;
  if (explicitTarget) {
    const [x, y, width, height] = values.region?.split(',').map(Number) ?? [];
    const selected = await resolveWindowsTarget({
      title: values.title, handle: values.handle === undefined ? undefined : Number(values.handle),
      processId: values['process-id'] === undefined ? undefined : Number(values['process-id']),
      region: values.region === undefined ? undefined : { x, y, width, height }, wholeClient: values['whole-client'],
    });
    const { clientWidth, clientHeight, dpi } = selected;
    target = {
      handle: selected.handle, processId: selected.processId, region: selected.region,
      layout: { clientWidth, clientHeight, dpi },
    };
  } else {
    target = await chooseWindowsTarget();
    if (!target) return;
  }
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
    dashboard = await serveWindowsDashboard({ ...target, profile, port, record, calibrationModel,
      selectTarget: chooseWindowsTarget });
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

await main();
