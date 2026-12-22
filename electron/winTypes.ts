/**
 * C# helpers for finding a program's windows, compiled once per PowerShell host (see psHost.ts).
 * - OttoProc.Windows(root): visible, titled top-level windows of `root` and everything it started,
 *   largest first, as "pid<TAB>name<TAB>title<TAB>handle" lines. A Toolhelp snapshot plus EnumWindows takes a few
 *   milliseconds; the old Get-CimInstance walk took 5-10 s on a busy PC.
 * - OttoProc.PickWin(pid, handle): the window input and screenshots go to: that handle, or without
 *   one the largest window of `pid` (falls back to MainWindowHandle).
 * - OttoProc.MatchDpi(handle): work in the window's own coordinates on a scaled display.
 */
export const PROC_TYPES = `if (-not ('OttoProc' -as [type])) { Add-Type @"
using System; using System.Collections.Generic; using System.Diagnostics; using System.Runtime.InteropServices; using System.Text;
public static class OttoProc {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct PE { public uint dwSize, cntUsage, th32ProcessID; public IntPtr th32DefaultHeapID; public uint th32ModuleID, cntThreads, th32ParentProcessID; public int pcPriClassBase; public uint dwFlags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile; }
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateToolhelp32Snapshot(uint f, uint p);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32FirstW(IntPtr h, ref PE e);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32NextW(IntPtr h, ref PE e);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [StructLayout(LayoutKind.Sequential)] struct WR { public int L, T, R, B; }
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out WR r);
  [DllImport("user32.dll")] static extern IntPtr GetWindowDpiAwarenessContext(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  public static HashSet<int> Tree(int root) {
    var kids = new Dictionary<int, List<int>>();
    IntPtr snap = CreateToolhelp32Snapshot(2, 0);
    if (snap != new IntPtr(-1)) {
      PE e = new PE(); e.dwSize = (uint)Marshal.SizeOf(typeof(PE));
      if (Process32FirstW(snap, ref e)) {
        do {
          int par = (int)e.th32ParentProcessID, id = (int)e.th32ProcessID;
          if (id != par) { if (!kids.ContainsKey(par)) kids[par] = new List<int>(); kids[par].Add(id); }
        } while (Process32NextW(snap, ref e));
      }
      CloseHandle(snap);
    }
    var seen = new HashSet<int>(); var q = new Queue<int>(); q.Enqueue(root); seen.Add(root);
    while (q.Count > 0) { int p = q.Dequeue(); List<int> c; if (kids.TryGetValue(p, out c)) foreach (int k in c) if (seen.Add(k)) q.Enqueue(k); }
    return seen;
  }
  static long Area(IntPtr h) { WR r; GetWindowRect(h, out r); return (long)(r.R - r.L) * (r.B - r.T); }
  public static IntPtr MatchDpi(IntPtr h) { try { return SetThreadDpiAwarenessContext(GetWindowDpiAwarenessContext(h)); } catch { return IntPtr.Zero; } }
  public static void SetDpi(IntPtr c) { try { if (c != IntPtr.Zero) SetThreadDpiAwarenessContext(c); } catch { } }
  static List<KeyValuePair<IntPtr, int>> Tops(HashSet<int> pids) {
    var found = new List<KeyValuePair<IntPtr, int>>();
    EnumWindows(delegate (IntPtr h, IntPtr l) {
      if (!IsWindowVisible(h)) return true;
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (!pids.Contains((int)pid)) return true;
      var t = new StringBuilder(2); if (GetWindowTextW(h, t, 2) == 0) return true;
      found.Add(new KeyValuePair<IntPtr, int>(h, (int)pid)); return true;
    }, IntPtr.Zero);
    found.Sort(delegate (KeyValuePair<IntPtr, int> a, KeyValuePair<IntPtr, int> b) { return Area(b.Key).CompareTo(Area(a.Key)); });
    return found;
  }
  public static string Windows(int root) {
    var sb = new StringBuilder();
    foreach (var w in Tops(Tree(root))) {
      var t = new StringBuilder(512); GetWindowTextW(w.Key, t, 512);
      string name = ""; try { name = Process.GetProcessById(w.Value).ProcessName; } catch { }
      sb.Append(w.Value).Append('\\t').Append(name).Append('\\t').Append(t.ToString().Replace('\\t', ' ')).Append('\\t').Append(w.Key.ToInt64()).Append('\\n');
    }
    return sb.ToString();
  }
  public static IntPtr PickWin(int pid, long handle) {
    if (handle != 0) {
      IntPtr h = new IntPtr(handle); uint owner; GetWindowThreadProcessId(h, out owner);
      return IsWindowVisible(h) && Tree(pid).Contains((int)owner) ? h : IntPtr.Zero;
    }
    var only = new HashSet<int>(); only.Add(pid);
    var tops = Tops(only);
    if (tops.Count > 0) return tops[0].Key;
    try { return Process.GetProcessById(pid).MainWindowHandle; } catch { return IntPtr.Zero; }
  }
}
"@
}`;
