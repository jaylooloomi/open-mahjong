import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);

export async function pickWindowsTarget() {
  if (process.platform !== 'win32') throw new Error('選擇牌桌需要互動式 Windows 桌面。');
  const powershell = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const picker = fileURLToPath(new URL('./windows-target-picker.ps1', import.meta.url));
  const abort = new AbortController();
  const cancel = () => abort.abort();
  process.once('SIGINT', cancel);
  try {
    const { stdout } = await run(powershell, ['-NoProfile', '-NonInteractive', '-STA', '-File', picker],
      { encoding: 'utf8', signal: abort.signal });
    return stdout.trim() ? JSON.parse(stdout) : null;
  } catch (error) {
    if (abort.signal.aborted) return null;
    throw error;
  } finally {
    process.off('SIGINT', cancel);
  }
}
