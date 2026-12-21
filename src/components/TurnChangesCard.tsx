import React, { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, FileDiff, FileEdit, FilePlus2, RotateCcw } from 'lucide-react';
import { buildInlineDiffPreview, type InlineDiffPreview, type TurnChanges } from '../../shared/turnChanges';
import { getApi, hasElectronBridge } from '../lib/ipc';

/** After a task: which files Otto created or changed, with inline diff preview and one Undo for the whole turn. */
export const TurnChangesCard: React.FC<{
  changes: TurnChanges;
  workspacePath?: string;
  onUndo: (ids: string[]) => Promise<void>;
  onOpenFile?: (fullPath: string) => void;
}> = ({ changes, workspacePath, onUndo, onOpenFile }) => {
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [diffOpen, setDiffOpen] = useState(false);
  const [selectedPath, setSelectedPath] = useState<string>(() => changes.files[0]?.path || '');
  const [diffCache, setDiffCache] = useState<Record<string, InlineDiffPreview | { error: string }>>({});

  const created = changes.files.filter((f) => f.created).length;
  const edited = changes.files.length - created;
  const shown = expanded ? changes.files : changes.files.slice(0, 6);
  const parts = [created ? `created ${created} file${created > 1 ? 's' : ''}` : '', edited ? `changed ${edited}` : '']
    .filter(Boolean)
    .join(', ');
  const fullPath = (p: string) => (/^([a-z]:|\/)/i.test(p) || !workspacePath ? p : `${workspacePath.replace(/[\\/]$/, '')}/${p}`);

  const activeFile = changes.files.find((f) => f.path === selectedPath) || changes.files[0];

  useEffect(() => {
    if (!diffOpen || changes.undone || !activeFile || !hasElectronBridge()) return;
    if (diffCache[activeFile.path]) return;
    if (activeFile.beforeContent === undefined) {
      setDiffCache((prev) => ({
        ...prev,
        [activeFile.path]: { error: 'Diff preview unavailable for binary or very large files.' },
      }));
      return;
    }
    let cancelled = false;
    getApi()
      .readFile(fullPath(activeFile.path))
      .then((res) => {
        if (cancelled) return;
        const after = res?.content ?? '';
        const preview = buildInlineDiffPreview(activeFile.beforeContent || '', after, 70);
        setDiffCache((prev) => ({ ...prev, [activeFile.path]: preview }));
      })
      .catch(() => {
        if (cancelled) return;
        setDiffCache((prev) => ({ ...prev, [activeFile.path]: { error: 'Could not read current file.' } }));
      });
    return () => {
      cancelled = true;
    };
  }, [diffOpen, changes.undone, activeFile?.path]);

  const activeDiff = activeFile ? diffCache[activeFile.path] : undefined;

  return (
    <div className={`ml-12 mt-1 max-w-[680px] rounded-xl border px-3 py-2 text-[11px] ${changes.undone ? 'border-zinc-800 bg-zinc-900/40 text-zinc-500' : 'border-zinc-800 bg-[#0b0e15] text-zinc-300'}`}>
      <div className="flex items-center gap-2">
        <span className="flex-1">
          {changes.undone ? 'Undone: files are back to how they were before this task.' : `Otto ${parts}.`}
        </span>
        {!changes.undone && hasElectronBridge() && (
          <button
            type="button"
            onClick={() => {
              setDiffOpen((o) => !o);
              if (!selectedPath && changes.files[0]) setSelectedPath(changes.files[0].path);
            }}
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border ${
              diffOpen
                ? 'border-sky-400/60 bg-sky-500/15 text-sky-200'
                : 'border-zinc-700 hover:border-sky-400/60 hover:text-sky-200'
            }`}
            title="Inspect line-by-line changes before keeping or undoing"
          >
            <FileDiff className="w-3 h-3" />
            Diff
            {diffOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
          </button>
        )}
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
          const isSel = diffOpen && activeFile?.path === f.path;
          return (
            <button
              key={f.path}
              type="button"
              disabled={changes.undone || (!onOpenFile && !diffOpen)}
              onClick={() => {
                if (diffOpen) setSelectedPath(f.path);
                else onOpenFile?.(fullPath(f.path));
              }}
              className={`inline-flex items-center gap-1 font-mono ${
                changes.undone
                  ? 'line-through'
                  : isSel
                    ? 'text-sky-300 underline underline-offset-2'
                    : 'hover:text-sky-300'
              }`}
              title={diffOpen ? `Show diff for ${f.path}` : f.created ? 'New file' : 'Changed'}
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
      {diffOpen && !changes.undone && activeFile && (
        <div className="mt-2 rounded-lg border border-zinc-800/90 bg-zinc-950/90 overflow-hidden">
          <div className="flex items-center justify-between px-2.5 py-1 border-b border-zinc-800/80 text-[10px] text-zinc-400">
            <span className="font-mono truncate">{activeFile.path}</span>
            <div className="flex items-center gap-2 shrink-0">
              {activeDiff && !('error' in activeDiff) && (
                <span>
                  <span className="text-emerald-400">+{activeDiff.added}</span>{' '}
                  <span className="text-rose-400">-{activeDiff.removed}</span>
                </span>
              )}
              {onOpenFile && (
                <button
                  type="button"
                  onClick={() => onOpenFile(fullPath(activeFile.path))}
                  className="text-sky-400 hover:text-sky-300"
                >
                  Open
                </button>
              )}
            </div>
          </div>
          {!activeDiff ? (
            <div className="px-2.5 py-2 text-[10px] text-zinc-500">Loading diff…</div>
          ) : 'error' in activeDiff ? (
            <div className="px-2.5 py-2 text-[10px] text-zinc-500">{activeDiff.error}</div>
          ) : activeDiff.lines.length === 0 ? (
            <div className="px-2.5 py-2 text-[10px] text-zinc-500">No text differences from before this task.</div>
          ) : (
            <pre className="max-h-56 overflow-auto px-2 py-1.5 font-mono text-[10.5px] leading-relaxed">
              {activeDiff.lines.map((ln, idx) => (
                <div
                  key={idx}
                  className={
                    ln.kind === 'add'
                      ? 'bg-emerald-500/10 text-emerald-300 px-1'
                      : ln.kind === 'del'
                        ? 'bg-rose-500/10 text-rose-300 px-1'
                        : 'text-sky-400/80 px-1 mt-0.5'
                  }
                >
                  {ln.text || ' '}
                </div>
              ))}
              {activeDiff.truncated && (
                <div className="text-zinc-500 px-1 pt-1">…more lines changed (click Open to view full file)</div>
              )}
            </pre>
          )}
        </div>
      )}
    </div>
  );
};
