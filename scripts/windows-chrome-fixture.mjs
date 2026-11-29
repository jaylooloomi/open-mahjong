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
    [StructLayout(LayoutKind.Sequential)]
    private struct Point { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)]
    private struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)]
    private struct MouseInput { public int X, Y; public uint Data, Flags, Time; public UIntPtr Extra; }
    [StructLayout(LayoutKind.Sequential)]
    private struct Input { public uint Type; public MouseInput Mouse; }
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] private static extern bool AttachThreadInput(uint first, uint second, bool attach);
    [DllImport("user32.dll")] private static extern bool PeekMessage(out NativeMessage message, IntPtr window, uint min, uint max, uint remove);
    [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int w, int h, uint flags);
    [DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr window, out Rect bounds);
    [DllImport("user32.dll")] private static extern bool GetPhysicalCursorPos(out Point point);
    [DllImport("user32.dll")] private static extern bool SetPhysicalCursorPos(int x, int y);
    [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr window, uint flags);
    [DllImport("user32.dll")] private static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] private static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr wParam,
        IntPtr lParam, uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] private static extern uint SendInput(uint count, Input[] input, int size);
    [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();

    private static bool OwnsPoint(IntPtr window, uint expectedPid, Point point) {
        uint pid;
        return GetWindowThreadProcessId(window, out pid) != 0 && pid == expectedPid &&
            GetAncestor(WindowFromPoint(point), 2) == window;
    }

    private static bool IsCaption(IntPtr window, uint expectedPid, Point point) {
        if (!OwnsPoint(window, expectedPid, point) ||
            point.X < Int16.MinValue || point.X > Int16.MaxValue || point.Y < Int16.MinValue || point.Y > Int16.MaxValue) return false;
        int packed = unchecked(((point.Y & 0xffff) << 16) | (point.X & 0xffff));
        IntPtr result;
        return SendMessageTimeout(window, 0x84, IntPtr.Zero, new IntPtr(packed), 2, 50, out result) != IntPtr.Zero &&
            result.ToInt64() == 2;
    }

    private static bool ClickCaption(IntPtr window, uint pid) {
        if (SetThreadDpiAwarenessContext(new IntPtr(-4)) == IntPtr.Zero) return false;
        Rect bounds;
        Point original;
        if (!GetWindowRect(window, out bounds) || !GetPhysicalCursorPos(out original)) return false;
        var point = new Point { X = bounds.Left + (bounds.Right - bounds.Left) / 2 };
        var input = new[] { new Input { Mouse = new MouseInput { Flags = 0x0002 } },
            new Input { Mouse = new MouseInput { Flags = 0x0004 } } };
        for (int offset = 12; offset <= 42 && bounds.Top + offset < bounds.Bottom; offset += 5) {
            point.Y = bounds.Top + offset;
            if (!IsCaption(window, pid, point)) continue;
            Point current;
            if (!GetPhysicalCursorPos(out current) || current.X != original.X || current.Y != original.Y ||
                GetAsyncKeyState(1) < 0 || GetAsyncKeyState(2) < 0 || !SetPhysicalCursorPos(point.X, point.Y)) return false;
            try {
                // The blocking caption query is complete. Recheck foreground-test ownership and the cursor next to dispatch.
                if (!OwnsPoint(window, pid, point) || !GetPhysicalCursorPos(out current) || current.X != point.X || current.Y != point.Y ||
                    GetAsyncKeyState(1) < 0 || GetAsyncKeyState(2) < 0) return false;
                if (SendInput(2, input, Marshal.SizeOf(typeof(Input))) != 2) return false;
                for (int attempt = 0; attempt < 15 && GetForegroundWindow() != window; attempt++)
                    System.Threading.Thread.Sleep(15);
                return GetForegroundWindow() == window;
            } finally {
                if (GetPhysicalCursorPos(out current) && current.X == point.X && current.Y == point.Y)
                    SetPhysicalCursorPos(original.X, original.Y);
            }
        }
        return false;
    }

    public static bool Activate(IntPtr window, uint expectedPid) {
        uint pid;
        if (GetWindowThreadProcessId(window, out pid) == 0 || pid != expectedPid) return false;
        // Keep the isolated test window above unrelated desktop tools during physical capture.
        SetWindowPos(window, new IntPtr(-1), 0, 0, 0, 0, 0x0013);
        if (GetForegroundWindow() == window || SetForegroundWindow(window)) return true;
        NativeMessage unused;
        PeekMessage(out unused, IntPtr.Zero, 0, 0, 0);
        uint foregroundPid;
        var foregroundThread = GetWindowThreadProcessId(GetForegroundWindow(), out foregroundPid);
        var thread = GetCurrentThreadId();
        if (foregroundThread != 0 && foregroundThread != thread && AttachThreadInput(thread, foregroundThread, true)) {
            try {
                if (GetWindowThreadProcessId(window, out pid) == 0 || pid != expectedPid) return false;
                if (GetForegroundWindow() == window || SetForegroundWindow(window)) return true;
            } finally {
                AttachThreadInput(thread, foregroundThread, false);
            }
        }
        // A caption-only click uses the test window's normal activation path without touching the board.
        return ClickCaption(window, expectedPid);
    }
'@
[OpenMahjongTest.CanvasFixtureFocus]::Activate($handle, [uint32]$fixture.Id)
`;
  return fixtureCommand(title, command, {
    OPEN_MAHJONG_FIXTURE_HWND: String(handle), OPEN_MAHJONG_FIXTURE_PID: String(processId),
  }) === 'True';
}
