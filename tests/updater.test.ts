import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { isPackaged: false }, ipcMain: { handle: vi.fn() } }));

import { findLegacyInstall } from '../electron/updater';

describe('findLegacyInstall', () => {
  const pf = (process.env.ProgramFiles || 'C:\\Program Files') + '\\Otto';
  it('finds the all-users copy when running from the per-user folder', () => {
    const exists = (p: string) => p.toLowerCase().startsWith(pf.toLowerCase());
    expect(findLegacyInstall('C:\\Users\\u\\AppData\\Local\\Programs\\Otto\\Otto.exe', exists)).toBe(pf);
  });
  it('ignores itself and missing installs', () => {
    expect(findLegacyInstall(pf + '\\Otto.exe', () => true)).toBeUndefined();
    expect(findLegacyInstall('C:\\x\\Otto.exe', () => false)).toBeUndefined();
  });
});
