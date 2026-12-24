import React from 'react';
import type { FileMatches } from '../lib/panelHelpers';

/** Below the results of a file search: nothing found, or more than are listed. */
export const FileMatchNote: React.FC<{ query: string; found: FileMatches; onClear: () => void }> = ({ query, found, onClear }) => {
  if (!query.trim() || (found.total > 0 && found.shown === found.total)) return null;
  if (found.total > 0) {
    return (
      <div role="status" className="text-[11px] text-slate-400 text-center py-2 px-3">
        Showing {found.shown} of {found.total} matches. Type more to narrow them down.
      </div>
    );
  }
  return (
    <div role="status" className="text-xs text-slate-400 text-center py-8 px-3 space-y-2">
      <div className="truncate">No files match &ldquo;{query.trim()}&rdquo;</div>
      <button type="button" onClick={onClear} className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px]">
        Clear filter
      </button>
    </div>
  );
};
