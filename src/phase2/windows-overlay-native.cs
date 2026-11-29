using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

public sealed class MahjongWindowsOverlay : IDisposable
{
    [DllImport("dwmapi.dll")] private static extern int DwmFlush();

    public sealed class Mark
    {
        public int x, y, width, height;
        public string label;
        public bool recommended;
    }

    private sealed class InkForm : Form
    {
        public Mark[] Marks = new Mark[0];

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
            using (var font = new Font("Microsoft JhengHei UI", 12.0f, FontStyle.Bold, GraphicsUnit.Pixel))
            {
                foreach (var mark in Marks)
                {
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
                        var labelWidth = Math.Min(Width, textSize.Width + 12);
                        var labelLeft = Math.Min(Width - labelWidth, Math.Max(0, x + (mark.width - labelWidth) / 2));
                        var labelTop = Math.Max(0, y - (mark.recommended ? 37 : 20));
                        g.FillRectangle(background, labelLeft, labelTop, labelWidth, 19);
                        g.DrawString(text, font, foreground, labelLeft + 4, labelTop + 2);
                        if (mark.recommended) g.DrawLine(stroke, x + mark.width / 2, labelTop + 19, x + mark.width / 2, y + 1);
                    }
                    // Draw a two-pixel capture witness on every tile marker, last and unblended.
                    g.FillRectangle(WitnessLeft, mark.x + 3, mark.y + 3, 1, 1);
                    g.FillRectangle(WitnessRight, mark.x + 4, mark.y + 3, 1, 1);
                }
            }
        }
    }

    private static readonly Brush WitnessLeft = new SolidBrush(Color.FromArgb(11, 237, 173));
    private static readonly Brush WitnessRight = new SolidBrush(Color.FromArgb(235, 17, 199));
    private readonly InkForm form;
    private readonly Thread thread;
    private long target;
    private uint processId;
    private int cropX, cropY;
    private string version;
    private ulong deadline;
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
        return version != null && MahjongWindowsCapture.GetTickCount64() < deadline &&
            MahjongWindowsCapture.IsCurrentOverlayTarget(target, processId, cropX, cropY, form.Width, form.Height, version);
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
            deadline = Math.Min(expiry, MahjongWindowsCapture.GetTickCount64() + 850);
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

    public void Resume()
    {
        form.Invoke(new Action(() => { if (CanShow()) ShowAndPaint(); }));
    }

    public void Clear()
    {
        form.Invoke(new Action(() => {
            form.Hide();
            version = null;
            if (DwmFlush() != 0) throw new InvalidOperationException("overlay-hide-not-presented");
        }));
    }

    public void AssertClean(MahjongWindowsCapture.Region region, byte[] pixels)
    {
        form.Invoke(new Action(() => {
            if (form.Visible) throw new InvalidOperationException("overlay-still-visible");
            foreach (var mark in form.Marks)
            {
                var x = form.Left + mark.x + 3 - region.left;
                var y = form.Top + mark.y + 3 - region.top;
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
