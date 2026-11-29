import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { isWindowsWindowHandle } from '../src/phase2/windows-source.mjs';

const powershell = join(process.env.SystemRoot ?? 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');

function fixtureCommand(title, command, options = {}) {
  const pattern = new RegExp(`^Open Mahjong (?:local Canvas|scale) fixture ${process.pid} [0-9]+$`, 'u');
  if (process.platform !== 'win32' || !pattern.test(title)) {
    throw new Error('Only a Chrome fixture from this test process may be selected.');
  }
  return execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', command], {
    windowsHide: true, timeout: 8000, encoding: 'utf8', env: { ...process.env, OPEN_MAHJONG_FIXTURE_TITLE: title, ...options },
  }).trim();
}

export function findChromeFixture(title) {
  const found = fixtureCommand(title, `
Get-Process -Name chrome -ErrorAction SilentlyContinue |
    Where-Object { $_.MainWindowTitle.Contains($env:OPEN_MAHJONG_FIXTURE_TITLE) } |
    Select-Object Id,MainWindowHandle |
    ConvertTo-Json -Compress
`);
  if (!found) return null;
  const { Id: processId, MainWindowHandle: handle } = JSON.parse(found);
  if (!isWindowsWindowHandle(handle) || !Number.isSafeInteger(processId) || processId < 1) {
    throw new Error('Exactly one distinctly titled Chrome test window is required.');
  }
  return { handle, processId };
}

export function activateChromeFixture(title, { handle, processId }) {
  const command = `
$ErrorActionPreference = 'Stop'
$fixture = Get-Process -Id ([int]$env:OPEN_MAHJONG_FIXTURE_PID)
$handle = [IntPtr]([long]$env:OPEN_MAHJONG_FIXTURE_HWND)
if ($fixture.ProcessName -ne 'chrome' -or $fixture.MainWindowHandle -ne $handle -or
    !$fixture.MainWindowTitle.Contains($env:OPEN_MAHJONG_FIXTURE_TITLE)) {
    throw 'Only the owned Chrome fixture may be activated.'
}
Add-Type -Name CanvasFixtureFocus -Namespace OpenMahjongTest -MemberDefinition @'
    [StructLayout(LayoutKind.Sequential)]
    private struct NativeMessage {
        public IntPtr window;
        public uint message;
        public UIntPtr wParam;
        public IntPtr lParam;
        public uint time;
        public int x, y;
        public uint privateData;
    }
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] private static extern bool AttachThreadInput(uint first, uint second, bool attach);
    [DllImport("user32.dll")] private static extern bool PeekMessage(out NativeMessage message, IntPtr window, uint min, uint max, uint remove);
    [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int w, int h, uint flags);
    [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();

    public static bool Activate(IntPtr window, uint expectedPid) {
        uint pid;
        if (GetWindowThreadProcessId(window, out pid) == 0 || pid != expectedPid) return false;
        if (GetForegroundWindow() == window || SetForegroundWindow(window)) return true;
        NativeMessage unused;
        PeekMessage(out unused, IntPtr.Zero, 0, 0, 0);
        uint foregroundPid;
        var foregroundThread = GetWindowThreadProcessId(GetForegroundWindow(), out foregroundPid);
        var thread = GetCurrentThreadId();
        if (foregroundThread == 0 || foregroundThread == thread || !AttachThreadInput(thread, foregroundThread, true)) return false;
        try {
            if (GetWindowThreadProcessId(window, out pid) == 0 || pid != expectedPid) return false;
            // HWND_TOP brings the explicitly selected fixture forward without changing its topmost status.
            SetWindowPos(window, IntPtr.Zero, 0, 0, 0, 0, 0x0003);
            return GetForegroundWindow() == window || SetForegroundWindow(window);
        } finally {
            AttachThreadInput(thread, foregroundThread, false);
        }
    }
'@
[OpenMahjongTest.CanvasFixtureFocus]::Activate($handle, [uint32]$fixture.Id)
`;
  return fixtureCommand(title, command, {
    OPEN_MAHJONG_FIXTURE_HWND: String(handle), OPEN_MAHJONG_FIXTURE_PID: String(processId),
  }) === 'True';
}
