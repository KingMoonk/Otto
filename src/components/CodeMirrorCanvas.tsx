import React, { useEffect, useRef, useState } from 'react';
import {
  Compartment,
  EditorState,
  Prec,
  StateEffect,
  StateField,
  type Extension,
} from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  WidgetType,
  crosshairCursor,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
} from '@codemirror/view';
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import {
  HighlightStyle,
  bracketMatching,
  foldGutter,
  foldKeymap,
  indentOnInput,
  indentUnit,
  syntaxHighlighting,
} from '@codemirror/language';
import { highlightSelectionMatches, searchKeymap, selectNextOccurrence } from '@codemirror/search';
import { tags as t } from '@lezer/highlight';
import { javascript } from '@codemirror/lang-javascript';
import { python } from '@codemirror/lang-python';
import { json } from '@codemirror/lang-json';
import { html } from '@codemirror/lang-html';
import { css } from '@codemirror/lang-css';
import { markdown } from '@codemirror/lang-markdown';
import { rust } from '@codemirror/lang-rust';
import { sql } from '@codemirror/lang-sql';
import type { CodeDiagnostic, CollabPeer, ProposedEdit } from '../../shared/types';
import { getApi } from '../lib/ipc';
import { yCollab, yUndoManagerKeymap } from 'y-codemirror.next';
import type { CollabDocEntry } from '../lib/collabDocs';

export interface CodeSelectionInfo {
  startLine: number;
  endLine: number;
  text: string;
}

export interface CodeCursorInfo {
  line: number;
  col: number;
  totalLines: number;
  selectionChars: number;
  activeSymbol?: string;
}

// =========================================================================
// Pure editor helpers (exported for unit tests)
// =========================================================================

/** Smallest single replacement turning `oldDoc` into `newDoc` (common prefix/suffix trim). */
export function computeMinimalChange(
  oldDoc: string,
  newDoc: string
): { from: number; to: number; insert: string } | null {
  if (oldDoc === newDoc) return null;
  let prefix = 0;
  const minLen = Math.min(oldDoc.length, newDoc.length);
  while (prefix < minLen && oldDoc.charCodeAt(prefix) === newDoc.charCodeAt(prefix)) {
    prefix++;
  }
  let oldEnd = oldDoc.length;
  let newEnd = newDoc.length;
  while (
    oldEnd > prefix &&
    newEnd > prefix &&
    oldDoc.charCodeAt(oldEnd - 1) === newDoc.charCodeAt(newEnd - 1)
  ) {
    oldEnd--;
    newEnd--;
  }
  return { from: prefix, to: oldEnd, insert: newDoc.slice(prefix, newEnd) };
}

/** True LRU insert: re-inserting a key moves it to most-recent; evicts oldest beyond `max`. */
export function lruSet<K, V>(map: Map<K, V>, key: K, value: V, max: number): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > Math.max(0, max)) {
    const oldest = map.keys().next();
    if (oldest.done) break;
    map.delete(oldest.value);
  }
}

/** Characters of context sent to the FIM model (main process trims further to 2200/900). */
export const FIM_PREFIX_CHARS = 4000;
export const FIM_SUFFIX_CHARS = 1500;

export function sliceFimContext(doc: string, head: number): { prefix: string; suffix: string } {
  const pos = Math.max(0, Math.min(doc.length, head));
  return {
    prefix: doc.slice(Math.max(0, pos - FIM_PREFIX_CHARS), pos),
    suffix: doc.slice(pos, pos + FIM_SUFFIX_CHARS),
  };
}

/** Parse a Go-to-Line query such as `42`, `:42` or `42:7`. Returns null when not a valid line. */
export function parseGoToLineQuery(query: string): { line: number; col?: number } | null {
  const m = query.trim().match(/^:?\s*(\d+)(?:\s*[:,]\s*(\d+))?$/);
  if (!m) return null;
  const line = parseInt(m[1], 10);
  if (!Number.isFinite(line) || line < 1) return null;
  const col = m[2] ? parseInt(m[2], 10) : undefined;
  return col && col >= 1 ? { line, col } : { line };
}

/** Rank workspace files for Ctrl+P quick open (exact > prefix > substring > path > fuzzy). */
export function rankQuickOpenMatches<T extends { name: string; relativePath: string }>(
  files: T[],
  query: string,
  limit = 24
): T[] {
  const q = query.trim().toLowerCase().replace(/\\/g, '/');
  if (!q) return files.slice(0, limit);
  const scored: { file: T; score: number }[] = [];
  for (const f of files) {
    const rel = f.relativePath.toLowerCase().replace(/\\/g, '/');
    const name = f.name.toLowerCase();
    if (name === q) scored.push({ file: f, score: 100 });
    else if (name.startsWith(q)) scored.push({ file: f, score: 80 });
    else if (name.includes(q)) scored.push({ file: f, score: 60 });
    else if (rel.includes(q)) scored.push({ file: f, score: 40 });
    else {
      let qi = 0;
      for (let i = 0; i < rel.length && qi < q.length; i++) {
        if (rel[i] === q[qi]) qi++;
      }
      if (qi === q.length) scored.push({ file: f, score: 20 });
    }
  }
  scored.sort(
    (a, b) =>
      b.score - a.score ||
      a.file.relativePath.length - b.file.relativePath.length ||
      a.file.relativePath.localeCompare(b.file.relativePath)
  );
  return scored.slice(0, limit).map((s) => s.file);
}

/**
 * Rewrites `p` if it equals `oldBase` or lives under it (case-insensitive, either slash style).
 * Returns null when `p` is unrelated. Used to keep open tabs valid after renaming a folder.
 */
export function remapPathPrefix(p: string, oldBase: string, newBase: string): string | null {
  const norm = (s: string) => s.replace(/[\\/]+$/, '');
  const base = norm(oldBase);
  if (!base) return null;
  if (p.toLowerCase() === base.toLowerCase()) return norm(newBase);
  const lowerP = p.toLowerCase();
  const lowerBase = base.toLowerCase();
  if (
    lowerP.startsWith(lowerBase) &&
    (p[base.length] === '\\' || p[base.length] === '/')
  ) {
    return norm(newBase) + p.slice(base.length);
  }
  return null;
}

interface CodeMirrorCanvasProps {
  filePath: string;
  value: string;
  onChange: (nextValue: string) => void;
  /** Receives the editor's exact current document so a fast Ctrl+S never saves stale React state. */
  onSave?: (content: string, filePath: string) => void;
  /** Paths of currently open tabs; cached editor states for other paths are dropped. */
  openPaths?: string[];
  onSelectionChange?: (selection: CodeSelectionInfo | null) => void;
  onCursorChange?: (cursor: CodeCursorInfo) => void;
  onToggleCopilotBubble?: () => void;
  onQuickOpen?: () => void;
  onGoToLine?: () => void;
  jumpToLine?: { line: number; col?: number; nonce: number } | null;
  /** Changing this number moves keyboard focus into the editor. */
  focusToken?: number;
  awarenessLines?: { startLine: number; endLine: number } | null;
  diagnostics?: CodeDiagnostic[];
  pendingEdit?: ProposedEdit | null;
  fimEnabled?: boolean;
  wordWrap?: boolean;
  fontSize?: number;
  showMinimap?: boolean;
  remotePeers?: CollabPeer[];
  readOnly?: boolean;
  /**
   * Live co-editing: returns the shared doc a tab path is bound to (or null). Bound tabs take their
   * text from the shared doc, not `value`, and use its collaborative undo history.
   */
  getCollabDoc?: (path: string) => CollabDocEntry | null | undefined;
  /** Changes when shared docs are opened, replaced or closed, so editors rebind. */
  collabEpoch?: number;
}

// =========================================================================
// Bespoke SimpleAgent "Carbon-Zed" Syntax Highlighting Palette
// Engineered for effortless 12-hour readability, high semantic contrast,
// and razor-sharp token separation across Cyberpunk, Obsidian & Magma themes.
// =========================================================================
const simpleAgentSyntaxStyle = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.operatorKeyword], color: '#c084fc', fontWeight: '500' },
  { tag: [t.definitionKeyword, t.modifier], color: '#a78bfa' },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.labelName], color: '#38bdf8' },
  { tag: [t.typeName, t.className, t.namespace, t.standard(t.typeName)], color: '#2dd4bf' },
  { tag: [t.string, t.special(t.string), t.inserted], color: '#4ade80' },
  { tag: [t.number, t.integer, t.float, t.bool, t.atom, t.self], color: '#fbbf24' },
  { tag: [t.regexp, t.escape, t.special(t.variableName)], color: '#fb7185' },
  { tag: [t.propertyName, t.attributeName], color: '#93c5fd' },
  { tag: [t.variableName], color: '#e2e8f0' },
  { tag: [t.definition(t.variableName), t.definition(t.propertyName)], color: '#f8fafc' },
  { tag: [t.tagName], color: '#f472b6' },
  { tag: [t.angleBracket, t.brace, t.paren, t.squareBracket], color: '#94a3b8' },
  { tag: [t.operator, t.punctuation, t.separator], color: '#7dd3fc' },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: '#5c6b82', fontStyle: 'italic' },
  { tag: [t.meta, t.annotation, t.processingInstruction], color: '#f59e0b' },
  { tag: [t.heading], color: '#38bdf8', fontWeight: '700' },
  { tag: [t.strong], color: '#f8fafc', fontWeight: '700' },
  { tag: [t.emphasis], color: '#e2e8f0', fontStyle: 'italic' },
  { tag: [t.link, t.url], color: '#22d3ee', textDecoration: 'underline' },
  { tag: [t.deleted, t.invalid], color: '#fb7185' },
]);

const simpleAgentBaseTheme = EditorView.theme(
  {
    '&': {
      height: '100%',
      backgroundColor: 'var(--sa-bg, #07090f)',
      color: '#e2e8f0',
    },
    '.cm-scroller': {
      fontFamily: "'Cascadia Code', 'JetBrains Mono', 'Fira Code', Consolas, monospace",
      fontFeatureSettings: '"liga" 1, "calt" 1',
      lineHeight: '1.62',
      overflow: 'auto',
      willChange: 'transform',
    },
    '.cm-content': {
      padding: '10px 0 120px 0',
      caretColor: 'var(--sa-accent, #22d3ee)',
    },
    '.cm-line': {
      padding: '0 14px 0 8px',
    },
    '.cm-gutters': {
      backgroundColor: 'var(--sa-bg, #07090f)',
      color: '#475569',
      borderRight: '1px solid rgba(148, 163, 184, 0.1)',
      paddingRight: '4px',
      userSelect: 'none',
    },
    '.cm-lineNumbers .cm-gutterElement': {
      padding: '0 8px 0 12px',
      minWidth: '42px',
      fontVariantNumeric: 'tabular-nums',
      fontSize: '0.86em',
    },
    '.cm-foldGutter .cm-gutterElement': {
      padding: '0 4px',
      color: '#475569',
      transition: 'color 120ms ease',
    },
    '.cm-foldGutter .cm-gutterElement:hover': {
      color: '#e2e8f0',
    },
    '.cm-activeLineGutter': {
      backgroundColor: 'rgba(34, 211, 238, 0.08)',
      color: '#e2e8f0',
      fontWeight: '600',
    },
    '.cm-activeLine': {
      backgroundColor: 'rgba(148, 163, 184, 0.055)',
    },
    '.cm-selectionBackground, ::selection': {
      backgroundColor: 'rgba(34, 211, 238, 0.22) !important',
    },
    '&.cm-focused .cm-selectionBackground': {
      backgroundColor: 'rgba(34, 211, 238, 0.28) !important',
    },
    '.cm-selectionMatch': {
      backgroundColor: 'rgba(56, 189, 248, 0.16)',
      outline: '1px solid rgba(56, 189, 248, 0.35)',
      borderRadius: '2px',
    },
    '.cm-matchingBracket, .cm-nonmatchingBracket': {
      backgroundColor: 'rgba(34, 211, 238, 0.18)',
      outline: '1px solid rgba(34, 211, 238, 0.5)',
      borderRadius: '2px',
    },
    '.cm-cursor, .cm-dropCursor': {
      borderLeftColor: 'var(--sa-accent, #22d3ee)',
      borderLeftWidth: '2px',
    },
    '.cm-panels': {
      backgroundColor: 'var(--sa-panel, #0c101a)',
      color: '#e2e8f0',
      borderBottom: '1px solid rgba(148, 163, 184, 0.16)',
    },
    '.cm-searchMatch': {
      backgroundColor: 'rgba(251, 191, 36, 0.25)',
      outline: '1px solid rgba(251, 191, 36, 0.5)',
    },
    '.cm-searchMatch.cm-searchMatch-selected': {
      backgroundColor: 'rgba(249, 115, 22, 0.45)',
    },
    '.cm-textfield': {
      backgroundColor: '#07090f',
      border: '1px solid rgba(148, 163, 184, 0.25)',
      borderRadius: '6px',
      color: '#f8fafc',
      padding: '2px 8px',
      fontSize: '12px',
    },
    '.cm-button': {
      backgroundImage: 'none',
      backgroundColor: '#1e293b',
      border: '1px solid rgba(148, 163, 184, 0.2)',
      borderRadius: '6px',
      color: '#e2e8f0',
      padding: '2px 8px',
      fontSize: '11px',
      cursor: 'pointer',
    },
    '.cm-button:hover': {
      backgroundColor: '#334155',
    },
  },
  { dark: true }
);

class FimGhostWidget extends WidgetType {
  constructor(private text: string) {
    super();
  }
  toDOM() {
    const span = document.createElement('span');
    span.className = 'cm-fim-ghost-text';
    span.style.color = 'rgba(148, 163, 184, 0.5)';
    span.style.fontStyle = 'italic';
    span.style.pointerEvents = 'none';
    span.style.whiteSpace = 'pre';
    span.textContent = this.text;
    return span;
  }
  eq(other: FimGhostWidget) {
    return other.text === this.text;
  }
}

const setFimGhostEffect = StateEffect.define<{ pos: number; text: string } | null>();

const fimGhostField = StateField.define<{ pos: number; text: string; decos: DecorationSet }>({
  create: () => ({ pos: 0, text: '', decos: Decoration.none }),
  update(val, tr) {
    let next = val;
    if (tr.docChanged || tr.selection) {
      next = { pos: 0, text: '', decos: Decoration.none };
    }
    for (const ef of tr.effects) {
      if (ef.is(setFimGhostEffect)) {
        const g = ef.value;
        if (!g || !g.text) {
          next = { pos: 0, text: '', decos: Decoration.none };
        } else {
          const clamped = Math.max(0, Math.min(tr.state.doc.length, g.pos));
          next = {
            pos: clamped,
            text: g.text,
            decos: Decoration.set([
              Decoration.widget({ widget: new FimGhostWidget(g.text), side: 1 }).range(clamped),
            ]),
          };
        }
      }
    }
    return next;
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.decos),
});

class GhostReplacementWidget extends WidgetType {
  constructor(private replacement: string, private explanation: string) {
    super();
  }
  toDOM() {
    const wrap = document.createElement('div');
    wrap.className = 'cm-ghost-diff-widget';
    const hdr = document.createElement('div');
    hdr.style.fontSize = '10px';
    hdr.style.opacity = '0.85';
    hdr.style.marginBottom = '4px';
    hdr.textContent = `+ Proposed Replacement (${this.explanation})`;
    const body = document.createElement('div');
    body.textContent = this.replacement;
    wrap.appendChild(hdr);
    wrap.appendChild(body);
    return wrap;
  }
}

const setAwarenessLinesEffect = StateEffect.define<{ startLine: number; endLine: number } | null>();
const setDiagnosticsEffect = StateEffect.define<CodeDiagnostic[]>();
const setGhostDiffEffect = StateEffect.define<ProposedEdit | null>();
const setRemotePeersEffect = StateEffect.define<CollabPeer[]>();

class RemoteCursorWidget extends WidgetType {
  constructor(private name: string, private color: string) {
    super();
  }
  eq(other: RemoteCursorWidget) {
    return other.name === this.name && other.color === this.color;
  }
  toDOM() {
    const wrap = document.createElement('span');
    wrap.style.position = 'relative';
    wrap.style.display = 'inline-block';
    wrap.style.width = '0px';
    wrap.style.height = '1.2em';
    wrap.style.verticalAlign = 'text-bottom';
    wrap.style.pointerEvents = 'none';

    const caret = document.createElement('span');
    caret.style.position = 'absolute';
    caret.style.left = '-1px';
    caret.style.top = '0px';
    caret.style.bottom = '0px';
    caret.style.width = '2px';
    caret.style.backgroundColor = this.color;
    caret.style.borderRadius = '1px';
    caret.style.boxShadow = `0 0 8px ${this.color}`;

    const tag = document.createElement('span');
    tag.textContent = this.name;
    tag.style.position = 'absolute';
    tag.style.left = '-1px';
    tag.style.top = '-15px';
    tag.style.padding = '0px 5px';
    tag.style.borderRadius = '4px 4px 4px 0';
    tag.style.backgroundColor = this.color;
    tag.style.color = '#07090f';
    tag.style.fontSize = '9.5px';
    tag.style.fontWeight = '700';
    tag.style.lineHeight = '14px';
    tag.style.whiteSpace = 'nowrap';
    tag.style.zIndex = '25';
    tag.style.boxShadow = '0 2px 6px rgba(0,0,0,0.45)';

    wrap.appendChild(caret);
    wrap.appendChild(tag);
    return wrap;
  }
}

const remotePeersField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decos, tr) {
    let next = decos.map(tr.changes);
    for (const ef of tr.effects) {
      if (ef.is(setRemotePeersEffect)) {
        const peers = ef.value || [];
        const doc = tr.state.doc;
        const items = [];
        for (const peer of peers) {
          if (peer.isSelf || !peer.cursorLine) continue;
          const clampedLn = Math.max(1, Math.min(doc.lines, peer.cursorLine));
          const lineObj = doc.line(clampedLn);
          const pos = Math.max(lineObj.from, Math.min(lineObj.to, lineObj.from + Math.max(0, (peer.cursorCol || 1) - 1)));
          items.push(
            Decoration.widget({
              widget: new RemoteCursorWidget(peer.name, peer.color || '#22d3ee'),
              side: 1,
            }).range(pos)
          );
          if (peer.selectionStartLine && peer.selectionEndLine) {
            const sLn = doc.line(Math.max(1, Math.min(doc.lines, peer.selectionStartLine)));
            const eLn = doc.line(Math.max(1, Math.min(doc.lines, peer.selectionEndLine)));
            const from = Math.max(sLn.from, Math.min(sLn.to, sLn.from + Math.max(0, (peer.selectionStartCol || 1) - 1)));
            const to = Math.max(eLn.from, Math.min(eLn.to, eLn.from + Math.max(0, (peer.selectionEndCol || 1) - 1)));
            if (to > from) {
              items.push(
                Decoration.mark({
                  attributes: {
                    style: `background-color: ${peer.color || '#22d3ee'}28; border-radius: 2px;`,
                  },
                }).range(from, to)
              );
            }
          }
        }
        next = Decoration.set(items, true);
      }
    }
    return next;
  },
  provide: (f) => EditorView.decorations.from(f),
});

const awareLineDeco = Decoration.line({ class: 'cm-ollama-aware-line' });
const diagErrDeco = Decoration.line({ class: 'cm-diag-error-line' });
const diagWarnDeco = Decoration.line({ class: 'cm-diag-warn-line' });
const diffRemoveDeco = Decoration.line({ class: 'cm-diff-remove-line' });

const diagnosticLineField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decos, tr) {
    let next = decos.map(tr.changes);
    for (const ef of tr.effects) {
      if (ef.is(setDiagnosticsEffect)) {
        const list = ef.value || [];
        const totalLines = tr.state.doc.lines;
        const seenLines = new Set<number>();
        const ranges = [];
        for (const d of list) {
          const ln = Math.max(1, Math.min(totalLines, d.line));
          if (seenLines.has(ln)) continue;
          seenLines.add(ln);
          ranges.push(
            (d.severity === 'error' ? diagErrDeco : diagWarnDeco).range(tr.state.doc.line(ln).from)
          );
        }
        ranges.sort((a, b) => a.from - b.from);
        next = Decoration.set(ranges);
      }
    }
    return next;
  },
  provide: (f) => EditorView.decorations.from(f),
});

const ghostDiffField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decos, tr) {
    let next = decos.map(tr.changes);
    for (const ef of tr.effects) {
      if (ef.is(setGhostDiffEffect)) {
        const edit = ef.value;
        if (!edit || !edit.target) {
          next = Decoration.none;
        } else {
          const docStr = tr.state.doc.toString();
          const idx = docStr.indexOf(edit.target);
          if (idx < 0) {
            next = Decoration.none;
          } else {
            const startLine = tr.state.doc.lineAt(idx).number;
            const endPos = Math.min(docStr.length, idx + edit.target.length);
            const endLine = tr.state.doc.lineAt(endPos).number;
            const items = [];
            for (let ln = startLine; ln <= endLine; ln++) {
              items.push(diffRemoveDeco.range(tr.state.doc.line(ln).from));
            }
            const endLineObj = tr.state.doc.line(endLine);
            items.push(
              Decoration.widget({
                widget: new GhostReplacementWidget(edit.replacement, edit.explanation),
                block: true,
                side: 1,
              }).range(endLineObj.to)
            );
            next = Decoration.set(items, true);
          }
        }
      }
    }
    return next;
  },
  provide: (f) => EditorView.decorations.from(f),
});

const awarenessLineField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decos, tr) {
    let next = decos.map(tr.changes);
    for (const ef of tr.effects) {
      if (ef.is(setAwarenessLinesEffect)) {
        const range = ef.value;
        if (!range) {
          next = Decoration.none;
        } else {
          const totalLines = tr.state.doc.lines;
          const start = Math.max(1, Math.min(totalLines, range.startLine));
          const end = Math.max(start, Math.min(totalLines, range.endLine));
          const items = [];
          for (let ln = start; ln <= end; ln++) {
            items.push(awareLineDeco.range(tr.state.doc.line(ln).from));
          }
          next = Decoration.set(items);
        }
      }
    }
    return next;
  },
  provide: (f) => EditorView.decorations.from(f),
});

export function detectLanguageFromPath(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.tsx')) return 'tsx';
  if (lower.endsWith('.ts') || lower.endsWith('.mts') || lower.endsWith('.cts')) return 'typescript';
  if (lower.endsWith('.jsx')) return 'jsx';
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) return 'javascript';
  if (lower.endsWith('.py') || lower.endsWith('.pyw')) return 'python';
  if (lower.endsWith('.json') || lower.endsWith('.jsonc')) return 'json';
  if (lower.endsWith('.html') || lower.endsWith('.htm') || lower.endsWith('.svg')) return 'html';
  if (lower.endsWith('.css') || lower.endsWith('.scss')) return 'css';
  if (lower.endsWith('.md') || lower.endsWith('.mdx')) return 'markdown';
  if (lower.endsWith('.rs')) return 'rust';
  if (lower.endsWith('.sql')) return 'sql';
  if (lower.endsWith('.ps1')) return 'powershell';
  if (lower.endsWith('.sh') || lower.endsWith('.bash')) return 'shell';
  if (lower.endsWith('.yaml') || lower.endsWith('.yml')) return 'yaml';
  if (lower.endsWith('.toml')) return 'toml';
  return 'plaintext';
}

function getLanguageExtension(filePath: string): Extension[] {
  const lang = detectLanguageFromPath(filePath);
  switch (lang) {
    case 'tsx':
      return [javascript({ typescript: true, jsx: true })];
    case 'typescript':
      return [javascript({ typescript: true })];
    case 'jsx':
      return [javascript({ jsx: true })];
    case 'javascript':
      return [javascript()];
    case 'python':
      return [python()];
    case 'json':
      return [json()];
    case 'html':
      return [html()];
    case 'css':
      return [css()];
    case 'markdown':
      return [markdown()];
    case 'rust':
      return [rust()];
    case 'sql':
      return [sql()];
    default:
      return [];
  }
}

/** Fast O(1)-bounded backward scan for enclosing function/class/component breadcrumb symbol */
function detectActiveSymbol(doc: EditorState['doc'], lineNum: number): string | undefined {
  const scanStart = Math.max(1, lineNum - 120);
  const patterns = [
    /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/,
    /^\s*(?:export\s+)?(?:abstract\s+)?(?:class|interface|type|enum|struct|trait|impl)\s+([A-Za-z_$][\w$]*)/,
    /^\s*(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\(|React\.FC|memo\()/,
    /^\s*(?:public|private|protected|static|async)?\s*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*(?::\s*[^{]+)?\{/,
    /^\s*(?:async\s+)?def\s+([A-Za-z_][\w]*)\s*\(/,
    /^\s*(?:pub\s+)?(?:async\s+)?fn\s+([A-Za-z_][\w]*)/,
  ];
  for (let ln = lineNum; ln >= scanStart; ln--) {
    const txt = doc.line(ln).text;
    for (const rx of patterns) {
      const m = txt.match(rx);
      if (m && m[1] && !/^(if|for|while|switch|catch|return|constructor)$/.test(m[1])) {
        return m[1];
      }
    }
  }
  return undefined;
}

const MAX_CACHED_STATES = 24;

export const CodeMirrorCanvas: React.FC<CodeMirrorCanvasProps> = ({
  filePath,
  value,
  onChange,
  onSave,
  openPaths,
  onSelectionChange,
  onCursorChange,
  onToggleCopilotBubble,
  onQuickOpen,
  onGoToLine,
  jumpToLine,
  focusToken = 0,
  awarenessLines,
  diagnostics,
  pendingEdit,
  fimEnabled = true,
  wordWrap = false,
  fontSize = 13,
  showMinimap = true,
  remotePeers = [],
  readOnly = false,
  getCollabDoc,
  collabEpoch = 0,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const minimapCanvasRef = useRef<HTMLCanvasElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const stateCacheRef = useRef<Map<string, { state: EditorState; scrollTop: number }>>(new Map());
  const activePathRef = useRef<string>('');
  const wrapCompartmentRef = useRef(new Compartment());
  const fontCompartmentRef = useRef(new Compartment());
  const readOnlyCompartmentRef = useRef(new Compartment());
  const [scrollFrac, setScrollFrac] = useState({ top: 0, height: 0.25 });

  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const onSelRef = useRef(onSelectionChange);
  const onCursorRef = useRef(onCursorChange);
  const onBubbleRef = useRef(onToggleCopilotBubble);
  const onQuickOpenRef = useRef(onQuickOpen);
  const onGoToLineRef = useRef(onGoToLine);
  const fimEnabledRef = useRef(fimEnabled);
  const fimTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fimReqIdRef = useRef(0);
  const internalUpdateRef = useRef(false);
  const applyingExternalRef = useRef(false);
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  const openPathsRef = useRef(openPaths);
  openPathsRef.current = openPaths;
  const filePathRef = useRef(filePath);
  filePathRef.current = filePath;
  const getCollabDocRef = useRef(getCollabDoc);
  getCollabDocRef.current = getCollabDoc;
  /** Which shared doc each live/pooled state was built on (a state is stale once its doc is replaced). */
  const boundDocRef = useRef(new WeakMap<EditorState, CollabDocEntry>());
  /** Tab the external-value sync last ran for (detects tab switches). */
  const valueSyncPathRef = useRef('');
  /** Re-syncs the minimap viewport indicator (set once the view is mounted). */
  const scrollSyncRef = useRef<(() => void) | null>(null);
  /** Detaches an in-progress minimap drag if the component unmounts mid-drag. */
  const minimapDragCleanupRef = useRef<(() => void) | null>(null);

  const cancelPendingFim = () => {
    fimReqIdRef.current++;
    if (fimTimerRef.current) {
      clearTimeout(fimTimerRef.current);
      fimTimerRef.current = null;
    }
  };

  onChangeRef.current = onChange;
  onSaveRef.current = onSave;
  onSelRef.current = onSelectionChange;
  onCursorRef.current = onCursorChange;
  onBubbleRef.current = onToggleCopilotBubble;
  onQuickOpenRef.current = onQuickOpen;
  onGoToLineRef.current = onGoToLine;
  fimEnabledRef.current = fimEnabled;

  const createStateForFile = (targetPath: string, initialDocIn: string): EditorState => {
    const shared = getCollabDocRef.current?.(targetPath) || null;
    // A bound editor must start from exactly the shared text or the binding drifts.
    const initialDoc = shared ? shared.text.toString() : initialDocIn;
    const customKeymap = Prec.highest(
      keymap.of([
        {
          key: 'Mod-s',
          run: (view) => {
            onSaveRef.current?.(view.state.doc.toString(), targetPath);
            return true;
          },
        },
        {
          key: 'Mod-p',
          run: () => {
            onQuickOpenRef.current?.();
            return true;
          },
        },
        {
          key: 'Mod-g',
          run: () => {
            onGoToLineRef.current?.();
            return true;
          },
        },
        {
          key: 'Mod-d',
          run: selectNextOccurrence,
        },
        {
          key: 'Shift-Space',
          run: () => {
            onBubbleRef.current?.();
            return true;
          },
        },
        {
          key: 'Tab',
          run: (view) => {
            const ghost = view.state.field(fimGhostField, false);
            if (ghost && ghost.text && !view.state.readOnly) {
              view.dispatch({
                changes: { from: ghost.pos, to: ghost.pos, insert: ghost.text },
                selection: { anchor: ghost.pos + ghost.text.length },
                effects: setFimGhostEffect.of(null),
                scrollIntoView: true,
                userEvent: 'input.complete',
              });
              return true;
            }
            return false;
          },
        },
        {
          key: 'Escape',
          run: (view) => {
            const ghost = view.state.field(fimGhostField, false);
            if (ghost && ghost.text) {
              view.dispatch({ effects: setFimGhostEffect.of(null) });
              return true;
            }
            return false;
          },
        },
      ])
    );

    const state = EditorState.create({
      doc: initialDoc,
      extensions: [
        shared ? yCollab(shared.text, null, { undoManager: shared.undo }) : [],
        EditorState.allowMultipleSelections.of(true),
        indentUnit.of('  '),
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightSpecialChars(),
        shared ? [] : history(),
        foldGutter(),
        drawSelection(),
        dropCursor(),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        rectangularSelection(),
        crosshairCursor(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        syntaxHighlighting(simpleAgentSyntaxStyle, { fallback: true }),
        simpleAgentBaseTheme,
        wrapCompartmentRef.current.of(wordWrap ? EditorView.lineWrapping : []),
        fontCompartmentRef.current.of(
          EditorView.theme({ '&': { fontSize: `${fontSize}px` } }, { dark: true })
        ),
        readOnlyCompartmentRef.current.of(EditorState.readOnly.of(Boolean(readOnly))),
        awarenessLineField,
        diagnosticLineField,
        ghostDiffField,
        fimGhostField,
        remotePeersField,
        ...getLanguageExtension(targetPath),
        customKeymap,
        keymap.of([
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...(shared ? yUndoManagerKeymap : historyKeymap),
          ...foldKeymap,
          ...searchKeymap,
          indentWithTab,
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged || update.selectionSet) {
            // Any edit or cursor move invalidates queued and in-flight FIM requests
            cancelPendingFim();
          }

          if (update.docChanged && !applyingExternalRef.current) {
            internalUpdateRef.current = true;
            const docStr = update.state.doc.toString();
            onChangeRef.current(docStr);
            internalUpdateRef.current = false;

            const sel = update.state.selection;
            const typed = update.transactions.some((tr) => tr.isUserEvent('input'));
            if (
              fimEnabledRef.current &&
              !readOnlyRef.current &&
              typed &&
              sel.ranges.length === 1 &&
              sel.main.empty
            ) {
              const head = sel.main.head;
              const docAtRequest = update.state.doc;
              const { prefix, suffix } = sliceFimContext(docStr, head);
              if (prefix.trim().length >= 8) {
                const reqId = fimReqIdRef.current;
                fimTimerRef.current = setTimeout(() => {
                  fimTimerRef.current = null;
                  if (reqId !== fimReqIdRef.current) return;
                  void getApi()
                    .ollamaFimComplete({ prefix, suffix })
                    .then((res) => {
                      const v = viewRef.current;
                      if (!v || reqId !== fimReqIdRef.current || !fimEnabledRef.current) return;
                      // Doc identity check also rejects results after a tab switch or any edit
                      if (v.state.doc !== docAtRequest) return;
                      if (v.state.selection.main.head !== head) return;
                      const suggestion = (res.completion || '').replace(/\r/g, '');
                      if (suggestion.trim()) {
                        v.dispatch({
                          effects: setFimGhostEffect.of({ pos: head, text: suggestion }),
                        });
                      }
                    })
                    .catch(() => {});
                }, 460);
              }
            }
          }

          if (update.geometryChanged) {
            scrollSyncRef.current?.();
          }

          if (update.selectionSet || update.docChanged) {
            const range = update.state.selection.main;
            const headLine = update.state.doc.lineAt(range.head);
            onCursorRef.current?.({
              line: headLine.number,
              col: range.head - headLine.from + 1,
              totalLines: update.state.doc.lines,
              selectionChars: Math.abs(range.to - range.from),
              activeSymbol: detectActiveSymbol(update.state.doc, headLine.number),
            });

            if (range.empty) {
              onSelRef.current?.(null);
            } else {
              const startLine = update.state.doc.lineAt(range.from).number;
              const endLine = update.state.doc.lineAt(range.to).number;
              const text = update.state.sliceDoc(range.from, range.to);
              onSelRef.current?.({ startLine, endLine, text });
            }
          }
        }),
      ],
    });
    if (shared) boundDocRef.current.set(state, shared);
    return state;
  };

  /** True when a cached state no longer matches its tab's shared-doc binding. */
  const isStaleBinding = (state: EditorState, path: string): boolean => {
    const want = getCollabDocRef.current?.(path) || null;
    const have = boundDocRef.current.get(state) || null;
    if (want !== have) return true;
    // A pooled bound state misses updates while detached from the view.
    return Boolean(want && state.doc.toString() !== want.text.toString());
  };

  // Mount ONE persistent GPU-composited EditorView (Zed-style zero-teardown tab switching!)
  useEffect(() => {
    const parent = containerRef.current;
    if (!parent) return;

    const initialState = createStateForFile(filePath, value);
    const view = new EditorView({ state: initialState, parent });
    viewRef.current = view;
    activePathRef.current = filePath;

    // rAF-coalesced viewport indicator sync (scroll fires far more often than frames)
    let scrollRaf = 0;
    const syncScroll = () => {
      scrollRaf = 0;
      const scroller = view.scrollDOM;
      const total = Math.max(1, scroller.scrollHeight);
      const top = scroller.scrollTop / total;
      const height = Math.min(1, scroller.clientHeight / total);
      setScrollFrac((prev) =>
        Math.abs(prev.top - top) < 0.0005 && Math.abs(prev.height - height) < 0.0005
          ? prev
          : { top, height }
      );
    };
    const onScroll = () => {
      if (!scrollRaf) scrollRaf = requestAnimationFrame(syncScroll);
    };
    scrollSyncRef.current = onScroll;
    view.scrollDOM.addEventListener('scroll', onScroll, { passive: true });
    syncScroll();

    return () => {
      view.scrollDOM.removeEventListener('scroll', onScroll);
      if (scrollRaf) cancelAnimationFrame(scrollRaf);
      scrollSyncRef.current = null;
      cancelPendingFim();
      minimapDragCleanupRef.current?.();
      view.destroy();
      viewRef.current = null;
      activePathRef.current = '';
      stateCacheRef.current.clear();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sub-millisecond cached EditorState swap on tab switch (preserves undo history + scroll + folds!)
  useEffect(() => {
    const view = viewRef.current;
    if (!view || activePathRef.current === filePath) return;

    cancelPendingFim();
    const prevPath = activePathRef.current;
    if (prevPath && (!openPathsRef.current || openPathsRef.current.includes(prevPath))) {
      // True LRU: re-caching moves the entry to most-recent, oldest beyond the cap is evicted
      lruSet(
        stateCacheRef.current,
        prevPath,
        { state: view.state, scrollTop: view.scrollDOM.scrollTop },
        MAX_CACHED_STATES
      );
    }

    const pooled = stateCacheRef.current.get(filePath);
    const cached = pooled && !isStaleBinding(pooled.state, filePath) ? pooled : undefined;
    // The active state lives in the view, not the pool
    stateCacheRef.current.delete(filePath);
    if (cached) {
      // Keep undo history, folds & scroll even if the file changed while hidden;
      // the external-sync effect below applies only the minimal diff to `value`.
      view.setState(cached.state);
      view.scrollDOM.scrollTop = cached.scrollTop;
    } else {
      const freshState = createStateForFile(filePath, value);
      view.setState(freshState);
      view.scrollDOM.scrollTop = 0;
    }
    activePathRef.current = filePath;
    scrollSyncRef.current?.();

    // Sync wrap/font/readOnly compartments immediately onto swapped state and drop any
    // ghost-text suggestion that was frozen inside the cached state
    view.dispatch({
      effects: [
        wrapCompartmentRef.current.reconfigure(wordWrap ? EditorView.lineWrapping : []),
        fontCompartmentRef.current.reconfigure(
          EditorView.theme({ '&': { fontSize: `${fontSize}px` } }, { dark: true })
        ),
        readOnlyCompartmentRef.current.reconfigure(EditorState.readOnly.of(Boolean(readOnly))),
        setFimGhostEffect.of(null),
      ],
    });

    const range = view.state.selection.main;
    const headLine = view.state.doc.lineAt(range.head);
    onCursorRef.current?.({
      line: headLine.number,
      col: range.head - headLine.from + 1,
      totalLines: view.state.doc.lines,
      selectionChars: Math.abs(range.to - range.from),
      activeSymbol: detectActiveSymbol(view.state.doc, headLine.number),
    });
    // Report the restored selection so the parent never shows the previous file's selection
    if (range.empty) {
      onSelRef.current?.(null);
    } else {
      onSelRef.current?.({
        startLine: view.state.doc.lineAt(range.from).number,
        endLine: view.state.doc.lineAt(range.to).number,
        text: view.state.sliceDoc(range.from, range.to),
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filePath]);

  // Drop pooled editor states of tabs that were closed (keeps the pool bounded to real tabs)
  useEffect(() => {
    if (!openPaths) return;
    const keep = new Set(openPaths);
    for (const key of Array.from(stateCacheRef.current.keys())) {
      if (!keep.has(key)) stateCacheRef.current.delete(key);
    }
  }, [openPaths]);

  // Turning FIM off (or going read-only) cancels pending requests and clears visible ghost text
  useEffect(() => {
    if (fimEnabled && !readOnly) return;
    cancelPendingFim();
    const view = viewRef.current;
    if (view && view.state.field(fimGhostField, false)?.text) {
      view.dispatch({ effects: setFimGhostEffect.of(null) });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fimEnabled, readOnly]);

  // Live Word Wrap, Font Size & ReadOnly reconfiguration without losing state
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: [
        wrapCompartmentRef.current.reconfigure(wordWrap ? EditorView.lineWrapping : []),
        fontCompartmentRef.current.reconfigure(
          EditorView.theme({ '&': { fontSize: `${fontSize}px` } }, { dark: true })
        ),
        readOnlyCompartmentRef.current.reconfigure(EditorState.readOnly.of(Boolean(readOnly))),
      ],
    });
  }, [wordWrap, fontSize, readOnly]);

  // Shared docs opened/replaced/closed: rebuild the active editor on its new binding, drop stale pool
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    for (const [key, entry] of Array.from(stateCacheRef.current.entries())) {
      if (isStaleBinding(entry.state, key)) stateCacheRef.current.delete(key);
    }
    const path = activePathRef.current;
    if (!path || !isStaleBinding(view.state, path)) return;
    const sel = view.state.selection.main.head;
    const scrollTop = view.scrollDOM.scrollTop;
    const fresh = createStateForFile(path, view.state.doc.toString());
    view.setState(fresh);
    view.dispatch({ selection: { anchor: Math.min(sel, fresh.doc.length) } });
    view.scrollDOM.scrollTop = scrollTop;
    // Keep the parent's copy of the text in step with the shared doc it now shows
    if (fresh.doc.toString() !== value) onChangeRef.current(fresh.doc.toString());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collabEpoch]);

  // Sync external edits (including 60fps real-time Ollama streaming edits!)
  useEffect(() => {
    const view = viewRef.current;
    if (!view || internalUpdateRef.current || activePathRef.current !== filePath) return;
    // Shared-doc tabs: the shared doc is the source of truth. Right after a tab switch the parent's
    // copy may lag behind it, so pull; later `value` changes are deliberate (reload, restore) and
    // are pushed into the shared doc through the binding.
    const justSwitched = valueSyncPathRef.current !== filePath;
    valueSyncPathRef.current = filePath;
    if (boundDocRef.current.has(view.state) && justSwitched) {
      const doc = view.state.doc.toString();
      if (doc !== value) onChangeRef.current(doc);
      return;
    }
    // Cheap length check first; only stringify when the doc might differ
    if (view.state.doc.length === value.length && view.state.doc.toString() === value) return;
    const change = computeMinimalChange(view.state.doc.toString(), value);
    if (!change) return;
    applyingExternalRef.current = true;
    try {
      view.dispatch({ changes: change });
    } finally {
      applyingExternalRef.current = false;
    }
  }, [value, filePath]);

  // Paint live Ollama awareness line highlights
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ effects: setAwarenessLinesEffect.of(awarenessLines ?? null) });
  }, [awarenessLines, filePath, value]);

  // Paint live LSP/compiler diagnostic squiggles
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ effects: setDiagnosticsEffect.of(diagnostics || []) });
  }, [diagnostics, filePath]);

  // Paint inline Ghost Diff preview inside CodeMirror
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ effects: setGhostDiffEffect.of(pendingEdit ?? null) });
  }, [pendingEdit, filePath, value]);

  // Paint live remote collaborator cursors, name pills & selections
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ effects: setRemotePeersEffect.of(remotePeers || []) });
  }, [remotePeers, filePath, value]);

  // Jump to specific line number
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !jumpToLine) return;
    const clamped = Math.max(1, Math.min(view.state.doc.lines, jumpToLine.line));
    const lineInfo = view.state.doc.line(clamped);
    const pos = Math.min(lineInfo.to, lineInfo.from + Math.max(0, (jumpToLine.col || 1) - 1));
    view.dispatch({
      selection: { anchor: pos },
      effects: EditorView.scrollIntoView(pos, { y: 'center' }),
    });
    view.focus();
  }, [jumpToLine]);

  // Parent-requested focus (e.g. after picking a file in Quick Open)
  useEffect(() => {
    if (!focusToken) return;
    viewRef.current?.focus();
  }, [focusToken]);

  // Ultra-fast GPU Canvas Minimap renderer: samples at most one line per pixel row straight from
  // the CodeMirror document (no full-text split), DPR-sharp, coalesced to one draw per frame and
  // debounced while typing in large files.
  const minimapInputsRef = useRef({ value, diagnostics, awarenessLines });
  minimapInputsRef.current = { value, diagnostics, awarenessLines };
  const minimapRafRef = useRef(0);
  const minimapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const drawMinimap = () => {
    minimapRafRef.current = 0;
    const canvas = minimapCanvasRef.current;
    if (!canvas) return;
    const cssW = canvas.clientWidth;
    const cssH = canvas.clientHeight;
    if (cssW <= 0 || cssH <= 0) return; // hidden (e.g. small window) — nothing to draw
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
    const pxW = Math.round(cssW * dpr);
    const pxH = Math.round(cssH * dpr);
    if (canvas.width !== pxW || canvas.height !== pxH) {
      canvas.width = pxW;
      canvas.height = pxH;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const { value: text, diagnostics: diags, awarenessLines: aware } = minimapInputsRef.current;
    const view = viewRef.current;
    const doc =
      view && activePathRef.current === filePathRef.current ? view.state.doc : null;
    const splitLines = doc ? null : text.split(/\r?\n/);
    const getLine = (idx: number) =>
      doc ? doc.line(idx + 1).text : (splitLines as string[])[idx] || '';

    const W = cssW;
    const H = cssH;
    ctx.clearRect(0, 0, W, H);
    const total = Math.max(1, doc ? doc.lines : (splitLines as string[]).length);
    const diagSet = new Map<number, string>();
    (diags || []).forEach((d) => {
      // Errors win over warnings on the same line
      if (diagSet.get(d.line) === '#f43f5e') return;
      diagSet.set(d.line, d.severity === 'error' ? '#f43f5e' : '#f59e0b');
    });

    const step = total > H ? total / H : 1;
    const lineH = total > H ? 1 : Math.min(2.2, H / total);

    // Awareness band: one rect for the whole range (sampling could skip it in big files)
    if (aware) {
      const start = Math.max(1, Math.min(total, aware.startLine));
      const end = Math.max(start, Math.min(total, aware.endLine));
      const y0 = ((start - 1) / total) * H;
      const y1 = (end / total) * H;
      ctx.fillStyle = 'rgba(16, 185, 129, 0.35)';
      ctx.fillRect(0, y0, W, Math.max(2, y1 - y0));
    }

    for (let i = 0; i < total; i += step) {
      const idx = Math.floor(i);
      const y = (idx / total) * H;
      const line = idx < total ? getLine(idx) : '';

      const trimmed = line.trimStart();
      if (!trimmed) continue;
      const indent = Math.min(24, (line.length - trimmed.length) * 0.8);
      const barW = Math.min(W - indent - 6, Math.max(4, trimmed.length * 0.55));
      if (trimmed.startsWith('//') || trimmed.startsWith('#') || trimmed.startsWith('*')) {
        ctx.fillStyle = 'rgba(100, 116, 139, 0.35)';
      } else if (/^(import|export|function|class|const|let|def|fn|pub|async)\b/.test(trimmed)) {
        ctx.fillStyle = 'rgba(192, 132, 252, 0.55)';
      } else {
        ctx.fillStyle = 'rgba(148, 163, 184, 0.32)';
      }
      ctx.fillRect(4 + indent, y, barW, Math.max(1, lineH - 0.5));
    }

    // Diagnostic markers drawn per diagnostic (never lost to line sampling), errors on top
    const markers = Array.from(diagSet.entries()).sort((a, b) =>
      a[1] === b[1] ? 0 : a[1] === '#f43f5e' ? 1 : -1
    );
    for (const [ln, color] of markers) {
      const clamped = Math.max(1, Math.min(total, ln));
      ctx.fillStyle = color;
      ctx.fillRect(W - 4, ((clamped - 1) / total) * H, 4, Math.max(2, lineH));
    }
  };

  const scheduleMinimapDraw = (debounceMs = 0) => {
    if (minimapTimerRef.current) {
      clearTimeout(minimapTimerRef.current);
      minimapTimerRef.current = null;
    }
    const queueFrame = () => {
      minimapTimerRef.current = null;
      if (!minimapRafRef.current) minimapRafRef.current = requestAnimationFrame(drawMinimap);
    };
    if (debounceMs > 0) minimapTimerRef.current = setTimeout(queueFrame, debounceMs);
    else queueFrame();
  };

  // Redraw on content/diagnostic/awareness changes (debounced for big files while typing)
  useEffect(() => {
    if (!showMinimap) return;
    const lineCount = viewRef.current?.state.doc.lines ?? 0;
    scheduleMinimapDraw(lineCount > 4000 ? 160 : lineCount > 800 ? 40 : 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, diagnostics, awarenessLines, showMinimap, filePath]);

  // Redraw when the minimap is resized or moved to a screen with a different DPR
  useEffect(() => {
    if (!showMinimap) return;
    const canvas = minimapCanvasRef.current;
    if (!canvas) return;
    const ro = new ResizeObserver(() => scheduleMinimapDraw());
    ro.observe(canvas);
    let dprQuery: MediaQueryList | null = null;
    const onDprChange = () => {
      scheduleMinimapDraw();
      dprQuery?.removeEventListener('change', onDprChange);
      dprQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      dprQuery.addEventListener('change', onDprChange);
    };
    dprQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    dprQuery.addEventListener('change', onDprChange);
    return () => {
      ro.disconnect();
      dprQuery?.removeEventListener('change', onDprChange);
      if (minimapRafRef.current) cancelAnimationFrame(minimapRafRef.current);
      minimapRafRef.current = 0;
      if (minimapTimerRef.current) clearTimeout(minimapTimerRef.current);
      minimapTimerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showMinimap]);

  /** Center the editor viewport on the clicked minimap position (same mapping as the indicator). */
  const scrubMinimapTo = (clientY: number, target: HTMLElement) => {
    const view = viewRef.current;
    if (!view) return;
    const rect = target.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientY - rect.top) / Math.max(1, rect.height)));
    const scroller = view.scrollDOM;
    const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    scroller.scrollTop = Math.max(
      0,
      Math.min(maxTop, ratio * scroller.scrollHeight - scroller.clientHeight / 2)
    );
  };

  const indicatorHeightPct = Math.min(100, Math.max(8, scrollFrac.height * 100));
  const indicatorTopPct = Math.max(0, Math.min(100 - indicatorHeightPct, scrollFrac.top * 100));

  return (
    <div className="w-full h-full min-h-0 flex overflow-hidden relative">
      <div ref={containerRef} className="flex-1 min-w-0 h-full overflow-hidden" />
      {showMinimap && (
        <div
          onMouseDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            const target = e.currentTarget;
            scrubMinimapTo(e.clientY, target);
            minimapDragCleanupRef.current?.();
            let moveRaf = 0;
            let lastY = e.clientY;
            const onMove = (mv: MouseEvent) => {
              lastY = mv.clientY;
              if (!moveRaf) {
                moveRaf = requestAnimationFrame(() => {
                  moveRaf = 0;
                  scrubMinimapTo(lastY, target);
                });
              }
            };
            const cleanup = () => {
              if (moveRaf) cancelAnimationFrame(moveRaf);
              window.removeEventListener('mousemove', onMove);
              window.removeEventListener('mouseup', cleanup);
              window.removeEventListener('blur', cleanup);
              if (minimapDragCleanupRef.current === cleanup) minimapDragCleanupRef.current = null;
            };
            minimapDragCleanupRef.current = cleanup;
            window.addEventListener('mousemove', onMove);
            window.addEventListener('mouseup', cleanup);
            window.addEventListener('blur', cleanup);
          }}
          aria-hidden="true"
          className="w-[72px] shrink-0 h-full relative bg-[var(--sa-bg)] border-l border-[var(--sa-border)] cursor-pointer select-none hidden sm:block"
          title="Code Minimap — click or drag to scrub"
        >
          <canvas ref={minimapCanvasRef} className="w-full h-full block" />
          <div
            style={{
              top: `${indicatorTopPct}%`,
              height: `${indicatorHeightPct}%`,
            }}
            className="absolute left-0 right-0 bg-cyan-400/14 border-y border-cyan-400/35 pointer-events-none transition-[top] duration-75"
          />
        </div>
      )}
    </div>
  );
};
