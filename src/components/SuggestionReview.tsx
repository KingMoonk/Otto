import React, { useState } from 'react';
import { Check, ChevronDown, ChevronRight, GitPullRequest, X } from 'lucide-react';
import type { EditSuggestion } from '../../shared/types';

interface Props {
  suggestion: EditSuggestion;
  busy?: boolean;
  onAccept: (hunks: number[] | 'all') => void;
  onReject: (hunks: number[] | 'all') => void;
  onJumpToLine?: (line: number) => void;
}

const MAX_LINES_PER_SIDE = 40;

/**
 * GitHub-style review of Otto's suggested changes to the open file: one card per change with
 * removed (red) and added (green) lines, and accept/reject for each change or all of them.
 */
export const SuggestionReview: React.FC<Props> = ({ suggestion, busy, onAccept, onReject, onJumpToLine }) => {
  const [open, setOpen] = useState(true);
  const s = suggestion;
  return (
    <div className="shrink-0 border-b border-violet-500/30 bg-[#0d0b18] max-h-[45%] flex flex-col">
      <div className="px-3 py-1.5 flex items-center justify-between gap-2 text-[11px]">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex items-center gap-1.5 min-w-0 text-violet-200 hover:text-white"
          aria-expanded={open}
        >
          {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
          <GitPullRequest className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate">
            {s.author} suggests {s.hunks.length} change{s.hunks.length === 1 ? '' : 's'}
          </span>
          <span className="font-mono text-emerald-400">+{s.added}</span>
          <span className="font-mono text-rose-400">-{s.removed}</span>
        </button>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            disabled={busy}
            onClick={() => onReject('all')}
            className="px-2 py-0.5 rounded-md border border-zinc-700 text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
          >
            Reject all
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => onAccept('all')}
            className="px-2 py-0.5 rounded-md bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-semibold disabled:opacity-40"
          >
            Accept all
          </button>
        </div>
      </div>
      {s.explanation && open && <div className="px-3 pb-1 text-[10px] text-zinc-400 truncate">{s.explanation}</div>}
      {open && (
        <div className="overflow-auto px-3 pb-2 space-y-2">
          {s.hunks.map((h) => {
            const oldShown = h.oldLines.slice(0, MAX_LINES_PER_SIDE);
            const newShown = h.newLines.slice(0, MAX_LINES_PER_SIDE);
            return (
              <div key={`${s.version}-${h.index}`} className="rounded-lg border border-zinc-800 overflow-hidden">
                <div className="px-2 py-1 bg-zinc-900/80 flex items-center justify-between text-[10px]">
                  <button
                    type="button"
                    onClick={() => onJumpToLine?.(h.baseStart + 1)}
                    className="font-mono text-zinc-400 hover:text-zinc-100"
                    title="Jump to this spot"
                  >
                    Line {h.baseStart + 1}
                    {h.oldLines.length > 1 ? `–${h.baseStart + h.oldLines.length}` : ''}
                  </button>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => onReject([h.index])}
                      className="p-0.5 rounded hover:bg-rose-500/20 text-rose-300 disabled:opacity-40"
                      title="Reject this change"
                      aria-label={`Reject change at line ${h.baseStart + 1}`}
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => onAccept([h.index])}
                      className="p-0.5 rounded hover:bg-emerald-500/20 text-emerald-300 disabled:opacity-40"
                      title="Accept this change"
                      aria-label={`Accept change at line ${h.baseStart + 1}`}
                    >
                      <Check className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                <pre className="text-[11px] leading-snug font-mono overflow-x-auto">
                  {oldShown.map((l, i) => (
                    <div key={`o${i}`} className="px-2 bg-rose-500/10 text-rose-200 whitespace-pre">
                      - {l}
                    </div>
                  ))}
                  {h.oldLines.length > oldShown.length && (
                    <div className="px-2 text-zinc-500">… {h.oldLines.length - oldShown.length} more removed</div>
                  )}
                  {newShown.map((l, i) => (
                    <div key={`n${i}`} className="px-2 bg-emerald-500/10 text-emerald-200 whitespace-pre">
                      + {l}
                    </div>
                  ))}
                  {h.newLines.length > newShown.length && (
                    <div className="px-2 text-zinc-500">… {h.newLines.length - newShown.length} more added</div>
                  )}
                </pre>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
