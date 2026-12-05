using System;
using System.Collections.Generic;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

public static class MahjongTargetPicker
{
    [StructLayout(LayoutKind.Sequential)]
    private struct NativePoint { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)]
    private struct NativeRect { public int Left, Top, Right, Bottom; }

    private delegate bool EnumWindowCallback(IntPtr window, IntPtr parameter);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowCallback callback, IntPtr parameter);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr window, uint flags);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
    [DllImport("user32.dll")] private static extern bool GetClientRect(IntPtr window, out NativeRect bounds);
    [DllImport("user32.dll")] private static extern bool ClientToScreen(IntPtr window, ref NativePoint point);
    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowTextLength(IntPtr window);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr window, StringBuilder title, int capacity);
    [DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] private static extern bool RegisterHotKey(IntPtr window, int id, uint modifiers, uint key);
    [DllImport("user32.dll")] private static extern bool UnregisterHotKey(IntPtr window, int id);
    [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out int value, int size);

    public sealed class PickedTarget
    {
        public long handle;
        public uint processId, dpi;
        public Rectangle region, client;
    }

    private sealed class TargetWindow
    {
        public IntPtr Handle;
        public uint ProcessId;
        public string Title;
        public override string ToString() { return Title + "  (PID " + ProcessId + ")"; }
    }

    private static string ReadTitle(IntPtr window)
    {
        var length = GetWindowTextLength(window);
        if (length <= 0 || length >= 32767) return String.Empty;
        var title = new StringBuilder(length + 2);
        var copied = GetWindowText(window, title, title.Capacity);
        return copied <= length ? title.ToString() : String.Empty;
    }

    private static bool ReadClient(IntPtr window, out Rectangle bounds, out uint processId, out uint dpi)
    {
        bounds = Rectangle.Empty;
        processId = 0;
        dpi = 0;
        var origin = new NativePoint();
        NativeRect client;
        int cloaked;
        if (window == IntPtr.Zero || GetAncestor(window, 2) != window || !IsWindowVisible(window) || IsIconic(window) ||
            (DwmGetWindowAttribute(window, 14, out cloaked, sizeof(int)) == 0 && cloaked != 0) ||
            GetWindowThreadProcessId(window, out processId) == 0 || processId == 0 || !GetClientRect(window, out client) ||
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
        private readonly ListBox windows;
        private readonly Button choose;
        private Timer activation;
        private bool registered;
        public PickedTarget Result;

        public Instructions()
        {
            Text = "Open Mahjong｜選擇牌桌";
            ClientSize = new Size(550, 360);
            FormBorderStyle = FormBorderStyle.FixedDialog;
            StartPosition = FormStartPosition.CenterScreen;
            TopMost = true;
            MaximizeBox = false;
            MinimizeBox = false;
            var instruction = new Label {
                AutoSize = false, Bounds = new Rectangle(16, 16, 518, 44),
                Text = "選擇要擷取的視窗。拖曳框住整個牌桌，放開滑鼠即可確認。\n按 Esc 可返回。",
            };
            windows = new ListBox {
                Bounds = new Rectangle(16, 63, 518, 204), IntegralHeight = false,
                HorizontalScrollbar = true, AccessibleName = "可選擇的視窗",
            };
            status = new Label { AutoSize = false, Bounds = new Rectangle(16, 276, 518, 38) };
            var refresh = new Button { Text = "重新整理", Bounds = new Rectangle(16, 320, 92, 30) };
            refresh.Click += delegate { if (activation == null) RefreshWindows(); };
            choose = new Button { Text = "選擇並框選", Bounds = new Rectangle(310, 320, 125, 30), Enabled = false };
            choose.Click += delegate { SelectTarget(windows.SelectedItem as TargetWindow); };
            windows.SelectedIndexChanged += delegate { choose.Enabled = windows.SelectedItem != null && activation == null; };
            windows.MouseDoubleClick += delegate(object sender, MouseEventArgs args) {
                if (args.Button == MouseButtons.Left && windows.IndexFromPoint(args.Location) != ListBox.NoMatches)
                    SelectTarget(windows.SelectedItem as TargetWindow);
            };
            var cancel = new Button {
                Text = "取消", Bounds = new Rectangle(446, 320, 88, 30), DialogResult = DialogResult.Cancel,
            };
            AcceptButton = choose;
            CancelButton = cancel;
            Controls.AddRange(new Control[] { instruction, windows, status, refresh, choose, cancel });
        }

        protected override void OnShown(EventArgs args)
        {
            base.OnShown(args);
            RefreshWindows();
            windows.Focus();
            // Optional legacy shortcut. A collision does not affect the window list.
            registered = RegisterHotKey(Handle, HotKeyId, 0x4006, 0x77);
        }

        protected override void OnHandleDestroyed(EventArgs args)
        {
            StopActivation();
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
                var target = GetForegroundWindow();
                uint processId;
                if (target != Handle && GetWindowThreadProcessId(target, out processId) != 0)
                    SelectTarget(new TargetWindow { Handle = target, ProcessId = processId, Title = ReadTitle(target) });
                return;
            }
            base.WndProc(ref message);
        }

        private void RefreshWindows()
        {
            var previous = windows.SelectedItem as TargetWindow;
            uint ownProcessId;
            GetWindowThreadProcessId(Handle, out ownProcessId);
            var candidates = new List<TargetWindow>();
            var completed = EnumWindows(delegate(IntPtr target, IntPtr unused) {
                uint processId, dpi;
                Rectangle bounds;
                if (!ReadClient(target, out bounds, out processId, out dpi) || processId == ownProcessId) return true;
                var title = ReadTitle(target);
                if (!String.IsNullOrWhiteSpace(title))
                    candidates.Add(new TargetWindow { Handle = target, ProcessId = processId, Title = title });
                return true;
            }, IntPtr.Zero);
            windows.BeginUpdate();
            try
            {
                windows.Items.Clear();
                windows.Items.AddRange(candidates.ToArray());
                if (windows.Items.Count > 0)
                {
                    var index = previous == null ? -1 : candidates.FindIndex(candidate =>
                        candidate.Handle == previous.Handle && candidate.ProcessId == previous.ProcessId);
                    windows.SelectedIndex = Math.Max(0, index);
                }
            }
            finally { windows.EndUpdate(); }
            status.Text = !completed ? "無法列出目前的視窗，請重新整理。"
                : candidates.Count == 0 ? "沒有可選擇的視窗。請開啟牌桌後重新整理。" : String.Empty;
        }

        private void StopActivation()
        {
            if (activation == null) return;
            activation.Stop();
            activation.Dispose();
            activation = null;
        }

        private void SelectTarget(TargetWindow selected)
        {
            if (selected == null || activation != null) return;
            var target = selected.Handle;
            Rectangle bounds;
            uint pid, dpi;
            if (target == Handle || !ReadClient(target, out bounds, out pid, out dpi) ||
                pid != selected.ProcessId || ReadTitle(target) != selected.Title)
            {
                status.Text = "選定的視窗已變更或不可見。請重新整理後再選。";
                return;
            }
            if (!Screen.FromRectangle(bounds).Bounds.Contains(bounds))
            {
                status.Text = "請把選定的視窗移到同一台螢幕，再選擇並框選。";
                return;
            }
            if (GetForegroundWindow() == target)
            {
                ConfirmAndCrop(selected, bounds, dpi);
                return;
            }
            SetForegroundWindow(target);
            choose.Enabled = false;
            var attempts = 0;
            activation = new Timer { Interval = 25 };
            activation.Tick += delegate {
                var foreground = GetForegroundWindow() == target;
                if (!foreground && ++attempts < 10) return;
                StopActivation();
                choose.Enabled = windows.SelectedItem != null;
                if (foreground) ConfirmAndCrop(selected, bounds, dpi);
                else status.Text = "無法切到選定的視窗。請確認視窗已開啟，再選一次。";
            };
            activation.Start();
        }

        private void ConfirmAndCrop(TargetWindow selected, Rectangle bounds, uint dpi)
        {
            var target = selected.Handle;
            Rectangle beforeCrop;
            uint currentPid, currentDpi;
            if (GetForegroundWindow() != target || !ReadClient(target, out beforeCrop, out currentPid, out currentDpi) ||
                currentPid != selected.ProcessId || currentDpi != dpi || beforeCrop != bounds || ReadTitle(target) != selected.Title)
            {
                status.Text = "牌桌位置或大小已改變，請重新選擇。";
                return;
            }
            Hide();
            using (var selector = new RegionSelector(bounds))
            {
                if (selector.ShowDialog() == DialogResult.OK)
                {
                    Rectangle current;
                    if (ReadClient(target, out current, out currentPid, out currentDpi) &&
                        selected.ProcessId == currentPid && dpi == currentDpi && bounds == current && ReadTitle(target) == selected.Title)
                    {
                        Result = new PickedTarget { handle = target.ToInt64(), processId = currentPid, dpi = dpi,
                            client = bounds, region = selector.SelectionBounds };
                        DialogResult = DialogResult.OK;
                        Close();
                        if (GetForegroundWindow() != target) SetForegroundWindow(target);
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
            var finishedDrag = dragging && args.Button == MouseButtons.Left;
            if (finishedDrag)
            {
                UpdateRegion(args.Location);
                dragging = false;
                Capture = false;
            }
            base.OnMouseUp(args);
            if (finishedDrag) TryConfirmSelection();
        }

        private bool TryConfirmSelection()
        {
            var region = SelectionBounds;
            if (dragging || region.Width < 32 || region.Height < 32 || (long)region.Width * region.Height > 4200000)
                return false;
            DialogResult = DialogResult.OK;
            return true;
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
                if (!TryConfirmSelection()) System.Media.SystemSounds.Beep.Play();
                return true;
            }
            return base.ProcessCmdKey(ref message, keyData);
        }
    }
}
