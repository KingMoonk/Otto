import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Code2, FileCode2, GitBranch, Sparkles } from 'lucide-react';
import type { CodeSymbolDef, FileEntry } from '../../shared/types';
import { getApi } from '../lib/ipc';

export interface PinnedMention {
  id: string;
  kind: 'file' | 'symbol' | 'git' | 'problems';
  label: string;
  path?: string;
  line?: number;
}

interface MentionPickerProps {
  query: string | null; // text after `@` when active, or null when closed
  /**
   * The composer the picker belongs to. Keyboard handling (arrows/Enter/Tab/Escape) only applies while
   * this element has focus, so the picker never hijacks keys typed into other inputs or dialogs.
   */
  inputRef?: React.RefObject<HTMLTextAreaElement | HTMLInputElement | null>;
  files: FileEntry[];
  onSelect: (item: PinnedMention) => void;
  onClose: () => void;
}

function flattenFiles(entries: FileEntry[], out: FileEntry[] = []): FileEntry[] {
  for (const e of entries) {
    if (e.isDirectory && e.children) {
      flattenFiles(e.children, out);
    } else if (!e.isDirectory) {
      out.push(e);
    }
  }
  return out;
}

export const MentionPicker: React.FC<MentionPickerProps> = ({
  query,
  inputRef,
  files,
  onSelect,
  onClose,
}) => {
  const api = getApi();
  const [symbolHits, setSymbolHits] = useState<CodeSymbolDef[]>([]);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const flatFiles = useMemo(() => flattenFiles(files), [files]);

  useEffect(() => {
    if (query === null) {
      setSymbolHits([]);
      return;
    }
    const q = query.trim();
    if (q.length < 2) {
      setSymbolHits([]);
      return;
    }
    let cancelled = false;
    const t = setTimeout(() => {
      void api
        .codeIndexSearch(q, 5)
        .then((res: { symbols: CodeSymbolDef[] }) => {
          // Ignore responses for an older query that arrive after the user kept typing.
          if (!cancelled) setSymbolHits(res.symbols || []);
        })
        .catch(() => {
          if (!cancelled) setSymbolHits([]);
        });
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [api, query]);

  const options = useMemo<PinnedMention[]>(() => {
    if (query === null) return [];
    const q = query.trim().toLowerCase();
    const list: PinnedMention[] = [];

    if (!q || 'git'.includes(q) || 'diff'.includes(q)) {
      list.push({ id: 'mention-git', kind: 'git', label: '@git (status + diff)' });
    }
    if (!q || 'problems'.includes(q) || 'errors'.includes(q) || 'diagnostics'.includes(q)) {
      list.push({ id: 'mention-problems', kind: 'problems', label: '@problems (compiler errors)' });
    }

    const matchedFiles = flatFiles
      .filter(
        (f) =>
          !q ||
          f.name.toLowerCase().includes(q) ||
          f.relativePath.toLowerCase().includes(q)
      )
      .slice(0, 6);

    for (const f of matchedFiles) {
      list.push({
        id: `mention-file-${f.path}`,
        kind: 'file',
        label: f.relativePath,
        path: f.path,
      });
    }

    for (const sym of symbolHits.slice(0, 4)) {
      list.push({
        id: `mention-sym-${sym.file}:${sym.line}:${sym.name}`,
        kind: 'symbol',
        label: `${sym.name} (${sym.file}:${sym.line})`,
        path: sym.file,
        line: sym.line,
      });
    }

    return list.slice(0, 10);
  }, [flatFiles, query, symbolHits]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [query, options.length]);

  useEffect(() => {
    if (query === null || options.length === 0) return;
    const onKey = (e: KeyboardEvent) => {
      if (inputRef?.current && document.activeElement !== inputRef.current) return;
      if (e.isComposing) return;
      let handled = true;
      if (e.key === 'ArrowDown') {
        setSelectedIdx((i) => (i + 1) % options.length);
      } else if (e.key === 'ArrowUp') {
        setSelectedIdx((i) => (i - 1 + options.length) % options.length);
      } else if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey)) {
        // Enter picks the highlighted item instead of sending the half-typed "@query" message.
        onSelect(options[selectedIdx] || options[0]);
      } else if (e.key === 'Escape') {
        onClose();
      } else {
        handled = false;
      }
      if (handled) {
        e.preventDefault();
        // Capture phase + stopPropagation keeps the composer's own Enter/Escape handlers from firing.
        e.stopPropagation();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [inputRef, onClose, onSelect, options, query, selectedIdx]);

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-idx="${selectedIdx}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [selectedIdx]);

  if (query === null || options.length === 0) return null;

  return (
    <div
      ref={listRef}
      role="listbox"
      aria-label="Attach context"
      className="mb-1.5 rounded-xl bg-[#10141d] border border-zinc-700/80 shadow-2xl overflow-hidden max-h-52 overflow-y-auto"
    >
      <div className="px-2.5 py-1 border-b border-zinc-800/80 flex items-center justify-between gap-2 text-[10px] text-zinc-500">
        <span className="flex items-center gap-1 min-w-0 truncate">
          <Sparkles className="w-2.5 h-2.5 text-zinc-400 shrink-0" />
          Attach context (@file, @symbol, @git, @problems)
        </span>
        <span className="shrink-0">↑↓ · Enter/Tab · Esc</span>
      </div>
      {options.map((opt, idx) => (
        <button
          key={opt.id}
          type="button"
          role="option"
          aria-selected={idx === selectedIdx}
          data-idx={idx}
          tabIndex={-1}
          onMouseEnter={() => setSelectedIdx(idx)}
          onMouseDown={(e) => {
            e.preventDefault();
            onSelect(opt);
          }}
          className={`w-full px-2.5 py-1.5 text-left text-xs flex items-center gap-2 transition ${
            idx === selectedIdx
              ? 'bg-zinc-800 text-white'
              : 'text-zinc-300 hover:bg-zinc-800/60'
          }`}
        >
          {opt.kind === 'git' ? (
            <GitBranch className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          ) : opt.kind === 'problems' ? (
            <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          ) : opt.kind === 'symbol' ? (
            <Code2 className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
          ) : (
            <FileCode2 className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
          )}
          <span className="font-mono text-[11px] truncate min-w-0">{opt.label}</span>
          <span className="ml-auto text-[10px] uppercase text-zinc-500 shrink-0">{opt.kind}</span>
        </button>
      ))}
    </div>
  );
};

/**
 * Resolves pinned @-mentions into ready-to-inject text blocks for Ollama!
 */
export async function resolvePinnedMentions(
  mentions: PinnedMention[],
  workspacePath: string
): Promise<string> {
  if (mentions.length === 0) return '';
  const api = getApi();
  const blocks: string[] = [];

  for (const m of mentions) {
    try {
      if (m.kind === 'git') {
        const [st, diff] = await Promise.all([api.getGitStatus(), api.getGitDiff()]);
        blocks.push(
          `[@git context — branch ${st.branch || 'unknown'}, ${st.changedCount} changed]\nFiles: ${Object.entries(st.files).map(([k, v]) => `${v} ${k}`).join(', ') || 'clean'}\n\`\`\`diff\n${(diff || '').slice(0, 3200)}\n\`\`\``
        );
      } else if (m.kind === 'problems') {
        const diags = await api.diagnosticsGet();
        const body =
          diags.length === 0
            ? 'No active compiler errors.'
            : diags
                .slice(0, 15)
                .map((d) => `${d.relativePath}:${d.line}:${d.col} [${d.code || d.severity}] ${d.message}`)
                .join('\n');
        blocks.push(`[@problems — active compiler diagnostics]\n${body}`);
      } else if (m.kind === 'file' && m.path) {
        const res = await api.readFile(m.path);
        if (res.ok) {
          blocks.push(
            `[@file ${m.label}]\n\`\`\`\n${res.content.slice(0, 4200)}\n\`\`\``
          );
        }
      } else if (m.kind === 'symbol' && m.path) {
        // Join with the workspace's own separator (the old code always used "\\", breaking macOS/Linux).
        const isAbsolute = /^[a-zA-Z]:[\\/]/.test(m.path) || m.path.startsWith('/') || m.path.startsWith('\\\\');
        const sep = workspacePath.includes('\\') ? '\\' : '/';
        const abs = isAbsolute
          ? m.path
          : `${workspacePath.replace(/[\\/]+$/, '')}${sep}${m.path.replace(/[\\/]+/g, sep)}`;
        const res = await api.readFile(abs);
        if (res.ok) {
          const lines = res.content.split(/\r?\n/);
          const start = Math.max(1, (m.line || 1) - 6);
          const end = Math.min(lines.length, (m.line || 1) + 45);
          const numbered = lines
            .slice(start - 1, end)
            .map((l, i) => `${start + i}: ${l}`)
            .join('\n');
          blocks.push(`[@symbol ${m.label}]\n\`\`\`\n${numbered}\n\`\`\``);
        }
      }
    } catch (err) {
      // One unreadable mention (deleted file, no git repo) must not block sending the message.
      blocks.push(`[@${m.kind} ${m.label} — could not be loaded: ${err instanceof Error ? err.message : String(err)}]`);
    }
  }

  return blocks.join('\n\n');
}
