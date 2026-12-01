import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);

export async function pickWindowsTarget({ signal } = {}) {
  if (process.platform !== 'win32') throw new Error('選擇牌桌需要互動式 Windows 桌面。');
  const powershell = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const picker = fileURLToPath(new URL('./windows-target-picker.ps1', import.meta.url));
  const abort = new AbortController();
  const cancellation = signal ? AbortSignal.any([signal, abort.signal]) : abort.signal;
  const cancel = () => abort.abort();
  process.once('SIGINT', cancel);
  try {
    const { stdout } = await run(powershell, ['-NoProfile', '-NonInteractive', '-STA', '-File', picker],
      { encoding: 'utf8', signal: cancellation });
    return stdout.trim() ? JSON.parse(stdout) : null;
  } catch (error) {
    if (cancellation.aborted) return null;
    throw error;
  } finally {
    process.off('SIGINT', cancel);
  }
}

export async function chooseWindowsTarget(options) {
  const picked = await pickWindowsTarget(options);
  if (!picked) return null;
  const { resolveWindowsTarget } = await import('../src/phase2/windows-target-selection.mjs');
  const target = await resolveWindowsTarget(picked);
  if (Object.entries(picked.layout).some(([key, value]) => target[key] !== value)) {
    throw new Error('視窗大小或顯示比例已變，請重新框選。');
  }
  return { handle: target.handle, processId: target.processId, title: target.title, region: target.region, layout: picked.layout };
}
