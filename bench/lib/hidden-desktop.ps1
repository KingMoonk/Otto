# Runs BENCH_COMMANDLINE on a desktop nobody sees, so window tasks leave the mouse and keyboard alone.
# Everything it started is closed with it. Output and exit code are passed through.
$ErrorActionPreference = 'Stop'
$line = $env:BENCH_COMMANDLINE
Remove-Item Env:BENCH_COMMANDLINE
Add-Type @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public static class HiddenDesktop {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct StartupInfo {
    public int cb; public string reserved, desktop, title;
    public int x, y, xSize, ySize, xChars, yChars, fill, flags;
    public short show, cbReserved2; public IntPtr reserved2, stdIn, stdOut, stdErr;
  }
  [StructLayout(LayoutKind.Sequential)] struct ProcessInfo { public IntPtr process, thread; public int pid, tid; }
  [StructLayout(LayoutKind.Sequential)]
  struct JobLimits {
    public long perProcessTime, perJobTime; public uint flags; public UIntPtr minSet, maxSet; public uint active;
    public UIntPtr affinity; public uint priority, scheduling;
    public ulong io1, io2, io3, io4, io5, io6; public UIntPtr processMemory, jobMemory, peakProcess, peakJob;
  }
  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern IntPtr CreateDesktopW(string name, IntPtr device, IntPtr mode, int flags, uint access, IntPtr security);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CreateProcessW(string app, StringBuilder line, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string dir, ref StartupInfo si, out ProcessInfo pi);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateJobObjectW(IntPtr security, IntPtr name);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref JobLimits limits, int size);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll")] static extern bool TerminateJobObject(IntPtr job, uint code);
  [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr process, uint code);
  [DllImport("kernel32.dll")] static extern uint ResumeThread(IntPtr thread);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint ms);
  [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr process, out int code);
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int which);
  [DllImport("kernel32.dll")] static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);

  static IntPtr Shared(int which) {
    IntPtr h = GetStdHandle(which);
    SetHandleInformation(h, 1, 1);
    return h;
  }

  public static int Run(string line) {
    string name = "OttoBench-" + System.Diagnostics.Process.GetCurrentProcess().Id;
    if (CreateDesktopW(name, IntPtr.Zero, IntPtr.Zero, 0, 0x10000000, IntPtr.Zero) == IntPtr.Zero) throw new Win32Exception();
    IntPtr job = CreateJobObjectW(IntPtr.Zero, IntPtr.Zero);
    var limits = new JobLimits { flags = 0x2000 }; // the job's programs end when its last handle closes
    if (!SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(limits))) throw new Win32Exception();
    var si = new StartupInfo { desktop = name, flags = 0x100, stdIn = Shared(-10), stdOut = Shared(-11), stdErr = Shared(-12) };
    si.cb = Marshal.SizeOf(si);
    ProcessInfo pi;
    // Suspended until it is in the job, so nothing it starts can be missed. No console window.
    if (!CreateProcessW(null, new StringBuilder(line), IntPtr.Zero, IntPtr.Zero, true, 0x08000004, IntPtr.Zero, null, ref si, out pi)) throw new Win32Exception();
    if (!AssignProcessToJobObject(job, pi.process)) { var e = new Win32Exception(); TerminateProcess(pi.process, 1); throw e; }
    ResumeThread(pi.thread);
    WaitForSingleObject(pi.process, 0xFFFFFFFF);
    int code;
    GetExitCodeProcess(pi.process, out code);
    TerminateJobObject(job, 1);
    return code;
  }
}
'@
exit [HiddenDesktop]::Run($line)
