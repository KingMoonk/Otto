import React, { useState } from 'react';
import { FileEdit, FilePlus2, RotateCcw } from 'lucide-react';
import type { TurnChanges } from '../../shared/turnChanges';

/** After a task: which files Otto created or changed, with one Undo for the whole turn. */
export const TurnChangesCard: React.FC<{
  changes: TurnChanges;
  workspacePath?: string;
  onUndo: (ids: string[]) => Promise<void>;
  onOpenFile?: (fullPath: string) => void;
}> = ({ changes, workspacePath, onUndo, onOpenFile }) => {
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const created = changes.files.filter((f) => f.created).length;
  const edited = changes.files.length - created;
  const shown = expanded ? changes.files : changes.files.slice(0, 6);
  const parts = [created ? `created ${created} file${created > 1 ? 's' : ''}` : '', edited ? `changed ${edited}` : '']
    .filter(Boolean)
    .join(', ');
  const fullPath = (p: string) => (/^([a-z]:|\/)/i.test(p) || !workspacePath ? p : `${workspacePath.replace(/[\\/]$/, '')}/${p}`);
  return (
    <div className={`ml-12 mt-1 max-w-[680px] rounded-xl border px-3 py-2 text-[11px] ${changes.undone ? 'border-zinc-800 bg-zinc-900/40 text-zinc-500' : 'border-zinc-800 bg-[#0b0e15] text-zinc-300'}`}>
      <div className="flex items-center gap-2">
        <span className="flex-1">
          {changes.undone ? 'Undone: files are back to how they were before this task.' : `Otto ${parts}.`}
        </span>
        {!changes.undone && (
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onUndo(changes.undoIds);
              } finally {
                setBusy(false);
              }
            }}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-zinc-700 hover:border-rose-400/60 hover:text-rose-200 disabled:opacity-50"
            title="Put these files back the way they were before this task (changes made by commands, like installs, stay)"
          >
            <RotateCcw className="w-3 h-3" /> {busy ? 'Undoing…' : 'Undo'}
          </button>
        )}
      </div>
      <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5">
        {shown.map((f) => {
          const Icon = f.created ? FilePlus2 : FileEdit;
          return (
            <button
              key={f.path}
              type="button"
              disabled={changes.undone || !onOpenFile}
              onClick={() => onOpenFile?.(fullPath(f.path))}
              className={`inline-flex items-center gap-1 font-mono ${changes.undone ? 'line-through' : 'hover:text-sky-300'}`}
              title={f.created ? 'New file' : 'Changed'}
            >
              <Icon className={`w-3 h-3 ${f.created ? 'text-emerald-400' : 'text-amber-300'}`} />
              {f.path}
            </button>
          );
        })}
        {!expanded && changes.files.length > shown.length && (
          <button type="button" className="text-zinc-500 hover:text-zinc-300" onClick={() => setExpanded(true)}>
            +{changes.files.length - shown.length} more
          </button>
        )}
      </div>
    </div>
  );
};
