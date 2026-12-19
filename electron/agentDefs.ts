import fs from 'node:fs';
import path from 'node:path';

/**
 * Ottobot definitions as files:
 *
 *   ---
 *   name: test-runner
 *   description: Runs the test suite and reports failures with file:line
 *   tools: read_file, search_files, run_shell, run_tests
 *   model: qwen3:4b
 *   mode: agent            # guide (read-only) | pair | agent
 *   maxSteps: 8
 *   isolation: worktree    # optional: edit in its own git worktree + branch
 *   ---
 *   You run tests. Report only failures, each with file:line and the key error line.
 *
 * Project files: `<workspace>/.otto/agents/*.md`. Your own: `~/.simpleagent/agents/*.md`.
 * A project definition wins over a personal one with the same name.
 */
export interface AgentDef {
  name: string;
  description: string;
  /** Tool allowlist; empty means the normal Ottobot tool set. */
  tools: string[];
  model?: string;
  mode?: 'guide' | 'pair' | 'agent';
  maxSteps?: number;
  /** `isolation: worktree` in the frontmatter: run in its own git worktree. */
  isolate?: boolean;
  prompt: string;
  file: string;
  scope: 'project' | 'user';
}

function parseList(v: string): string[] {
  return v
    .replace(/^\[|\]$/g, '')
    .split(/[,\s]+/)
    .map((x) => x.trim().replace(/^['"]|['"]$/g, ''))
    .filter(Boolean);
}

export function parseAgentDef(text: string, file: string, scope: AgentDef['scope']): AgentDef | null {
  const m = text.replace(/^﻿/, '').match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  const meta: Record<string, string> = {};
  let body = text;
  if (m) {
    body = m[2];
    for (const line of m[1].split(/\r?\n/)) {
      const kv = line.match(/^\s*([A-Za-z_][\w-]*)\s*:\s*(.*?)\s*(#.*)?$/);
      if (kv) meta[kv[1].toLowerCase()] = kv[2].replace(/^['"]|['"]$/g, '');
    }
  }
  const name = (meta.name || path.basename(file, path.extname(file))).trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
  if (!name) return null;
  const mode = meta.mode as AgentDef['mode'];
  const maxSteps = Number(meta.maxsteps ?? meta['max-steps']);
  return {
    name,
    description: (meta.description || body.trim().split('\n')[0] || '').slice(0, 200),
    tools: meta.tools ? parseList(meta.tools) : [],
    model: meta.model || undefined,
    mode: mode === 'guide' || mode === 'pair' || mode === 'agent' ? mode : undefined,
    maxSteps: Number.isFinite(maxSteps) && maxSteps > 0 ? Math.min(20, Math.round(maxSteps)) : undefined,
    isolate: /^(worktree|true|yes)$/i.test(meta.isolation || meta.isolate || '') || undefined,
    prompt: body.trim().slice(0, 6000),
    file,
    scope,
  };
}

function readDir(dir: string, scope: AgentDef['scope']): AgentDef[] {
  try {
    return fs
      .readdirSync(dir)
      .filter((f) => f.toLowerCase().endsWith('.md'))
      .slice(0, 50)
      .map((f) => {
        const file = path.join(dir, f);
        try {
          return parseAgentDef(fs.readFileSync(file, 'utf8'), file, scope);
        } catch {
          return null;
        }
      })
      .filter((d): d is AgentDef => d !== null);
  } catch {
    return [];
  }
}

export function loadAgentDefs(workspacePath: string, dataDir: string): AgentDef[] {
  const byName = new Map<string, AgentDef>();
  for (const d of readDir(path.join(dataDir, 'agents'), 'user')) byName.set(d.name, d);
  if (workspacePath) for (const d of readDir(path.join(workspacePath, '.otto', 'agents'), 'project')) byName.set(d.name, d);
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}
