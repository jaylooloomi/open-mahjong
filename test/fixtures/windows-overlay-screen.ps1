$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -ReferencedAssemblies 'System.Drawing.dll' -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

public static class OverlayFixtureScreen
{
    [StructLayout(LayoutKind.Sequential)]
    public struct Point { public int X, Y; }
    [DllImport("user32.dll")] private static extern IntPtr GetDC(IntPtr window);
    [DllImport("user32.dll")] private static extern int ReleaseDC(IntPtr window, IntPtr dc);
    [DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern bool GetPhysicalCursorPos(out Point point);
    [DllImport("user32.dll")] private static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr window, uint flags);
    [DllImport("gdi32.dll")] private static extern bool BitBlt(IntPtr target, int x, int y, int w, int h,
        IntPtr source, int sx, int sy, uint op);

    public class Proof
    {
        public long foreground, hit;
        public int[] first, second, cursor;
        public Sample[] samples;
    }
    public class Sample
    {
        public long hit;
        public int[] first, second;
    }

    private static Sample ReadPair(Bitmap bitmap, int left, int top, int x, int y)
    {
        var first = bitmap.GetPixel(x, y);
        var second = bitmap.GetPixel(x + 1, y);
        return new Sample { hit = GetAncestor(WindowFromPoint(new Point { X = left + x, Y = top + y }), 2).ToInt64(),
            first = new[] { (int)first.R, first.G, first.B }, second = new[] { (int)second.R, second.G, second.B } };
    }

    public static Proof Capture(int left, int top, int width, int height, int x, int y, string path, int[] points)
    {
        SetThreadDpiAwarenessContext(new IntPtr(-4));
        var screen = GetDC(IntPtr.Zero);
        using (var bitmap = new Bitmap(width, height, PixelFormat.Format24bppRgb))
        {
            using (var graphics = Graphics.FromImage(bitmap))
            {
                var target = graphics.GetHdc();
                try
                {
                    if (!BitBlt(target, 0, 0, width, height, screen, left, top, 0x40CC0020))
                        throw new InvalidOperationException("Cannot read the fixture screenshot.");
                }
                finally { graphics.ReleaseHdc(target); ReleaseDC(IntPtr.Zero, screen); }
            }
            var foreground = GetForegroundWindow().ToInt64();
            var pair = ReadPair(bitmap, left, top, x, y);
            var samples = new Sample[points == null ? 0 : points.Length / 2];
            for (int i = 0; i < samples.Length; i++) samples[i] = ReadPair(bitmap, left, top, points[i * 2], points[i * 2 + 1]);
            Point cursor;
            if (!GetPhysicalCursorPos(out cursor)) throw new InvalidOperationException("Cannot read the physical cursor point.");
            if (!String.IsNullOrEmpty(path)) bitmap.Save(path, ImageFormat.Png);
            return new Proof { foreground = foreground, hit = pair.hit, first = pair.first, second = pair.second,
                cursor = new[] { cursor.X, cursor.Y }, samples = samples };
        }
    }
}
'@
[Console]::WriteLine('ready')
while ($null -ne ($line = [Console]::ReadLine())) {
    try {
        $request = ConvertFrom-Json -InputObject $line
        $output = [OverlayFixtureScreen]::Capture($request.left, $request.top, $request.width, $request.height,
            $request.x, $request.y, $request.path, $request.points)
        [Console]::WriteLine((ConvertTo-Json -InputObject $output -Depth 5 -Compress))
    } catch {
        [Console]::WriteLine((ConvertTo-Json -InputObject @{ error = $_.Exception.GetBaseException().Message } -Compress))
    }
}
