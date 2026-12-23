# Sets the display of a GitHub test machine to 1920x1080 at the given scale. Never touches anyone's own PC.
param([int]$Percent = 150)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'This changes the display settings, so it only runs on GitHub test machines.' }
Add-Type @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

public static class Display {
  [DllImport("user32.dll")] static extern int GetDisplayConfigBufferSizes(uint flags, out uint paths, out uint modes);
  [DllImport("user32.dll")] static extern int QueryDisplayConfig(uint flags, ref uint paths, byte[] pathData, ref uint modes, byte[] modeData, IntPtr topology);
  [DllImport("user32.dll")] static extern int DisplayConfigGetDeviceInfo(byte[] packet);
  [DllImport("user32.dll")] static extern int DisplayConfigSetDeviceInfo(byte[] packet);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool EnumDisplaySettingsW(string device, int mode, byte[] devMode);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int ChangeDisplaySettingsW(byte[] devMode, int flags);
  static readonly int[] Steps = { 100, 125, 150, 175, 200, 225, 250, 300, 350, 400, 450, 500 };

  static void Check(int code, string what) { if (code != 0) throw new Win32Exception(code, what + " failed: " + code); }
  static void Put(byte[] packet, int at, int value) { BitConverter.GetBytes(value).CopyTo(packet, at); }

  // DEVMODEW: size at 68, fields at 72, width at 172, height at 176.
  public static string Resize(int width, int height) {
    var mode = new byte[220];
    BitConverter.GetBytes((short)220).CopyTo(mode, 68);
    if (!EnumDisplaySettingsW(null, -1, mode)) return "no display mode";
    string before = BitConverter.ToInt32(mode, 172) + "x" + BitConverter.ToInt32(mode, 176);
    Put(mode, 72, 0x180000);
    Put(mode, 172, width);
    Put(mode, 176, height);
    return before + " -> " + width + "x" + height + ": code " + ChangeDisplaySettingsW(mode, 0);
  }

  static byte[] Packet(int type, int size) {
    uint paths, modes;
    Check(GetDisplayConfigBufferSizes(2, out paths, out modes), "display list size");
    var pathData = new byte[paths * 72];
    Check(QueryDisplayConfig(2, ref paths, pathData, ref modes, new byte[modes * 64], IntPtr.Zero), "display list");
    if (paths == 0) throw new Exception("no display");
    var packet = new byte[size];
    Put(packet, 0, type);
    Put(packet, 4, size);
    Array.Copy(pathData, 0, packet, 8, 12); // which display: adapter and source
    return packet;
  }

  // The scale is stored as steps away from the recommended one.
  public static string Scale(int percent) {
    var get = Packet(-3, 32);
    Check(DisplayConfigGetDeviceInfo(get), "reading the scale");
    int min = BitConverter.ToInt32(get, 20), max = BitConverter.ToInt32(get, 28);
    int want = min + Array.IndexOf(Steps, percent);
    if (want > max) throw new Exception(percent + "% is not offered here; the most is " + Steps[max - min] + "%");
    var set = Packet(-4, 24);
    Put(set, 20, want);
    Check(DisplayConfigSetDeviceInfo(set), "setting the scale");
    return "scale set to " + percent + "%";
  }
}
'@
[Display]::Resize(1920, 1080)
Start-Sleep -Seconds 2
[Display]::Scale($Percent)
Start-Sleep -Seconds 2
