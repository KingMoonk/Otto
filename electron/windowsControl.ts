import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runNativeOs } from './nativeHelper';
import { psSingleQuoteEscape } from './psQuote';

/** Lazy Electron `shell.openExternal` with a plain-Node fallback so packaged Otto CLI (`ELECTRON_RUN_AS_NODE=1`) never crashes on `import 'electron'`. */
async function openExternalSafe(target: string): Promise<void> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require('electron') as { shell?: { openExternal?: (url: string) => Promise<void> } } | string;
    if (electron && typeof electron === 'object' && typeof electron.shell?.openExternal === 'function') {
      await electron.shell.openExternal(target);
      return;
    }
  } catch {
    // Plain Node / packaged CLI mode: fall back to OS launcher below.
  }
  const plat = os.platform();
  if (plat === 'win32') {
    // Reject CR/LF/NUL and use PowerShell single-quoted Start-Process so URLs containing `&` or `|`
    // are never truncated or interpreted as cmd.exe command separators.
    if (/[\r\n\0]/.test(target)) return;
    const safe = psSingleQuoteEscape(target);
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', `Start-Process -FilePath '${safe}'`],
      { detached: true, stdio: 'ignore', windowsHide: true }
    );
    child.unref();
  } else if (plat === 'darwin') {
    const child = spawn('open', [target], { detached: true, stdio: 'ignore' });
    child.unref();
  } else {
    const child = spawn('xdg-open', [target], { detached: true, stdio: 'ignore' });
    child.unref();
  }
}

export const WINDOWS_CONTROL_TOOL_NAMES = new Set([
  'windows_browser_open',
  'windows_power_control',
  'windows_launch_app',
  'windows_media_volume',
  'windows_window_manage',
  'windows_system_settings',
]);

export type WindowsBrowserKind = 'default' | 'brave' | 'chrome' | 'edge' | 'firefox';

const BROWSER_CANDIDATES: Record<Exclude<WindowsBrowserKind, 'default'>, string[]> = {
  brave: [
    'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
    'C:\\Program Files (x86)\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
    path.join(process.env.LOCALAPPDATA || '', 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
  ],
  chrome: [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ],
  edge: [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ],
  firefox: [
    'C:\\Program Files\\Mozilla Firefox\\firefox.exe',
    'C:\\Program Files (x86)\\Mozilla Firefox\\firefox.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Mozilla Firefox', 'firefox.exe'),
  ],
};

export function resolveBrowserExecutable(browser: WindowsBrowserKind): string | null {
  if (browser === 'default') return null;
  const list = BROWSER_CANDIDATES[browser] || [];
  for (const candidate of list) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return null;
}

/**
 * Pure parser for YouTube initial-data HTML payloads: extracts the top real
 * non-Shorts videoId + decoded title cleanly (exported for unit tests).
 */
export function parseYouTubeVideoFromHtml(html: string): { videoId: string; title: string } | null {
  if (!html) return null;
  // Prefer structured videoRenderer blocks so we get both videoId and title accurately
  const rendererRegex =
    /"videoRenderer"\s*:\s*\{\s*"videoId"\s*:\s*"([A-Za-z0-9_-]{11})"[\s\S]{0,1200}?"title"\s*:\s*\{\s*"runs"\s*:\s*\[\s*\{\s*"text"\s*:\s*"((?:\\.|[^"\\])+)"/g;
  let m: RegExpExecArray | null;
  while ((m = rendererRegex.exec(html)) !== null) {
    const videoId = m[1];
    const rawTitle = m[2];
    let title = rawTitle;
    try {
      title = JSON.parse(`"${rawTitle}"`) as string;
    } catch {
      // keep raw
    }
    return { videoId, title };
  }

  // Fallback: simple text title shape (used on channel /videos tabs)
  const simpleRegex =
    /"videoId"\s*:\s*"([A-Za-z0-9_-]{11})"[\s\S]{0,900}?"title"\s*:\s*\{\s*"(?:simpleText|runs)"[\s\S]{0,60}?"((?:\\.|[^"\\])+)"/;
  const sm = simpleRegex.exec(html);
  if (sm) {
    let title = sm[2];
    try {
      title = JSON.parse(`"${sm[2]}"`) as string;
    } catch {
      // ignore
    }
    return { videoId: sm[1], title };
  }

  // Last resort: first 11-char videoId in payload
  const idOnly = html.match(/"videoId"\s*:\s*"([A-Za-z0-9_-]{11})"/);
  if (idOnly) {
    return { videoId: idOnly[1], title: 'YouTube Video' };
  }
  return null;
}

/**
 * Resolves a natural-language YouTube query (e.g. "Fireship latest video" or
 * "Fireship's newest youtube video") to a real `https://www.youtube.com/watch?v=...` URL.
 */
export async function resolveLatestYouTubeVideo(
  rawQuery: string
): Promise<{ url: string; title: string; resolvedDirectly: boolean }> {
  const query = rawQuery.trim();
  const wantsLatest = /\b(latest|newest|recent|last|new)\b/i.test(query);
  const fetchHeaders = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    'Accept-Language': 'en-US,en;q=0.9',
  };

  // 1. If the user asks for "<channel>'s latest/newest video", try YouTube's direct /@handle/videos tab first!
  if (wantsLatest) {
    const stripped = query
      .replace(/['’]s\b/gi, '')
      .replace(/\b(latest|newest|most recent|recent|last|new|youtube|yt|video|videos|upload|uploads|on|from|by|the|a|channel)\b/gi, ' ')
      .replace(/[^a-zA-Z0-9 _-]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (stripped.length >= 2 && stripped.length <= 36) {
      const handle = stripped.replace(/\s+/g, '');
      try {
        const res = await fetch(`https://www.youtube.com/@${encodeURIComponent(handle)}/videos`, {
          headers: fetchHeaders,
          signal: AbortSignal.timeout(5500),
        });
        if (res.ok) {
          const html = await res.text();
          const hit = parseYouTubeVideoFromHtml(html);
          if (hit) {
            return {
              url: `https://www.youtube.com/watch?v=${hit.videoId}`,
              title: hit.title,
              resolvedDirectly: true,
            };
          }
        }
      } catch {
        // fall through to YouTube search
      }
    }
  }

  // 2. YouTube search (sorted by upload date when asking for latest/newest)
  const cleanSearch = query
    .replace(/\b(latest|newest|most recent|youtube|yt|video|in brave|in chrome|in edge|in firefox|browser tab|new tab)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim() || query;
  const searchUrl = wantsLatest
    ? `https://www.youtube.com/results?search_query=${encodeURIComponent(cleanSearch)}&sp=CAI%253D`
    : `https://www.youtube.com/results?search_query=${encodeURIComponent(cleanSearch)}`;

  try {
    const res = await fetch(searchUrl, {
      headers: fetchHeaders,
      signal: AbortSignal.timeout(6000),
    });
    if (res.ok) {
      const html = await res.text();
      const hit = parseYouTubeVideoFromHtml(html);
      if (hit) {
        return {
          url: `https://www.youtube.com/watch?v=${hit.videoId}`,
          title: hit.title,
          resolvedDirectly: true,
        };
      }
    }
  } catch {
    // fall back to opening search page
  }

  return {
    url: searchUrl,
    title: `YouTube search: ${cleanSearch}`,
    resolvedDirectly: false,
  };
}

function runPowerShell(script: string, timeoutMs = 8000): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { timeout: timeoutMs, windowsHide: true },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          stdout: (stdout || '').trim(),
          stderr: (stderr || '').trim() || (err ? err.message : ''),
        });
      }
    );
  });
}

export async function openInWindowsBrowser(params: {
  url?: string;
  youtubeQuery?: string;
  searchQuery?: string;
  browser?: WindowsBrowserKind;
  incognito?: boolean;
  preferredBrowser?: WindowsBrowserKind;
}): Promise<string> {
  let targetUrl = (params.url || '').trim();
  let label = targetUrl;

  if (params.youtubeQuery && params.youtubeQuery.trim()) {
    const yt = await resolveLatestYouTubeVideo(params.youtubeQuery);
    targetUrl = yt.url;
    label = yt.resolvedDirectly ? `"${yt.title}" (${yt.url})` : yt.url;
  } else if (!targetUrl && params.searchQuery && params.searchQuery.trim()) {
    targetUrl = `https://www.google.com/search?q=${encodeURIComponent(params.searchQuery.trim())}`;
    label = `search "${params.searchQuery.trim()}"`;
  }

  if (!targetUrl) {
    return 'Provide a url, youtubeQuery, or searchQuery to open in the browser.';
  }
  if (!/^https?:\/\//i.test(targetUrl)) {
    targetUrl = `https://${targetUrl}`;
  }

  const requestedBrowser: WindowsBrowserKind =
    params.browser && params.browser !== 'default'
      ? params.browser
      : params.preferredBrowser || 'default';

  if (requestedBrowser !== 'default' && os.platform() === 'win32') {
    const exe = resolveBrowserExecutable(requestedBrowser);
    if (exe) {
      const browserArgs: string[] = [];
      if (params.incognito) {
        browserArgs.push(
          requestedBrowser === 'firefox'
            ? '-private-window'
            : requestedBrowser === 'edge'
              ? '--inprivate'
              : '--incognito'
        );
      } else {
        browserArgs.push(requestedBrowser === 'firefox' ? '-new-tab' : '--new-tab');
      }
      browserArgs.push(targetUrl);

      const child = spawn(exe, browserArgs, {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      });
      child.unref();
      const prettyName = requestedBrowser.charAt(0).toUpperCase() + requestedBrowser.slice(1);
      return `Opened ${label} in a new ${prettyName} tab.`;
    }
    // Requested browser not found locally: fall back to default browser with helpful note
    await openExternalSafe(targetUrl);
    return `Could not find ${requestedBrowser}.exe installed locally — opened ${label} in your default browser instead.`;
  }

  await openExternalSafe(targetUrl);
  return `Opened ${label} in your default browser.`;
}

export async function runWindowsPowerAction(
  action: 'sleep' | 'lock' | 'display_off' | 'hibernate' | 'restart' | 'shutdown' | 'cancel_shutdown'
): Promise<string> {
  if (os.platform() !== 'win32') {
    return `Windows power action "${action}" is only available on Windows.`;
  }

  switch (action) {
    case 'sleep': {
      // Short 1.4s delay so Otto can finish streaming its confirmation / TTS before suspending
      const child = spawn(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-WindowStyle',
          'Hidden',
          '-Command',
          "Start-Sleep -Milliseconds 1400; Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState('Suspend', $false, $false)",
        ],
        { detached: true, stdio: 'ignore', windowsHide: true }
      );
      child.unref();
      return 'Putting your computer to sleep now.';
    }

    case 'hibernate': {
      const child = spawn(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-WindowStyle',
          'Hidden',
          '-Command',
          "Start-Sleep -Milliseconds 1400; Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState('Hibernate', $false, $false)",
        ],
        { detached: true, stdio: 'ignore', windowsHide: true }
      );
      child.unref();
      return 'Hibernating your computer now.';
    }

    case 'lock': {
      const child = spawn('rundll32.exe', ['user32.dll,LockWorkStation'], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.unref();
      return 'Locked your Windows workstation.';
    }

    case 'display_off': {
      const child = spawn(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-WindowStyle',
          'Hidden',
          '-Command',
          'Start-Sleep -Milliseconds 600; Add-Type -MemberDefinition \'[DllImport("user32.dll")] public static extern int SendMessage(int hWnd, int hMsg, int wParam, int lParam);\' -Name Win32Mon -Namespace Otto; [Otto.Win32Mon]::SendMessage(-1, 0x0112, 0xF170, 2)',
        ],
        { detached: true, stdio: 'ignore', windowsHide: true }
      );
      child.unref();
      return 'Turning off your display now.';
    }

    case 'shutdown': {
      const res = await runPowerShell('shutdown.exe /s /t 5 /c "Otto initiated Windows shutdown (5s)"');
      return res.ok
        ? 'Shutting down Windows in 5 seconds (say "cancel shutdown" to abort).'
        : `Unable to schedule shutdown: ${res.stderr}`;
    }

    case 'restart': {
      const res = await runPowerShell('shutdown.exe /r /t 5 /c "Otto initiated Windows restart (5s)"');
      return res.ok
        ? 'Restarting Windows in 5 seconds (say "cancel shutdown" to abort).'
        : `Unable to schedule restart: ${res.stderr}`;
    }

    case 'cancel_shutdown': {
      const res = await runPowerShell('shutdown.exe /a');
      return res.ok ? 'Cancelled pending Windows shutdown/restart.' : `No shutdown pending (${res.stderr}).`;
    }
  }
}

const APP_ALIASES: Record<string, { target: string; candidates?: string[] }> = {
  brave: { target: 'brave', candidates: BROWSER_CANDIDATES.brave },
  chrome: { target: 'chrome', candidates: BROWSER_CANDIDATES.chrome },
  edge: { target: 'msedge', candidates: BROWSER_CANDIDATES.edge },
  firefox: { target: 'firefox', candidates: BROWSER_CANDIDATES.firefox },
  notepad: { target: 'notepad.exe' },
  calculator: { target: 'calc.exe' },
  calc: { target: 'calc.exe' },
  explorer: { target: 'explorer.exe' },
  files: { target: 'explorer.exe' },
  terminal: { target: 'wt.exe' },
  wt: { target: 'wt.exe' },
  powershell: { target: 'powershell.exe' },
  cmd: { target: 'cmd.exe' },
  taskmgr: { target: 'taskmgr.exe' },
  'task manager': { target: 'taskmgr.exe' },
  paint: { target: 'mspaint.exe' },
  snipping: { target: 'ms-screenclip:' },
  settings: { target: 'ms-settings:' },
  spotify: {
    target: 'spotify:',
    candidates: [path.join(process.env.APPDATA || '', 'Spotify', 'Spotify.exe')],
  },
  discord: {
    target: 'discord:',
    candidates: [path.join(process.env.LOCALAPPDATA || '', 'Discord', 'Update.exe')],
  },
  vscode: {
    target: 'code',
    candidates: [
      path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Microsoft VS Code', 'Code.exe'),
      'C:\\Program Files\\Microsoft VS Code\\Code.exe',
    ],
  },
  code: {
    target: 'code',
    candidates: [
      path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Microsoft VS Code', 'Code.exe'),
      'C:\\Program Files\\Microsoft VS Code\\Code.exe',
    ],
  },
  steam: {
    target: 'steam://open/main',
    candidates: ['C:\\Program Files (x86)\\Steam\\steam.exe'],
  },
  obs: {
    target: 'obs64.exe',
    candidates: ['C:\\Program Files\\obs-studio\\bin\\64bit\\obs64.exe'],
  },
  blender: {
    target: 'blender.exe',
    candidates: ['C:\\Program Files\\Blender Foundation\\Blender 4.3\\blender.exe'],
  },
  word: { target: 'winword.exe' },
  excel: { target: 'excel.exe' },
  outlook: { target: 'outlook.exe' },
};

const DANGEROUS_SCHEMES = new Set([
  'file',
  'ms-msdt',
  'search-ms',
  'search',
  'ms-officecmd',
  'ms-appinstaller',
  'ms-cxh',
  'ms-cxh-full',
  'javascript',
  'vbscript',
  'data',
  'mk',
  'its',
  'ms-its',
  'hcp',
  'shell',
  'res',
]);

/** True for URI schemes / UNC targets that must never be handed to the OS launcher from agent input. */
export function isDangerousLaunchTarget(target: string): boolean {
  const t = (target || '').trim();
  if (/^\\\\|^\/\//.test(t)) return true; // UNC / network share
  const m = /^([a-z][a-z0-9+.-]*):/i.exec(t);
  if (!m || /^[a-z]:[\\/]/i.test(t)) return false; // drive path, not a scheme
  return DANGEROUS_SCHEMES.has(m[1].toLowerCase());
}

export async function launchWindowsApp(appInput: string, extraArgs?: string): Promise<string> {
  const raw = appInput.trim();
  if (!raw) return 'Provide an application name to launch.';
  if (os.platform() !== 'win32') return 'Windows app launch is only available on Windows.';

  const key = raw.toLowerCase();
  const alias = APP_ALIASES[key];

  // 1. Direct candidate executable check (fastest & most reliable)
  if (alias?.candidates) {
    for (const c of alias.candidates) {
      if (c && fs.existsSync(c)) {
        const argsList = extraArgs ? extraArgs.split(/\s+/).filter(Boolean) : [];
        if (c.toLowerCase().endsWith('discord\\update.exe')) {
          const child = spawn(c, ['--processStart', 'Discord.exe'], { detached: true, stdio: 'ignore' });
          child.unref();
          return 'Launched Discord.';
        }
        const child = spawn(c, argsList, { detached: true, stdio: 'ignore' });
        child.unref();
        return `Launched ${raw}.`;
      }
    }
  }

  // 2. URI protocol alias (spotify:, ms-settings:, steam://, ms-screenclip:)
  const target = alias?.target || raw;
  // The app name comes from the model (and so from any web page it read). These handlers are known
  // one-click code-execution vectors (Follina ms-msdt, search-ms/file remote payloads, UNC shares).
  if (isDangerousLaunchTarget(target)) {
    return `Refused to launch "${raw}": that link type can run untrusted code.`;
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) && !/^[a-z]:\\/i.test(target)) {
    await openExternalSafe(target);
    return `Opened ${raw}.`;
  }

  // 3. Direct safe Start-Process launch via PowerShell
  const safeTarget = psSingleQuoteEscape(target);
  const safeArgs = psSingleQuoteEscape(extraArgs || '');
  const psCmd = safeArgs
    ? `Start-Process -FilePath '${safeTarget}' -ArgumentList '${safeArgs}'`
    : `Start-Process -FilePath '${safeTarget}'`;
  const res = await runPowerShell(psCmd);
  return res.ok ? `Launched ${raw}.` : `Could not launch "${raw}": ${res.stderr}`;
}

export async function controlWindowsMediaVolume(
  action: 'set_volume' | 'volume_up' | 'volume_down' | 'mute_toggle' | 'play_pause' | 'next_track' | 'prev_track',
  level?: number
): Promise<string> {
  if (os.platform() !== 'win32') return 'Windows media & volume controls are only available on Windows.';

  if (action === 'set_volume') {
    const pct = Math.max(0, Math.min(100, Math.round(Number(level ?? 50))));
    const scalar = (pct / 100).toFixed(2);
    // Uses native Windows MMDevice CoreAudio COM interface for exact 0-100% master volume!
    const ps = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume {
  int f(); int g(); int h(); int i();
  int SetMasterVolumeLevelScalar(float fLevel, Guid pguidEventContext);
  int j(); int GetMasterVolumeLevelScalar(out float pfLevel);
  int k(); int l(); int m(); int n();
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, Guid pguidEventContext);
}
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice { int Activate(ref Guid iid, int dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface); }
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator { int f(); int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppDevice); }
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator {}
public class OttoAudio {
  public static void SetVol(float v) {
    var e = (IMMDeviceEnumerator)(new MMDeviceEnumerator());
    IMMDevice dev; e.GetDefaultAudioEndpoint(0, 1, out dev);
    Guid iid = typeof(IAudioEndpointVolume).GUID;
    object o; dev.Activate(ref iid, 23, IntPtr.Zero, out o);
    var vol = (IAudioEndpointVolume)o;
    vol.SetMute(false, Guid.Empty);
    vol.SetMasterVolumeLevelScalar(v, Guid.Empty);
  }
}
"@
[OttoAudio]::SetVol(${scalar}f)
`;
    const res = await runPowerShell(ps);
    return res.ok ? `Set Windows volume to ${pct}%.` : `Volume update failed: ${res.stderr}`;
  }

  const vkMap: Record<Exclude<typeof action, 'set_volume'>, number> = {
    mute_toggle: 0xad,
    volume_down: 0xae,
    volume_up: 0xaf,
    next_track: 0xb0,
    prev_track: 0xb1,
    play_pause: 0xb3,
  };
  const vk = vkMap[action];
  const repeats =
    action === 'volume_up' || action === 'volume_down'
      ? Math.max(1, Math.min(20, Math.round(Number(level ?? 5))))
      : 1;

  const labelMap: Record<Exclude<typeof action, 'set_volume'>, string> = {
    mute_toggle: 'Toggled Windows mute.',
    volume_up: `Turned volume up (${repeats} steps).`,
    volume_down: `Turned volume down (${repeats} steps).`,
    play_pause: 'Toggled media play/pause.',
    next_track: 'Skipped to next media track.',
    prev_track: 'Went to previous media track.',
  };

  const nativeKey = await runNativeOs(['key', String(vk), String(repeats)]);
  if (nativeKey !== null && nativeKey.trim().startsWith('OK')) {
    return labelMap[action];
  }

  const ps = `
Add-Type -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);' -Name Win32Key -Namespace Otto
1..${repeats} | ForEach-Object {
  [Otto.Win32Key]::keybd_event(${vk}, 0, 0, [UIntPtr]::Zero)
  [Otto.Win32Key]::keybd_event(${vk}, 0, 2, [UIntPtr]::Zero)
}
`;
  const res = await runPowerShell(ps);
  return res.ok ? labelMap[action] : `Media control failed: ${res.stderr}`;
}

export async function manageWindowsDesktop(
  action: 'list' | 'focus' | 'minimize' | 'maximize' | 'close' | 'minimize_all',
  titleQuery?: string
): Promise<string> {
  if (os.platform() !== 'win32') return 'Windows desktop management is only available on Windows.';

  if (action === 'minimize_all') {
    const nativeMin = await runNativeOs(['minimize-all']);
    if (nativeMin !== null && nativeMin.trim().startsWith('OK')) return 'Minimized all open windows.';
    const res = await runPowerShell('(New-Object -ComObject Shell.Application).MinimizeAll()');
    return res.ok ? 'Minimized all open windows.' : `Failed to minimize windows: ${res.stderr}`;
  }

  if (action === 'list') {
    const nativeList = await runNativeOs(['list-windows']);
    if (nativeList !== null) return nativeList.trim() || 'No visible application windows found.';
    const res = await runPowerShell(
      "Get-Process | Where-Object { $_.MainWindowTitle -and $_.MainWindowHandle -ne 0 } | Select-Object -First 20 ProcessName, MainWindowTitle | ForEach-Object { \"$($_.ProcessName): $($_.MainWindowTitle)\" }"
    );
    return res.ok
      ? res.stdout || 'No visible application windows found.'
      : `Failed to list windows: ${res.stderr}`;
  }

  const q = (titleQuery || '').trim();
  if (!q) return `Provide a titleQuery for window action "${action}".`;

  const nativeWin = await runNativeOs(['window', action, q]);
  if (nativeWin !== null) {
    const trimmed = nativeWin.trim();
    return trimmed === 'NOT_FOUND' ? `No open window matching "${q}".` : trimmed || `No open window matching "${q}".`;
  }

  const safeQ = psSingleQuoteEscape(q).replace(/`/g, '``');

  if (action === 'close') {
    const ps = `$p = Get-Process | Where-Object { $_.MainWindowTitle -like '*${safeQ}*' -or $_.ProcessName -like '*${safeQ}*' } | Select-Object -First 1; if (-not $p) { Write-Output 'NOT_FOUND'; exit 0 }; $null = $p.CloseMainWindow(); Write-Output "Closed $($p.ProcessName) ($($p.MainWindowTitle))"`;
    const res = await runPowerShell(ps);
    return res.stdout === 'NOT_FOUND' ? `No open window matching "${q}".` : res.stdout || res.stderr;
  }

  const swCode = action === 'minimize' ? 6 : action === 'maximize' ? 3 : 9; // SW_MINIMIZE=6, SW_MAXIMIZE=3, SW_RESTORE=9
  const ps = `
Add-Type -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);' -Name Win32Wnd -Namespace Otto
$p = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and ($_.MainWindowTitle -like '*${safeQ}*' -or $_.ProcessName -like '*${safeQ}*') } | Select-Object -First 1
if (-not $p) { Write-Output 'NOT_FOUND'; exit 0 }
[void][Otto.Win32Wnd]::ShowWindowAsync($p.MainWindowHandle, ${swCode})
${action === 'focus' ? '[void][Otto.Win32Wnd]::SetForegroundWindow($p.MainWindowHandle)' : ''}
Write-Output "${action}: $($p.ProcessName) — $($p.MainWindowTitle)"
`;
  const res = await runPowerShell(ps);
  return res.stdout === 'NOT_FOUND' ? `No open window matching "${q}".` : res.stdout || res.stderr;
}

const SETTINGS_URI_MAP: Record<string, string> = {
  home: 'ms-settings:',
  wifi: 'ms-settings:network-wifi',
  bluetooth: 'ms-settings:bluetooth',
  sound: 'ms-settings:sound',
  display: 'ms-settings:display',
  powersleep: 'ms-settings:powersleep',
  microphone: 'ms-settings:privacy-microphone',
  apps: 'ms-settings:appsfeatures',
  windowsupdate: 'ms-settings:windowsupdate',
  personalization: 'ms-settings:personalization',
  defaultapps: 'ms-settings:defaultapps',
};

export async function runWindowsSystemSettings(page: string): Promise<string> {
  if (os.platform() !== 'win32') return 'Windows system settings tools are only available on Windows.';
  const key = (page || 'home').toLowerCase();
  if (key === 'battery_status') {
    const res = await runPowerShell(
      "$b = Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue; if ($b) { \"Battery: $($b.EstimatedChargeRemaining)% (Status: $($b.BatteryStatus))\" } else { 'Desktop PC (AC power, no battery detected)' }"
    );
    return res.stdout || 'Unable to query battery status.';
  }
  const uri = SETTINGS_URI_MAP[key] || 'ms-settings:';
  await openExternalSafe(uri);
  return `Opened Windows Settings (${key}).`;
}
