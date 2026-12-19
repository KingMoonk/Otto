/**
 * C# helpers for finding a program's windows, compiled once per PowerShell host (see psHost.ts).
 * - OttoProc.Windows(root): visible, unowned, titled top-level windows of `root` and everything it
 *   started, as "pid<TAB>name<TAB>title" lines. A Toolhelp snapshot plus EnumWindows takes a few
 *   milliseconds; the old Get-CimInstance walk took 5-10 s on a busy PC.
 * - OttoProc.MainWin(pid): the window input and screenshots go to (falls back to MainWindowHandle).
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
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint c);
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
  static List<KeyValuePair<IntPtr, int>> Tops(HashSet<int> pids) {
    var found = new List<KeyValuePair<IntPtr, int>>();
    EnumWindows(delegate (IntPtr h, IntPtr l) {
      if (!IsWindowVisible(h) || GetWindow(h, 4) != IntPtr.Zero) return true;
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (!pids.Contains((int)pid)) return true;
      var t = new StringBuilder(2); if (GetWindowTextW(h, t, 2) == 0) return true;
      found.Add(new KeyValuePair<IntPtr, int>(h, (int)pid)); return true;
    }, IntPtr.Zero);
    return found;
  }
  public static string Windows(int root) {
    var sb = new StringBuilder();
    foreach (var w in Tops(Tree(root))) {
      var t = new StringBuilder(512); GetWindowTextW(w.Key, t, 512);
      string name = ""; try { name = Process.GetProcessById(w.Value).ProcessName; } catch { }
      sb.Append(w.Value).Append('\\t').Append(name).Append('\\t').Append(t.ToString().Replace('\\t', ' ')).Append('\\n');
    }
    return sb.ToString();
  }
  public static IntPtr MainWin(int pid) {
    var only = new HashSet<int>(); only.Add(pid);
    var tops = Tops(only);
    if (tops.Count > 0) return tops[0].Key;
    try { return Process.GetProcessById(pid).MainWindowHandle; } catch { return IntPtr.Zero; }
  }
}
"@
}`;
