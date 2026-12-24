import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => process.cwd() },
  ipcMain: { handle: vi.fn() },
  shell: { openExternal: vi.fn() },
}));

import { checkGithubBranch, findLegacyInstall, isOttoRepoDir, readBuildInfo, setupUpdater } from '../electron/updater';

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

describe('checkGithubBranch', () => {
  it('reports available updates when GitHub is ahead of current commit', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ahead_by: 3,
        html_url: 'https://github.com/KingMoonk/otto/compare/1111111...master',
        commits: [
          { sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', commit: { message: 'older\nbody' } },
          {
            sha: 'bbbbbbb1234567890abcdef1234567890abcdef1',
            commit: { message: 'feat: shiny update\n\ndetails', committer: { date: '2026-12-20T18:00:00Z' } },
          },
        ],
      }),
    }));
    const res = await checkGithubBranch({
      repo: 'KingMoonk/otto',
      branch: 'master',
      currentCommit: '1111111000000000000000000000000000000000',
      fetchImpl,
    });
    expect(res).toMatchObject({
      status: 'available',
      aheadBy: 3,
      currentCommit: '1111111',
      latestCommit: 'bbbbbbb',
      latestCommitMessage: 'feat: shiny update',
      branch: 'master',
    });
  });

  it('reports up to date when ahead_by is 0', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ahead_by: 0, commits: [] }),
    }));
    const res = await checkGithubBranch({
      repo: 'KingMoonk/otto',
      branch: 'master',
      currentCommit: '1111111000000000000000000000000000000000',
      fetchImpl,
    });
    expect(res.status).toBe('none');
    expect(res.aheadBy).toBe(0);
  });

  it('falls back from main to master when main does not exist', async () => {
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      calls.push(url);
      if (url.endsWith('...main') || url.endsWith('/commits/main')) {
        return { ok: false, status: 404, json: async () => ({}) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ahead_by: 2,
          commits: [{ sha: 'ccccccc000000000000000000000000000000000', commit: { message: 'fix: bug' } }],
        }),
      };
    });
    const res = await checkGithubBranch({
      repo: 'KingMoonk/otto',
      branch: 'main',
      currentCommit: '1111111000000000000000000000000000000000',
      fetchImpl,
    });
    expect(res.status).toBe('available');
    expect(res.branch).toBe('master');
    expect(res.aheadBy).toBe(2);
    expect(calls.some((u) => u.endsWith('...master'))).toBe(true);
  });

  it('falls back to branch tip when local commit is unknown on GitHub', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes('/compare/')) return { ok: false, status: 404, json: async () => ({}) };
      return {
        ok: true,
        status: 200,
        json: async () => ({
          sha: 'ddddddd999999999999999999999999999999999',
          html_url: 'https://github.com/KingMoonk/otto/commit/ddddddd',
          commit: { message: 'feat: tip' },
        }),
      };
    });
    const res = await checkGithubBranch({
      repo: 'KingMoonk/otto',
      branch: 'master',
      currentCommit: '9999999000000000000000000000000000000000',
      fetchImpl,
    });
    expect(res.status).toBe('available');
    expect(res.latestCommit).toBe('ddddddd');
    expect(res.latestCommitMessage).toBe('feat: tip');
  });
});

describe('readBuildInfo and isOttoRepoDir', () => {
  it('reads build-info.json and recognizes Otto checkouts', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-upd-'));
    try {
      fs.writeFileSync(
        path.join(dir, 'build-info.json'),
        JSON.stringify({ commit: '1234567890abcdef', repo: 'KingMoonk/otto', branch: 'master' })
      );
      const info = readBuildInfo(dir);
      expect(info.shortCommit).toBe('1234567');
      expect(info.branch).toBe('master');

      expect(isOttoRepoDir(dir)).toBe(false);
      fs.mkdirSync(path.join(dir, '.git'));
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'simpleagent' }));
      expect(isOttoRepoDir(dir)).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('setupUpdater startup cost', () => {
  it('registers IPC handlers synchronously without eagerly loading electron-updater', async () => {
    const { app, ipcMain } = await import('electron');
    const handleMock = vi.mocked(ipcMain.handle);
    handleMock.mockClear();
    const prevPackaged = app.isPackaged;
    const origLoad = (await import('node:module')).default as unknown as { _load: (...a: unknown[]) => unknown };
    const origLoader = origLoad._load;
    let loadedElectronUpdater = false;
    origLoad._load = function (request: unknown, ...rest: unknown[]) {
      if (request === 'electron-updater') loadedElectronUpdater = true;
      return origLoader.call(this, request, ...rest);
    };
    try {
      Object.defineProperty(app, 'isPackaged', { value: true, configurable: true });
      vi.useFakeTimers();
      setupUpdater(() => {});
      expect(loadedElectronUpdater).toBe(false);
      expect(handleMock.mock.calls.map((c) => c[0])).toEqual(
        expect.arrayContaining(['updater:state', 'updater:check', 'updater:apply', 'updater:install', 'updater:removeLegacy'])
      );
    } finally {
      vi.useRealTimers();
      origLoad._load = origLoader;
      Object.defineProperty(app, 'isPackaged', { value: prevPackaged, configurable: true });
    }
  });
});
