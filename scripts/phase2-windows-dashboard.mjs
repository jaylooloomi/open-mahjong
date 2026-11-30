import { execFile } from 'node:child_process';
import { access, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { openWindowsEventJournal } from '../src/phase2/windows-event-journal.mjs';
import { chooseWindowsTarget } from './windows-target-picker.mjs';

const usage = `npm run phase2:dashboard -- [--open] [--profile-source <MP4>] [--profile <MD>] [--calibration <JSON>] [--events <new.ndjson>] [--port <port>]
  不指定視窗即開啟框選工具。
  --open 框選後自動開啟分析面板。
  --list-windows 可列出可選視窗。
  --title <完整視窗標題> 或 --handle=<HWND>，搭配 --region <x,y,width,height> 或 --whole-client。
  --handle=<HWND> 可加 --process-id <PID> 核對視窗程序。`;
const { values } = parseArgs({ options: {
  handle: { type: 'string' }, region: { type: 'string' }, 'process-id': { type: 'string' },
  title: { type: 'string' }, 'whole-client': { type: 'boolean' }, 'list-windows': { type: 'boolean' },
  'profile-source': { type: 'string' }, profile: { type: 'string' }, calibration: { type: 'string' }, events: { type: 'string' },
  port: { type: 'string' }, open: { type: 'boolean' }, help: { type: 'boolean' },
} });

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

async function launcherProfileSource() {
  if (await exists(new URL('../vision-templates.local.json', import.meta.url))) return null;
  const directory = new URL('../doc/', import.meta.url);
  const files = await exists(directory) ? await readdir(directory, { withFileTypes: true }) : [];
  const videos = files.filter(entry => entry.isFile() && /\.mp4$/iu.test(entry.name));
  if (videos.length === 1) return join(fileURLToPath(directory), videos[0].name);
  throw new Error('找不到牌面模板。請將一支對應的參考 MP4 放進 doc 資料夾，或用 --profile-source 指定。');
}

async function openWindowsPanel(url) {
  const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(Boolean);
  const relativePaths = [['Google', 'Chrome', 'Application', 'chrome.exe'], ['Microsoft', 'Edge', 'Application', 'msedge.exe']];
  const powershell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const run = promisify(execFile);
  const options = { windowsHide: true, timeout: 8000, env: { ...process.env, OPEN_MAHJONG_PANEL_URL: url } };
  for (const relative of relativePaths) {
    for (const root of roots) {
      const browser = join(root, ...relative);
      if (!await exists(browser)) continue;
      await run(powershell, ['-NoProfile', '-NonInteractive', '-Command',
        'Start-Process -FilePath $env:OPEN_MAHJONG_PANEL_BROWSER -ArgumentList ("--app=" + $env:OPEN_MAHJONG_PANEL_URL)'],
      { ...options, env: { ...options.env, OPEN_MAHJONG_PANEL_BROWSER: browser } });
      return;
    }
  }
  await run(powershell, ['-NoProfile', '-NonInteractive', '-Command',
    'Start-Process -FilePath $env:OPEN_MAHJONG_PANEL_URL'], options);
}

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
  const profileSource = values['profile-source'] ?? (values.open ? await launcherProfileSource() : null);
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
    if (values.open) console.log('切到影片或牌桌視窗，按 Ctrl + Shift + F8，拖曳框住畫面後按 Enter。');
    target = await chooseWindowsTarget();
    if (!target) return;
  }
  if (profileSource) {
    const { prepareLocalProfiles } = await import('../src/phase1/prepare-profiles.mjs');
    const profiles = await prepareLocalProfiles(profileSource);
    if (values.open && !profiles.base) throw new Error('無法準備牌面模板，請核對參考影片。');
  }
  const { compileStrategyProfile } = await import('../src/phase2/phase2-strategy.mjs');
  const { serveWindowsDashboard } = await import('../src/phase2/windows-dashboard.mjs');
  const profile = values.profile === undefined ? undefined : await compileStrategyProfile(await readFile(values.profile, 'utf8'));
  const calibrationModel = values.calibration === undefined ? null : JSON.parse(await readFile(values.calibration, 'utf8'));
  const log = values.events === undefined ? null : await openWindowsEventJournal(values.events);
  let dashboard;
  try {
    dashboard = await serveWindowsDashboard({ ...target, profile, port, record: log?.record, calibrationModel,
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
  if (values.open) {
    try {
      await openWindowsPanel(dashboard.url);
    } catch (error) {
      console.warn(`無法自動開啟分析面板。可在瀏覽器開啟 ${dashboard.url}。 ${error.message}`);
    }
  }
}

await main();
