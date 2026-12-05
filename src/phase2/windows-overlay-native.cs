using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

public sealed class MahjongWindowsOverlay : IDisposable
{
    [DllImport("dwmapi.dll")] private static extern int DwmFlush();
    [DllImport("user32.dll")] private static extern IntPtr GetDC(IntPtr window);
    [DllImport("user32.dll")] private static extern int ReleaseDC(IntPtr window, IntPtr dc);
    [DllImport("user32.dll")] private static extern bool SetWindowDisplayAffinity(IntPtr window, uint affinity);
    [DllImport("user32.dll")] private static extern bool GetWindowDisplayAffinity(IntPtr window, out uint affinity);
    [DllImport("gdi32.dll")] private static extern bool BitBlt(IntPtr target, int x, int y, int width, int height,
        IntPtr source, int sourceX, int sourceY, uint operation);

    public sealed class Mark
    {
        public int x, y, width, height;
        public string label, role, anchor;
        public bool recommended, practice;
    }

    public sealed class PaintedMark
    {
        public int index, x, y, labelX, labelY, labelWidth, labelHeight;
        public string role, anchor;
    }

    public sealed class Presentation
    {
        public ulong tickMs;
        public PaintedMark[] marks;
    }

    private sealed class InkForm : Form
    {
        public Mark[] Marks = new Mark[0];
        public PaintedMark[] Painted = new PaintedMark[0];

        public InkForm()
        {
            Text = "Open Mahjong tile annotations";
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            BackColor = Color.Magenta;
            TransparencyKey = Color.Magenta;
            TopMost = true;
            ShowInTaskbar = false;
            AutoScaleMode = AutoScaleMode.None;
            DoubleBuffered = true;
        }

        protected override bool ShowWithoutActivation { get { return true; } }

        protected override CreateParams CreateParams
        {
            get
            {
                var flags = base.CreateParams;
                // WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TRANSPARENT | WS_EX_LAYERED
                flags.ExStyle |= 0x080800A0;
                return flags;
            }
        }

        protected override void WndProc(ref Message message)
        {
            if (message.Msg == 0x84) { message.Result = new IntPtr(-1); return; } // HTTRANSPARENT
            if (message.Msg == 0x21) { message.Result = new IntPtr(3); return; } // MA_NOACTIVATE
            base.WndProc(ref message);
        }

        protected override void OnPaint(PaintEventArgs args)
        {
            base.OnPaint(args);
            var g = args.Graphics;
            g.SmoothingMode = SmoothingMode.None;
            var painted = new List<PaintedMark>();
            using (var font = new Font("Microsoft JhengHei UI", 12.0f, FontStyle.Bold, GraphicsUnit.Pixel))
            {
                foreach (var mark in Marks)
                {
                    var ink = new PaintedMark { index = painted.Count, role = mark.role, anchor = mark.anchor };
                    if (mark.role == "seat")
                    {
                        PaintSeat(g, font, mark, ink);
                        painted.Add(ink);
                        continue;
                    }
                    var gold = Color.FromArgb(255, 225, 92);
                    using (var stroke = new Pen(mark.recommended ? gold : Color.FromArgb(225, 220, 192), mark.recommended ? 4 : 1))
                    using (var background = new SolidBrush(mark.recommended ? gold : Color.FromArgb(31, 28, 22)))
                    using (var foreground = new SolidBrush(mark.recommended ? Color.FromArgb(25, 20, 10) : Color.White))
                    {
                        var x = mark.x;
                        var y = mark.y;
                        g.DrawRectangle(stroke, x + 2, y + 2, mark.width - 4, mark.height - 4);
                        var text = (mark.recommended ? "\u63a8\u85a6 \u00b7 " : "") + mark.label;
                        var textSize = TextRenderer.MeasureText(text, font, Size.Empty, TextFormatFlags.NoPadding);
                        var compact = mark.practice && !mark.recommended;
                        var labelWidth = Math.Min(compact ? mark.width : Width, textSize.Width + (compact ? 4 : 12));
                        var labelLeft = Math.Min(Width - labelWidth, Math.Max(0, x + (mark.width - labelWidth) / 2));
                        var labelTop = Math.Max(0, y - (mark.recommended ? (mark.practice ? 42 : 37) : 20));
                        g.FillRectangle(background, labelLeft, labelTop, labelWidth, 19);
                        if (compact)
                        {
                            var textBounds = new Rectangle(labelLeft + 1, labelTop, labelWidth - 2, 19);
                            TextRenderer.DrawText(g, text, font, textBounds, Color.White,
                                TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding |
                                TextFormatFlags.SingleLine | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix);
                        }
                        else g.DrawString(text, font, foreground, labelLeft + 4, labelTop + 2);
                        if (mark.recommended) g.DrawLine(stroke, x + mark.width / 2, labelTop + 19, x + mark.width / 2, y + 1);
                        ink.labelX = labelLeft; ink.labelY = labelTop; ink.labelWidth = labelWidth; ink.labelHeight = 19;
                    }
                    ink.x = mark.x + 3; ink.y = mark.y + 3;
                    painted.Add(ink);
                }
            }
            // Draw capture witnesses after the visible labels and tile outlines.
            foreach (var ink in painted)
            {
                g.FillRectangle(WitnessLeft, ink.x, ink.y, 1, 1);
                g.FillRectangle(WitnessRight, ink.x + 1, ink.y, 1, 1);
            }
            Painted = painted.ToArray();
        }

        private static void PaintSeat(Graphics g, Font font, Mark mark, PaintedMark ink)
        {
            using (var background = new SolidBrush(Color.FromArgb(24, 39, 34)))
            using (var outline = new Pen(Color.FromArgb(174, 164, 119)))
            {
                g.FillRectangle(background, mark.x, mark.y, mark.width, mark.height);
                g.DrawRectangle(outline, mark.x, mark.y, mark.width - 1, mark.height - 1);
                var bounds = new Rectangle(mark.x + 5, mark.y + 1, mark.width - 10, mark.height - 2);
                var lines = mark.label.Split('\n');
                var hasBadge = lines[0].Contains("\t") && lines.Length > 1;
                var headerHeight = hasBadge ? Math.Min(24, bounds.Height / 3) : 0;
                var rowHeight = hasBadge ? (bounds.Height - headerHeight) / (lines.Length - 1) : bounds.Height / lines.Length;
                using (var seatFont = new Font("Microsoft JhengHei UI",
                    Math.Max(8f, Math.Min(14f, Math.Min(rowHeight - 1f, bounds.Width / 15f))), FontStyle.Bold, GraphicsUnit.Pixel))
                    for (var i = 0; i < lines.Length; i++)
                    {
                        var row = hasBadge && i == 0
                            ? new Rectangle(bounds.X, bounds.Y, bounds.Width, headerHeight)
                            : new Rectangle(bounds.X, bounds.Y + (hasBadge ? headerHeight + (i - 1) * rowHeight : i * rowHeight),
                                bounds.Width, rowHeight);
                        if (i == 0 && hasBadge)
                        {
                            var header = lines[i].Split('\t');
                            var flags = TextFormatFlags.SingleLine | TextFormatFlags.VerticalCenter |
                                TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix | TextFormatFlags.EndEllipsis;
                            using (var badgeFont = new Font(seatFont.FontFamily, Math.Max(8f, Math.Min(12f, headerHeight - 5f)),
                                FontStyle.Regular, GraphicsUnit.Pixel))
                            {
                                var measured = TextRenderer.MeasureText(g, header[1], badgeFont, row.Size, flags);
                                var badgeWidth = Math.Min(row.Width * 2 / 3, measured.Width + 12);
                                var badge = new Rectangle(row.Right - badgeWidth, row.Y + 1, badgeWidth, row.Height - 3);
                                var title = new Rectangle(row.X, row.Y, Math.Max(1, badge.X - row.X - 5), row.Height);
                                TextRenderer.DrawText(g, header[0], seatFont, title, Color.FromArgb(248, 221, 160), flags);
                                if (badge.Width <= 4 || badge.Height <= 2) continue;
                                var diameter = Math.Min(8, Math.Min(badge.Height - 1, badge.Width - 1));
                                using (var fill = new SolidBrush(Color.FromArgb(55, 49, 33)))
                                using (var border = new Pen(Color.FromArgb(109, 94, 59)))
                                using (var chip = new GraphicsPath())
                                {
                                    chip.AddArc(badge.Left, badge.Top, diameter, diameter, 180, 90);
                                    chip.AddArc(badge.Right - diameter - 1, badge.Top, diameter, diameter, 270, 90);
                                    chip.AddArc(badge.Right - diameter - 1, badge.Bottom - diameter - 1, diameter, diameter, 0, 90);
                                    chip.AddArc(badge.Left, badge.Bottom - diameter - 1, diameter, diameter, 90, 90);
                                    chip.CloseFigure();
                                    g.FillPath(fill, chip);
                                    g.DrawPath(border, chip);
                                }
                                TextRenderer.DrawText(g, header[1], badgeFont, badge, Color.FromArgb(235, 213, 155),
                                    flags | TextFormatFlags.HorizontalCenter);
                            }
                            continue;
                        }
                        TextRenderer.DrawText(g, lines[i], seatFont, row,
                            i == 0 ? Color.FromArgb(248, 221, 160) : Color.FromArgb(225, 238, 231),
                            TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding |
                            TextFormatFlags.SingleLine | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix);
                    }
            }
            ink.x = mark.x + 2; ink.y = mark.y + 2;
            ink.labelX = mark.x; ink.labelY = mark.y; ink.labelWidth = mark.width; ink.labelHeight = mark.height;
        }
    }

    private static readonly Color LeftInk = Color.FromArgb(11, 237, 173);
    private static readonly Color RightInk = Color.FromArgb(235, 17, 199);
    private static readonly Brush WitnessLeft = new SolidBrush(LeftInk);
    private static readonly Brush WitnessRight = new SolidBrush(RightInk);
    private readonly InkForm form;
    private readonly Thread thread;
    private long target;
    private uint processId;
    private int cropX, cropY;
    private string version;
    private ulong deadline;
    private bool captureExclusionProven;
    private bool captureExclusionSet;
    private string captureExclusionFailure;
    private bool disposed;

    public MahjongWindowsOverlay()
    {
        using (var ready = new ManualResetEventSlim())
        {
            InkForm configured = null;
            Exception startupError = null;
            thread = new Thread(() => {
                try
                {
                    MahjongWindowsCapture.UsePhysicalCoordinates();
                    configured = new InkForm();
                    var formed = configured.Handle;
                }
                catch (Exception error) { startupError = error; }
                finally { ready.Set(); }
                if (startupError != null) return;
                using (configured)
                using (var timer = new System.Windows.Forms.Timer { Interval = 35 })
                {
                    timer.Tick += (sender, args) => { if (configured.Visible && !CanShow()) configured.Hide(); };
                    timer.Start();
                    Application.Run();
                }
            });
            thread.IsBackground = true;
            thread.SetApartmentState(ApartmentState.STA);
            thread.Start();
            ready.Wait();
            if (startupError != null) throw startupError;
            form = configured;
        }
    }

    private bool CanShow()
    {
        if (version == null || MahjongWindowsCapture.GetTickCount64() >= deadline) return false;
        // The passive marks may follow a visible background board. A popup
        // belonging to the game still hides any annotation that it covers.
        var passive = VisibleExcludedHandle() != 0 && form.Marks.All(mark => mark.role == "seat");
        var passiveMarks = passive ? form.Marks.Select(mark => new Rectangle(mark.x, mark.y, mark.width, mark.height)).ToArray() : null;
        return MahjongWindowsCapture.IsCurrentOverlayTarget(target, processId, cropX, cropY, form.Width, form.Height,
            version, form.Handle, passiveMarks);
    }

    public bool IsPassiveVisible()
    {
        return (bool)form.Invoke(new Func<bool>(() => VisibleExcludedHandle() != 0 &&
            form.Marks.All(mark => mark.role == "seat") && CanShow()));
    }

    private void ShowAndPaint()
    {
        form.Show();
        form.Invalidate();
        form.Update();
    }

    public bool Update(long handle, uint pid, int x, int y, MahjongWindowsCapture.Region region, Mark[] marks, ulong expiry)
    {
        return (bool)form.Invoke(new Func<bool>(() => {
            target = handle; processId = pid; cropX = x; cropY = y;
            deadline = Math.Min(expiry, MahjongWindowsCapture.GetTickCount64() +
                (marks.All(mark => mark.role == "seat") ? 2200UL : 850UL));
            version = region.version;
            form.SetBounds(region.left, region.top, region.width, region.height);
            form.Marks = marks;
            if (MahjongWindowsCapture.GetTickCount64() >= deadline)
                throw new InvalidOperationException("overlay-expired-before-paint");
            if (form.Width != region.width || form.Height != region.height)
                throw new InvalidOperationException("overlay-client-size-mismatch");
            if (!CanShow())
            {
                form.Hide();
                return false;
            }
            ShowAndPaint();
            return true;
        }));
    }

    public bool HideForReading()
    {
        return (bool)form.Invoke(new Func<bool>(() => {
            var wasVisible = form.Visible;
            if (wasVisible) form.Hide();
            if (form.Visible || form.Marks.Length > 0 && DwmFlush() != 0)
                throw new InvalidOperationException("overlay-hide-not-presented");
            return wasVisible;
        }));
    }

    private long VisibleExcludedHandle()
    {
        uint affinity;
        return captureExclusionProven && captureExclusionSet && form.Visible &&
            GetWindowDisplayAffinity(form.Handle, out affinity) && affinity == 0x11 ? form.Handle.ToInt64() : 0L;
    }

    public long ExcludedCaptureHandle()
    {
        return (long)form.Invoke(new Func<long>(VisibleExcludedHandle));
    }

    public bool KeepVisibleForCapture(MahjongWindowsCapture.Region region, byte[] background)
    {
        return (bool)form.Invoke(new Func<bool>(() => {
            captureExclusionFailure = "overlay-target-not-current";
            if (!form.Visible || !CanShow()) return false;
            captureExclusionFailure = "overlay-display-affinity-unavailable";
            if (!SetWindowDisplayAffinity(form.Handle, 0x11)) return false;
            captureExclusionSet = true;
            var valid = false;
            try
            {
                captureExclusionFailure = "overlay-exclusion-not-presented";
                if (DwmFlush() != 0) return false;
                var overlay = form.Handle.ToInt64();
                var before = MahjongWindowsCapture.InspectCapture(target, processId, cropX, cropY, form.Width, form.Height, null, overlay);
                if (!before.foreground || before.version != region.version) return false;
                if (!captureExclusionProven)
                {
                    var pixels = MahjongWindowsCapture.Pixels(before.left, before.top, before.width, before.height);
                    captureExclusionFailure = "overlay-exclusion-pixels-changed";
                    if (!MatchesPaintedRegions(background, pixels, before.width, before.height)) return false;
                }
                var after = MahjongWindowsCapture.InspectCapture(target, processId, cropX, cropY, form.Width, form.Height, null, overlay);
                if (!after.foreground || after.version != before.version) return false;
                captureExclusionProven = true;
                captureExclusionFailure = null;
                valid = true;
                return true;
            }
            catch (InvalidOperationException error) { captureExclusionFailure = error.Message; return false; }
            catch (System.ComponentModel.Win32Exception) { return false; }
            finally
            {
                if (!valid && SetWindowDisplayAffinity(form.Handle, 0)) captureExclusionSet = false;
            }
        }));
    }

    public string CaptureExclusionFailure { get { return captureExclusionFailure; } }

    private bool MatchesPaintedRegions(byte[] before, byte[] after, int width, int height)
    {
        if (before.Length != after.Length || before.Length != width * height * 3 ||
            form.Painted.Length != form.Marks.Length || form.Painted.Length == 0) return false;
        var bounds = new Rectangle(0, 0, width, height);
        foreach (var painted in form.Painted)
        {
            var mark = form.Marks[painted.index];
            var tile = new Rectangle(mark.x, mark.y, mark.width + 1, mark.height + 1);
            var callout = new Rectangle(painted.labelX, painted.labelY, painted.labelWidth, painted.labelHeight);
            var footprint = Rectangle.Intersect(bounds, Rectangle.Inflate(Rectangle.Union(tile, callout), 2, 2));
            for (var y = footprint.Top; y < footprint.Bottom; y++)
                for (var i = (y * width + footprint.Left) * 3; i < (y * width + footprint.Right) * 3; i++)
                    if (before[i] != after[i]) return false;
        }
        return true;
    }

    public bool RenewVisibleCapture(string expectedVersion, ulong captureTick, ulong hardDeadline)
    {
        return (bool)form.Invoke(new Func<bool>(() => {
            if (!captureExclusionProven || !captureExclusionSet || !form.Visible || version != expectedVersion || !CanShow()) return false;
            deadline = hardDeadline == 0 ? captureTick + 2200 : Math.Min(hardDeadline, captureTick + 850);
            return CanShow();
        }));
    }

    public bool Resume(bool verifyComposition)
    {
        return (bool)form.Invoke(new Func<bool>(() => {
            if (!CanShow()) return false;
            ShowAndPaint();
            if (!verifyComposition) return true;
            if (DwmFlush() != 0 || !CanShow())
            {
                form.Hide();
                return false;
            }
            return true;
        }));
    }

    public Presentation ReadPresentation()
    {
        return (Presentation)form.Invoke(new Func<Presentation>(() => {
            if (captureExclusionSet)
            {
                if (!SetWindowDisplayAffinity(form.Handle, 0)) throw new InvalidOperationException("overlay-presentation-unconfirmed");
                captureExclusionSet = false;
            }
            if (!form.Visible || form.Painted.Length != form.Marks.Length || form.Painted.Length == 0 ||
                DwmFlush() != 0 || !CanShow()) throw new InvalidOperationException("overlay-presentation-unconfirmed");
            var points = form.Painted;
            var left = points.Min(mark => mark.x);
            var top = points.Min(mark => mark.y);
            var width = points.Max(mark => mark.x) + 2 - left;
            var height = points.Max(mark => mark.y) + 1 - top;
            using (var surface = new Bitmap(width, height, PixelFormat.Format24bppRgb))
            using (var graphics = Graphics.FromImage(surface))
            {
                var screen = GetDC(IntPtr.Zero);
                if (screen == IntPtr.Zero) throw new InvalidOperationException("overlay-presentation-unconfirmed");
                try
                {
                    var target = graphics.GetHdc();
                    try
                    {
                        // Use CAPTUREBLT here only, so the witness sees the layered screen as displayed.
                        if (!BitBlt(target, 0, 0, width, height, screen, form.Left + left, form.Top + top, 0x40CC0020))
                            throw new InvalidOperationException("overlay-presentation-unconfirmed");
                    }
                    finally { graphics.ReleaseHdc(target); }
                }
                finally { ReleaseDC(IntPtr.Zero, screen); }
                foreach (var mark in points)
                {
                    if (surface.GetPixel(mark.x - left, mark.y - top).ToArgb() != LeftInk.ToArgb() ||
                        surface.GetPixel(mark.x - left + 1, mark.y - top).ToArgb() != RightInk.ToArgb())
                        throw new InvalidOperationException("overlay-presentation-unconfirmed");
                }
            }
            if (!CanShow()) throw new InvalidOperationException("overlay-expired-before-paint");
            return new Presentation { tickMs = MahjongWindowsCapture.GetTickCount64(), marks = points };
        }));
    }

    public void Clear()
    {
        form.Invoke(new Action(() => {
            form.Hide();
            version = null;
            if (DwmFlush() != 0) throw new InvalidOperationException("overlay-hide-not-presented");
        }));
    }

    public void AssertClean(MahjongWindowsCapture.Region region, byte[] pixels, long excludedOverlay = 0)
    {
        form.Invoke(new Action(() => {
            if (form.Visible && (excludedOverlay == 0 || excludedOverlay != VisibleExcludedHandle()))
                throw new InvalidOperationException("overlay-still-visible");
            foreach (var mark in form.Painted)
            {
                var x = form.Left + mark.x - region.left;
                var y = form.Top + mark.y - region.top;
                if (x < 0 || x + 1 >= region.width || y < 0 || y >= region.height) continue;
                var index = (y * region.width + x) * 3;
                if (pixels[index] == 11 && pixels[index + 1] == 237 && pixels[index + 2] == 173 &&
                    pixels[index + 3] == 235 && pixels[index + 4] == 17 && pixels[index + 5] == 199)
                    throw new InvalidOperationException("overlay-pixels-still-present");
            }
        }));
    }

    public void Dispose()
    {
        if (disposed) return;
        disposed = true;
        form.Invoke(new Action(Application.ExitThread));
        thread.Join();
    }
}
