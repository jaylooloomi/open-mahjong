param([string]$ImagePath, [switch]$PracticeOverlay)
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

Add-Type -ReferencedAssemblies 'System.Windows.Forms.dll','System.Drawing.dll' -TypeDefinition @'
using System;
using System.Drawing;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

public static class NativeCaptureFixture
{
    [StructLayout(LayoutKind.Sequential)]
    private struct NativePoint { public int X, Y; }

    [DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] private static extern IntPtr MonitorFromPoint(NativePoint point, uint flags);
    [DllImport("shcore.dll")] private static extern int GetScaleFactorForMonitor(IntPtr monitor, out int scale);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, IntPtr pid);
    [DllImport("user32.dll")] private static extern bool AttachThreadInput(uint first, uint second, bool attach);
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();

    private static void FocusFixture(Form board)
    {
        var active = GetWindowThreadProcessId(GetForegroundWindow(), IntPtr.Zero);
        var own = GetCurrentThreadId();
        var attached = active != 0 && active != own && AttachThreadInput(own, active, true);
        try { board.Activate(); SetForegroundWindow(board.Handle); }
        finally { if (attached) AttachThreadInput(own, active, false); }
    }

    private static void RaiseFixture(Form board)
    {
        board.TopMost = false;
        board.TopMost = true;
        FocusFixture(board);
    }

    private static int Scale(Screen screen)
    {
        var point = new NativePoint { X = screen.Bounds.Left, Y = screen.Bounds.Top };
        int scale;
        return GetScaleFactorForMonitor(MonitorFromPoint(point, 0), out scale) == 0 ? scale : 0;
    }

    public static void Run(string imagePath, bool practiceOverlay)
    {
        SetThreadDpiAwarenessContext(new IntPtr(-4));
        var area = Screen.PrimaryScreen.WorkingArea;
        using (var board = new Form())
        using (var cover = new Form())
        using (var image = String.IsNullOrWhiteSpace(imagePath) ? null : new Bitmap(imagePath))
        {
            board.Text = practiceOverlay ? "Open Mahjong practice overlay fixture" : "Open Mahjong capture fixture";
            if (practiceOverlay) board.AutoScaleMode = AutoScaleMode.None;
            board.StartPosition = FormStartPosition.Manual;
            board.FormBorderStyle = FormBorderStyle.None;
            board.Bounds = new Rectangle(area.Left + 80, area.Top + 80, image == null ? 320 : image.Width, image == null ? 220 : image.Height);
            board.TopMost = true;
            board.BackColor = Color.FromArgb(18, 73, 138);
            var tile = new Rectangle(100, 140, 40, 45);
            var originalTile = Color.FromArgb(250, 229, 177);
            var tileColor = originalTile;
            var imageChanged = false;
            var pulse = false;
            var captionChanged = false;
            var scaleImage = false;
            var imagePatch = new Rectangle(10, 10, 8, 8);
            var pulsePatch = new Rectangle(27, 685, 9, 9);
            var captionPatch = new Rectangle(100, 184, 6, 6);
            board.Paint += (sender, args) => {
                if (image != null) {
                    if (scaleImage) {
                        args.Graphics.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.NearestNeighbor;
                        args.Graphics.PixelOffsetMode = System.Drawing.Drawing2D.PixelOffsetMode.Half;
                        var scaled = new Rectangle(4, 4, board.ClientSize.Width - 8, board.ClientSize.Height - 8);
                        args.Graphics.DrawImage(image, scaled, 0, 0, image.Width, image.Height, GraphicsUnit.Pixel);
                    } else args.Graphics.DrawImageUnscaled(image, 0, 0);
                    if (imageChanged) using (var brush = new SolidBrush(Color.FromArgb(129, 41, 166)))
                        args.Graphics.FillRectangle(brush, imagePatch);
                    if (pulse) using (var brush = new SolidBrush(Color.FromArgb(211, 59, 130)))
                        args.Graphics.FillRectangle(brush, pulsePatch);
                    if (captionChanged) using (var brush = new SolidBrush(Color.FromArgb(129, 41, 166)))
                        args.Graphics.FillRectangle(brush, captionPatch);
                }
                else using (var brush = new SolidBrush(tileColor)) args.Graphics.FillRectangle(brush, tile);
            };
            board.MouseDown += (sender, args) =>
                Console.WriteLine("clicked " + args.X + " " + args.Y);
            cover.StartPosition = FormStartPosition.Manual;
            cover.FormBorderStyle = FormBorderStyle.None;
            cover.TopMost = true;
            cover.BackColor = Color.DarkMagenta;
            board.Shown += (sender, args) => {
                FocusFixture(board);
                board.Update();
                Console.WriteLine("ready " + board.Handle.ToInt64() + " " + board.Width + " " + board.Height + " " + Screen.AllScreens.Length);
                var reader = new Thread(() => {
                    string input;
                    while ((input = Console.ReadLine()) != null)
                    {
                        var command = input;
                        board.BeginInvoke(new Action(() => {
                            switch (command)
                            {
                                case "cover":
                                    cover.Bounds = new Rectangle(board.Left + 110, board.Top + 150, 20, 20);
                                    cover.Show(board);
                                    break;
                                case "uncover": cover.Hide(); RaiseFixture(board); break;
                                case "defocus":
                                    cover.Bounds = new Rectangle(board.Right + 20, board.Top, 25, 25);
                                    cover.Show(board);
                                    FocusFixture(cover);
                                    break;
                                case "move": board.Left += 47; board.Top += 26; break;
                                case "resize-client": board.ClientSize = new Size(board.ClientSize.Width + 29, board.ClientSize.Height + 19); break;
                                case "restore-client": board.ClientSize = new Size(board.ClientSize.Width - 29, board.ClientSize.Height - 19); break;
                                case "practice-pulse-on": if (practiceOverlay) pulse = true; break;
                                case "practice-pulse-off": if (practiceOverlay) pulse = false; break;
                                case "practice-caption-on": if (practiceOverlay) captionChanged = true; break;
                                case "practice-caption-off": if (practiceOverlay) captionChanged = false; break;
                                case "practice-scale-125":
                                    if (practiceOverlay && image != null) {
                                        scaleImage = true;
                                        var width = image.Width * 5 / 4 + 8;
                                        var height = image.Height * 5 / 4 + 8;
                                        var space = Screen.FromHandle(board.Handle).WorkingArea;
                                        board.Bounds = new Rectangle(space.Left + (space.Width - width) / 2,
                                            space.Top + (space.Height - height) / 2, width, height);
                                    }
                                    break;
                                case "other-monitor":
                                    var current = Screen.FromHandle(board.Handle);
                                    var currentScale = Scale(current);
                                    var next = Screen.AllScreens.Where(screen => screen.DeviceName != current.DeviceName)
                                        .OrderByDescending(screen => Scale(screen) != currentScale).FirstOrDefault();
                                    if (next != null) board.Location = new Point(next.WorkingArea.Left + 100, next.WorkingArea.Top + 80);
                                    break;
                                case "home-monitor": board.Location = new Point(area.Left + 80, area.Top + 80); break;
                                case "mutate": tileColor = Color.RosyBrown; break;
                                case "restore-tile": tileColor = originalTile; break;
                                case "mutate-board": if (image == null) board.BackColor = Color.Navy; imageChanged = true; break;
                                case "restore-board": if (image == null) board.BackColor = Color.FromArgb(18, 73, 138); imageChanged = false; break;
                                case "minimize": board.WindowState = FormWindowState.Minimized; break;
                                case "restore":
                                    board.WindowState = FormWindowState.Normal;
                                    cover.Hide();
                                    RaiseFixture(board);
                                    break;
                                case "close": board.Close(); break;
                            }
                            if (!board.IsDisposed) {
                                if (image != null && (command == "mutate-board" || command == "restore-board")) board.Invalidate(imagePatch);
                                else board.Invalidate();
                                board.Update();
                            }
                            Console.WriteLine("done " + command);
                        }));
                        if (command == "close") break;
                    }
                });
                reader.IsBackground = true;
                reader.Start();
            };
            Application.Run(board);
        }
    }
}
'@
[NativeCaptureFixture]::Run($ImagePath, [bool]$PracticeOverlay)
