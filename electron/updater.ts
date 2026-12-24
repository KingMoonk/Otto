import { psSingleQuoteEscape } from './psQuote';
import { app, ipcMain, shell } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync, spawn } from 'node:child_process';
import type { DiagnosticLogger } from './logger';
import type { AgentConfig, UpdateState } from '../shared/types';

/**
 * Updates without an admin prompt:
 * 1. Checks GitHub `master`/`main` against the commit baked into `dist-electron/build-info.json`
 *    (or local `git rev-parse HEAD` when running from source). If behind, suggests an update in
 *    UpdateBanner or automatically pulls/rebuilds/reinstalls when `config.updates.autoUpdate` is on.
 * 2. Also runs `electron-updater` in packaged builds so published GitHub Releases install silently
 *    into the per-user folder (`%LOCALAPPDATA%\Programs\Otto`) without a UAC prompt.
 */

const LEGACY_DIRS = [path.win32.join(process.env.ProgramFiles || 'C:\\Program Files', 'Otto')];
const DEFAULT_REPO = 'KingMoonk/otto';
const CHECK_INTERVAL_MS = 2 * 60 * 60 * 1000; // 2 hours

export interface BuildInfo {
  commit: string;
  shortCommit: string;
  commitDate?: string;
  commitMessage?: string;
  repo: string;
  branch: string;
  builtAt?: string;
}

export interface GithubCheckResult {
  status: 'available' | 'none' | 'error';
  aheadBy?: number;
  currentCommit?: string;
  latestCommit?: string;
  latestCommitMessage?: string;
  latestCommitDate?: string;
  branch?: string;
  repo: string;
  compareUrl?: string;
  error?: string;
}

/** The old all-users install, when this copy runs from somewhere else. */
export function findLegacyInstall(exePath: string, exists: (p: string) => boolean = fs.existsSync): string | undefined {
  const self = path.win32.dirname(exePath).toLowerCase();
  return LEGACY_DIRS.find((d) => d.toLowerCase() !== self && exists(path.win32.join(d, 'Otto.exe')));
}

/** True when `dir` is a local Otto git checkout (works for normal repos and git worktrees). */
export function isOttoRepoDir(dir: string): boolean {
  if (!dir) return false;
  try {
    if (!fs.existsSync(path.join(dir, '.git'))) return false;
    const pkgPath = path.join(dir, 'package.json');
    if (!fs.existsSync(pkgPath)) return false;
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { name?: string };
    return pkg.name === 'otto' || pkg.name === 'simpleagent';
  } catch {
    return false;
  }
}

/** Locate a local Otto git checkout if available (for in-place pull/rebuild/reinstall). */
export function findLocalSourceRepo(config?: Partial<AgentConfig>, appPath?: string): string | undefined {
  const candidates = [
    config?.updates?.sourceRepoPath?.trim() || '',
    appPath && !app?.isPackaged ? appPath : '',
    config?.workspacePath?.trim() || '',
  ].filter(Boolean);
  for (const dir of candidates) {
    if (isOttoRepoDir(dir)) return dir;
  }
  return undefined;
}

/** Read build metadata stamped at compile time, falling back to local git HEAD in dev mode. */
export function readBuildInfo(baseDir: string = path.join(__dirname, '..')): BuildInfo {
  const candidates = [
    path.join(baseDir, 'build-info.json'),
    path.join(baseDir, 'dist-electron', 'build-info.json'),
  ];
  for (const p of candidates) {
    try {
      if (!fs.existsSync(p)) continue;
      const raw = JSON.parse(fs.readFileSync(p, 'utf8')) as Partial<BuildInfo>;
      if (raw.commit) {
        return {
          commit: raw.commit,
          shortCommit: raw.shortCommit || raw.commit.slice(0, 7),
          commitDate: raw.commitDate,
          commitMessage: raw.commitMessage,
          repo: raw.repo || DEFAULT_REPO,
          branch: raw.branch || 'master',
          builtAt: raw.builtAt,
        };
      }
    } catch {
      // try next candidate
    }
  }
  // Dev fallback: query local git HEAD if running inside a checkout.
  try {
    const cwd = app?.getAppPath?.() || process.cwd();
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .toString('utf8')
      .trim();
    if (commit) {
      return {
        commit,
        shortCommit: commit.slice(0, 7),
        repo: DEFAULT_REPO,
        branch: 'master',
      };
    }
  } catch {
    // ignore
  }
  return { commit: '', shortCommit: '', repo: DEFAULT_REPO, branch: 'master' };
}

type FetchLike = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}>;

/** Compare our build commit against GitHub `main`/`master` via the public GitHub API. */
export async function checkGithubBranch(opts: {
  repo?: string;
  branch?: string;
  currentCommit: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}): Promise<GithubCheckResult> {
  const repo = opts.repo || DEFAULT_REPO;
  const preferred = (opts.branch || '').trim() || 'master';
  const branches = preferred === 'main' ? ['main', 'master'] : preferred === 'master' ? ['master', 'main'] : [preferred];
  const fetchFn: FetchLike = opts.fetchImpl || (globalThis.fetch as unknown as FetchLike);
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'Otto-Desktop-Updater',
  };

  if (!opts.currentCommit) {
    return { status: 'error', repo, branch: preferred, error: 'Build commit is unknown.' };
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 10_000);
  try {
    let lastStatus = 0;
    for (const branch of branches) {
      const compareUrl = `https://api.github.com/repos/${repo}/compare/${encodeURIComponent(opts.currentCommit)}...${encodeURIComponent(branch)}`;
      const res = await fetchFn(compareUrl, { headers, signal: ctrl.signal });
      lastStatus = res.status;
      if (res.ok) {
        const data = (await res.json()) as {
          ahead_by?: number;
          html_url?: string;
          commits?: Array<{ sha?: string; commit?: { message?: string; committer?: { date?: string } } }>;
        };
        const aheadBy = typeof data.ahead_by === 'number' ? data.ahead_by : 0;
        if (aheadBy > 0) {
          const tip = data.commits && data.commits.length > 0 ? data.commits[data.commits.length - 1] : undefined;
          const latestCommit = (tip?.sha || '').slice(0, 7) || undefined;
          const latestCommitMessage = (tip?.commit?.message || '').split(/\r?\n/)[0]?.trim() || undefined;
          const latestCommitDate = tip?.commit?.committer?.date || undefined;
          return {
            status: 'available',
            aheadBy,
            currentCommit: opts.currentCommit.slice(0, 7),
            latestCommit,
            latestCommitMessage,
            latestCommitDate,
            branch,
            repo,
            compareUrl: data.html_url || `https://github.com/${repo}/compare/${opts.currentCommit.slice(0, 7)}...${branch}`,
          };
        }
        return {
          status: 'none',
          aheadBy: 0,
          currentCommit: opts.currentCommit.slice(0, 7),
          latestCommit: opts.currentCommit.slice(0, 7),
          branch,
          repo,
        };
      }

      if (res.status === 404) {
        // Either branch doesn't exist OR local commit isn't pushed yet: check branch tip directly.
        const tipRes = await fetchFn(`https://api.github.com/repos/${repo}/commits/${encodeURIComponent(branch)}`, {
          headers,
          signal: ctrl.signal,
        });
        lastStatus = tipRes.status;
        if (tipRes.ok) {
          const tip = (await tipRes.json()) as {
            sha?: string;
            html_url?: string;
            commit?: { message?: string; committer?: { date?: string } };
          };
          const remoteSha = tip.sha || '';
          if (remoteSha && !remoteSha.startsWith(opts.currentCommit) && !opts.currentCommit.startsWith(remoteSha)) {
            return {
              status: 'available',
              aheadBy: 1,
              currentCommit: opts.currentCommit.slice(0, 7),
              latestCommit: remoteSha.slice(0, 7),
              latestCommitMessage: (tip.commit?.message || '').split(/\r?\n/)[0]?.trim() || undefined,
              latestCommitDate: tip.commit?.committer?.date || undefined,
              branch,
              repo,
              compareUrl: tip.html_url || `https://github.com/${repo}/commits/${branch}`,
            };
          }
          return {
            status: 'none',
            aheadBy: 0,
            currentCommit: opts.currentCommit.slice(0, 7),
            latestCommit: opts.currentCommit.slice(0, 7),
            branch,
            repo,
          };
        }
      }
    }
    return {
      status: 'error',
      repo,
      branch: preferred,
      currentCommit: opts.currentCommit.slice(0, 7),
      error: `GitHub API returned HTTP ${lastStatus || 'error'}.`,
    };
  } catch (err) {
    return {
      status: 'error',
      repo,
      branch: preferred,
      currentCommit: opts.currentCommit.slice(0, 7),
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

function runCmd(
  cmd: string,
  args: string[],
  opts: { cwd: string; env?: NodeJS.ProcessEnv; timeoutMs?: number }
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      {
        cwd: opts.cwd,
        env: opts.env || process.env,
        windowsHide: true,
        timeout: opts.timeoutMs ?? 600_000,
        maxBuffer: 16 * 1024 * 1024,
      },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          stdout: String(stdout || '').trim(),
          stderr: String(stderr || (err ? err.message : '')).trim(),
        });
      }
    );
  });
}

export function setupUpdater(
  broadcast: (channel: string, payload: unknown) => void,
  logger?: DiagnosticLogger,
  getConfig?: () => AgentConfig
): void {
  const buildInfo = readBuildInfo();
  let state: UpdateState = {
    status: 'idle',
    currentCommit: buildInfo.shortCommit || undefined,
    branch: buildInfo.branch,
    repo: buildInfo.repo,
  };
  let releaseReady = false;
  let applying = false;
  let autoAttemptedCommit = '';

  const set = (next: Partial<UpdateState>) => {
    state = { ...state, ...next };
    broadcast('updater:state', state);
  };

  if (os.platform() === 'win32' && app.isPackaged) {
    const legacy = findLegacyInstall(process.execPath);
    if (legacy) state.legacyInstall = legacy;
  }

  // Lazy-load electron-updater on the first update check (~15 s after startup) instead of synchronously
  // before createMainWindow(), saving >1 s of cold-start main-process time when packaged.
  let autoUpdater: typeof import('electron-updater').autoUpdater | null = null;
  let autoUpdaterAttempted = false;
  const getAutoUpdater = (): typeof import('electron-updater').autoUpdater | null => {
    if (!app.isPackaged) return null;
    if (autoUpdaterAttempted) return autoUpdater;
    autoUpdaterAttempted = true;
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      autoUpdater = (require('electron-updater') as typeof import('electron-updater')).autoUpdater;
      autoUpdater.autoDownload = true;
      autoUpdater.autoInstallOnAppQuit = true;
      autoUpdater.on('update-available', (info) =>
        set({ status: 'downloading', version: info.version, percent: 0, canAutoApply: true })
      );
      autoUpdater.on('download-progress', (p) => set({ status: 'downloading', percent: Math.round(p.percent) }));
      autoUpdater.on('update-downloaded', (info) => {
        releaseReady = true;
        set({ status: 'ready', version: info.version, canAutoApply: true, progressText: undefined, error: undefined });
      });
      autoUpdater.on('error', (err) => {
        // No releases published yet, offline, etc.: GitHub branch check still handles updates.
        logger?.info('updater', 'electron-updater check failed', err instanceof Error ? err.message : String(err));
        if (state.status === 'downloading') {
          set({ status: 'idle', percent: undefined, error: undefined });
        }
      });
    } catch (err) {
      logger?.warn('updater', 'electron-updater unavailable', String(err));
    }
    return autoUpdater;
  };

  const applyUpdate = async (): Promise<{ ok: boolean; openedBrowser?: boolean; error?: string }> => {
    if (applying) return { ok: false, error: 'Update is already in progress.' };
    if (releaseReady && autoUpdater) {
      setImmediate(() => autoUpdater!.quitAndInstall(true, true));
      return { ok: true };
    }
    const cfg = getConfig?.();
    const repoDir = findLocalSourceRepo(cfg, app.getAppPath());
    if (!repoDir) {
      const targetUrl = state.compareUrl || `https://github.com/${state.repo || DEFAULT_REPO}/releases`;
      await shell.openExternal(targetUrl).catch(() => {});
      return { ok: true, openedBrowser: true };
    }

    applying = true;
    const branch = state.branch || cfg?.updates?.branch || buildInfo.branch || 'master';
    try {
      set({ status: 'updating', progressText: 'Checking local repository…', error: undefined });
      const dirty = await runCmd('git', ['status', '--porcelain'], { cwd: repoDir, timeoutMs: 30_000 });
      if (!dirty.ok) throw new Error(dirty.stderr || 'Failed to inspect git status.');
      if (dirty.stdout.trim()) {
        throw new Error('Local Otto repo has uncommitted changes — commit or stash them before auto-updating.');
      }

      set({ status: 'updating', progressText: `Pulling latest from GitHub (${branch})…` });
      const fetchRes = await runCmd('git', ['fetch', 'origin', branch], { cwd: repoDir, timeoutMs: 120_000 });
      if (!fetchRes.ok) throw new Error(fetchRes.stderr || 'git fetch failed.');
      const pullRes = await runCmd('git', ['pull', '--ff-only', 'origin', branch], { cwd: repoDir, timeoutMs: 120_000 });
      if (!pullRes.ok) throw new Error(pullRes.stderr || 'git pull --ff-only failed.');

      const npmCmd = os.platform() === 'win32' ? 'cmd.exe' : 'npm';
      const npmArgs = (script: string[]) => (os.platform() === 'win32' ? ['/d', '/c', 'npm', ...script] : script);

      set({ status: 'updating', progressText: 'Building updated Otto…' });
      const buildRes = await runCmd(npmCmd, npmArgs(['run', 'build']), { cwd: repoDir, timeoutMs: 300_000 });
      if (!buildRes.ok) throw new Error(buildRes.stderr || 'npm run build failed.');

      if (app.isPackaged && os.platform() === 'win32') {
        set({ status: 'updating', progressText: 'Packaging per-user installer…' });
        const npxCmd = 'cmd.exe';
        const packRes = await runCmd(
          npxCmd,
          ['/d', '/c', 'npx', 'electron-builder', '--win', '--config', 'electron-builder.json'],
          {
            cwd: repoDir,
            env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' },
            timeoutMs: 600_000,
          }
        );
        if (!packRes.ok) throw new Error(packRes.stderr || 'electron-builder failed.');

        const releaseDir = path.join(repoDir, 'release');
        const setupName = fs
          .readdirSync(releaseDir)
          .filter((f) => /^Otto Setup .*\.exe$/i.test(f))
          .sort((a, b) => {
            try {
              return fs.statSync(path.join(releaseDir, b)).mtimeMs - fs.statSync(path.join(releaseDir, a)).mtimeMs;
            } catch {
              return 0;
            }
          })[0];
        if (!setupName) throw new Error('Installer exe was not found in release/.');
        const installerPath = path.join(releaseDir, setupName);
        const installedExe = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Otto', 'Otto.exe');

        set({ status: 'updating', progressText: 'Installing update & restarting Otto…' });
        const psScript = [
          `Wait-Process -Id ${process.pid} -Timeout 20 -ErrorAction SilentlyContinue`,
          `Start-Sleep -Seconds 2`,
          `Start-Process -FilePath '${psSingleQuoteEscape(installerPath)}' -ArgumentList '/currentuser','/S' -Wait`,
          `Start-Sleep -Seconds 1`,
          `if (Test-Path '${psSingleQuoteEscape(installedExe)}') { & explorer.exe '${psSingleQuoteEscape(installedExe)}' }`,
        ].join('; ');
        const helper = spawn(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', psScript],
          { detached: true, stdio: 'ignore', windowsHide: true }
        );
        helper.unref();
        setImmediate(() => app.quit());
        return { ok: true };
      }

      // Unpackaged / dev checkout: relaunch directly into the fresh build.
      set({ status: 'ready', progressText: 'Restarting Otto…' });
      setImmediate(() => {
        app.relaunch();
        app.exit(0);
      });
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger?.warn('updater', 'auto-update failed', msg);
      set({ status: 'error', error: msg, progressText: undefined });
      return { ok: false, error: msg };
    } finally {
      applying = false;
    }
  };

  const isDownloading = () => state.status === 'downloading';

  const checkAll = async (opts?: { manual?: boolean }): Promise<UpdateState> => {
    if (applying || releaseReady || isDownloading()) return state;
    const cfg = getConfig?.();
    if (!opts?.manual && cfg?.updates?.autoCheck === false) return state;

    const freshInfo = readBuildInfo();
    const branch = cfg?.updates?.branch?.trim() || freshInfo.branch || 'master';
    const canAutoApply = Boolean(releaseReady || findLocalSourceRepo(cfg, app.getAppPath()));

    set({
      status: 'checking',
      currentCommit: freshInfo.shortCommit || state.currentCommit,
      branch,
      repo: freshInfo.repo || DEFAULT_REPO,
      canAutoApply,
      error: undefined,
    });

    // Also kick off electron-updater in background for published GitHub Releases.
    const updater = getAutoUpdater();
    if (updater) {
      void updater.checkForUpdates().catch(() => {});
    }

    const res = await checkGithubBranch({
      repo: freshInfo.repo || DEFAULT_REPO,
      branch,
      currentCommit: freshInfo.commit,
    });

    if (releaseReady || isDownloading()) return state;

    if (res.status === 'available') {
      set({
        status: 'available',
        aheadBy: res.aheadBy,
        currentCommit: res.currentCommit,
        latestCommit: res.latestCommit,
        latestCommitMessage: res.latestCommitMessage,
        latestCommitDate: res.latestCommitDate,
        branch: res.branch,
        repo: res.repo,
        compareUrl: res.compareUrl,
        canAutoApply,
        lastCheckedAt: Date.now(),
        error: undefined,
      });

      // Auto-update when enabled by the user and we can apply cleanly (once per tip commit).
      if (cfg?.updates?.autoUpdate && canAutoApply && res.latestCommit && autoAttemptedCommit !== res.latestCommit) {
        autoAttemptedCommit = res.latestCommit;
        logger?.info('updater', `auto-updating to ${res.latestCommit} (${res.aheadBy} behind ${res.branch})`);
        void applyUpdate();
      }
      return state;
    }

    if (res.status === 'none') {
      set({
        status: 'none',
        aheadBy: 0,
        currentCommit: res.currentCommit,
        latestCommit: res.latestCommit,
        latestCommitMessage: undefined,
        branch: res.branch,
        repo: res.repo,
        canAutoApply,
        lastCheckedAt: Date.now(),
        error: undefined,
      });
      return state;
    }

    logger?.info('updater', 'GitHub branch check failed', res.error || 'unknown error');
    set({
      status: opts?.manual ? 'error' : 'idle',
      error: opts?.manual ? res.error : undefined,
      lastCheckedAt: Date.now(),
    });
    return state;
  };

  ipcMain.handle('updater:state', () => state);
  ipcMain.handle('updater:check', () => checkAll({ manual: true }));
  ipcMain.handle('updater:apply', () => applyUpdate());
  ipcMain.handle('updater:install', () => {
    if (releaseReady && autoUpdater) {
      setImmediate(() => autoUpdater!.quitAndInstall(true, true));
      return true;
    }
    if (state.status === 'available') {
      void applyUpdate();
      return true;
    }
    return false;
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
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `try { Start-Process -FilePath '${psSingleQuoteEscape(uninstaller)}' -ArgumentList '/S','/allusers' -Verb RunAs -Wait; exit 0 } catch { exit 1 }`,
        ],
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

  setTimeout(() => void checkAll(), 15_000).unref();
  setInterval(() => void checkAll(), CHECK_INTERVAL_MS).unref();
}
