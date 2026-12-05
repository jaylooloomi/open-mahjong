using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Drawing;
using System.Drawing.Imaging;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;

public static class MahjongWindowsCapture
{
    [StructLayout(LayoutKind.Sequential)]
    private struct Point { public int X, Y; public Point(int x, int y) { X = x; Y = y; } }
    [StructLayout(LayoutKind.Sequential)]
    internal struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)]
    private struct MonitorInfo { public int Size; public Rect Monitor, Work; public uint Flags; }
    [StructLayout(LayoutKind.Sequential)]
    private struct MouseInput { public int X, Y; public uint Data, Flags, Time; public UIntPtr Extra; }
    [StructLayout(LayoutKind.Sequential)]
    private struct Input { public uint Type; public MouseInput Mouse; }
    private delegate bool EnumWindowCallback(IntPtr hwnd, IntPtr parameter);
    private delegate bool EnumMonitorCallback(IntPtr monitor, IntPtr hdc, ref Rect bounds, IntPtr parameter);

    [DllImport("user32.dll", SetLastError = true)] private static extern bool EnumWindows(EnumWindowCallback callback, IntPtr parameter);
    [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
    [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr hwnd, uint command);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] private static extern bool GetClientRect(IntPtr hwnd, out Rect coordinates);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowTextLength(IntPtr hwnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int capacity);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr hwnd, out Rect coordinates);
    [DllImport("user32.dll")] private static extern bool PrintWindow(IntPtr hwnd, IntPtr hdc, uint flags);
    [DllImport("user32.dll")] private static extern bool ClientToScreen(IntPtr hwnd, ref Point point);
    [DllImport("user32.dll")] private static extern bool ScreenToClient(IntPtr hwnd, ref Point point);
    [DllImport("user32.dll", SetLastError = true)] private static extern bool PostMessage(IntPtr hwnd, uint message, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] private static extern IntPtr MonitorFromRect(ref Rect coordinates, uint flags);
    [DllImport("user32.dll")] private static extern bool GetMonitorInfo(IntPtr monitor, ref MonitorInfo information);
    [DllImport("user32.dll")] private static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr clipping,
        EnumMonitorCallback callback, IntPtr parameter);
    [DllImport("shcore.dll")] private static extern int GetScaleFactorForMonitor(IntPtr monitor, out int scale);
    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
    [DllImport("user32.dll")] private static extern bool GetWindowDisplayAffinity(IntPtr hwnd, out uint affinity);
    [DllImport("kernel32.dll")] private static extern uint GetCurrentProcessId();
    [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll", SetLastError = true)] private static extern uint SendInput(uint count, Input[] inputs, int size);
    [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out int value, int size);
    [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out Rect value, int size);
    [DllImport("kernel32.dll")] public static extern ulong GetTickCount64();

    public class Region
    {
        public string version;
        public uint processId, dpi;
        public int left, top, width, height, clientWidth, clientHeight, monitorScale;
        public bool foreground;
        internal Rect desktopBounds;
    }

    public sealed class CropLayout
    {
        private int width, height, monitorScale;
        private uint dpi;
        private bool invalidated;

        public CropLayout(int clientWidth, int clientHeight, uint clientDpi)
        {
            width = clientWidth; height = clientHeight; dpi = clientDpi;
        }

        internal void AssertValid()
        {
            if (invalidated) throw new InvalidOperationException("capture-region-reselection-required");
        }

        internal void CheckClient(int clientWidth, int clientHeight, uint clientDpi)
        {
            if (width > 0 && (width != clientWidth || height != clientHeight || dpi != clientDpi))
                invalidated = true;
            AssertValid();
        }

        internal void CheckMonitor(int observedScale)
        {
            if (monitorScale > 0 && monitorScale != observedScale) invalidated = true;
            AssertValid();
        }

        internal void Accept(int clientWidth, int clientHeight, uint clientDpi, int observedScale)
        {
            if (width == 0) { width = clientWidth; height = clientHeight; dpi = clientDpi; }
            if (monitorScale == 0) monitorScale = observedScale;
        }
    }

    public sealed class Target
    {
        public long handle;
        public uint processId, dpi;
        public int clientWidth, clientHeight;
        public string title;
    }

    public static void UsePhysicalCoordinates()
    {
        if (SetThreadDpiAwarenessContext(new IntPtr(-4)) == IntPtr.Zero)
            throw new InvalidOperationException("dpi-context-unavailable");
    }

    private static bool Visible(IntPtr hwnd)
    {
        int cloaked;
        return IsWindowVisible(hwnd) && !IsIconic(hwnd) &&
            (DwmGetWindowAttribute(hwnd, 14, out cloaked, sizeof(int)) != 0 || cloaked == 0);
    }

    public static Target[] ListTargets()
    {
        UsePhysicalCoordinates();
        var targets = new List<Target>();
        var completed = EnumWindows(delegate(IntPtr hwnd, IntPtr parameter) {
            try
            {
                var target = ReadTarget(hwnd, 0);
                if (!String.IsNullOrWhiteSpace(target.title)) targets.Add(target);
            }
            catch (InvalidOperationException) { }
            return true;
        }, IntPtr.Zero);
        if (!completed) throw new Win32Exception(Marshal.GetLastWin32Error(), "window-enumeration-failed");
        return targets.ToArray();
    }

    public static Target DescribeTarget(long handle, uint expectedProcessId)
    {
        UsePhysicalCoordinates();
        return ReadTarget(new IntPtr(handle), expectedProcessId);
    }

    private static Target ReadTarget(IntPtr hwnd, uint expectedProcessId)
    {
        uint processId;
        if (!IsWindow(hwnd) || GetAncestor(hwnd, 2) != hwnd ||
            GetWindowThreadProcessId(hwnd, out processId) == 0 || processId == 0 ||
            (expectedProcessId != 0 && expectedProcessId != processId))
            throw new InvalidOperationException("window-identity-changed");
        if (!Visible(hwnd)) throw new InvalidOperationException("window-hidden-or-minimized");
        Rect client;
        var dpi = GetDpiForWindow(hwnd);
        if (!GetClientRect(hwnd, out client) || client.Right <= 0 || client.Bottom <= 0 || dpi == 0)
            throw new InvalidOperationException("window-client-unavailable");

        var title = String.Empty;
        var titleLength = GetWindowTextLength(hwnd);
        if (titleLength > 0 && titleLength < 32767)
        {
            // Leave room to detect a caption growing while metadata is read.
            var caption = new StringBuilder(titleLength + 2);
            var copied = GetWindowText(hwnd, caption, caption.Capacity);
            if (copied <= titleLength) title = caption.ToString();
        }
        uint currentProcessId;
        if (GetWindowThreadProcessId(hwnd, out currentProcessId) == 0 || currentProcessId != processId)
            throw new InvalidOperationException("window-identity-changed");
        return new Target { handle = hwnd.ToInt64(), processId = processId, dpi = dpi,
            clientWidth = client.Right, clientHeight = client.Bottom, title = title };
    }

    public static Region Inspect(long handle, uint expectedProcessId, int x, int y, int width, int height, CropLayout layout)
    {
        return Inspect(handle, expectedProcessId, x, y, width, height, layout, true);
    }

    public static Region InspectCapture(long handle, uint expectedProcessId, int x, int y, int width, int height,
        CropLayout layout, long excludedOverlay)
    {
        var overlay = new IntPtr(excludedOverlay);
        uint owner, affinity;
        if (overlay != IntPtr.Zero && (GetWindowThreadProcessId(overlay, out owner) == 0 || owner != GetCurrentProcessId() ||
            !GetWindowDisplayAffinity(overlay, out affinity) || affinity != 0x11))
            throw new InvalidOperationException("overlay-capture-exclusion-lost");
        return Inspect(handle, expectedProcessId, x, y, width, height, layout, true, overlay);
    }

    private static Rect ReadVirtualDesktop(IntPtr selectedMonitor, Rect selectedBounds)
    {
        var desktop = new Rect { Left = Int32.MaxValue, Top = Int32.MaxValue, Right = Int32.MinValue, Bottom = Int32.MinValue };
        var selectedFound = false;
        var completed = EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero,
            delegate(IntPtr monitor, IntPtr hdc, ref Rect bounds, IntPtr parameter) {
                if (bounds.Right <= bounds.Left || bounds.Bottom <= bounds.Top) return false;
                if (monitor == selectedMonitor)
                    selectedFound = bounds.Left == selectedBounds.Left && bounds.Top == selectedBounds.Top &&
                        bounds.Right == selectedBounds.Right && bounds.Bottom == selectedBounds.Bottom;
                desktop.Left = Math.Min(desktop.Left, bounds.Left);
                desktop.Top = Math.Min(desktop.Top, bounds.Top);
                desktop.Right = Math.Max(desktop.Right, bounds.Right);
                desktop.Bottom = Math.Max(desktop.Bottom, bounds.Bottom);
                return true;
            }, IntPtr.Zero);
        if (!completed || !selectedFound) throw new InvalidOperationException("virtual-desktop-unavailable");
        return desktop;
    }

    private static Region Inspect(long handle, uint expectedProcessId, int x, int y, int width, int height, CropLayout layout,
        bool checkOcclusion, IntPtr excludedOverlay = default(IntPtr), Rectangle[] visibleMarks = null)
    {
        UsePhysicalCoordinates();
        if (layout != null) layout.AssertValid();
        var hwnd = new IntPtr(handle);
        uint processId;
        if (!IsWindow(hwnd) || GetAncestor(hwnd, 2) != hwnd ||
            GetWindowThreadProcessId(hwnd, out processId) == 0 ||
            (expectedProcessId != 0 && expectedProcessId != processId))
            throw new InvalidOperationException("window-identity-changed");
        if (!Visible(hwnd)) throw new InvalidOperationException("window-hidden-or-minimized");
        Rect client;
        var dpi = GetDpiForWindow(hwnd);
        if (!GetClientRect(hwnd, out client) || dpi == 0) throw new InvalidOperationException("window-client-unavailable");
        if (layout != null) layout.CheckClient(client.Right, client.Bottom, dpi);
        var origin = new Point(x, y);
        if (!ClientToScreen(hwnd, ref origin) ||
            x < 0 || y < 0 || width < 1 || height < 1 || (long)width * height > 4200000 ||
            (long)x + width > client.Right || (long)y + height > client.Bottom)
            throw new InvalidOperationException("capture-region-outside-client");
        var crop = new Rect { Left = origin.X, Top = origin.Y, Right = origin.X + width, Bottom = origin.Y + height };
        var monitor = MonitorFromRect(ref crop, 0);
        var info = new MonitorInfo { Size = Marshal.SizeOf(typeof(MonitorInfo)) };
        if (monitor == IntPtr.Zero || !GetMonitorInfo(monitor, ref info) ||
            crop.Left < info.Monitor.Left || crop.Top < info.Monitor.Top ||
            crop.Right > info.Monitor.Right || crop.Bottom > info.Monitor.Bottom)
            throw new InvalidOperationException("capture-region-not-on-one-monitor");
        int monitorScale;
        if (GetScaleFactorForMonitor(monitor, out monitorScale) != 0 || monitorScale <= 0)
            throw new InvalidOperationException("capture-monitor-scale-unavailable");
        if (layout != null) layout.CheckMonitor(monitorScale);
        var desktop = ReadVirtualDesktop(monitor, info.Monitor);
        // A rectangle intersection can overestimate an irregular overlay. Prefer refusing its pixels.
        for (var above = checkOcclusion ? GetWindow(hwnd, 3) : IntPtr.Zero; above != IntPtr.Zero; above = GetWindow(above, 3))
        {
            if (above == excludedOverlay || !Visible(above)) continue;
            Rect other;
            if (DwmGetWindowAttribute(above, 9, out other, Marshal.SizeOf(typeof(Rect))) != 0 &&
                !GetWindowRect(above, out other)) continue;
            if (crop.Left < other.Right && crop.Right > other.Left &&
                crop.Top < other.Bottom && crop.Bottom > other.Top)
            {
                uint occludingProcess;
                GetWindowThreadProcessId(above, out occludingProcess);
                // The display can keep already-validated passive marks through
                // an overlapping Chrome popup only if it covers none of them.
                if (visibleMarks != null && occludingProcess == processId &&
                    !visibleMarks.Any(mark => mark.IntersectsWith(Rectangle.FromLTRB(other.Left - origin.X,
                        other.Top - origin.Y, other.Right - origin.X, other.Bottom - origin.Y)))) continue;
                var error = new InvalidOperationException("capture-region-occluded");
                error.Data["occludingWindow"] = above.ToInt64();
                error.Data["occludingProcess"] = occludingProcess;
                throw error;
            }
        }
        if (layout != null) layout.Accept(client.Right, client.Bottom, dpi, monitorScale);
        return new Region {
            version = String.Format("{0}:{1}:{2}:{3}:{4}:{5}:{6}:{7}:{8}:{9}:{10}:{11}:{12}:{13}:{14}", handle, processId,
                origin.X, origin.Y, width, height, client.Right, client.Bottom, dpi, monitorScale,
                desktop.Left, desktop.Top, desktop.Right, desktop.Bottom, monitor.ToInt64()),
            left = origin.X, top = origin.Y, width = width, height = height, processId = processId, dpi = dpi,
            clientWidth = client.Right, clientHeight = client.Bottom, monitorScale = monitorScale, desktopBounds = desktop,
            foreground = GetForegroundWindow() == hwnd
        };
    }

    internal static bool IsCurrentOverlayTarget(long handle, uint processId, int x, int y, int width, int height,
        string version, IntPtr overlay, Rectangle[] passiveMarks)
    {
        try
        {
            uint owner;
            if (GetWindowThreadProcessId(overlay, out owner) == 0 || owner != GetCurrentProcessId()) return false;
            var region = Inspect(handle, processId, x, y, width, height, null, true, overlay, passiveMarks);
            return (region.foreground || passiveMarks != null) && region.version == version;
        }
        catch (InvalidOperationException) { return false; }
    }

    public static Region InspectWindowContent(long handle, uint processId, int x, int y, int width, int height, CropLayout layout)
    {
        return Inspect(handle, processId, x, y, width, height, layout, false);
    }

    public static byte[] WindowPixels(long handle, Region region, int x, int y)
    {
        if ((long)region.clientWidth * region.clientHeight > 16000000)
            throw new InvalidOperationException("window-capture-size-limit");
        using (var client = new Bitmap(region.clientWidth, region.clientHeight, PixelFormat.Format24bppRgb))
        {
            using (var graphics = Graphics.FromImage(client))
            {
                var dc = graphics.GetHdc();
                try
                {
                    if (!PrintWindow(new IntPtr(handle), dc, 3))
                        throw new InvalidOperationException("window-content-unavailable");
                }
                finally { graphics.ReleaseHdc(dc); }
            }
            using (var crop = client.Clone(new Rectangle(x, y, region.width, region.height), PixelFormat.Format24bppRgb))
            {
                var pixels = ReadPixels(crop);
                if (!pixels.Any(value => value != pixels[0]))
                    throw new InvalidOperationException("window-content-empty");
                return pixels;
            }
        }
    }

    public static byte[] Pixels(int x, int y, int width, int height)
    {
        using (var bitmap = new Bitmap(width, height, PixelFormat.Format24bppRgb))
        {
            using (var graphics = Graphics.FromImage(bitmap))
                graphics.CopyFromScreen(x, y, 0, 0, new Size(width, height), CopyPixelOperation.SourceCopy);
            return ReadPixels(bitmap);
        }
    }

    private static byte[] ReadPixels(Bitmap bitmap)
    {
            var width = bitmap.Width;
            var height = bitmap.Height;
            var data = bitmap.LockBits(new Rectangle(0, 0, width, height), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
            try
            {
                var rgb = new byte[width * height * 3];
                var row = new byte[width * 3];
                for (int yIndex = 0; yIndex < height; yIndex++)
                {
                    Marshal.Copy(IntPtr.Add(data.Scan0, yIndex * data.Stride), row, 0, row.Length);
                    for (int xIndex = 0; xIndex < row.Length; xIndex += 3)
                    {
                        int offset = yIndex * row.Length + xIndex;
                        rgb[offset] = row[xIndex + 2];
                        rgb[offset + 1] = row[xIndex + 1];
                        rgb[offset + 2] = row[xIndex];
                    }
                }
                return rgb;
            }
            finally { bitmap.UnlockBits(data); }
    }

    public static void Click(long handle, Region region, int cropX, int cropY, int x, int y, ulong expectedUntil, CropLayout layout, bool keepCursor)
    {
        var hwnd = new IntPtr(handle);
        var point = new Point(region.left + x, region.top + y);
        if (x < 0 || x >= region.width || y < 0 || y >= region.height ||
            GetForegroundWindow() != hwnd || GetAncestor(WindowFromPoint(point), 2) != hwnd)
            throw new InvalidOperationException("click-target-not-current");
        if (GetAsyncKeyState(1) < 0 || GetAsyncKeyState(2) < 0)
            throw new InvalidOperationException("mouse-button-in-use");
        var current = Inspect(handle, region.processId, cropX, cropY, region.width, region.height, layout, false);
        var hit = WindowFromPoint(point);
        if (current.version != region.version || !current.foreground || GetAncestor(hit, 2) != hwnd)
            throw new InvalidOperationException("click-target-not-current");
        if (keepCursor)
        {
            PostClientClick(hwnd, hit, point, current.processId, expectedUntil);
            return;
        }
        var desktop = current.desktopBounds;
        var screenWidth = (long)desktop.Right - desktop.Left;
        var screenHeight = (long)desktop.Bottom - desktop.Top;
        if (screenWidth > 65536 || screenHeight > 65536 ||
            point.X < desktop.Left || point.X >= desktop.Right || point.Y < desktop.Top || point.Y >= desktop.Bottom)
            throw new InvalidOperationException("virtual-desktop-unavailable");
        var atX = (int)((2 * (point.X - (long)desktop.Left) + 1) * 32768 / screenWidth);
        var atY = (int)((2 * (point.Y - (long)desktop.Top) + 1) * 32768 / screenHeight);
        var input = new[] {
            new Input { Mouse = new MouseInput { X = atX, Y = atY, Flags = 0xc001 } },
            new Input { Mouse = new MouseInput { Flags = 0x0002 } },
            new Input { Mouse = new MouseInput { Flags = 0x0004 } }
        };
        if (GetAsyncKeyState(1) < 0 || GetAsyncKeyState(2) < 0)
            throw new InvalidOperationException("mouse-button-in-use");
        if (GetTickCount64() >= expectedUntil) throw new InvalidOperationException("click-deadline-passed");
        if (SendInput((uint)input.Length, input, Marshal.SizeOf(typeof(Input))) != input.Length)
            throw new Win32Exception(Marshal.GetLastWin32Error(), "native-input-not-completed");
    }

    private static void PostClientClick(IntPtr hwnd, IntPtr hit, Point point, uint expectedProcessId, ulong expectedUntil)
    {
        uint hitProcessId;
        GetWindowThreadProcessId(hit, out hitProcessId);
        if (hitProcessId != expectedProcessId || !ScreenToClient(hit, ref point) ||
            point.X < 0 || point.X > short.MaxValue || point.Y < 0 || point.Y > short.MaxValue)
            throw new InvalidOperationException("window-click-target-unavailable");
        if (GetForegroundWindow() != hwnd || !IsWindow(hit) || GetAncestor(hit, 2) != hwnd)
            throw new InvalidOperationException("click-target-not-current");
        if (GetAsyncKeyState(1) < 0 || GetAsyncKeyState(2) < 0)
            throw new InvalidOperationException("mouse-button-in-use");
        if (GetTickCount64() >= expectedUntil) throw new InvalidOperationException("click-deadline-passed");

        // Address the target window directly, leaving the physical pointer and buttons alone.
        const uint leftButtonDown = 0x0201, leftButtonUp = 0x0202;
        var clientPoint = new IntPtr((point.Y << 16) | point.X);
        if (!PostMessage(hit, leftButtonDown, new IntPtr(1), clientPoint))
            throw new InvalidOperationException("window-click-not-delivered");
        if (!PostMessage(hit, leftButtonUp, IntPtr.Zero, clientPoint))
            throw new InvalidOperationException("window-click-unconfirmed");
    }
}
