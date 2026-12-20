import { app, ipcMain } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { DiagnosticLogger } from './logger';
import type { UpdateState } from '../shared/types';

/**
 * Updates without an admin prompt. Otto installs per user (%LOCALAPPDATA%\Programs\Otto), so the
 * updater can replace it silently; it checks GitHub releases in the background and offers
 * "Restart to update" once a new version is downloaded. Before this, every update needed a UAC
 * prompt for C:\Program Files\Otto, and a declined prompt left the old build in place.
 */

const LEGACY_DIRS = [path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Otto')];

/** The old all-users install, when this copy runs from somewhere else. */
export function findLegacyInstall(exePath: string, exists: (p: string) => boolean = fs.existsSync): string | undefined {
  const self = path.dirname(exePath).toLowerCase();
  return LEGACY_DIRS.find((d) => d.toLowerCase() !== self && exists(path.join(d, 'Otto.exe')));
}

export function setupUpdater(broadcast: (channel: string, payload: unknown) => void, logger?: DiagnosticLogger): void {
  let state: UpdateState = { status: 'idle' };
  const set = (next: Partial<UpdateState>) => {
    state = { ...state, ...next };
    broadcast('updater:state', state);
  };
  if (os.platform() === 'win32' && app.isPackaged) {
    const legacy = findLegacyInstall(process.execPath);
    if (legacy) state.legacyInstall = legacy;
  }

  ipcMain.handle('updater:state', () => state);
  ipcMain.handle('updater:install', () => {
    if (state.status !== 'ready') return false;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { autoUpdater } = require('electron-updater') as typeof import('electron-updater');
    setImmediate(() => autoUpdater.quitAndInstall(true, true));
    return true;
  });
  // Removing the all-users copy needs admin once; after that updates never do.
  ipcMain.handle('updater:removeLegacy', async () => {
    const dir = state.legacyInstall;
    if (!dir) return { ok: true };
    const uninstaller = path.join(dir, 'Uninstall Otto.exe');
    if (!fs.existsSync(uninstaller)) return { ok: false, error: `No uninstaller in ${dir}.` };
    const ok = await new Promise<boolean>((resolve) => {
      const ps = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', `try { Start-Process -FilePath '${uninstaller.replace(/'/g, "''")}' -ArgumentList '/S','/allusers' -Verb RunAs -Wait; exit 0 } catch { exit 1 }`],
        { windowsHide: true, stdio: 'ignore' }
      );
      ps.on('exit', (code) => resolve(code === 0));
      ps.on('error', () => resolve(false));
    });
    if (ok && !fs.existsSync(path.join(dir, 'Otto.exe'))) {
      set({ legacyInstall: undefined });
      return { ok: true };
    }
    return { ok: false, error: 'The old copy was not removed (the Windows prompt was declined?).' };
  });

  if (!app.isPackaged) return;
  let autoUpdater: typeof import('electron-updater').autoUpdater;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    autoUpdater = (require('electron-updater') as typeof import('electron-updater')).autoUpdater;
  } catch (err) {
    logger?.warn('updater', 'electron-updater unavailable', String(err));
    return;
  }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('checking-for-update', () => set({ status: 'checking' }));
  autoUpdater.on('update-not-available', () => set({ status: 'none' }));
  autoUpdater.on('update-available', (info) => set({ status: 'downloading', version: info.version, percent: 0 }));
  autoUpdater.on('download-progress', (p) => set({ status: 'downloading', percent: Math.round(p.percent) }));
  autoUpdater.on('update-downloaded', (info) => set({ status: 'ready', version: info.version }));
  autoUpdater.on('error', (err) => {
    // No releases published yet, offline, etc.: not worth bothering the user.
    logger?.info('updater', 'update check failed', err instanceof Error ? err.message : String(err));
    set({ status: 'error' });
  });
  const check = () => void autoUpdater.checkForUpdates().catch(() => {});
  setTimeout(check, 30_000);
  setInterval(check, 6 * 60 * 60 * 1000).unref();
}
