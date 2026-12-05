import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access, mkdir, readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { openWindowsEventJournal } from '../src/phase2/windows-event-journal.mjs';
import { isWindowsCaptureRegion } from '../src/phase2/windows-source.mjs';
import { passesPracticeAutomationGate } from '../src/phase3/practice-automation-gate.mjs';
import { localProfileInput, visionProfileFiles } from '../src/shared/local-vision-profiles.mjs';
import { chooseWindowsTarget } from './windows-target-picker.mjs';

const usage = `npm run phase2:dashboard -- [--open] [--profile-source <MP4>] [--profile <MD>] [--calibration <JSON>] [--events <new.ndjson>] [--port <port>]
  不指定視窗即開啟框選工具。
  框選後使用三欄即時面板，預設將日誌寫入 output/windows-sessions/。
  --open 框選後自動開啟分析面板。
  自研練習桌自動選用專用辨識。--gate-report <file> 可指定自研桌的自動出牌驗收報告。
  --open 使用預設連接埠時，如遭占用會自動改用可用的本機連接埠。
  --list-windows 可列出可選視窗。
  --title <完整視窗標題> 或 --handle=<HWND>，搭配 --region <x,y,width,height> 或 --whole-client。
  --handle=<HWND> 可加 --process-id <PID> 核對視窗程序。`;
const cliOptions = {
  handle: { type: 'string' }, region: { type: 'string' }, 'process-id': { type: 'string' },
  title: { type: 'string' }, 'whole-client': { type: 'boolean' }, 'list-windows': { type: 'boolean' },
  'profile-source': { type: 'string' }, profile: { type: 'string' }, calibration: { type: 'string' }, events: { type: 'string' },
  port: { type: 'string' }, 'gate-report': { type: 'string' }, 'practice-output': { type: 'string' },
  open: { type: 'boolean' }, help: { type: 'boolean' },
};

const practiceGate = new URL('../output/phase3-native-proof/acceptance-summary.json', import.meta.url);

export function isSelfDevelopedTable(title) {
  return typeof title === 'string' && /^台灣麻將\s*[｜|]\s*Open Mahjong Phase Three(?:$| [–—-] )/u.test(title);
}

export function widenPracticeCrop(target) {
  const { region, layout } = target;
  const margin = 12;
  const x = Math.max(0, region.x - margin);
  const y = Math.max(0, region.y - margin);
  const width = Math.min(layout.clientWidth, region.x + region.width + margin) - x;
  const height = Math.min(layout.clientHeight, region.y + region.height + margin) - y;
  const expanded = { x, y, width, height };
  return isWindowsCaptureRegion(expanded) ? { ...target, region: expanded } : target;
}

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

async function runSelectedPractice(target, values, port, log, resolveTarget) {
  const [{ runPracticeMonitor }, { openPracticeMonitorLog }, { createPracticeWindowLive, findPracticeBoardInWindow },
    { createPracticeObservationReader }, { readPracticeMelds }] = await Promise.all([
    import('../src/phase3/practice-monitor.mjs'), import('../src/phase3/practice-monitor-log.mjs'),
    import('../src/phase3/practice-live.mjs'), import('../src/phase3/practice-observation.mjs'),
    import('../src/phase3/practice-melds.mjs'),
  ]);
  const requestedGate = values['gate-report'];
  let allowAuto = false;
  try {
    allowAuto = passesPracticeAutomationGate(JSON.parse(await readFile(requestedGate ? resolve(requestedGate) : practiceGate, 'utf8')));
    if (!allowAuto) throw new Error('自研練習桌的自動出牌驗收報告未通過。');
  } catch (error) {
    if (requestedGate) throw error;
    await recordSession(log, 'practice-auto-unavailable', { reason: error.code ?? error.message });
  }
  const stamp = new Date().toISOString().replace(/[:.]/gu, '-');
  const outputRoot = values['practice-output'] ?? fileURLToPath(new URL('../output/phase3-windows-practice/', import.meta.url));
  const output = resolve(outputRoot, `${stamp}-${randomUUID()}`);
  const monitorLog = await openPracticeMonitorLog(output);
  await recordSession(log, 'session-practice', { monitorLog: monitorLog.path, allowAuto });
  const stop = new AbortController();
  const interrupt = () => stop.abort();
  process.once('SIGINT', interrupt);
  let opening;
  try {
    await runPracticeMonitor({
      log: monitorLog, signal: stop.signal, allowAuto, displayMode: 'attached', displayPort: port ?? 0,
      initialTarget: widenPracticeCrop(target), validateTarget: next => isSelfDevelopedTable(next.title),
      async chooseTarget(options) {
        const next = await chooseWindowsTarget(options);
        return next && isSelfDevelopedTable(next.title) ? widenPracticeCrop(next) : next;
      },
      async recoverTarget(previous, { signal, captureMode }) {
        const current = await resolveTarget({ handle: previous.handle, processId: previous.processId,
          region: { x: 0, y: 0, width: 32, height: 32 } });
        if (signal.aborted || !isSelfDevelopedTable(current.title)) return null;
        if (captureMode === 'window') {
          const located = await findPracticeBoardInWindow(current, undefined, { captureMode });
          return located && widenPracticeCrop({ ...located, title: current.title });
        }
        const { x, y, width, height } = previous.region;
        const priorArea = { x, y, width: Math.min(width, current.clientWidth - x), height: Math.min(height, current.clientHeight - y) };
        const located = await findPracticeBoardInWindow(current, priorArea, { captureMode }) ??
          (signal.aborted ? null : await findPracticeBoardInWindow(current, undefined, { captureMode }));
        return located && widenPracticeCrop({ ...located, title: current.title });
      },
      openTarget: (next, options) => createPracticeWindowLive({ ...next, ...options,
        observe: createPracticeObservationReader({ readMelds: readPracticeMelds }) }),
      onReady({ boardDisplay }) {
        console.log(boardDisplay);
        console.log(`自研牌桌日誌 ${monitorLog.path}`);
        if (values.open) opening = openWindowsPanel(boardDisplay).catch(async error => {
          await recordSessionError(log, 'open-browser', error);
          console.warn(`請在瀏覽器開啟 ${boardDisplay}。${error.message}`);
        });
      },
    });
  } finally {
    process.removeListener('SIGINT', interrupt);
    await opening;
    await monitorLog.close();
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
    if (values.open) console.log('請從視窗清單選擇影片或牌桌，拖曳框住畫面後放開滑鼠。');
    return chooseWindowsTarget();
  }
  const [x, y, width, height] = values.region?.split(',').map(Number) ?? [];
  const selected = await resolveWindowsTarget({
    title: values.title, handle: values.handle === undefined ? undefined : Number(values.handle),
    processId: values['process-id'] === undefined ? undefined : Number(values['process-id']),
    region: values.region === undefined ? undefined : { x, y, width, height }, wholeClient: values['whole-client'],
  });
  const { handle, processId, title, region, clientWidth, clientHeight, dpi } = selected;
  return { handle, processId, title, region, layout: { clientWidth, clientHeight, dpi } };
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
    stage = 'select-target';
    const target = await chooseInitialTarget(resolveWindowsTarget, explicitTarget, values);
    if (!target) {
      await recordSession(log, 'session-end', { reason: 'selection-cancelled' });
      await log?.close();
      return;
    }
    await recordSession(log, 'session-target', { target });
    if (isSelfDevelopedTable(target.title)) {
      stage = 'practice-monitor';
      await runSelectedPractice(target, values, port, log, resolveWindowsTarget);
      await recordSession(log, 'session-end', { reason: 'stopped' });
      await log.close();
      return;
    }
    stage = 'profile-source';
    const profileSource = values['profile-source'] ?? (values.open ? await launcherProfileSource() : null);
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
