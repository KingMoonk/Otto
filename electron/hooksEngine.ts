import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Hooks: user commands Otto runs at fixed points of a turn, like Claude Code's hooks.
 *
 * Files (both optional, merged; user hooks run first):
 * - `~/.simpleagent/hooks.json`        your own hooks, always trusted
 * - `<workspace>/.otto/hooks.json`     project hooks, run only after you trust that exact file
 *   (`/hooks trust`), since a cloned repo could otherwise run commands on your machine
 *
 * Format:
 *   { "hooks": { "PostToolUse": [ { "matcher": "write_file|edit_file", "command": "npx prettier --write \"$OTTO_FILE\"" } ] } }
 *
 * Each command gets the event as JSON on stdin and in env vars (OTTO_EVENT, OTTO_TOOL, OTTO_FILE,
 * OTTO_WORKSPACE). Exit 0 = fine (stdout is shown to the agent for PostToolUse, UserPromptSubmit
 * and Stop). Exit 2 = block: stderr (or stdout) is the reason the agent sees. For PreToolUse, any other
 * exit, a timeout or an invalid matcher also blocks; for the other events it is logged and ignored.
 */
export type HookEvent = 'UserPromptSubmit' | 'PreToolUse' | 'PostToolUse' | 'Stop';
export const HOOK_EVENTS: HookEvent[] = ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop'];

export interface HookDef {
  /** Regex on the tool name (tool events only). Empty or missing matches every tool. */
  matcher?: string;
  command: string;
  /** Seconds, default 60, max 300. */
  timeout?: number;
}

export interface HooksFile {
  hooks?: Partial<Record<HookEvent, HookDef[]>>;
}

export interface HookPayload {
  tool?: string;
  args?: Record<string, unknown>;
  result?: string;
  prompt?: string;
  /** Stop: files edited this turn and the draft answer. */
  editedFiles?: string[];
  answer?: string;
}

export interface HookOutcome {
  /** Set when a hook exited 2: the agent is told this and the action is blocked. */
  block?: string;
  /** stdout from hooks that exited 0, for the agent to read. */
  context?: string;
}

export interface HookSource {
  file: string;
  scope: 'user' | 'project';
  trusted: boolean;
  hash: string;
  hooks: Partial<Record<HookEvent, HookDef[]>>;
  error?: string;
}

const MAX_OUT = 2000;

export function hashText(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);
}

function readHooksFile(file: string): { hooks: Partial<Record<HookEvent, HookDef[]>>; hash: string; error?: string } | null {
  if (!fs.existsSync(file)) return null;
  try {
    const text = fs.readFileSync(file, 'utf8');
    const parsed = JSON.parse(text.replace(/^﻿/, '')) as HooksFile;
    const hooks: Partial<Record<HookEvent, HookDef[]>> = {};
    for (const ev of HOOK_EVENTS) {
      const list = parsed.hooks?.[ev];
      if (!Array.isArray(list)) continue;
      hooks[ev] = list
        .filter((h): h is HookDef => Boolean(h) && typeof h.command === 'string' && h.command.trim().length > 0)
        .map((h) => ({ matcher: typeof h.matcher === 'string' ? h.matcher : undefined, command: h.command, timeout: h.timeout }));
    }
    return { hooks, hash: hashText(text) };
  } catch (err) {
    return { hooks: {}, hash: '', error: `Invalid hooks file: ${(err as Error).message}` };
  }
}

export class HooksEngine {
  constructor(
    private dataDir: string,
    private log: (msg: string) => void = () => {}
  ) {}

  projectFile(workspacePath: string): string {
    return path.join(workspacePath, '.otto', 'hooks.json');
  }

  userFile(): string {
    return path.join(this.dataDir, 'hooks.json');
  }

  /** Hook files for a workspace, with whether each one may run. */
  sources(workspacePath: string, trusted: Record<string, string> = {}): HookSource[] {
    const out: HookSource[] = [];
    const user = readHooksFile(this.userFile());
    if (user) out.push({ file: this.userFile(), scope: 'user', trusted: true, ...user });
    if (workspacePath) {
      const pf = this.projectFile(workspacePath);
      const proj = readHooksFile(pf);
      if (proj) out.push({ file: pf, scope: 'project', trusted: Boolean(proj.hash) && trusted[path.resolve(pf).toLowerCase()] === proj.hash, ...proj });
    }
    return out;
  }

  /** True if any trusted hook is registered for this event (cheap check before building payloads). */
  has(event: HookEvent, workspacePath: string, trusted: Record<string, string> = {}): boolean {
    return this.sources(workspacePath, trusted).some((s) => s.trusted && (s.hooks[event]?.length || 0) > 0);
  }

  async run(
    event: HookEvent,
    payload: HookPayload,
    workspacePath: string,
    trusted: Record<string, string> = {},
    signal?: AbortSignal
  ): Promise<HookOutcome> {
    const contexts: string[] = [];
    for (const src of this.sources(workspacePath, trusted)) {
      if (!src.trusted) continue;
      for (const hook of src.hooks[event] || []) {
        if (payload.tool && hook.matcher) {
          let re: RegExp;
          try {
            re = new RegExp(`^(?:${hook.matcher})$`);
          } catch {
            this.log(`[hooks] bad matcher "${hook.matcher}" in ${src.file}`);
            if (event === 'PreToolUse') {
              return {
                block: `PreToolUse hook has an invalid matcher "${hook.matcher}" in ${src.file} — blocked (fail-closed).`,
                context: contexts.join('\n') || undefined,
              };
            }
            continue;
          }
          if (!re.test(payload.tool)) continue;
        }
        const res = await this.exec(hook, event, payload, workspacePath, signal);
        if (res.code === 2) {
          const reason = (res.stderr.trim() || res.stdout.trim() || `Blocked by a ${event} hook.`).slice(0, MAX_OUT);
          this.log(`[hooks] ${event} blocked by "${hook.command}": ${reason.slice(0, 200)}`);
          return { block: reason, context: contexts.join('\n') || undefined };
        }
        if (res.code === 0) {
          if (res.stdout.trim()) contexts.push(res.stdout.trim().slice(0, MAX_OUT));
        } else if (event === 'PreToolUse' && !signal?.aborted) {
          // PreToolUse hooks act as safety/policy gates: fail closed if the hook crashes or times out.
          const detail = (res.stderr.trim() || res.stdout.trim()).slice(0, MAX_OUT);
          const reason = `PreToolUse hook failed (exit ${res.code})${detail ? `: ${detail}` : ''} — blocked (fail-closed).`;
          this.log(`[hooks] ${event} hook "${hook.command}" failed closed (exit ${res.code}): ${detail.slice(0, 200)}`);
          return { block: reason, context: contexts.join('\n') || undefined };
        } else {
          this.log(`[hooks] ${event} hook "${hook.command}" failed (exit ${res.code}): ${res.stderr.trim().slice(0, 200)}`);
        }
      }
    }
    return { context: contexts.length ? contexts.join('\n').slice(0, MAX_OUT * 2) : undefined };
  }

  private exec(
    hook: HookDef,
    event: HookEvent,
    payload: HookPayload,
    workspacePath: string,
    signal?: AbortSignal
  ): Promise<{ code: number; stdout: string; stderr: string }> {
    return new Promise((resolve) => {
      const file = typeof payload.args?.path === 'string' ? path.resolve(workspacePath, payload.args.path) : '';
      const env = {
        ...process.env,
        OTTO_EVENT: event,
        OTTO_TOOL: payload.tool || '',
        OTTO_FILE: file,
        OTTO_WORKSPACE: workspacePath,
      };
      const timeoutMs = Math.min(300, Math.max(1, Number(hook.timeout) || 60)) * 1000;
      let stdout = '';
      let stderr = '';
      let done = false;
      const finish = (code: number) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve({ code, stdout, stderr });
      };
      let child: ReturnType<typeof spawn>;
      try {
        child = spawn(hook.command, { cwd: workspacePath || undefined, env, shell: true, windowsHide: true, signal });
      } catch (err) {
        resolve({ code: -1, stdout: '', stderr: (err as Error).message });
        return;
      }
      const timer = setTimeout(() => {
        stderr += `\nTimed out after ${timeoutMs / 1000}s`;
        try {
          child.kill();
        } catch {
          // already gone
        }
        finish(-1);
      }, timeoutMs);
      child.stdout?.on('data', (d) => (stdout = (stdout + d).slice(-MAX_OUT * 4)));
      child.stderr?.on('data', (d) => (stderr = (stderr + d).slice(-MAX_OUT * 4)));
      child.on('error', (err) => {
        stderr += err.message;
        finish(-1);
      });
      child.on('close', (code) => finish(code ?? -1));
      try {
        child.stdin?.end(JSON.stringify({ event, workspace: workspacePath, ...payload, result: payload.result?.slice(0, 8000) }));
      } catch {
        // hook didn't read stdin
      }
    });
  }
}
