import React, { useRef } from 'react';
import { FileCode2, Search } from 'lucide-react';
import { parseGoToLineQuery } from '../../components/CodeMirrorCanvas';
import { useFocusTrap } from '../../components/dialogHelpers';

export interface QuickOpenFileMatch {
  path: string;
  relativePath: string;
  name: string;
}

interface Props {
  mode: 'files' | 'line' | null;
  query: string;
  setQuery: (q: string) => void;
  selectedIdx: number;
  setSelectedIdx: React.Dispatch<React.SetStateAction<number>>;
  matches: QuickOpenFileMatch[];
  totalLines: number;
  listRef: React.RefObject<HTMLDivElement | null>;
  onClose: () => void;
  onJumpToLine: (target: { line: number; col?: number }) => void;
  onOpenFile: (hit: QuickOpenFileMatch) => void;
  onFocusEditor: () => void;
}

export const QuickOpenModal: React.FC<Props> = ({
  mode,
  query,
  setQuery,
  selectedIdx,
  setSelectedIdx,
  matches,
  totalLines,
  listRef,
  onClose,
  onJumpToLine,
  onOpenFile,
  onFocusEditor,
}) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef, Boolean(mode));
  if (!mode) return null;

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-[130] bg-black/55 backdrop-blur-sm flex items-start justify-center pt-16 px-4"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={mode === 'line' ? 'Go to line' : 'Quick open file'}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-2xl bg-[var(--sa-panel)] border border-[var(--sa-border-strong)] shadow-2xl overflow-hidden focus:outline-none"
      >
        <div className="px-3.5 py-2.5 border-b border-[var(--sa-border)] flex items-center gap-2">
          <Search className="w-4 h-4 text-[var(--sa-accent)] shrink-0" />
          <input
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIdx(0);
            }}
            onKeyDown={(e) => {
              if (mode === 'line') {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  const target = parseGoToLineQuery(query);
                  if (target) onJumpToLine(target);
                  onClose();
                } else if (e.key === 'Escape') {
                  e.stopPropagation();
                  onClose();
                  onFocusEditor();
                }
                return;
              }
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSelectedIdx((i) => Math.min(Math.max(0, matches.length - 1), i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSelectedIdx((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter' && matches[selectedIdx]) {
                e.preventDefault();
                onOpenFile(matches[selectedIdx]);
                onClose();
                onFocusEditor();
              } else if (e.key === 'Escape') {
                e.stopPropagation();
                onClose();
                onFocusEditor();
              }
            }}
            placeholder={
              mode === 'line'
                ? `Go to line (1–${totalLines}) or line:col...`
                : 'Quick Open file by name or fuzzy path (Ctrl+P)...'
            }
            aria-label={mode === 'line' ? 'Go to line' : 'Quick open file'}
            role={mode === 'files' ? 'combobox' : undefined}
            aria-expanded={mode === 'files' ? true : undefined}
            aria-controls={mode === 'files' ? 'sa-quick-open-list' : undefined}
            aria-activedescendant={
              mode === 'files' && matches[selectedIdx] ? `sa-qo-${selectedIdx}` : undefined
            }
            className="flex-1 bg-transparent text-xs font-mono text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
          />
          <kbd className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-400 font-mono">
            ESC
          </kbd>
        </div>
        {mode === 'files' && (
          <div
            ref={listRef}
            id="sa-quick-open-list"
            role="listbox"
            className="max-h-72 overflow-y-auto p-1.5 space-y-0.5"
          >
            {matches.length === 0 ? (
              <div className="text-xs text-zinc-500 text-center py-6">No matching files.</div>
            ) : (
              matches.map((f, idx) => (
                <button
                  key={f.path}
                  id={`sa-qo-${idx}`}
                  role="option"
                  aria-selected={idx === selectedIdx}
                  data-qo-idx={idx}
                  tabIndex={-1}
                  onMouseMove={() => {
                    if (idx !== selectedIdx) setSelectedIdx(idx);
                  }}
                  onClick={() => {
                    onOpenFile(f);
                    onClose();
                    onFocusEditor();
                  }}
                  className={`w-full px-2.5 py-1.5 rounded-lg text-left flex items-center justify-between gap-2 text-xs transition ${
                    idx === selectedIdx
                      ? 'bg-[var(--sa-accent-soft)] text-white border border-[var(--sa-border-strong)]'
                      : 'text-zinc-300 hover:bg-white/5 border border-transparent'
                  }`}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <FileCode2 className="w-3.5 h-3.5 text-cyan-400/80 shrink-0" />
                    <span className="font-medium truncate">{f.name}</span>
                  </span>
                  <span className="text-[10px] font-mono text-zinc-500 truncate max-w-[55%]">
                    {f.relativePath}
                  </span>
                </button>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
};
