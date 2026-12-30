// Films the windows of one Windows app, and nothing else on the screen: every window is asked to draw itself
// (PrintWindow), so notifications and other apps are never in it, not even when they lie on top. win_camera.mjs compiles
// it with the C# compiler that is part of Windows and talks to it like to mac_camera.swift: one JSON command per line on
// stdin, one JSON answer per line on stdout. Everything ends when stdin closes. Argument: the ffmpeg to use.
//   {"cmd":"check"}                                -> {"ok":true}   is there a desktop to film (not locked, not a service)?
//   {"cmd":"look","app":{"window":"0x…"}}          -> {"ok":true,"rect":{x,y,w,h},"outer":{…},"screen":{…},"windows":[{…},…]}
//   {"cmd":"start","app":{…},"rect":{…},"file":…}  -> {"ok":true,"start":<ms of the first frame>}
//   {"cmd":"shot","app":{…},"rect":{…},"file":…}   -> {"ok":true}
//   {"cmd":"stop"}                                 -> {"ok":true}
// Positions are real screen pixels. rect: the window as one sees it; outer: with the invisible border Windows adds to it.
// Written for C# 5, the newest version that compiler knows.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

static class Win {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] public struct CURSORINFO { public int Size, Flags; public IntPtr Cursor; public POINT At; }
  [StructLayout(LayoutKind.Sequential)] public struct ICONINFO { public bool Icon; public int X, Y; public IntPtr Mask, Color; }
  [StructLayout(LayoutKind.Sequential)] public struct MONITORINFO { public int Size; public RECT All, Work; public int Flags; }
  [StructLayout(LayoutKind.Sequential)] public struct BITMAPINFO { public int Size, Width, Height; public short Planes, Bits; public int Compression, ImageSize, XPels, YPels, Used, Important, Color; }
  public delegate bool EnumProc(IntPtr w, IntPtr arg);
  [DllImport("user32")] public static extern bool EnumWindows(EnumProc f, IntPtr arg);
  [DllImport("user32")] public static extern bool IsWindow(IntPtr w);
  [DllImport("user32")] public static extern IntPtr GetDesktopWindow();
  [DllImport("user32")] public static extern IntPtr GetShellWindow();
  [DllImport("user32")] public static extern bool IsWindowVisible(IntPtr w);
  [DllImport("user32")] public static extern bool IsIconic(IntPtr w);
  [DllImport("user32")] public static extern bool IsHungAppWindow(IntPtr w);
  [DllImport("user32")] public static extern int GetWindowThreadProcessId(IntPtr w, out int pid);
  [DllImport("user32")] public static extern bool GetWindowRect(IntPtr w, out RECT r);
  [DllImport("user32", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr w, StringBuilder s, int max);
  [DllImport("user32")] public static extern int GetWindowLong(IntPtr w, int i);
  [DllImport("user32")] public static extern bool PrintWindow(IntPtr w, IntPtr dc, int flags);
  [DllImport("user32")] public static extern IntPtr MonitorFromWindow(IntPtr w, int flags);
  [DllImport("user32")] public static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO i);
  [DllImport("user32")] public static extern bool GetCursorInfo(ref CURSORINFO i);
  [DllImport("user32")] public static extern bool GetIconInfo(IntPtr icon, out ICONINFO i);
  [DllImport("user32")] public static extern bool DrawIconEx(IntPtr dc, int x, int y, IntPtr icon, int w, int h, int step, IntPtr brush, int flags);
  [DllImport("user32")] public static extern bool SetProcessDPIAware();
  [DllImport("user32")] public static extern bool SetProcessDpiAwarenessContext(IntPtr c);
  [DllImport("user32", SetLastError = true)] public static extern IntPtr OpenInputDesktop(int flags, bool inherit, int access);
  [DllImport("user32")] public static extern bool CloseDesktop(IntPtr d);
  [DllImport("dwmapi")] public static extern int DwmGetWindowAttribute(IntPtr w, int what, out RECT r, int size);
  [DllImport("dwmapi")] public static extern int DwmGetWindowAttribute(IntPtr w, int what, out int v, int size);
  [DllImport("gdi32")] public static extern IntPtr CreateCompatibleDC(IntPtr dc);
  [DllImport("gdi32")] public static extern bool DeleteDC(IntPtr dc);
  [DllImport("gdi32")] public static extern IntPtr SelectObject(IntPtr dc, IntPtr o);
  [DllImport("gdi32")] public static extern bool DeleteObject(IntPtr o);
  [DllImport("gdi32")] public static extern IntPtr CreateDIBSection(IntPtr dc, ref BITMAPINFO i, int usage, out IntPtr bits, IntPtr section, int offset);
  [DllImport("gdi32")] public static extern bool BitBlt(IntPtr to, int x, int y, int w, int h, IntPtr from, int fx, int fy, int op);
  [DllImport("gdi32")] public static extern bool PatBlt(IntPtr dc, int x, int y, int w, int h, int op);
  [DllImport("gdi32")] public static extern bool GdiFlush();
  public const int COPY = 0x00CC0020, BLACK = 0x42;
}

class Failure : Exception { public Failure(string s) : base(s) { } }

/// A picture in memory that Windows can draw into.
class Canvas : IDisposable {
  public readonly IntPtr Dc, Bits; public readonly int W, H;
  readonly IntPtr bitmap, before;
  public Canvas(int w, int h) {
    W = w; H = h;
    var i = new Win.BITMAPINFO { Size = 40, Width = w, Height = -h, Planes = 1, Bits = 32 };
    Dc = Win.CreateCompatibleDC(IntPtr.Zero);
    bitmap = Win.CreateDIBSection(Dc, ref i, 0, out Bits, IntPtr.Zero, 0);
    if (bitmap == IntPtr.Zero) { Win.DeleteDC(Dc); throw new Failure("memori untuk gambar tidak cukup"); }
    before = Win.SelectObject(Dc, bitmap);
  }
  public void Dispose() { Win.SelectObject(Dc, before); Win.DeleteObject(bitmap); Win.DeleteDC(Dc); }
}

/// Which windows belong to the tested app, and what they look like.
static class App {
  static readonly DateTime born = DateTime.Now;
  static readonly HashSet<int> pids = new HashSet<int>();
  static readonly HashSet<IntPtr> single = new HashSet<IntPtr>(); // windows filmed without the rest of their process
  static readonly HashSet<string> programs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
  static readonly Dictionary<int, bool> seen = new Dictionary<int, bool>();
  static readonly object gate = new object();

  public static IntPtr Add(string id) {
    long n;
    if (id == null || !long.TryParse(id.Replace("0x", ""), System.Globalization.NumberStyles.HexNumber, null, out n)) throw new Failure("jendela tidak dikenal");
    var w = new IntPtr(n);
    int pid;
    if (!Win.IsWindow(w) || Win.GetWindowThreadProcessId(w, out pid) == 0) throw new Failure("jendela tidak ditemukan");
    if (w == Win.GetDesktopWindow() || w == Win.GetShellWindow()) throw new Failure("tes ini memakai seluruh desktop, bukan satu aplikasi");
    string program = Program(pid);
    lock (gate) {
      // Store apps all live in one process of Windows: only this window is the tested app's
      if (string.Equals(Path.GetFileName(program), "ApplicationFrameHost.exe", StringComparison.OrdinalIgnoreCase)) single.Add(w);
      else { pids.Add(pid); if (program != null) programs.Add(program); }
    }
    return w;
  }
  static string Program(int pid) { try { using (var p = Process.GetProcessById(pid)) return p.MainModule.FileName; } catch { return null; } }

  /// The app itself, or the same program started again since the tests began (never a copy the user had open).
  static bool Ours(IntPtr w) {
    int pid;
    Win.GetWindowThreadProcessId(w, out pid);
    lock (gate) {
      if (single.Contains(w) || pids.Contains(pid)) return true;
      bool again;
      if (seen.TryGetValue(pid, out again)) return again;
      try { using (var p = Process.GetProcessById(pid)) again = p.StartTime > born && programs.Contains(p.MainModule.FileName); } catch { again = false; }
      return seen[pid] = again;
    }
  }

  public static Rectangle Outer(IntPtr w) { Win.RECT r; Win.GetWindowRect(w, out r); return Rectangle.FromLTRB(r.L, r.T, r.R, r.B); }
  public static Rectangle Visible(IntPtr w) {
    Win.RECT r;
    return Win.DwmGetWindowAttribute(w, 9, out r, 16) == 0 && r.R > r.L ? Rectangle.FromLTRB(r.L, r.T, r.R, r.B) : Outer(w);
  }
  public static bool Shown(IntPtr w) {
    int cloaked;
    var name = new StringBuilder(20);
    if (Win.GetClassName(w, name, 20) > 0 && name.ToString() == "SysShadow") return false; // the shadow of a menu: black on its own
    return Win.IsWindowVisible(w) && !Win.IsIconic(w) && !(Win.DwmGetWindowAttribute(w, 14, out cloaked, 4) == 0 && cloaked != 0);
  }

  /// The app's open windows, the one on top first.
  public static List<IntPtr> Windows() {
    var list = new List<IntPtr>();
    Win.EnumWindows(delegate(IntPtr w, IntPtr _) {
      if (Shown(w) && Ours(w)) { var r = Visible(w); if (r.Width > 1 && r.Height > 1) list.Add(w); }
      return true;
    }, IntPtr.Zero);
    return list;
  }

  /// Draws the app's windows that lie in `view` as they lie there. False: nothing could be drawn, the canvas is as it was.
  public static bool Draw(Canvas to, Rectangle view, bool pointer) {
    var list = Windows().FindAll(delegate(IntPtr w) { return Visible(w).IntersectsWith(view); });
    if (list.Exists(Win.IsHungAppWindow)) return false; // it would not answer
    Win.PatBlt(to.Dc, 0, 0, to.W, to.H, Win.BLACK);
    bool drawn = false;
    for (int i = list.Count - 1; i >= 0; i--) {
      var w = list[i];
      Rectangle all = Outer(w), part = Rectangle.Intersect(Visible(w), all);
      if (part.Width < 1 || part.Height < 1) continue;
      using (var c = new Canvas(all.Width, all.Height)) {
        if (!Win.PrintWindow(w, c.Dc, 2)) continue; // 2: also what is drawn by the graphics card
        // a menu with a soft shadow (WPF): what is see-through there is printed as plain black, so its black edge is left out
        if ((Win.GetWindowLong(w, -20) & 0x80000) != 0) part = Rectangle.Intersect(part, Unshadowed(c, all));
        Win.BitBlt(to.Dc, part.X - view.X, part.Y - view.Y, part.Width, part.Height, c.Dc, part.X - all.X, part.Y - all.Y, Win.COPY);
        drawn = true;
      }
    }
    if (drawn && pointer) Pointer(to, view, list);
    Win.GdiFlush();
    return drawn;
  }
  /// The window `all` without the rows and columns at its right and bottom that are black from end to end.
  static Rectangle Unshadowed(Canvas c, Rectangle all) {
    Win.GdiFlush();
    var p = new int[c.W * c.H];
    Marshal.Copy(c.Bits, p, 0, p.Length);
    int w = c.W, h = c.H;
    while (w > 0 && Black(p, w - 1, c.W, c.H)) w--;
    while (h > 0 && Black(p, (h - 1) * c.W, 1, c.W)) h--;
    return w > 0 && h > 0 ? new Rectangle(all.X, all.Y, w, h) : all;
  }
  static bool Black(int[] p, int from, int step, int count) {
    for (int i = 0; i < count; i++) if ((p[from + i * step] & 0xffffff) != 0) return false;
    return true;
  }
  static void Pointer(Canvas to, Rectangle view, List<IntPtr> list) {
    var c = new Win.CURSORINFO { Size = Marshal.SizeOf(typeof(Win.CURSORINFO)) };
    if (!Win.GetCursorInfo(ref c) || c.Flags != 1 || !list.Exists(delegate(IntPtr w) { return Visible(w).Contains(c.At.X, c.At.Y); })) return;
    Win.ICONINFO i;
    if (!Win.GetIconInfo(c.Cursor, out i)) return;
    if (i.Mask != IntPtr.Zero) Win.DeleteObject(i.Mask);
    if (i.Color != IntPtr.Zero) Win.DeleteObject(i.Color);
    Win.DrawIconEx(to.Dc, c.At.X - i.X - view.X, c.At.Y - i.Y - view.Y, c.Cursor, 0, 0, 0, IntPtr.Zero, 3);
  }
}

/// A video of a part of the screen: raw pictures at a steady pace into ffmpeg.
class Film {
  const int Fps = 15;
  readonly Rectangle view; readonly Process ffmpeg; readonly Thread thread; readonly ManualResetEvent first = new ManualResetEvent(false);
  volatile bool ending; volatile string error; double start;

  public Film(string program, Rectangle r, string file) {
    view = new Rectangle(r.X, r.Y, Math.Max(2, r.Width / 2 * 2), Math.Max(2, r.Height / 2 * 2));
    // mpeg4: in every ffmpeg, and light; collect_mobile.py makes the final video from it
    ffmpeg = Process.Start(new ProcessStartInfo(program, "-hide_banner -loglevel quiet -y -f rawvideo -pix_fmt bgr0 -s " + view.Width + "x" + view.Height + " -r " + Fps + " -i - -c:v mpeg4 -q:v 2 -g 60 \"" + file + "\"") { UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true });
    thread = new Thread(Run) { IsBackground = true };
  }

  /// Wall-clock ms of the first frame.
  public double Start() {
    thread.Start();
    if (!first.WaitOne(5000)) error = error ?? "tidak ada gambar dari jendela aplikasi";
    if (error != null) { Stop(); throw new Failure(error); }
    return start;
  }

  void Run() {
    try {
      using (var c = new Canvas(view.Width, view.Height)) {
        var frame = new byte[view.Width * view.Height * 4];
        var pipe = ffmpeg.StandardInput.BaseStream;
        while (!App.Draw(c, view, true)) { if (ending) return; Thread.Sleep(50); }
        start = (DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds;
        var clock = Stopwatch.StartNew();
        Marshal.Copy(c.Bits, frame, 0, frame.Length);
        first.Set();
        for (long n = 0; ;) { // n: frames written; a slow moment repeats the picture, so the video keeps the time
          for (long due = clock.ElapsedMilliseconds * Fps / 1000; n <= due; n++) pipe.Write(frame, 0, frame.Length);
          if (ending) return;
          int rest = (int)(n * 1000 / Fps - clock.ElapsedMilliseconds);
          if (rest > 0) Thread.Sleep(rest);
          App.Draw(c, view, true); // false: the app is closed or busy, the last picture stays
          Marshal.Copy(c.Bits, frame, 0, frame.Length);
        }
      }
    } catch (Exception e) { error = e.Message; }
  }

  public void Stop() {
    ending = true;
    if (thread.IsAlive && !thread.Join(5000)) error = error ?? "aplikasi tidak menjawab";
    try { ffmpeg.StandardInput.Close(); } catch { }
    if (!ffmpeg.WaitForExit(15000)) { ffmpeg.Kill(); error = error ?? "ffmpeg tidak selesai"; }
    else if (ffmpeg.ExitCode != 0) error = error ?? "ffmpeg gagal menulis video";
  }
  public string Error { get { return error; } }
}

static class Camera {
  static Film film;

  static Dictionary<string, object> Rect(Rectangle r) { return new Dictionary<string, object> { { "x", r.X }, { "y", r.Y }, { "w", r.Width }, { "h", r.Height } }; }
  static Rectangle Rect(object o) {
    var d = o as Dictionary<string, object>;
    if (d == null) throw new Failure("perintah tidak lengkap");
    Func<string, int> n = delegate(string k) { return (int)Math.Round(Convert.ToDouble(d[k])); };
    return new Rectangle(n("x"), n("y"), n("w"), n("h"));
  }
  static object Get(object o, string k) { var d = o as Dictionary<string, object>; object v; return d != null && d.TryGetValue(k, out v) ? v : null; }
  static void End() { var f = film; film = null; if (f == null) return; f.Stop(); if (f.Error != null) throw new Failure(f.Error); }

  static Dictionary<string, object> Run(Dictionary<string, object> c, string ffmpeg) {
    var answer = new Dictionary<string, object>();
    var cmd = Get(c, "cmd") as string;
    if (cmd == "check") {
      var d = Win.OpenInputDesktop(0, false, 1); // 1: read; refused while the lock screen or an administrator's question is up
      if (d == IntPtr.Zero || Process.GetCurrentProcess().SessionId == 0) throw new Failure("layar");
      Win.CloseDesktop(d);
      return answer;
    }
    if (cmd == "stop") { End(); return answer; }
    if (cmd != "look" && cmd != "start" && cmd != "shot") throw new Failure("perintah tidak dikenal");
    var w = App.Add(Get(Get(c, "app"), "window") as string);
    if (cmd == "look") {
      if (!App.Shown(w)) throw new Failure("jendela tidak terlihat");
      var m = new Win.MONITORINFO { Size = Marshal.SizeOf(typeof(Win.MONITORINFO)) };
      Win.GetMonitorInfo(Win.MonitorFromWindow(w, 2), ref m);
      var all = new List<object>();
      foreach (var x in App.Windows()) all.Add(Rect(App.Visible(x)));
      answer["rect"] = Rect(App.Visible(w)); answer["outer"] = Rect(App.Outer(w)); answer["windows"] = all;
      answer["screen"] = Rect(Rectangle.FromLTRB(m.All.L, m.All.T, m.All.R, m.All.B));
      return answer;
    }
    var view = Rect(Get(c, "rect"));
    var file = Get(c, "file") as string;
    if (file == null || view.Width < 1 || view.Height < 1) throw new Failure("perintah tidak lengkap");
    if (cmd == "shot") {
      using (var p = new Canvas(view.Width, view.Height)) {
        if (!App.Draw(p, view, false)) throw new Failure("jendela tidak bisa digambar");
        using (var b = new Bitmap(p.W, p.H, p.W * 4, PixelFormat.Format32bppRgb, p.Bits)) b.Save(file, ImageFormat.Png);
      }
      return answer;
    }
    try { End(); } catch (Failure) { }
    var f = new Film(ffmpeg, view, file);
    answer["start"] = f.Start();
    film = f;
    return answer;
  }

  static void Main(string[] args) {
    try { if (!Win.SetProcessDpiAwarenessContext(new IntPtr(-4))) Win.SetProcessDPIAware(); } catch (EntryPointNotFoundException) { Win.SetProcessDPIAware(); }
    var json = new JavaScriptSerializer();
    var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
    var output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true, NewLine = "\n" };
    for (string line; (line = input.ReadLine()) != null;) {
      Dictionary<string, object> answer;
      try { answer = Run(json.Deserialize<Dictionary<string, object>>(line), args.Length > 0 ? args[0] : "ffmpeg"); answer["ok"] = true; }
      catch (Exception e) { answer = new Dictionary<string, object> { { "ok", false }, { "error", e.Message } }; }
      output.WriteLine(json.Serialize(answer));
    }
    try { End(); } catch (Failure) { }
  }
}
