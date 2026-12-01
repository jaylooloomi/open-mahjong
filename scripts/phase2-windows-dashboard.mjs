import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access, mkdir, readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { openWindowsEventJournal } from '../src/phase2/windows-event-journal.mjs';
import { localProfileInput, visionProfileFiles } from '../src/shared/local-vision-profiles.mjs';
import { chooseWindowsTarget } from './windows-target-picker.mjs';

const usage = `npm run phase2:dashboard -- [--open] [--profile-source <MP4>] [--profile <MD>] [--calibration <JSON>] [--events <new.ndjson>] [--port <port>]
  不指定視窗即開啟框選工具。
  框選後使用三欄即時面板，預設將日誌寫入 output/windows-sessions/。
  --open 框選後自動開啟分析面板。
  --open 使用預設連接埠時，如遭占用會自動改用可用的本機連接埠。
  --list-windows 可列出可選視窗。
  --title <完整視窗標題> 或 --handle=<HWND>，搭配 --region <x,y,width,height> 或 --whole-client。
  --handle=<HWND> 可加 --process-id <PID> 核對視窗程序。`;
const cliOptions = {
  handle: { type: 'string' }, region: { type: 'string' }, 'process-id': { type: 'string' },
  title: { type: 'string' }, 'whole-client': { type: 'boolean' }, 'list-windows': { type: 'boolean' },
  'profile-source': { type: 'string' }, profile: { type: 'string' }, calibration: { type: 'string' }, events: { type: 'string' },
  port: { type: 'string' }, open: { type: 'boolean' }, help: { type: 'boolean' },
};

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
  if (await exists(localProfileInput(visionProfileFiles.templates))) return null;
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

async function defaultJournalPath() {
  const directory = fileURLToPath(new URL('../output/windows-sessions/', import.meta.url));
  await mkdir(directory, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/gu, '-');
  return join(directory, `${stamp}-${randomUUID()}.ndjson`);
}

function recordSession(log, type, fields = {}) {
  return log?.record([{ type, at: new Date().toISOString(), ...fields }]);
}

async function recordSessionError(log, stage, error) {
  try {
    await recordSession(log, 'session-error', { stage, message: error.message });
  } catch (journalError) {
    console.warn(`無法寫入日誌：${journalError.message}`);
  }
}

export async function startWindowsDashboard(serve, options, { open, log } = {}) {
  try {
    return await serve(options);
  } catch (error) {
    if (!open || options.port !== undefined || error.code !== 'EADDRINUSE') throw error;
    await recordSession(log, 'session-retry', {
      stage: 'dashboard-start', reason: 'port-in-use', port: error.port, fallback: 'automatic-port',
    });
    return serve({ ...options, port: 0 });
  }
}

async function chooseInitialTarget(resolveWindowsTarget, explicitTarget, values) {
  if (!explicitTarget) {
    if (values.open) console.log('切到影片或牌桌視窗，按 Ctrl + Shift + F8，拖曳框住畫面後按 Enter。');
    return chooseWindowsTarget();
  }
  const [x, y, width, height] = values.region?.split(',').map(Number) ?? [];
  const selected = await resolveWindowsTarget({
    title: values.title, handle: values.handle === undefined ? undefined : Number(values.handle),
    processId: values['process-id'] === undefined ? undefined : Number(values['process-id']),
    region: values.region === undefined ? undefined : { x, y, width, height }, wholeClient: values['whole-client'],
  });
  const { handle, processId, region, clientWidth, clientHeight, dpi } = selected;
  return { handle, processId, region, layout: { clientWidth, clientHeight, dpi } };
}

async function main() {
  const { values } = parseArgs({ options: cliOptions });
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
  const logPath = values.events !== undefined ? resolve(values.events) : await defaultJournalPath();
  const log = await openWindowsEventJournal(logPath);
  let dashboard;
  let stage = 'session-start';
  try {
    await recordSession(log, 'session-start', { schemaVersion: 1 });
    if (values.open) console.log(`日誌 ${logPath}`);
    stage = 'profile-source';
    const profileSource = values['profile-source'] ?? (values.open ? await launcherProfileSource() : null);
    stage = 'select-target';
    const target = await chooseInitialTarget(resolveWindowsTarget, explicitTarget, values);
    if (!target) {
      await recordSession(log, 'session-end', { reason: 'selection-cancelled' });
      await log?.close();
      return;
    }
    await recordSession(log, 'session-target', { target });
    stage = 'vision-profile';
    if (profileSource) {
      const { prepareLocalProfiles } = await import('../src/phase1/prepare-profiles.mjs');
      const profiles = await prepareLocalProfiles(profileSource);
      if (values.open && !profiles.base) throw new Error('無法準備牌面模板，請核對參考影片。');
    }
    stage = 'strategy-config';
    const { compileStrategyProfile } = await import('../src/phase2/phase2-strategy.mjs');
    const profile = values.profile === undefined ? undefined : await compileStrategyProfile(await readFile(values.profile, 'utf8'));
    const calibrationModel = values.calibration === undefined ? null : JSON.parse(await readFile(values.calibration, 'utf8'));
    stage = 'dashboard-start';
    const { serveWindowsDashboard } = await import('../src/phase2/windows-dashboard.mjs');
    dashboard = await startWindowsDashboard(serveWindowsDashboard, {
      ...target, profile, port, record: log?.record, calibrationModel, selectTarget: chooseWindowsTarget,
      initialClickMode: 'window',
    }, { open: values.open, log });
  } catch (error) {
    await recordSessionError(log, stage, error);
    await log?.close();
    throw error;
  }
  const panelUrl = dashboard.boardUrl;
  console.log(panelUrl);
  if (!values.open) console.log(`日誌 ${logPath}`);
  const stop = async () => {
    process.off('SIGINT', stop);
    try {
      await dashboard.close();
      await recordSession(log, 'session-end', { reason: 'stopped' });
    } catch (error) {
      console.warn(`關閉分析面板時發生錯誤：${error.message}`);
    } finally {
      await log?.close();
    }
  };
  process.on('SIGINT', stop);
  if (values.open) {
    try {
      await openWindowsPanel(panelUrl);
    } catch (error) {
      await recordSessionError(log, 'open-browser', error);
      console.warn(`無法自動開啟分析面板。可在瀏覽器開啟 ${panelUrl}。 ${error.message}`);
    }
  }
}

if (import.meta.main ?? (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]))) await main();
