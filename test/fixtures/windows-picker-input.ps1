param(
    [Parameter(Mandatory)][int]$PickerId,
    [Parameter(Mandatory)][ValidateSet('ready', 'select', 'cancel')][string]$Action,
    [long]$BoardHandle,
    [int]$BoardProcess
)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class PickerInputFixture
{
    private delegate bool Enumerator(IntPtr window, IntPtr unused);
    [DllImport("user32.dll")] private static extern bool EnumWindows(Enumerator callback, IntPtr unused);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] private static extern int GetWindowLong(IntPtr window, int index);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr window, StringBuilder text, int capacity);
    [DllImport("user32.dll", SetLastError = true)] private static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);

    private static bool IsPicker(IntPtr window, uint pid, bool crop)
    {
        uint actual;
        var title = new StringBuilder(128);
        return IsWindowVisible(window) && GetWindowThreadProcessId(window, out actual) != 0 && actual == pid &&
            ((GetWindowLong(window, -16) & 0x00c00000) == 0) == crop &&
            GetWindowText(window, title, title.Capacity) > 0 && title.ToString().StartsWith("Open Mahjong", StringComparison.Ordinal);
    }

    private static IntPtr FindPicker(uint pid, bool crop)
    {
        for (int attempt = 0; attempt < 70; attempt++)
        {
            var found = IntPtr.Zero;
            EnumWindows((window, unused) => {
                if (!IsPicker(window, pid, crop)) return true;
                found = window;
                return false;
            }, IntPtr.Zero);
            if (found != IntPtr.Zero) return found;
            Thread.Sleep(60);
        }
        throw new InvalidOperationException("The test-owned picker window did not appear.");
    }

    private static void Post(IntPtr window, uint pid, bool crop, uint message, int parameter, int packed = 0)
    {
        if (!IsPicker(window, pid, crop) || !PostMessage(window, message, new IntPtr(parameter), new IntPtr(packed)))
            throw new InvalidOperationException("The message was not sent to the isolated picker.");
    }

    public static void Run(uint pid, string action, long handle, uint boardPid)
    {
        var picker = FindPicker(pid, false);
        if (action == "ready") return;
        if (action == "cancel")
        {
            Post(picker, pid, false, 0x10, 0);
            return;
        }
        var board = new IntPtr(handle);
        uint actualBoard;
        if (GetForegroundWindow() != board || GetWindowThreadProcessId(board, out actualBoard) == 0 || actualBoard != boardPid)
            throw new InvalidOperationException("The selected foreground must be the dedicated board fixture.");
        Post(picker, pid, false, 0x312, 17);
        var crop = FindPicker(pid, true);
        Post(crop, pid, true, 0x201, 1, (175 << 16) | 260);
        Post(crop, pid, true, 0x200, 1, (20 << 16) | 10);
        Post(crop, pid, true, 0x202, 0, (20 << 16) | 10);
        Post(crop, pid, true, 0x100, 13);
    }
}
'@
[PickerInputFixture]::Run($PickerId, $Action, $BoardHandle, $BoardProcess)
