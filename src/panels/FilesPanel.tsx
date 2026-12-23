import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileCode2,
  Folder,
  FolderOpen,
  Network,
  Paperclip,
  RefreshCw,
  Save,
  Search,
} from 'lucide-react';
import type { FileEntry } from '../../shared/types';
import { useApp } from '../context/AppContext';
import { getApi } from '../lib/ipc';
import { clearUnsavedSource, setUnsavedSource } from '../lib/unsavedRegistry';

export const FilesPanel: React.FC = () => {
  const { config, attachFileToChat, rebuildGraph, focusPanel, pickWorkspaceForActiveSession } = useApp();
  const api = getApi();

  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [filter, setFilter] = useState('');
  const [selectedFile, setSelectedFile] = useState<FileEntry | null>(null);
  const [editorContent, setEditorContent] = useState('');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [treeLoading, setTreeLoading] = useState(true);
  const [treeError, setTreeError] = useState<string | null>(null);
  /** Set when the selected file couldn't be read: the error text must never be saved over it. */
  const [readError, setReadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  /** Monotonic token so a slow read of file A can't land in the editor after file B was opened. */
  const openReqRef = useRef(0);
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;
  const editorContentRef = useRef(editorContent);
  editorContentRef.current = editorContent;

  // Report unsaved edits to the close/quit guard. Clear on unmount or workspace switch so a
  // stale unmounted buffer closure can never overwrite newer edits saved in Code mode on quit.
  const registeredUnsavedRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (registeredUnsavedRef.current) {
        registeredUnsavedRef.current = false;
        clearUnsavedSource('files-panel');
      }
    };
  }, []);
  useEffect(() => {
    if (registeredUnsavedRef.current) {
      registeredUnsavedRef.current = false;
      clearUnsavedSource('files-panel');
    }
  }, [config?.workspacePath]);
  useEffect(() => {
    if (dirty && selectedFile && !readError) {
      const target = selectedFile;
      registeredUnsavedRef.current = true;
      setUnsavedSource('files-panel', {
        names: [target.name],
        save: async () => {
          const content = editorContentRef.current;
          try {
            const res = await api.writeFile(target.path, content);
            if (!res.ok) return false;
            clearUnsavedSource('files-panel');
            registeredUnsavedRef.current = false;
            if (mountedRef.current && editorContentRef.current === content) setDirty(false);
            return true;
          } catch {
            return false;
          }
        },
        discard: () => {
          registeredUnsavedRef.current = false;
          if (mountedRef.current) setDirty(false);
        },
      });
    } else if (registeredUnsavedRef.current) {
      registeredUnsavedRef.current = false;
      clearUnsavedSource('files-panel');
    }
  }, [api, dirty, selectedFile, readError]);
  const [treePct, setTreePct] = useState<number>(() => {
    const saved = Number(localStorage.getItem('sa.files.treePct'));
    return saved >= 18 && saved <= 82 ? saved : 44;
  });
  const splitRef = useRef<HTMLDivElement>(null);
  const treeResizeCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      treeResizeCleanupRef.current?.();
      treeResizeCleanupRef.current = null;
    };
  }, []);

  const startTreeResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const container = splitRef.current;
    if (!container) return;
    treeResizeCleanupRef.current?.();
    const rect = container.getBoundingClientRect();
    let latest = treePct;
    document.body.style.cursor = 'row-resize';
    document.body.style.userSelect = 'none';
    const onMove = (mv: MouseEvent) => {
      const pct = ((mv.clientY - rect.top) / Math.max(1, rect.height)) * 100;
      latest = Math.max(18, Math.min(82, pct));
      setTreePct(latest);
    };
    const cleanup = () => {
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', onUp);
      treeResizeCleanupRef.current = null;
    };
    const onUp = () => {
      cleanup();
      localStorage.setItem('sa.files.treePct', String(Math.round(latest)));
    };
    treeResizeCleanupRef.current = cleanup;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('blur', onUp);
  };

  const loadTreeReqRef = useRef(0);
  const loadTree = useCallback(async (silent = false) => {
    const req = ++loadTreeReqRef.current;
    if (!silent) setTreeLoading(true);
    try {
      const list = await api.listFiles(undefined, 3);
      if (req !== loadTreeReqRef.current) return;
      setEntries(list);
      setTreeError(null);
    } catch (err) {
      if (req !== loadTreeReqRef.current) return;
      setTreeError(err instanceof Error ? err.message : String(err));
    } finally {
      if (req === loadTreeReqRef.current) setTreeLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void loadTree();
  }, [loadTree, config?.workspacePath]);

  // Keep the tree in sync when Otto or external tools add/delete files on disk.
  useEffect(() => {
    return api.onFileTreeChanged?.(() => void loadTree(true));
  }, [api, loadTree]);

  // A file from the previous workspace must not stay open (and saveable) after switching
  const workspaceRef = useRef(config?.workspacePath);
  useEffect(() => {
    if (workspaceRef.current === config?.workspacePath) return;
    workspaceRef.current = config?.workspacePath;
    openReqRef.current++;
    setSelectedFile(null);
    setEditorContent('');
    setDirty(false);
    setReadError(null);
    setSaveError(null);
    setExpanded({});
  }, [config?.workspacePath]);

  const handleOpenFile = async (entry: FileEntry) => {
    if (entry.isDirectory) {
      setExpanded((prev) => ({ ...prev, [entry.path]: !prev[entry.path] }));
      return;
    }
    if (entry.path === selectedFile?.path) return;
    if (
      dirtyRef.current &&
      !window.confirm(`Discard unsaved changes to "${selectedFile?.name}"?`)
    ) {
      return;
    }
    const req = ++openReqRef.current;
    setSelectedFile(entry);
    setEditorContent('');
    setDirty(false);
    setReadError(null);
    setSaveError(null);
    let res: { ok: boolean; content: string; error?: string };
    try {
      res = await api.readFile(entry.path);
    } catch (err) {
      res = { ok: false, content: '', error: err instanceof Error ? err.message : String(err) };
    }
    if (req !== openReqRef.current) return; // a newer file was opened meanwhile
    if (res.ok) {
      setEditorContent(res.content);
    } else {
      setReadError(res.error || 'unknown error');
      setEditorContent(`// Unable to read file: ${res.error || 'unknown error'}`);
    }
    setDirty(false);
  };

  const handleSaveFile = async () => {
    if (!selectedFile || readError || saving) return;
    const target = selectedFile;
    const content = editorContent;
    const req = openReqRef.current;
    setSaving(true);
    try {
      const res = await api.writeFile(target.path, content);
      if (!res.ok) {
        setSaveError(res.error || 'write failed');
        return;
      }
      setSaveError(null);
      // Only clear the dirty flag if nothing was typed (or no other file opened) while saving
      if (req === openReqRef.current && editorContentRef.current === content) setDirty(false);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handlePickFolder = async () => {
    const chosen = await pickWorkspaceForActiveSession();
    if (chosen) {
      openReqRef.current++;
      setSelectedFile(null);
      setDirty(false);
      await loadTree();
    }
  };

  const matchesFilter = (entry: FileEntry): boolean => {
    const q = filter.trim().toLowerCase();
    if (!q) return true;
    if (entry.name.toLowerCase().includes(q) || entry.relativePath.toLowerCase().includes(q)) {
      return true;
    }
    return Boolean(entry.children?.some(matchesFilter));
  };

  const renderTree = (items: FileEntry[], depth = 0): React.ReactNode =>
    items.filter(matchesFilter).map((item) => {
      const isOpen = expanded[item.path] || Boolean(filter.trim());
      const isSelected = selectedFile?.path === item.path;
      return (
        <div key={item.path} role="none">
          <div
            role="treeitem"
            tabIndex={0}
            aria-level={depth + 1}
            aria-selected={isSelected}
            aria-expanded={item.isDirectory ? isOpen : undefined}
            onClick={() => void handleOpenFile(item)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                void handleOpenFile(item);
              } else if (item.isDirectory && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
                e.preventDefault();
                const open = e.key === 'ArrowRight';
                setExpanded((prev) => ({ ...prev, [item.path]: open }));
              }
            }}
            style={{ paddingLeft: `${depth * 14 + 8}px` }}
            className={`group flex items-center justify-between gap-1.5 py-1 pr-2 rounded-md cursor-pointer text-xs transition outline-none focus-visible:ring-1 focus-visible:ring-sky-500/70 ${
              isSelected
                ? 'bg-sky-500/20 text-sky-100'
                : 'text-slate-300 hover:bg-slate-800/70'
            }`}
          >
            <div className="flex items-center gap-1.5 min-w-0">
              {item.isDirectory ? (
                <>
                  {isOpen ? (
                    <ChevronDown className="w-3 h-3 text-slate-500 shrink-0" />
                  ) : (
                    <ChevronRight className="w-3 h-3 text-slate-500 shrink-0" />
                  )}
                  {isOpen ? (
                    <FolderOpen className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                  ) : (
                    <Folder className="w-3.5 h-3.5 text-sky-400/80 shrink-0" />
                  )}
                </>
              ) : (
                <>
                  <span className="w-3 shrink-0" />
                  <FileCode2 className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                </>
              )}
              <span className="truncate">{item.name}</span>
            </div>

            {!item.isDirectory && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  attachFileToChat({ path: item.path, name: item.name });
                  focusPanel('chat');
                }}
                className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 group-focus-visible:opacity-100 p-0.5 rounded hover:bg-indigo-500/30 text-indigo-300 transition shrink-0"
                title="Attach file to Chat"
                aria-label={`Attach ${item.name} to Chat`}
              >
                <Paperclip className="w-3 h-3" />
              </button>
            )}
          </div>
          {item.isDirectory && isOpen && item.children && renderTree(item.children, depth + 1)}
        </div>
      );
    });

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[#0e131e] overflow-hidden">
      {/* Header */}
      <div className="p-2.5 border-b border-slate-800/80 bg-[#101624] space-y-2 shrink-0">
        <div className="flex items-center justify-between gap-2">
          <button
            onClick={() => void handlePickFolder()}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/35 text-sky-200 text-xs font-medium truncate max-w-[65%] transition"
            title={config?.workspacePath || 'Select Workspace Folder'}
          >
            <FolderOpen className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">
              {config?.workspacePath?.split(/[/\\]/).pop() || 'Open Workspace'}
            </span>
          </button>

          <div className="flex items-center gap-1 shrink-0">
            <button
              onClick={() => void rebuildGraph()}
              className="px-2 py-1 rounded-lg bg-fuchsia-500/15 hover:bg-fuchsia-500/25 text-fuchsia-200 border border-fuchsia-500/30 text-[11px] flex items-center gap-1 transition"
              title="Index workspace into Graphify Knowledge Graph"
            >
              <Network className="w-3 h-3" />
              Graphify
            </button>
            <button
              onClick={() => void loadTree()}
              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 transition"
              title="Refresh tree"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Quick filter files..."
            className="w-full pl-8 pr-3 py-1 rounded-lg bg-[#090d16] border border-slate-800 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-sky-500"
          />
        </div>
      </div>

      {/* Resizable Split Tree + Inline File Viewer/Editor */}
      <div ref={splitRef} className="flex-1 min-h-0 flex flex-col overflow-hidden">
        <div
          style={selectedFile ? { height: `${treePct}%` } : undefined}
          className={`${selectedFile ? 'shrink-0' : 'flex-1'} min-h-0 overflow-y-auto p-1.5`}
        >
          {treeError ? (
            <div className="text-xs text-rose-300/90 text-center py-8 px-3 space-y-2">
              <div>Couldn&apos;t list files: {treeError}</div>
              <button
                type="button"
                onClick={() => void loadTree()}
                className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px]"
              >
                Retry
              </button>
            </div>
          ) : entries.length === 0 ? (
            <div className="text-xs text-slate-500 text-center py-8">
              {treeLoading ? 'Loading files…' : 'Empty folder or no readable files.'}
            </div>
          ) : filter.trim() && !entries.some(matchesFilter) ? (
            <div className="text-xs text-slate-500 text-center py-8 px-3 space-y-2">
              <div className="truncate">No files match &ldquo;{filter.trim()}&rdquo;</div>
              <button
                type="button"
                onClick={() => setFilter('')}
                className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px]"
              >
                Clear filter
              </button>
            </div>
          ) : (
            <div role="tree" aria-label="Workspace files">
              {renderTree(entries)}
            </div>
          )}
        </div>

        {selectedFile && (
          <>
            <div
              onMouseDown={startTreeResize}
              className="h-1.5 cursor-row-resize bg-slate-800/90 hover:bg-[var(--sa-accent)]/70 transition shrink-0"
              title="Drag vertically to resize File Tree and Editor"
            />
            <div className="flex-1 min-h-0 flex flex-col bg-[#080b10]">
            <div className="px-2.5 py-1.5 bg-[#101624] border-b border-slate-800 flex items-center justify-between gap-2 text-xs">
              <span className="font-mono text-sky-300 truncate min-w-0" title={selectedFile.path}>
                {selectedFile.relativePath}
                {dirty && <span className="text-amber-300"> •</span>}
              </span>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  onClick={() => {
                    attachFileToChat({
                      path: selectedFile.path,
                      name: selectedFile.name,
                      ...(readError ? {} : { content: editorContent }),
                    });
                    focusPanel('chat');
                  }}
                  className="px-2 py-0.5 rounded bg-indigo-600/80 hover:bg-indigo-500 text-white text-[11px] flex items-center gap-1"
                >
                  <Paperclip className="w-3 h-3" />
                  Attach
                </button>
                <button
                  onClick={() => void handleSaveFile()}
                  disabled={!dirty || saving || Boolean(readError)}
                  title="Save (Ctrl+S)"
                  className="px-2 py-0.5 rounded bg-emerald-600/80 hover:bg-emerald-500 disabled:opacity-40 text-white text-[11px] flex items-center gap-1"
                >
                  <Save className="w-3 h-3" />
                  Save
                </button>
                <button
                  onClick={() => void api.openInExplorer(selectedFile.path)}
                  className="p-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300"
                  title="Reveal in File Explorer"
                >
                  <ExternalLink className="w-3 h-3" />
                </button>
              </div>
            </div>
            {saveError && (
              <div role="alert" className="px-2.5 py-1 text-[11px] text-rose-300 bg-rose-500/10 border-b border-rose-500/25">
                Save failed: {saveError}
              </div>
            )}
            <textarea
              value={editorContent}
              readOnly={Boolean(readError)}
              aria-label={`Edit ${selectedFile.name}`}
              onChange={(e) => {
                setEditorContent(e.target.value);
                setDirty(true);
              }}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                  e.preventDefault();
                  void handleSaveFile();
                }
              }}
              spellCheck={false}
              className="flex-1 w-full p-2.5 bg-transparent font-mono text-[11px] text-slate-200 leading-relaxed resize-none focus:outline-none"
            />
            </div>
          </>
        )}
      </div>
    </div>
  );
};
