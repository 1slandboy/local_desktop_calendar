# Small Win32 helper for window tests and guarded captures. One action per call; prints JSON when it has a result.
param(
  [Parameter(Mandatory)][string]$Action,
  [int]$ProcId = 0, [string]$Title = '', [long]$Hwnd = 0, [long]$FormHwnd = 0,
  [int]$X = 0, [int]$Y = 0, [int]$W = 0, [int]$H = 0,
  [string]$Out = '', [string]$Mode = 'resize', [double]$Seconds = 3
)
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text; using System.Diagnostics;
public class W {
  public delegate bool EP(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool EnumWindows(EP e, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, int dx, int dy, uint d, UIntPtr e);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int i);
  [DllImport("user32.dll", EntryPoint = "GetClassLongPtrW")] public static extern IntPtr GetClassLongPtr(IntPtr h, int i);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] public static extern IntPtr GetWLP(IntPtr h, int i);
  public static string Brushes(IntPtr top) {
    var sb = new StringBuilder("["); bool first = true;
    Action<IntPtr> one = (hw) => { var cls = new StringBuilder(64); GetClassName(hw, cls, 64); if (!first) sb.Append(","); first = false; sb.Append("{\"class\":\"" + cls + "\",\"brush\":\"" + GetClassLongPtr(hw, -10).ToInt64().ToString("x") + "\",\"style\":\"" + GetWLP(hw, -16).ToInt64().ToString("x") + "\",\"ex\":\"" + GetWLP(hw, -20).ToInt64().ToString("x") + "\"}"); };
    one(top); EnumChildWindows(top, (c, x) => { one(c); return true; }, IntPtr.Zero); sb.Append("]"); return sb.ToString();
  }
  [DllImport("user32.dll")] public static extern IntPtr GetDC(IntPtr h);
  [DllImport("user32.dll")] public static extern int ReleaseDC(IntPtr h, IntPtr dc);
  [DllImport("gdi32.dll")] public static extern uint GetPixel(IntPtr dc, int x, int y);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] public static extern IntPtr GetWindowLongPtr(IntPtr h, int i);
  [DllImport("user32.dll")] public static extern bool SystemParametersInfo(uint a, uint b, out RECT r, uint c);
  // Any top-level window of the process with this title, visible or not.
  public static long AnyByPid(uint pid, string title) {
    long found = 0;
    EnumWindows((h, x) => { uint p; GetWindowThreadProcessId(h, out p); if (p != pid) return true; var s = new StringBuilder(128); GetWindowText(h, s, 128); if (s.ToString() == title) { found = h.ToInt64(); return false; } return true; }, IntPtr.Zero);
    return found;
  }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int cx, int cy, uint f);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool IsHungAppWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref POINT p);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr h, EP e, IntPtr l);
  [DllImport("user32.dll")] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  // Window rect, client rect (screen coordinates) and every child window (class + rect), all in physical pixels.
  public static string Rects(IntPtr h) {
    RECT w; GetWindowRect(h, out w); RECT c; GetClientRect(h, out c); POINT p = new POINT(); ClientToScreen(h, ref p);
    var sb = new StringBuilder();
    sb.Append("{\"window\":[" + w.L + "," + w.T + "," + (w.R - w.L) + "," + (w.B - w.T) + "],\"client\":[" + p.X + "," + p.Y + "," + c.R + "," + c.B + "],\"children\":[");
    bool first = true;
    EnumChildWindows(h, (ch, x) => { RECT r; GetWindowRect(ch, out r); var cls = new StringBuilder(64); GetClassName(ch, cls, 64); if (!first) sb.Append(","); first = false; sb.Append("{\"class\":\"" + cls + "\",\"rect\":[" + r.L + "," + r.T + "," + (r.R - r.L) + "," + (r.B - r.T) + "]}"); return true; }, IntPtr.Zero);
    sb.Append("]}");
    return sb.ToString();
  }
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int val, int size);
  [DllImport("user32.dll")] public static extern void SwitchToThisWindow(IntPtr h, bool alt);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  // A synthetic Alt tap lets this process call SetForegroundWindow (Windows' focus-steal rule). The tap is
  // skipped when the target is already in front: an Alt tap sent to a window that is already active makes it
  // enter the menu-key modal loop and freeze its UI thread. Escape leaves menu mode if it was entered.
  public static void Activate(IntPtr h) {
    if (GetForegroundWindow() == h) return;
    keybd_event(0x12, 0, 0, UIntPtr.Zero); keybd_event(0x12, 0, 2, UIntPtr.Zero);
    keybd_event(0x1B, 0, 0, UIntPtr.Zero); keybd_event(0x1B, 0, 2, UIntPtr.Zero);
    SetForegroundWindow(h);
  }
  public static List<long> ByPid(uint pid) {
    var l = new List<long>();
    EnumWindows((h, x) => { uint p; GetWindowThreadProcessId(h, out p); if (p == pid && IsWindowVisible(h)) { RECT r; GetWindowRect(h, out r); if (r.R - r.L > 300) l.Add(h.ToInt64()); } return true; }, IntPtr.Zero);
    return l;
  }
  // Windows that are visible, not cloaked, intersect the rectangle and sit ABOVE the backdrop in z-order
  // (EnumWindows runs top to bottom). Only the widget itself is allowed. Anything else would end up in a capture.
  public static List<string> Intruders(int x, int y, int w, int h, long widget, long form) {
    var bad = new List<string>(); bool reachedForm = false;
    EnumWindows((hw, l) => {
      if (reachedForm) return false;
      long id = hw.ToInt64();
      if (id == form) { reachedForm = true; return false; }
      if (id == widget || !IsWindowVisible(hw)) return true;
      int cloaked; DwmGetWindowAttribute(hw, 14, out cloaked, 4); if (cloaked != 0) return true;
      RECT r; GetWindowRect(hw, out r);
      if (r.R <= x || r.L >= x + w || r.B <= y || r.T >= y + h || r.R - r.L <= 0 || r.B - r.T <= 0) return true;
      var t = new StringBuilder(64); GetWindowText(hw, t, 64);
      bad.Add(id + ":" + t.ToString());
      return true;
    }, IntPtr.Zero);
    if (!reachedForm) bad.Add("backdrop-not-found-in-z-order");
    return bad;
  }
  public static long ByTitle(string t) {
    long found = 0;
    EnumWindows((h, x) => { var s = new StringBuilder(128); GetWindowText(h, s, 128); if (s.ToString() == t && IsWindowVisible(h)) { found = h.ToInt64(); return false; } return true; }, IntPtr.Zero);
    return found;
  }
  // Resizes the window in a tight loop (cross-process, so each call is handled synchronously by the app) and logs, per
  // call: the epoch time, the window size, the size of every child window, and the colours of one pixel just inside the
  // right edge and one just inside the bottom edge (read from the screen, never saved). A "gray" pixel means a gap
  // where neither the page nor the glass is showing.
  public static string ResizeProbe(IntPtr h, double seconds, double scale, bool resizeOnlyWidth, bool drag) {
    var sb = new StringBuilder("["); var sw = Stopwatch.StartNew(); long epoch0 = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); bool first = true;
    IntPtr dc = GetDC(IntPtr.Zero); RECT r0; GetWindowRect(h, out r0);
    int wMin = (int)(980 * scale), wMax = (int)(1400 * scale), hMin = (int)(540 * scale), hMax = (int)(800 * scale);
    // anchored so the largest size still fits on screen (pixels off screen cannot be read)
    int x0 = Math.Max(0, GetSystemMetrics(0) - wMax - 10), y0 = Math.Max(0, GetSystemMetrics(1) - hMax - 60);
    int grabX = 0, grabY = 0, baseW = 0;
    if (drag) {
      SetWindowPos(h, IntPtr.Zero, x0, y0, (int)(1200 * scale), (int)(660 * scale), 0x0004 | 0x0010);
      System.Threading.Thread.Sleep(600); RECT g; GetWindowRect(h, out g); baseW = g.R - g.L; grabX = g.R - (int)(5 * scale); grabY = (g.T + g.B) / 2;
      SetCursorPos(grabX, grabY); System.Threading.Thread.Sleep(150); mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(150);
    }
    while (sw.Elapsed.TotalSeconds < seconds) {
      double t = sw.Elapsed.TotalSeconds; double f = 0.5 - 0.5 * Math.Cos(t * Math.PI * 1.2);
      int w = (int)(wMin + f * (wMax - wMin)); int hh = resizeOnlyWidth ? (r0.B - r0.T) : (int)(hMin + f * (hMax - hMin));
      if (drag) { SetCursorPos(grabX + (int)(Math.Sin(t * Math.PI * 1.2) * 280 * scale / 1.5), grabY); }
      else SetWindowPos(h, IntPtr.Zero, x0, y0, w, hh, 0x0004 | 0x0010);
      RECT r; GetWindowRect(h, out r); int ww = r.R - r.L, wh = r.B - r.T;
      uint pr = GetPixel(dc, r.R - 4, r.T + wh / 2); uint po = GetPixel(dc, r.R + 6, r.T + wh / 2); uint pe = GetPixel(dc, r.R - 1, r.T + wh / 2); uint pob = GetPixel(dc, r.L + ww / 2, r.B + 6); uint pb = GetPixel(dc, r.L + ww / 2, r.B - 4);
      int rr = (int)(pr & 255), rg = (int)((pr >> 8) & 255), rb = (int)((pr >> 16) & 255), br = (int)(pb & 255), bg = (int)((pb >> 8) & 255), bb = (int)((pb >> 16) & 255);
      int cw = 0, ch = 0, rw = 0, rh = 0; EnumChildWindows(h, (c, x) => { var cl = new StringBuilder(64); GetClassName(c, cl, 64); RECT q; GetWindowRect(c, out q); string n = cl.ToString(); if (n == "WRY_WEBVIEW") { cw = q.R - q.L; ch = q.B - q.T; } else if (n == "Chrome_RenderWidgetHostHWND") { rw = q.R - q.L; rh = q.B - q.T; } return true; }, IntPtr.Zero);
      if (!first) sb.Append(","); first = false;
      sb.Append("{\"t\":" + (epoch0 + (long)(sw.Elapsed.TotalMilliseconds)) + ",\"w\":" + ww + ",\"h\":" + wh + ",\"cw\":" + cw + ",\"ch\":" + ch + ",\"rw\":" + rw + ",\"rh\":" + rh + ",\"right\":[" + rr + "," + rg + "," + rb + "],\"edge\":[" + (pe & 255) + "," + ((pe >> 8) & 255) + "," + ((pe >> 16) & 255) + "],\"outR\":[" + (po & 255) + "," + ((po >> 8) & 255) + "," + ((po >> 16) & 255) + "],\"outB\":[" + (pob & 255) + "," + ((pob >> 8) & 255) + "," + ((pob >> 16) & 255) + "],\"bottom\":[" + br + "," + bg + "," + bb + "]}");
      System.Threading.Thread.Sleep(4);
    }
    if (drag) mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
    ReleaseDC(IntPtr.Zero, dc); sb.Append("]"); return sb.ToString();
  }
  // Watches the window for a while and logs every change of its rectangle or of the colours at four points just inside
  // its edges (top, right, bottom, left; read from the screen, never saved), with the epoch time in ms.
  public static string Watch(IntPtr h, double seconds) {
    var sb = new StringBuilder("["); var sw = Stopwatch.StartNew(); long epoch0 = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); bool first = true;
    IntPtr dc = GetDC(IntPtr.Zero); string last = "";
    while (sw.Elapsed.TotalSeconds < seconds) {
      RECT r; GetWindowRect(h, out r); int w = r.R - r.L, hh = r.B - r.T; bool vis = IsWindowVisible(h);
      uint a = GetPixel(dc, r.L + w / 2, r.T + 8), b = GetPixel(dc, r.R - 8, r.T + hh / 2), c = GetPixel(dc, r.L + w / 2, r.B - 8), d = GetPixel(dc, r.L + 8, r.T + hh / 2);
      string key = r.L + "," + r.T + "," + w + "," + hh + "," + vis + "," + a + "," + b + "," + c + "," + d;
      if (key != last) { last = key; if (!first) sb.Append(","); first = false;
        sb.Append("{\"t\":" + (epoch0 + (long)sw.Elapsed.TotalMilliseconds) + ",\"rect\":[" + r.L + "," + r.T + "," + w + "," + hh + "],\"vis\":" + (vis ? "true" : "false") + ",\"px\":[[" + (a & 255) + "," + ((a >> 8) & 255) + "," + ((a >> 16) & 255) + "],[" + (b & 255) + "," + ((b >> 8) & 255) + "," + ((b >> 16) & 255) + "],[" + (c & 255) + "," + ((c >> 8) & 255) + "," + ((c >> 16) & 255) + "],[" + (d & 255) + "," + ((d >> 8) & 255) + "," + ((d >> 16) & 255) + "]]}"); }
    }
    ReleaseDC(IntPtr.Zero, dc); sb.Append("]"); return sb.ToString();
  }
  // Samples the window rectangle and the luminance range along a row inside it, as fast as it can, with epoch ms.
  // Each sample: [t, left, top, width, height, range]. Nothing is saved: the pixels are read and dropped.
  public static string Range(IntPtr h, double seconds) {
    var sb = new StringBuilder("["); var sw = Stopwatch.StartNew(); long epoch0 = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); bool first = true;
    IntPtr dc = GetDC(IntPtr.Zero);
    while (sw.Elapsed.TotalSeconds < seconds) {
      long t = epoch0 + (long)sw.Elapsed.TotalMilliseconds; RECT r; GetWindowRect(h, out r); int w = r.R - r.L, hh = r.B - r.T;
      int lo = 255, hi = 0, y = r.T + 12;
      int stepX = Math.Max(8, (w - 120) / 9); for (int x = r.L + 60; x < r.R - 60; x += stepX) { uint c = GetPixel(dc, x, y); int l = (int)(0.299 * (c & 255) + 0.587 * ((c >> 8) & 255) + 0.114 * ((c >> 16) & 255)); if (l < lo) lo = l; if (l > hi) hi = l; }
      if (!first) sb.Append(","); first = false; sb.Append("[" + t + "," + r.L + "," + r.T + "," + w + "," + hh + "," + (hi >= lo ? hi - lo : -1) + "]");
      System.Threading.Thread.Sleep(1);
    }
    ReleaseDC(IntPtr.Zero, dc); sb.Append("]"); return sb.ToString();
  }
  /// The hidden window of the tray icon (class tray_icon_app) that belongs to a process; 0 when there is none.
  public static IntPtr TrayWindow(uint pid) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); if (p != pid) return true; var cls = new StringBuilder(64); GetClassName(h, cls, 64); if (cls.ToString() == "tray_icon_app") { found = h; return false; } return true; }, IntPtr.Zero);
    return found;
  }
  [StructLayout(LayoutKind.Sequential)] public struct LII { public uint cb; public uint t; }
  [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LII p);
  /// Milliseconds since the last real keyboard or mouse input on this desktop (scripted API calls do not count).
  public static long IdleMs() { LII l = new LII(); l.cb = 8; GetLastInputInfo(ref l); return (long)(uint)Environment.TickCount - (long)l.t; }
  /// Every change of the foreground window for a while: proof that nothing took the keyboard focus.
  public static string ForegroundWatch(double seconds) {
    var sb = new StringBuilder("["); var sw = Stopwatch.StartNew(); IntPtr last = IntPtr.Zero; bool first = true;
    while (sw.Elapsed.TotalSeconds < seconds) {
      IntPtr f = GetForegroundWindow();
      if (f != last) { last = f; if (!first) sb.Append(","); first = false; sb.Append(f.ToInt64()); }
      System.Threading.Thread.Sleep(2);
    }
    sb.Append("]"); return sb.ToString();
  }
  [StructLayout(LayoutKind.Sequential)] public struct PT { public int X, Y; }
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(PT p);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint f);
  /// What a person sees: of 25 points spread over the window, how many really show it (Windows' own hit test).
  public static int PointsShowing(IntPtr h) {
    RECT r; GetWindowRect(h, out r); int hits = 0;
    for (int i = 1; i <= 5; i++) for (int j = 1; j <= 5; j++) {
      PT p = new PT(); p.X = r.L + (r.R - r.L) * i / 6; p.Y = r.T + (r.B - r.T) * j / 6;
      IntPtr w = WindowFromPoint(p); if (w != IntPtr.Zero && GetAncestor(w, 2) == h) hits++;
    }
    return hits;
  }
  /// A real left click at a screen point, but only when the given window is what is there (never anything else).
  public static bool ClickOn(IntPtr h, int x, int y) {
    PT p = new PT(); p.X = x; p.Y = y; IntPtr w = WindowFromPoint(p);
    if (w == IntPtr.Zero || GetAncestor(w, 2) != h) return false;
    SetCursorPos(x, y); mouse_event(2, 0, 0, 0, UIntPtr.Zero); mouse_event(4, 0, 0, 0, UIntPtr.Zero); return true;
  }
  // ---- burst capture around a tray click ------------------------------------------------------------------------
  [DllImport("gdi32.dll")] public static extern IntPtr CreateCompatibleDC(IntPtr dc);
  [DllImport("gdi32.dll")] public static extern IntPtr CreateDIBSection(IntPtr dc, ref BMI bmi, uint usage, out IntPtr bits, IntPtr section, uint offset);
  [DllImport("gdi32.dll")] public static extern IntPtr SelectObject(IntPtr dc, IntPtr o);
  [DllImport("gdi32.dll")] public static extern bool StretchBlt(IntPtr dd, int dx, int dy, int dw, int dh, IntPtr sd, int sx, int sy, int sw, int sh, uint rop);
  [DllImport("gdi32.dll")] public static extern int SetStretchBltMode(IntPtr dc, int mode);
  [DllImport("gdi32.dll")] public static extern bool DeleteDC(IntPtr dc);
  [DllImport("gdi32.dll")] public static extern bool DeleteObject(IntPtr o);
  [StructLayout(LayoutKind.Sequential)] public struct BMI { public uint size; public int width, height; public ushort planes, bits; public uint compression, sizeImage; public int xppm, yppm; public uint used, important; }
  public static List<byte[]> Frames = new List<byte[]>(); public static List<long> Times = new List<long>(); public static int FrameW, FrameH;
  /// Grabs the rectangle (shrunk by `scale`) as fast as the screen allows, and clicks the tray icon after 150 ms.
  public static void Burst(int x, int y, int w, int h, int scale, double seconds, IntPtr tray) {
    Frames.Clear(); Times.Clear(); FrameW = w / scale; FrameH = h / scale;
    IntPtr screen = GetDC(IntPtr.Zero), mem = CreateCompatibleDC(screen), bits;
    BMI bmi = new BMI(); bmi.size = 40; bmi.width = FrameW; bmi.height = -FrameH; bmi.planes = 1; bmi.bits = 32;
    IntPtr dib = CreateDIBSection(mem, ref bmi, 0, out bits, IntPtr.Zero, 0); IntPtr old = SelectObject(mem, dib);
    SetStretchBltMode(mem, 3); var sw = Stopwatch.StartNew(); bool clicked = false;
    while (sw.Elapsed.TotalSeconds < seconds) {
      if (!clicked && sw.ElapsedMilliseconds >= 150) { PostMessage(tray, 6002, IntPtr.Zero, (IntPtr)0x202); clicked = true; }
      long t = sw.ElapsedMilliseconds; StretchBlt(mem, 0, 0, FrameW, FrameH, screen, x, y, w, h, 0x00CC0020);
      var frame = new byte[FrameW * FrameH * 4]; Marshal.Copy(bits, frame, 0, frame.Length); Frames.Add(frame); Times.Add(t);
      System.Threading.Thread.Sleep(3);
    }
    SelectObject(mem, old); DeleteObject(dib); DeleteDC(mem); ReleaseDC(IntPtr.Zero, screen);
  }
  /// Every frame as a mix of the two settled pictures, background + level * (window - background). `off` is how far
  /// the frame is from any such mix: large for a stale view, a wrong view, an unblurred panel or a flash.
  public static string Fit(bool appearing) {
    byte[] first = Frames[0], last = Frames[Frames.Count - 1];
    byte[] back = appearing ? first : last, win = appearing ? last : first;
    double rr = 0; for (int i = 0; i < back.Length; i++) { if (i % 4 == 3) continue; double d = win[i] - back[i]; rr += d * d; }
    var sb = new StringBuilder("{\"contrast\":" + Math.Sqrt(rr / (back.Length * 3 / 4)).ToString("F1", System.Globalization.CultureInfo.InvariantCulture) + ",\"frames\":[");
    for (int f = 0; f < Frames.Count; f++) {
      byte[] c = Frames[f]; double dot = 0;
      for (int i = 0; i < c.Length; i++) { if (i % 4 == 3) continue; dot += (double)(c[i] - back[i]) * (win[i] - back[i]); }
      double a = rr > 0 ? dot / rr : 0, err = 0; int far = 0;
      for (int i = 0; i < c.Length; i++) { if (i % 4 == 3) continue; double d = c[i] - (back[i] + a * (win[i] - back[i])); err += d * d; if (Math.Abs(d) > 30) far++; }
      var inv = System.Globalization.CultureInfo.InvariantCulture;
      sb.Append((f > 0 ? "," : "") + "[" + Times[f] + "," + a.ToString("F3", inv) + "," + Math.Sqrt(err / (c.Length * 3 / 4)).ToString("F1", inv) + "," + (100.0 * far / (c.Length * 3 / 4)).ToString("F2", inv) + "]");
    }
    return sb.Append("]}").ToString();
  }
  [DllImport("user32.dll", SetLastError = true)] public static extern IntPtr SendMessageTimeout(IntPtr h, uint m, IntPtr w, IntPtr l, uint flags, uint timeout, out IntPtr result);
  [DllImport("user32.dll")] public static extern bool GetLayeredWindowAttributes(IntPtr h, out uint key, out byte alpha, out uint flags);
  public static int Alpha(IntPtr h) { uint k, f; byte a; return GetLayeredWindowAttributes(h, out k, out a, out f) ? a : 255; }
  static bool Answers(IntPtr h) { IntPtr r; return SendMessageTimeout(h, 0, IntPtr.Zero, IntPtr.Zero, 0x0002, 1000, out r) != IntPtr.Zero; }
  /// Many tray clicks with random gaps (most of them shorter than a fade). After every click the window must still
  /// answer a message within 1 s. Stops at the first time it does not.
  public static string TrayStress(IntPtr app, IntPtr tray, int count, int seed) {
    var rnd = new Random(seed); var sw = new Stopwatch(); long worst = 0; int sent = 0; bool hung = false;
    for (int i = 0; i < count && !hung; i++) {
      PostMessage(tray, 6002, IntPtr.Zero, (IntPtr)0x202); sent++;
      int kind = rnd.Next(100); int gap = kind < 25 ? rnd.Next(0, 15) : kind < 70 ? rnd.Next(15, 150) : kind < 93 ? rnd.Next(150, 450) : rnd.Next(450, 900);
      var g = Stopwatch.StartNew();
      do { sw.Restart(); if (!Answers(app)) { hung = true; break; } worst = Math.Max(worst, sw.ElapsedMilliseconds); System.Threading.Thread.Sleep((int)Math.Min(20, Math.Max(0, gap - g.ElapsedMilliseconds))); } while (g.ElapsedMilliseconds < gap);
    }
    return "{\"sent\":" + sent + ",\"hung\":" + (hung ? "true" : "false") + ",\"worstMs\":" + worst + "}";
  }
  // Moves or resizes in a tight loop, timing every SetWindowPos call.
  public static double[] Sweep(IntPtr h, string mode, double seconds, int x0, int y0, int w0, int h0) {
    var times = new List<double>(); var sw = Stopwatch.StartNew(); var step = Stopwatch.StartNew();
    while (sw.Elapsed.TotalSeconds < seconds) {
      double t = sw.Elapsed.TotalSeconds; double f = 0.5 - 0.5 * Math.Cos(t * Math.PI * 1.2);
      step.Restart();
      if (mode == "resize") SetWindowPos(h, IntPtr.Zero, x0, y0, (int)(980 + f * (1400 - 980)), (int)(540 + f * (800 - 540)), 0x0004 | 0x0010);
      else SetWindowPos(h, IntPtr.Zero, x0 + (int)(f * 220), y0 + (int)(Math.Sin(t * 2 * Math.PI * 0.8) * 60), w0, h0, 0x0004 | 0x0010 | 0x0001);
      times.Add(step.Elapsed.TotalMilliseconds);
      System.Threading.Thread.Sleep(4);
    }
    return times.ToArray();
  }
}
'@
[W]::SetProcessDPIAware() | Out-Null
$topmost = [IntPtr](-1); $notopmost = [IntPtr](-2)

switch ($Action) {
  'wait-window' {
    $deadline = (Get-Date).AddSeconds(20); $found = $null
    while ((Get-Date) -lt $deadline -and -not $found) {
      if ($Title) { $v = [W]::ByTitle($Title); if ($v) { $found = $v } }
      else { $l = [W]::ByPid([uint32]$ProcId); if ($l.Count) { $found = $l[0] } }
      if (-not $found) { Start-Sleep -Milliseconds 200 }
    }
    @{ hwnd = $found } | ConvertTo-Json -Compress
  }
  'place' { # exact rect, above the backdrop (temporarily topmost so it stays above when another window is activated)
    [W]::SetWindowPos([IntPtr]$Hwnd, $topmost, $X, $Y, $W, $H, 0x0040) | Out-Null
    [W]::Activate([IntPtr]$Hwnd)
    if ([W]::GetForegroundWindow().ToInt64() -ne $Hwnd) { [W]::SwitchToThisWindow([IntPtr]$Hwnd, $true); Start-Sleep -Milliseconds 300 }
    $fg = ([W]::GetForegroundWindow().ToInt64() -eq $Hwnd)
    $r = New-Object W+RECT; [W]::GetWindowRect([IntPtr]$Hwnd, [ref]$r) | Out-Null
    @{ rect = @($r.L, $r.T, ($r.R - $r.L), ($r.B - $r.T)); iconic = [W]::IsIconic([IntPtr]$Hwnd); isForeground = $fg } | ConvertTo-Json -Compress
  }
  'status' { $r = New-Object W+RECT; [W]::GetWindowRect([IntPtr]$Hwnd, [ref]$r) | Out-Null; @{ hung = [W]::IsHungAppWindow([IntPtr]$Hwnd); style = ('0x{0:x}' -f [W]::GetWindowLongPtr([IntPtr]$Hwnd, -16).ToInt64()); ex = ('0x{0:x}' -f [W]::GetWindowLongPtr([IntPtr]$Hwnd, -20).ToInt64()); iconic = [W]::IsIconic([IntPtr]$Hwnd); visible = [W]::IsWindowVisible([IntPtr]$Hwnd); foreground = ([W]::GetForegroundWindow().ToInt64() -eq $Hwnd); rect = @($r.L, $r.T, ($r.R - $r.L), ($r.B - $r.T)) } | ConvertTo-Json -Compress }
  'alt' { # tap Alt (and optionally Alt+Space) in the foreground window, to test menu-key handling
    [W]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero); [W]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
    @{ ok = $true } | ConvertTo-Json -Compress
  }
  'brushes' { [W]::Brushes([IntPtr]$Hwnd) }
  'pixels' { # colours along the row at mid height, from 16 px outside the right edge to 16 px inside (read, never saved)
    $r = New-Object W+RECT; [W]::GetWindowRect([IntPtr]$Hwnd, [ref]$r) | Out-Null; $dc = [W]::GetDC([IntPtr]::Zero); $y = [int](($r.T + $r.B) / 2); $o = @()
    for ($d = -16; $d -le 16; $d += 2) { $c = [W]::GetPixel($dc, $r.R + $d, $y); $o += ('{0}:{1},{2},{3}' -f $d, ($c -band 255), (($c -shr 8) -band 255), (($c -shr 16) -band 255)) }
    [void][W]::ReleaseDC([IntPtr]::Zero, $dc); @{ rect = @($r.L, $r.T, $r.R, $r.B); row = $o } | ConvertTo-Json -Compress
  }
  'interior-range' { # luminance range along the top padding row inside the window (flat/blurred glass ~ small, raw backdrop ~ large)
    $r = New-Object W+RECT; [W]::GetWindowRect([IntPtr]$Hwnd, [ref]$r) | Out-Null; $dc = [W]::GetDC([IntPtr]::Zero); $lo = 255; $hi = 0; $y = $r.T + 12
    for ($x = $r.L + 60; $x -lt $r.R - 60; $x += 6) { $c = [W]::GetPixel($dc, $x, $y); $l = [int](0.299 * ($c -band 255) + 0.587 * (($c -shr 8) -band 255) + 0.114 * (($c -shr 16) -band 255)); if ($l -lt $lo) { $lo = $l }; if ($l -gt $hi) { $hi = $l } }
    [void][W]::ReleaseDC([IntPtr]::Zero, $dc); @{ range = $hi - $lo; lo = $lo; hi = $hi; width = ($r.R - $r.L) } | ConvertTo-Json -Compress
  }
  'color-range' { # like interior-range, but the largest range of any single colour channel (blocks of similar luminance but different colour count)
    $r = New-Object W+RECT; [W]::GetWindowRect([IntPtr]$Hwnd, [ref]$r) | Out-Null; $dc = [W]::GetDC([IntPtr]::Zero); $y = $r.T + 12
    $lo = @(255, 255, 255); $hi = @(0, 0, 0); $stepX = [Math]::Max(6, [int](($r.R - $r.L - 120) / 40))
    for ($x = $r.L + 60; $x -lt $r.R - 60; $x += $stepX) { $c = [W]::GetPixel($dc, $x, $y); $v = @(($c -band 255), (($c -shr 8) -band 255), (($c -shr 16) -band 255)); for ($i = 0; $i -lt 3; $i++) { if ($v[$i] -lt $lo[$i]) { $lo[$i] = $v[$i] }; if ($v[$i] -gt $hi[$i]) { $hi[$i] = $v[$i] } } }
    [void][W]::ReleaseDC([IntPtr]::Zero, $dc); @{ range = [Math]::Max([Math]::Max($hi[0] - $lo[0], $hi[1] - $lo[1]), $hi[2] - $lo[2]); width = ($r.R - $r.L) } | ConvertTo-Json -Compress
  }
  'rects' { [W]::Rects([IntPtr]$Hwnd) }
  'find-any' { # the process's widget window even while hidden
    $deadline = (Get-Date).AddSeconds(20); $h = 0
    while ((Get-Date) -lt $deadline -and $h -eq 0) { $h = [W]::AnyByPid([uint32]$ProcId, 'Desktop Glass Calendar'); if ($h -eq 0) { Start-Sleep -Milliseconds 200 } }
    @{ hwnd = $h } | ConvertTo-Json -Compress
  }
  'close' { [W]::PostMessage([IntPtr]$Hwnd, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null; @{ ok = $true } | ConvertTo-Json -Compress }
  'hideshow' { [W]::ShowWindow([IntPtr]$Hwnd, 0) | Out-Null; [W]::ShowWindow([IntPtr]$Hwnd, 8) | Out-Null; @{ ok = $true } | ConvertTo-Json -Compress }
  'notopmost' { [W]::SetWindowPos([IntPtr]$Hwnd, $notopmost, 0, 0, 0, 0, (0x0001 -bor 0x0002 -bor 0x0010)) | Out-Null; @{ ok = $true } | ConvertTo-Json -Compress }
  'minimize' { [W]::ShowWindow([IntPtr]$Hwnd, 6) | Out-Null; @{ ok = $true } | ConvertTo-Json -Compress }
  'move' { # move without activating or resizing (what a drag does)
    [W]::SetWindowPos([IntPtr]$Hwnd, [IntPtr]::Zero, $X, $Y, 0, 0, (0x0001 -bor 0x0004 -bor 0x0010)) | Out-Null
    @{ ok = $true } | ConvertTo-Json -Compress
  }
  'env' { $r = New-Object W+RECT; [W]::SystemParametersInfo(0x30, 0, [ref]$r, 0) | Out-Null; @{ work = @($r.L, $r.T, ($r.R - $r.L), ($r.B - $r.T)); dpi = [W]::GetDpiForWindow([IntPtr]$Hwnd) } | ConvertTo-Json -Compress }
  'topmost' { # raise above everything else in the topmost group without activating
    [W]::SetWindowPos([IntPtr]$Hwnd, $topmost, 0, 0, 0, 0, (0x0001 -bor 0x0002 -bor 0x0010)) | Out-Null
    @{ ok = $true } | ConvertTo-Json -Compress
  }
  'activate' { [W]::Activate([IntPtr]$Hwnd); if ([W]::GetForegroundWindow().ToInt64() -ne $Hwnd) { [W]::SwitchToThisWindow([IntPtr]$Hwnd, $true) }; Start-Sleep -Milliseconds 400; @{ foreground = [W]::GetForegroundWindow().ToInt64(); isForeground = ([W]::GetForegroundWindow().ToInt64() -eq $Hwnd) } | ConvertTo-Json -Compress }
  'z-check' { # which windows (other than the app and the test backdrop) are above the backdrop inside the app's rectangle; nothing is captured or saved
    $r = New-Object W+RECT; [W]::GetWindowRect([IntPtr]$Hwnd, [ref]$r) | Out-Null
    $bad = [W]::Intruders($r.L - 30, $r.T - 30, ($r.R - $r.L) + 60, ($r.B - $r.T) + 60, $Hwnd, $FormHwnd)
    @{ intruders = @($bad) } | ConvertTo-Json -Compress
  }
  'capture' { # screen rectangle X,Y,W,H -> PNG, ONLY if nothing but the widget and the test backdrop is visible there
    $bad = [W]::Intruders($X, $Y, $W, $H, $Hwnd, $FormHwnd)
    if ($bad.Count -gt 0) { @{ refused = $true; intruders = @($bad) } | ConvertTo-Json -Compress; break }
    $bmp = New-Object System.Drawing.Bitmap $W, $H
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($X, $Y, 0, 0, $bmp.Size)
    $bmp.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png); $g.Dispose(); $bmp.Dispose()
    @{ saved = $Out } | ConvertTo-Json -Compress
  }
  'watch' { [W]::Watch([IntPtr]$Hwnd, $Seconds) }
  'tray-click' { # what Windows sends the app when its tray icon is left-clicked (button up): works on the release exe too
    $t = [W]::TrayWindow([uint32]$ProcId)
    if ($t -eq [IntPtr]::Zero) { @{ ok = $false } | ConvertTo-Json -Compress } else { [W]::PostMessage($t, 6002, [IntPtr]::Zero, [IntPtr]0x202) | Out-Null; @{ ok = $true } | ConvertTo-Json -Compress }
  }
  'fg-info' { # who has the keyboard focus right now: window class and process name only (never the title)
    $f = [W]::GetForegroundWindow(); $p = [uint32]0; [void][W]::GetWindowThreadProcessId($f, [ref]$p)
    $cls = New-Object System.Text.StringBuilder 64; [void][W]::GetClassName($f, $cls, 64)
    @{ hwnd = $f.ToInt64(); class = "$cls"; process = (Get-Process -Id $p -ErrorAction SilentlyContinue).ProcessName; idleMs = [W]::IdleMs() } | ConvertTo-Json -Compress
  }
  'tray-menu' { # choose a tray menu item as if clicked: -X is its command id (ids count up from 1000 in creation order)
    $t = [W]::TrayWindow([uint32]$ProcId)
    if ($t -eq [IntPtr]::Zero) { @{ ok = $false } | ConvertTo-Json -Compress } else { [W]::PostMessage($t, 0x0111, [IntPtr]$X, [IntPtr]::Zero) | Out-Null; @{ ok = $true } | ConvertTo-Json -Compress }
  }
  'idle' { @{ idleMs = [W]::IdleMs() } | ConvertTo-Json -Compress }
  'fg-watch' { [W]::ForegroundWatch($Seconds) }
  'on-screen' { # read-only: is the window shown, how much of it can be seen (25 points), and is it always-on-top
    @{ visible = [W]::IsWindowVisible([IntPtr]$Hwnd); points = [W]::PointsShowing([IntPtr]$Hwnd); topmost = (([W]::GetWindowLongPtr([IntPtr]$Hwnd, -20).ToInt64() -band 8) -ne 0); focused = ([W]::GetForegroundWindow().ToInt64() -eq $Hwnd) } | ConvertTo-Json -Compress
  }
  'click' { @{ ok = [W]::ClickOn([IntPtr]$Hwnd, $X, $Y) } | ConvertTo-Json -Compress }
  'burst' { # tray click with frames: -X -Y -W -H the window rectangle, -ProcId the app, -Mode show|hide, -Out a folder for frames
    $bad = [W]::Intruders($X, $Y, $W, $H, $Hwnd, $FormHwnd)
    if ($bad.Count -gt 0) { @{ refused = $true; intruders = @($bad) } | ConvertTo-Json -Compress; break }
    [W]::Burst($X, $Y, $W, $H, 4, $Seconds, [W]::TrayWindow([uint32]$ProcId))
    $bad = [W]::Intruders($X, $Y, $W, $H, $Hwnd, $FormHwnd)
    if ($bad.Count -gt 0) { [W]::Frames.Clear(); @{ refused = $true; intruders = @($bad) } | ConvertTo-Json -Compress; break }
    $json = [W]::Fit($Mode -eq 'show')
    if ($Out) { New-Item -ItemType Directory -Force $Out | Out-Null
      for ($i = 0; $i -lt [W]::Frames.Count; $i++) {
        $bmp = New-Object System.Drawing.Bitmap ([W]::FrameW), ([W]::FrameH), ([System.Drawing.Imaging.PixelFormat]::Format32bppRgb)
        $d = $bmp.LockBits((New-Object System.Drawing.Rectangle 0, 0, ([W]::FrameW), ([W]::FrameH)), 'WriteOnly', 'Format32bppRgb')
        [System.Runtime.InteropServices.Marshal]::Copy([W]::Frames[$i], 0, $d.Scan0, [W]::Frames[$i].Length); $bmp.UnlockBits($d)
        $bmp.Save((Join-Path $Out ('{0:d3}.png' -f $i)), [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
      }
    }
    $json
  }
  'row-colours' { # the colours of 24 points along a row inside the window (read, never saved)
    $r = New-Object W+RECT; [W]::GetWindowRect([IntPtr]$Hwnd, [ref]$r) | Out-Null; $dc = [W]::GetDC([IntPtr]::Zero); $y = $r.T + 12; $list = @()
    for ($i = 0; $i -lt 24; $i++) { $x = $r.L + 60 + [int](($r.R - $r.L - 120) * $i / 23); $c = [W]::GetPixel($dc, $x, $y); $list += @(($c -band 255), (($c -shr 8) -band 255), (($c -shr 16) -band 255)) }
    [void][W]::ReleaseDC([IntPtr]::Zero, $dc); @{ c = $list } | ConvertTo-Json -Compress
  }
  'tray-stress' { [W]::TrayStress([IntPtr]$Hwnd, [W]::TrayWindow([uint32]$ProcId), $W, $X) } # -W clicks, -X random seed
  'alpha' { @{ alpha = [W]::Alpha([IntPtr]$Hwnd) } | ConvertTo-Json -Compress }
  'range-trace' { [W]::Range([IntPtr]$Hwnd, $Seconds) }
  'resize-probe' { [W]::ResizeProbe([IntPtr]$Hwnd, $Seconds, ([W]::GetDpiForWindow([IntPtr]$Hwnd) / 96.0), ($Mode -eq 'width'), ($Mode -eq 'drag')) }
  'sweep' {
    $r = New-Object W+RECT; [W]::GetWindowRect([IntPtr]$Hwnd, [ref]$r) | Out-Null
    $t = [W]::Sweep([IntPtr]$Hwnd, $Mode, $Seconds, $r.L, $r.T, ($r.R - $r.L), ($r.B - $r.T))
    @{ calls = $t } | ConvertTo-Json -Compress -Depth 3
  }
  default { throw "unknown action $Action" }
}
