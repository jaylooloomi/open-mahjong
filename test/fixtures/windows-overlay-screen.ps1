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
    [DllImport("user32.dll")] private static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr window, uint flags);
    [DllImport("gdi32.dll")] private static extern bool BitBlt(IntPtr target, int x, int y, int w, int h,
        IntPtr source, int sx, int sy, uint op);

    public class Proof
    {
        public long foreground, hit;
        public int[] first, second;
    }

    public static Proof Capture(int left, int top, int width, int height, int x, int y, string path)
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
            if (!String.IsNullOrEmpty(path)) bitmap.Save(path, ImageFormat.Png);
            var first = bitmap.GetPixel(x, y);
            var second = bitmap.GetPixel(x + 1, y);
            return new Proof { foreground = GetForegroundWindow().ToInt64(),
                hit = GetAncestor(WindowFromPoint(new Point { X = left + x, Y = top + y }), 2).ToInt64(),
                first = new[] { (int)first.R, first.G, first.B }, second = new[] { (int)second.R, second.G, second.B } };
        }
    }
}
'@
[Console]::WriteLine('ready')
while ($null -ne ($line = [Console]::ReadLine())) {
    try {
        $request = ConvertFrom-Json -InputObject $line
        $output = [OverlayFixtureScreen]::Capture($request.left, $request.top, $request.width, $request.height,
            $request.x, $request.y, $request.path)
        [Console]::WriteLine((ConvertTo-Json -InputObject $output -Compress))
    } catch {
        [Console]::WriteLine((ConvertTo-Json -InputObject @{ error = $_.Exception.GetBaseException().Message } -Compress))
    }
}
