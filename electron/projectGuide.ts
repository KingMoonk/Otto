import fs from 'node:fs';
import path from 'node:path';
import { estimateTokens } from './codebaseIndex';

/**
 * Project guide files, like AGENTS.md for Codex or CLAUDE.md for Claude Code.
 *
 * - Root guide: the first of OTTO.md, AGENTS.md, CLAUDE.md at the workspace root, plus
 *   `.otto/rules.md`. Stable across turns, so it lives in the cached system prompt.
 * - Nested guides: AGENTS.md / OTTO.md in folders between the root and the file being worked
 *   on (closest last, so its rules read as the most specific). These change with the open file.
 */
const ROOT_NAMES = ['OTTO.md', 'AGENTS.md', 'CLAUDE.md'];
const NESTED_NAMES = ['OTTO.md', 'AGENTS.md'];
const MAX_FILE_BYTES = 64 * 1024;

function readSafe(file: string): string {
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return '';
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(Math.min(st.size, MAX_FILE_BYTES));
      fs.readSync(fd, buf, 0, buf.length, 0);
      return buf.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return '';
  }
}

/** Drops HTML comments and runs of blank lines; keeps headings, prose, lists and code. */
function tidy(md: string): string {
  let out = md.replace(/^﻿/, '');
  let prev = '';
  while (out !== prev) {
    prev = out;
    out = out.replace(/<!--[\s\S]*?-->/g, '');
  }
  return out
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Cuts text to about `maxTokens`, at a line boundary. */
function fit(text: string, maxTokens: number): string {
  if (estimateTokens(text) <= maxTokens) return text;
  const lines = text.split('\n');
  const out: string[] = [];
  let used = 0;
  for (const ln of lines) {
    const t = estimateTokens(ln) + 1;
    if (used + t > maxTokens) break;
    out.push(ln);
    used += t;
  }
  return `${out.join('\n')}\n…(guide truncated; read the file for the rest)`;
}

export interface GuideBlock {
  text: string;
  tokens: number;
  files: string[];
}

const EMPTY: GuideBlock = { text: '', tokens: 0, files: [] };

export function rootGuideFiles(workspacePath: string): string[] {
  if (!workspacePath) return [];
  const root = ROOT_NAMES.map((n) => path.join(workspacePath, n)).find((f) => fs.existsSync(f));
  const extra = [path.join(workspacePath, '.otto', 'rules.md')].filter((f) => fs.existsSync(f));
  return [...(root ? [root] : []), ...extra];
}

/** The root project guide for the system prompt. */
export function buildRootGuide(workspacePath: string, maxTokens: number): GuideBlock {
  const files = rootGuideFiles(workspacePath);
  if (files.length === 0) return EMPTY;
  const parts = files
    .map((f) => {
      const body = tidy(readSafe(f));
      return body ? `[PROJECT GUIDE: ${path.relative(workspacePath, f).replace(/\\/g, '/')}]\n${body}` : '';
    })
    .filter(Boolean);
  if (parts.length === 0) return EMPTY;
  const text = fit(
    `${parts.join('\n\n')}\n[These are the project's own instructions: follow them over general habits.]`,
    maxTokens
  );
  return { text, tokens: estimateTokens(text), files };
}

/** Guides in sub-folders on the way to the active file (not the root, which buildRootGuide covers). */
export function buildNestedGuides(workspacePath: string, activeFileRel: string | undefined, maxTokens: number): GuideBlock {
  if (!workspacePath || !activeFileRel) return EMPTY;
  const rel = activeFileRel.replace(/\\/g, '/');
  if (rel.startsWith('..') || path.isAbsolute(rel)) return EMPTY;
  const dirs = path.posix.dirname(rel).split('/').filter((d) => d && d !== '.');
  const found: string[] = [];
  for (let i = 1; i <= dirs.length; i++) {
    const dir = path.join(workspacePath, ...dirs.slice(0, i));
    const hit = NESTED_NAMES.map((n) => path.join(dir, n)).find((f) => fs.existsSync(f));
    if (hit) found.push(hit);
  }
  if (found.length === 0) return EMPTY;
  // Closest folder gets the budget first; output keeps outer-to-inner order.
  const per = Math.max(120, Math.floor(maxTokens / found.length));
  const parts = found.map((f) => {
    const body = fit(tidy(readSafe(f)), per);
    return body ? `[FOLDER GUIDE: ${path.relative(workspacePath, f).replace(/\\/g, '/')} — applies to files under this folder]\n${body}` : '';
  });
  const text = parts.filter(Boolean).join('\n\n');
  return text ? { text, tokens: estimateTokens(text), files: found } : EMPTY;
}
