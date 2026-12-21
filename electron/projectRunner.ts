import { gitLaunch } from './commandLock';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { GitStatusSummary, ProjectInfo, ScriptRunStatus } from '../shared/types';
import { buildPowerShellArgs, killProcessTree } from './shellManager';

/**
 * Parses `git status --porcelain=v1 -z` output. NUL-separated records avoid the C-style quoting git applies
 * to paths with spaces/non-ASCII, and renames (`R old -> new`) carry the source path as an extra record.
 */
export function parseGitPorcelainZ(out: string): { files: Record<string, string>; stagedFiles: string[] } {
  const files: Record<string, string> = {};
  const stagedFiles: string[] = [];
  const parts = out.split('\0');
  for (let i = 0; i < parts.length; i += 1) {
    const rec = parts[i];
    if (!rec || rec.length < 4) continue;
    const indexFlag = rec[0];
    const code = rec.slice(0, 2).trim() || 'M';
    const rel = rec.slice(3).replace(/\\/g, '/');
    // Rename/copy records are followed by the original path, which must be skipped.
    if (indexFlag === 'R' || indexFlag === 'C' || rec[1] === 'R' || rec[1] === 'C') i += 1;
    if (!rel) continue;
    files[rel] = code;
    if (indexFlag !== ' ' && indexFlag !== '?') stagedFiles.push(rel);
  }
  return { files, stagedFiles };
}

export class ProjectRunner {
  private activeProc: ChildProcess | null = null;
  private runSeq = 0;
  private status: ScriptRunStatus = { running: false, command: '' };
  private recentProjectsPath: string;

  constructor(dataDir: string) {
    this.recentProjectsPath = path.join(dataDir, 'recent-projects.json');
  }

  getRecentProjects(): string[] {
    try {
      if (!fs.existsSync(this.recentProjectsPath)) return [];
      const arr = JSON.parse(fs.readFileSync(this.recentProjectsPath, 'utf8')) as string[];
      return arr.filter((p) => typeof p === 'string' && fs.existsSync(p)).slice(0, 12);
    } catch {
      return [];
    }
  }

  recordRecentProject(workspacePath: string): string[] {
    if (!workspacePath) return this.getRecentProjects();
    const next = [
      workspacePath,
      ...this.getRecentProjects().filter((p) => p.toLowerCase() !== workspacePath.toLowerCase()),
    ].slice(0, 12);
    try {
      const tmp = `${this.recentProjectsPath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
      fs.renameSync(tmp, this.recentProjectsPath);
    } catch {
      // ignore
    }
    return next;
  }

  detectRunCommand(workspacePath: string, activeFilePath?: string): {
    npmScripts: Record<string, string>;
    detectedRunCommand: string;
  } {
    let npmScripts: Record<string, string> = {};
    const pkgPath = path.join(workspacePath, 'package.json');
    if (fs.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
          scripts?: Record<string, string>;
        };
        npmScripts = pkg.scripts || {};
      } catch {
        // ignore
      }
    }

    if (activeFilePath) {
      const ext = path.extname(activeFilePath).toLowerCase();
      const rel = path.relative(workspacePath, activeFilePath).replace(/\\/g, '/');
      if (ext === '.py') return { npmScripts, detectedRunCommand: `python "${rel}"` };
      if (ext === '.js' || ext === '.mjs' || ext === '.cjs')
        return { npmScripts, detectedRunCommand: `node "${rel}"` };
      if (ext === '.ts') return { npmScripts, detectedRunCommand: `npx tsx "${rel}"` };
      if (ext === '.ps1')
        return { npmScripts, detectedRunCommand: `powershell -ExecutionPolicy Bypass -File "${rel}"` };
      if (ext === '.sh') return { npmScripts, detectedRunCommand: `bash "${rel}"` };
      if (ext === '.go') return { npmScripts, detectedRunCommand: `go run "${rel}"` };
      if (ext === '.rs') return { npmScripts, detectedRunCommand: 'cargo run' };
    }

    if (npmScripts.dev) return { npmScripts, detectedRunCommand: 'npm run dev' };
    if (npmScripts.start) return { npmScripts, detectedRunCommand: 'npm run start' };
    if (npmScripts.test) return { npmScripts, detectedRunCommand: 'npm test' };
    if (fs.existsSync(path.join(workspacePath, 'main.py')))
      return { npmScripts, detectedRunCommand: 'python main.py' };
    if (fs.existsSync(path.join(workspacePath, 'app.py')))
      return { npmScripts, detectedRunCommand: 'python app.py' };
    if (fs.existsSync(path.join(workspacePath, 'Cargo.toml')))
      return { npmScripts, detectedRunCommand: 'cargo run' };

    return { npmScripts, detectedRunCommand: '' };
  }

  getProjectInfo(workspacePath: string, activeFilePath?: string): ProjectInfo {
    const recentProjects = this.recordRecentProject(workspacePath);
    const { npmScripts, detectedRunCommand } = this.detectRunCommand(workspacePath, activeFilePath);
    return {
      workspacePath,
      name: path.basename(workspacePath) || workspacePath,
      recentProjects,
      npmScripts,
      detectedRunCommand,
    };
  }

  getScriptStatus(): ScriptRunStatus {
    return { ...this.status };
  }

  startScript(
    command: string,
    cwd: string,
    onOutput: (text: string, stream: 'stdout' | 'stderr' | 'system') => void,
    onStatusChange: (status: ScriptRunStatus) => void
  ): ScriptRunStatus {
    this.stopScript(onStatusChange);
    const trimmed = command.trim();
    if (!trimmed) return this.status;

    const isWin = os.platform() === 'win32';
    const exe = isWin ? 'powershell.exe' : '/bin/bash';
    const args = isWin ? buildPowerShellArgs(trimmed) : ['-lc', trimmed];

    onOutput(`\n▶ [Run Script] ${trimmed}\n`, 'system');

    const proc = spawn(exe, args, {
      cwd: cwd || process.cwd(),
      env: { ...process.env },
      windowsHide: true,
      // POSIX: lead a process group so Stop also kills the dev server the script started.
      detached: !isWin,
    });
    const runId = ++this.runSeq;
    // A stopped/replaced run must not overwrite the status of the run that superseded it.
    const isCurrent = () => this.runSeq === runId;
    let finished = false;

    this.activeProc = proc;
    this.status = {
      running: true,
      command: trimmed,
      pid: proc.pid,
      startedAt: Date.now(),
      exitCode: null,
    };
    onStatusChange({ ...this.status });

    proc.stdout?.on('data', (buf: Buffer) => onOutput(buf.toString('utf8'), 'stdout'));
    proc.stderr?.on('data', (buf: Buffer) => onOutput(buf.toString('utf8'), 'stderr'));

    proc.stdin?.on('error', () => {
      // ignore broken pipe
    });

    proc.on('close', (code) => {
      if (finished) return;
      finished = true;
      if (this.activeProc === proc) {
        this.activeProc = null;
      }
      onOutput(`\n■ [Script exited with code ${code ?? 0}]\n`, 'system');
      if (!isCurrent()) return;
      this.status = {
        ...this.status,
        running: false,
        exitCode: code ?? 0,
      };
      onStatusChange({ ...this.status });
    });

    proc.on('error', (err) => {
      if (finished) return;
      finished = true;
      onOutput(`\n[Script error] ${err.message}\n`, 'stderr');
      if (this.activeProc === proc) this.activeProc = null;
      if (!isCurrent()) return;
      this.status = { ...this.status, running: false, exitCode: 1 };
      onStatusChange({ ...this.status });
    });

    return { ...this.status };
  }

  stopScript(onStatusChange?: (status: ScriptRunStatus) => void): ScriptRunStatus {
    const proc = this.activeProc;
    this.activeProc = null;
    if (proc && proc.pid) {
      killProcessTree(proc);
    }
    this.status = { ...this.status, running: false };
    onStatusChange?.({ ...this.status });
    return { ...this.status };
  }

  async getGitStatus(workspacePath: string): Promise<GitStatusSummary> {
    if (!workspacePath || !fs.existsSync(workspacePath)) {
      return { isRepo: false, branch: '', files: {}, changedCount: 0 };
    }

    const runGit = (args: string[]): Promise<string | null> =>
      new Promise((resolve) => {
        const git = gitLaunch(args, workspacePath);
        execFile(
          git.exe,
          git.args,
          { cwd: workspacePath, timeout: 4000, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
          (err, stdout) => {
            if (err) resolve(null);
            else resolve(stdout);
          }
        );
      });

    const branchOut = await runGit(['rev-parse', '--abbrev-ref', 'HEAD']);
    if (branchOut === null) {
      return { isRepo: false, branch: '', files: {}, changedCount: 0 };
    }

    const statusOut = (await runGit(['status', '--porcelain=v1', '-z'])) || '';
    const { files, stagedFiles } = parseGitPorcelainZ(statusOut);

    return {
      isRepo: true,
      branch: branchOut.trim(),
      files,
      stagedFiles,
      changedCount: Object.keys(files).length,
    };
  }

  async gitStage(workspacePath: string, relPaths: string[]): Promise<{ ok: boolean; error?: string }> {
    return new Promise((resolve) => {
      const args = relPaths.length > 0 ? ['add', '--', ...relPaths] : ['add', '-A'];
      execFile('git', args, { cwd: workspacePath, timeout: 8000, windowsHide: true }, (err, _out, stderr) => {
        if (err) resolve({ ok: false, error: (stderr || err.message).trim() });
        else resolve({ ok: true });
      });
    });
  }

  async gitUnstage(workspacePath: string, relPaths: string[]): Promise<{ ok: boolean; error?: string }> {
    return new Promise((resolve) => {
      const args = relPaths.length > 0 ? ['reset', 'HEAD', '--', ...relPaths] : ['reset', 'HEAD'];
      execFile('git', args, { cwd: workspacePath, timeout: 8000, windowsHide: true }, (err, _out, stderr) => {
        if (err) resolve({ ok: false, error: (stderr || err.message).trim() });
        else resolve({ ok: true });
      });
    });
  }

  async gitCommit(workspacePath: string, message: string): Promise<{ ok: boolean; output: string }> {
    const clean = message.trim();
    if (!clean) return { ok: false, output: 'Commit message cannot be empty.' };
    return new Promise((resolve) => {
      execFile(
        'git',
        ['commit', '-m', clean],
        { cwd: workspacePath, timeout: 12000, windowsHide: true },
        (err, stdout, stderr) => {
          if (err) resolve({ ok: false, output: (stderr || stdout || err.message).trim() });
          else resolve({ ok: true, output: (stdout || 'Committed successfully.').trim() });
        }
      );
    });
  }

  async getGitDiff(workspacePath: string, filePath?: string, staged = false): Promise<string> {
    return new Promise((resolve) => {
      const args = ['diff'];
      if (staged) args.push('--staged');
      if (filePath) args.push('--', filePath);
      const git = gitLaunch(args, workspacePath);
      execFile(
        git.exe,
        git.args,
        { cwd: workspacePath, timeout: 8000, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
        (err, stdout, stderr) => {
          if (err) resolve(stderr || err.message);
          // Cap what crosses IPC / goes into prompts; a 16MB diff would freeze the renderer.
          else resolve(stdout.trim().slice(0, 400_000) || '(No git diff changes)');
        }
      );
    });
  }
}
