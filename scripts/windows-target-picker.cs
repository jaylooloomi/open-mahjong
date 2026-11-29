using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;

public static class MahjongTargetPicker
{
    [StructLayout(LayoutKind.Sequential)]
    private struct NativePoint { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)]
    private struct NativeRect { public int Left, Top, Right, Bottom; }

    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr window, uint flags);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
    [DllImport("user32.dll")] private static extern bool GetClientRect(IntPtr window, out NativeRect bounds);
    [DllImport("user32.dll")] private static extern bool ClientToScreen(IntPtr window, ref NativePoint point);
    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] private static extern bool RegisterHotKey(IntPtr window, int id, uint modifiers, uint key);
    [DllImport("user32.dll")] private static extern bool UnregisterHotKey(IntPtr window, int id);

    public sealed class PickedTarget
    {
        public long handle;
        public uint processId, dpi;
        public Rectangle region, client;
    }

    private static bool ReadClient(IntPtr window, out Rectangle bounds, out uint processId, out uint dpi)
    {
        bounds = Rectangle.Empty;
        processId = 0;
        dpi = 0;
        var origin = new NativePoint();
        NativeRect client;
        if (window == IntPtr.Zero || GetAncestor(window, 2) != window || !IsWindowVisible(window) || IsIconic(window) ||
            GetWindowThreadProcessId(window, out processId) == 0 || !GetClientRect(window, out client) ||
            !ClientToScreen(window, ref origin)) return false;
        bounds = new Rectangle(origin.X, origin.Y, client.Right, client.Bottom);
        dpi = GetDpiForWindow(window);
        return dpi > 0 && bounds.Width > 0 && bounds.Height > 0;
    }

    public static PickedTarget Pick()
    {
        var priorContext = SetThreadDpiAwarenessContext(new IntPtr(-4));
        if (priorContext == IntPtr.Zero) throw new InvalidOperationException("無法取得實體像素座標。");
        try
        {
            using (var dialog = new Instructions()) return dialog.ShowDialog() == DialogResult.OK ? dialog.Result : null;
        }
        finally { SetThreadDpiAwarenessContext(priorContext); }
    }

    private sealed class Instructions : Form
    {
        private const int HotKeyId = 17;
        private readonly Label status;
        private bool registered;
        public PickedTarget Result;

        public Instructions()
        {
            Text = "Open Mahjong｜選擇牌桌";
            ClientSize = new Size(420, 180);
            FormBorderStyle = FormBorderStyle.FixedDialog;
            StartPosition = FormStartPosition.CenterScreen;
            MaximizeBox = false;
            MinimizeBox = false;
            var instruction = new Label {
                AutoSize = false, Bounds = new Rectangle(16, 16, 388, 64),
                Text = "切到你要讀取的牌桌視窗，按 Ctrl + Shift + F8。\n拖曳框住整個牌桌，再按 Enter。Esc 可返回。",
            };
            status = new Label { AutoSize = false, Bounds = new Rectangle(16, 84, 388, 50) };
            var cancel = new Button {
                Text = "取消", Bounds = new Rectangle(316, 136, 88, 30), DialogResult = DialogResult.Cancel,
            };
            CancelButton = cancel;
            Controls.AddRange(new Control[] { instruction, status, cancel });
        }

        protected override void OnShown(EventArgs args)
        {
            base.OnShown(args);
            registered = RegisterHotKey(Handle, HotKeyId, 0x4006, 0x77);
            if (registered) return;
            status.Text = "無法使用 Ctrl + Shift + F8，可能已有程式使用這個快捷鍵。";
        }

        protected override void OnHandleDestroyed(EventArgs args)
        {
            if (registered)
            {
                UnregisterHotKey(Handle, HotKeyId);
                registered = false;
            }
            base.OnHandleDestroyed(args);
        }

        protected override void WndProc(ref Message message)
        {
            if (message.Msg == 0x0312 && message.WParam == new IntPtr(HotKeyId) && registered && Visible)
            {
                SelectForeground();
                return;
            }
            base.WndProc(ref message);
        }

        private void SelectForeground()
        {
            var target = GetForegroundWindow();
            Rectangle bounds;
            uint pid, dpi;
            if (target == Handle || !ReadClient(target, out bounds, out pid, out dpi))
            {
                status.Text = "請先把牌桌切到最前面，再按快捷鍵。";
                return;
            }
            if (!Screen.FromRectangle(bounds).Bounds.Contains(bounds))
            {
                status.Text = "請先把牌桌視窗移到同一台螢幕，再按快捷鍵。";
                return;
            }
            Hide();
            using (var selector = new RegionSelector(bounds))
            {
                if (selector.ShowDialog() == DialogResult.OK)
                {
                    Rectangle current;
                    uint currentPid, currentDpi;
                    if (ReadClient(target, out current, out currentPid, out currentDpi) &&
                        pid == currentPid && dpi == currentDpi && bounds == current)
                    {
                        Result = new PickedTarget { handle = target.ToInt64(), processId = pid, dpi = dpi,
                            client = bounds, region = selector.SelectionBounds };
                        DialogResult = DialogResult.OK;
                        Close();
                        return;
                    }
                    status.Text = "牌桌位置或大小已改變，請重新框選。";
                }
            }
            Show();
            Activate();
        }
    }

    private sealed class RegionSelector : Form
    {
        private Point start;
        private bool dragging;
        public Rectangle SelectionBounds { get; private set; }

        public RegionSelector(Rectangle bounds)
        {
            Text = "Open Mahjong｜框選牌桌範圍";
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            Bounds = bounds;
            TopMost = true;
            ShowInTaskbar = false;
            BackColor = Color.FromArgb(15, 44, 30);
            Opacity = 0.38;
            Cursor = Cursors.Cross;
            DoubleBuffered = true;
        }

        protected override void OnMouseDown(MouseEventArgs args)
        {
            if (args.Button == MouseButtons.Left)
            {
                start = args.Location;
                dragging = true;
                Capture = true;
                UpdateRegion(start);
            }
            base.OnMouseDown(args);
        }

        protected override void OnMouseMove(MouseEventArgs args)
        {
            if (dragging) UpdateRegion(args.Location);
            base.OnMouseMove(args);
        }

        protected override void OnMouseUp(MouseEventArgs args)
        {
            if (dragging && args.Button == MouseButtons.Left)
            {
                UpdateRegion(args.Location);
                dragging = false;
                Capture = false;
            }
            base.OnMouseUp(args);
        }

        private void UpdateRegion(Point end)
        {
            end.X = Math.Max(0, Math.Min(ClientSize.Width, end.X));
            end.Y = Math.Max(0, Math.Min(ClientSize.Height, end.Y));
            SelectionBounds = Rectangle.FromLTRB(Math.Min(start.X, end.X), Math.Min(start.Y, end.Y),
                Math.Max(start.X, end.X), Math.Max(start.Y, end.Y));
            Invalidate();
        }

        protected override void OnPaint(PaintEventArgs args)
        {
            base.OnPaint(args);
            if (SelectionBounds.Width == 0 || SelectionBounds.Height == 0) return;
            using (var pen = new Pen(Color.White, 4)) args.Graphics.DrawRectangle(pen, SelectionBounds);
        }

        protected override bool ProcessCmdKey(ref Message message, Keys keyData)
        {
            if (keyData == Keys.Escape)
            {
                DialogResult = DialogResult.Cancel;
                return true;
            }
            if (keyData == Keys.Enter)
            {
                var region = SelectionBounds;
                if (!dragging && region.Width >= 32 && region.Height >= 32 && (long)region.Width * region.Height <= 4200000)
                    DialogResult = DialogResult.OK;
                else System.Media.SystemSounds.Beep.Play();
                return true;
            }
            return base.ProcessCmdKey(ref message, keyData);
        }
    }
}
