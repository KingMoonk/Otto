import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { CodeDiagnostic } from '../shared/types';
import { launchFor, prepareCommands, type CommandPolicy } from './commandLock';

/**
 * Local Diagnostics / LSP-style Compiler Feed:
 * Runs real project checkers (`tsc --noEmit`, `py_compile`, `cargo check`) and parses exact
 * `file:line:col` errors & warnings for CodeMirror inline squiggles, the bottom Problems tab,
 * and automatic injection into Jack Rabbit's context.
 */
const DIAGNOSTIC_TTL_MS = 30 * 60_000;

export class DiagnosticsEngine {
  private byWorkspace = new Map<string, { at: number; items: CodeDiagnostic[] }>();
  private lastWorkspaceKey = '';
  private inFlight: Promise<CodeDiagnostic[]> | null = null;

  private wsKey(workspacePath: string): string {
    return path.resolve(workspacePath).toLowerCase();
  }

  /** Errors from the last check for this workspace, only if recent (30 min). */
  getLatest(workspacePath?: string): CodeDiagnostic[] {
    const key = workspacePath !== undefined ? this.wsKey(workspacePath) : this.lastWorkspaceKey;
    if (!key) return [];
    const entry = this.byWorkspace.get(key);
    if (!entry || Date.now() - entry.at > DIAGNOSTIC_TTL_MS) return [];
    return entry.items;
  }

  clear(): void {
    this.byWorkspace.clear();
    this.lastWorkspaceKey = '';
  }

  async runWorkspaceCheck(
    workspacePath: string,
    activeFilePath?: string,
    policy: CommandPolicy = {}
  ): Promise<CodeDiagnostic[]> {
    if (!workspacePath || !fs.existsSync(workspacePath)) {
      return [];
    }
    // Loop until truly idle: multiple queued callers must serialize one at a time.
    while (this.inFlight) {
      await this.inFlight.catch(() => {});
    }

    const run = this.executeWorkspaceCheck(workspacePath, activeFilePath, policy);
    this.inFlight = run;
    try {
      return await run;
    } finally {
      if (this.inFlight === run) this.inFlight = null;
    }
  }

  private async executeWorkspaceCheck(
    workspacePath: string,
    activeFilePath: string | undefined,
    policy: CommandPolicy
  ): Promise<CodeDiagnostic[]> {
    const diagnostics: CodeDiagnostic[] = [];
    // Tool calls pass workspace-relative paths; resolve them so the per-file checks below run.
    if (activeFilePath && !path.isAbsolute(activeFilePath)) activeFilePath = path.resolve(workspacePath, activeFilePath);
    const activeExt = activeFilePath ? path.extname(activeFilePath).toLowerCase() : '';
    const activeBase = activeFilePath ? path.basename(activeFilePath).toLowerCase() : '';
    const activeExists = Boolean(activeFilePath && fs.existsSync(activeFilePath));

    // 0. Plain JavaScript syntax (`node --check`) and JSON parse for the edited file.
    if (activeExists && ['.js', '.mjs', '.cjs'].includes(activeExt)) {
      const nodeOut = await this.execQuiet(
        process.execPath,
        ['--check', activeFilePath!],
        workspacePath,
        8000,
        policy,
        { ELECTRON_RUN_AS_NODE: '1' }
      );
      diagnostics.push(...this.parseNodeCheckOutput(nodeOut, workspacePath, activeFilePath!));
    }
    if (activeExists && activeExt === '.json') {
      try {
        if (fs.statSync(activeFilePath!).size < 5_000_000) {
          const jsonDiag = this.checkJson(activeFilePath!, workspacePath);
          if (jsonDiag) diagnostics.push(jsonDiag);
        }
      } catch {
        // file removed or unreadable mid-check
      }
    }

    // 1. TypeScript project check (`tsc --noEmit --pretty false`) — only when relevant to the edited file.
    const wantsTsc =
      !activeFilePath ||
      ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'].includes(activeExt) ||
      activeBase === 'tsconfig.json' ||
      activeBase === 'package.json';
    let ranTsc = false;
    if (wantsTsc && fs.existsSync(path.join(workspacePath, 'tsconfig.json'))) {
      ranTsc = true;
      const localTsc = path.join(workspacePath, 'node_modules', 'typescript', 'bin', 'tsc');
      const tscOut = fs.existsSync(localTsc)
        ? await this.execQuiet(
            process.execPath,
            [localTsc, '--noEmit', '--pretty', 'false'],
            workspacePath,
            25000,
            policy,
            { ELECTRON_RUN_AS_NODE: '1' }
          )
        : await this.execQuiet(
            process.platform === 'win32' ? 'npx.cmd' : 'npx',
            ['tsc', '--noEmit', '--pretty', 'false'],
            workspacePath,
            25000,
            policy
          );
      diagnostics.push(...this.parseTypeScriptOutput(tscOut, workspacePath));
    }

    // 2. Python syntax check for active .py file (prefer workspace .venv python when present).
    if (activeFilePath && activeExt === '.py' && activeExists) {
      const venvPy =
        process.platform === 'win32'
          ? path.join(workspacePath, '.venv', 'Scripts', 'python.exe')
          : path.join(workspacePath, '.venv', 'bin', 'python');
      const pyBin = fs.existsSync(venvPy) ? venvPy : 'python';
      // compile() instead of py_compile: same SyntaxError output without writing __pycache__ into the
      // user's project. The path travels as argv, never through a shell.
      const pyOut = await this.execQuiet(
        pyBin,
        [
          '-c',
          "import sys\nsrc=open(sys.argv[1],'rb').read()\ncompile(src, sys.argv[1], 'exec')",
          activeFilePath,
        ],
        workspacePath,
        8000,
        policy
      );
      diagnostics.push(...this.parsePythonOutput(pyOut, workspacePath, activeFilePath));
    }

    // 3. Rust check if Cargo.toml exists and editing Rust (or whole-workspace check).
    const wantsCargo = !activeFilePath || activeExt === '.rs' || activeBase === 'cargo.toml';
    let ranCargo = false;
    if (wantsCargo && fs.existsSync(path.join(workspacePath, 'Cargo.toml'))) {
      ranCargo = true;
      const cargoOut = await this.execQuiet(
        'cargo',
        ['check', '--message-format=short'],
        workspacePath,
        25000,
        policy
      );
      diagnostics.push(...this.parseColonLineOutput(cargoOut, workspacePath, 'cargo'));
    }

    const wsKey = this.wsKey(workspacePath);
    let merged: CodeDiagnostic[];
    if (!activeFilePath) {
      merged = diagnostics.slice(0, 120);
    } else {
      // Preserve live project-wide errors (tsc/cargo) and other-file syntax errors when editing
      // an unrelated file (e.g., README.md or CSS), while refreshing everything that did run.
      const activeNorm = path.resolve(activeFilePath).toLowerCase();
      const prev = this.getLatest(workspacePath);
      const kept = prev.filter((d) => {
        if (d.source === 'tsc' && ranTsc) return false;
        if (d.source === 'cargo' && ranCargo) return false;
        if (d.source !== 'tsc' && d.source !== 'cargo' && path.resolve(d.filePath).toLowerCase() === activeNorm) {
          return false;
        }
        return true;
      });
      const seen = new Set<string>();
      merged = [];
      for (const d of [...diagnostics, ...kept]) {
        if (seen.has(d.id)) continue;
        seen.add(d.id);
        merged.push(d);
        if (merged.length >= 120) break;
      }
    }

    this.byWorkspace.set(wsKey, { at: Date.now(), items: merged });
    if (this.byWorkspace.size > 16) {
      const oldest = this.byWorkspace.keys().next().value;
      if (oldest && oldest !== wsKey) this.byWorkspace.delete(oldest);
    }
    this.lastWorkspaceKey = wsKey;
    return merged;
  }

  parseTypeScriptOutput(output: string, workspacePath: string): CodeDiagnostic[] {
    const out: CodeDiagnostic[] = [];
    // Matches: src/foo.ts(42,10): error TS2339: Property 'x' does not exist...
    const re = /^(.+?)\((\d+),(\d+)\):\s+(error|warning)\s+(TS\d+):\s+(.+)$/gm;
    let m: RegExpExecArray | null;
    while ((m = re.exec(output)) !== null) {
      const rel = m[1].trim().replace(/\\/g, '/');
      const full = path.isAbsolute(rel) ? rel : path.resolve(workspacePath, rel);
      const normRel = path.relative(workspacePath, full).replace(/\\/g, '/');
      out.push({
        id: `diag-ts-${normRel}-${m[2]}-${m[3]}-${m[5]}`,
        filePath: full,
        relativePath: normRel,
        line: Number(m[2]) || 1,
        col: Number(m[3]) || 1,
        severity: m[4] === 'warning' ? 'warning' : 'error',
        code: m[5],
        message: m[6].trim(),
        source: 'tsc',
      });
    }
    return out;
  }

  /** `node --check` prints `file:line` then the offending source, a caret line and `SyntaxError: ...`. */
  parseNodeCheckOutput(output: string, workspacePath: string, filePath: string): CodeDiagnostic[] {
    const err = output.match(/^(SyntaxError|ReferenceError|TypeError):\s*(.+)$/m);
    if (!err) return [];
    const lineMatch = output.match(/:(\d+)\r?\n/);
    const line = lineMatch ? Number(lineMatch[1]) : 1;
    const rel = path.relative(workspacePath, filePath).replace(/\\/g, '/');
    return [
      {
        id: `diag-js-${rel}-${line}`,
        filePath,
        relativePath: rel,
        line,
        col: 1,
        severity: 'error',
        code: err[1],
        message: err[2].trim(),
        source: 'node',
      },
    ];
  }

  checkJson(filePath: string, workspacePath: string): CodeDiagnostic | null {
    // tsconfig/jsconfig and VS Code settings allow comments: skip those.
    if (/(^|[\\/])(ts|js)config[^\\/]*\.json$|[\\/]\.vscode[\\/]/i.test(filePath)) return null;
    let text: string;
    try {
      text = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    } catch {
      return null;
    }
    try {
      JSON.parse(text);
      return null;
    } catch (e) {
      const msg = (e as Error).message;
      const pos = Number(msg.match(/position (\d+)/)?.[1]);
      const line = Number.isFinite(pos) ? text.slice(0, pos).split('\n').length : Number(msg.match(/line (\d+)/)?.[1]) || 1;
      const rel = path.relative(workspacePath, filePath).replace(/\\/g, '/');
      return { id: `diag-json-${rel}-${line}`, filePath, relativePath: rel, line, col: 1, severity: 'error', code: 'JSONParseError', message: msg, source: 'json' };
    }
  }

  parsePythonOutput(output: string, workspacePath: string, activeFilePath: string): CodeDiagnostic[] {
    // Only real compile errors; e.g. the Windows Store "Python was not found" stub is not a diagnostic.
    if (!output.trim() || !/(Syntax|Indentation|Tab|Value|Unicode\w*)Error/.test(output)) return [];
    const lineMatch = output.match(/line\s+(\d+)/i);
    const line = lineMatch ? Number(lineMatch[1]) : 1;
    const rel = path.relative(workspacePath, activeFilePath).replace(/\\/g, '/');
    return [
      {
        id: `diag-py-${rel}-${line}`,
        filePath: activeFilePath,
        relativePath: rel,
        line,
        col: 1,
        severity: 'error',
        code: 'SyntaxError',
        message: output.trim().split(/\r?\n/).slice(-2).join(' '),
        source: 'python',
      },
    ];
  }

  parseColonLineOutput(output: string, workspacePath: string, source: string): CodeDiagnostic[] {
    const out: CodeDiagnostic[] = [];
    const re = /^([^\s:][^:]+):(\d+):(\d+):\s+(error|warning)(?:\[([^\]]+)\])?:\s+(.+)$/gm;
    let m: RegExpExecArray | null;
    while ((m = re.exec(output)) !== null) {
      const rel = m[1].trim().replace(/\\/g, '/');
      const full = path.isAbsolute(rel) ? rel : path.resolve(workspacePath, rel);
      out.push({
        id: `diag-${source}-${rel}-${m[2]}-${m[3]}`,
        filePath: full,
        relativePath: path.relative(workspacePath, full).replace(/\\/g, '/'),
        line: Number(m[2]) || 1,
        col: Number(m[3]) || 1,
        severity: m[4] === 'warning' ? 'warning' : 'error',
        code: m[5],
        message: m[6].trim(),
        source,
      });
    }
    return out;
  }

  formatForPrompt(activeFileRel?: string, workspacePath?: string): string {
    const latest = this.getLatest(workspacePath);
    if (latest.length === 0) return '';
    const prioritized = activeFileRel
      ? [
          ...latest.filter((d) => d.relativePath === activeFileRel),
          ...latest.filter((d) => d.relativePath !== activeFileRel),
        ].slice(0, 10)
      : latest.slice(0, 10);

    const lines = ['[LIVE COMPILER / LSP DIAGNOSTICS]'];
    for (const d of prioritized) {
      lines.push(
        `- ${d.severity.toUpperCase()} ${d.relativePath}:${d.line}:${d.col} ${d.code ? `[${d.code}] ` : ''}${d.message}`
      );
    }
    return lines.join('\n');
  }

  private async execQuiet(
    cmd: string,
    args: string[],
    cwd: string,
    timeoutMs: number,
    policy: CommandPolicy,
    env?: Record<string, string>
  ): Promise<string> {
    try {
      await prepareCommands(policy);
    } catch {
      return '';
    }
    return new Promise((resolve) => {
      // Only `.cmd` shims need a shell on Windows. Running everything through cmd.exe used to split
      // file paths with spaces and let `&`/`|` in a workspace file name execute as commands.
      const isScript = process.platform === 'win32' && /\.(cmd|bat)$/i.test(cmd);
      const needsShell = isScript && !policy.lock;
      try {
        // The lock starts programs directly, so a script needs its cmd.exe spelled out.
        const launch = launchFor(isScript && policy.lock ? 'cmd.exe' : cmd, isScript && policy.lock ? ['/d', '/c', cmd, ...args] : args, { ...process.env, ...env }, policy);
        execFile(
          launch.exe,
          launch.args,
          { cwd, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true, shell: needsShell, env: launch.env },
          (err, stdout, stderr) => {
            // Missing tool (ENOENT) must not be reported as a code diagnostic.
            if (err && (err as NodeJS.ErrnoException).code === 'ENOENT') {
              resolve('');
              return;
            }
            resolve(`${stdout || ''}\n${stderr || ''}`);
          }
        );
      } catch {
        resolve('');
      }
    });
  }
}
