import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, CornerUpLeft, GitBranchPlus, Loader2, MessageSquarePlus, Pencil, Search, Trash2 } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { buildSessionTree, flattenSessionTree, type SessionTreeNode } from '../../shared/sessionTree';

const COLLAPSE_KEY = 'otto.sessions.collapsed';

function loadCollapsed(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(COLLAPSE_KEY) || '[]') as string[]);
  } catch {
    return new Set();
  }
}

function ago(ts: number): string {
  const m = Math.round((Date.now() - ts) / 60000);
  if (m < 1) return 'now';
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.round(h / 24)}d`;
}

/** All chats as a tree. "+" on a chat adds a sub-session for a sub-task; sub-sessions report back. */
export const SessionsPanel: React.FC = () => {
  const {
    sessions,
    activeSessionId,
    setActiveSessionId,
    createNewSession,
    renameSession,
    deleteSession,
    reportToParent,
    sendChatMessage,
    focusPanel,
    turn,
    externalTurnActive,
    config,
  } = useApp();
  const [collapsed, setCollapsed] = useState<Set<string>>(loadCollapsed);
  const [query, setQuery] = useState('');
  const [addingUnder, setAddingUnder] = useState<string | null>(null);
  const [briefDraft, setBriefDraft] = useState('');
  const [subBusyError, setSubBusyError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState('');
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const briefRef = useRef<HTMLInputElement>(null);
  const confirmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (confirmTimerRef.current) {
        clearTimeout(confirmTimerRef.current);
        confirmTimerRef.current = null;
      }
    };
  }, []);

  const expandParent = (parentId: string) => {
    setCollapsed((prev) => {
      if (!prev.has(parentId)) return prev;
      const next = new Set(prev);
      next.delete(parentId);
      try {
        localStorage.setItem(COLLAPSE_KEY, JSON.stringify([...next]));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const tree = useMemo(() => buildSessionTree(sessions), [sessions]);
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return flattenSessionTree(tree, collapsed);
    // Searching: show every match plus the chats above it.
    const keep = new Set<string>();
    const walk = (n: SessionTreeNode, trail: string[]): void => {
      const hit =
        n.session.title.toLowerCase().includes(q) ||
        n.session.messages.some((m) => m.content.toLowerCase().includes(q));
      if (hit) [...trail, n.session.id].forEach((id) => keep.add(id));
      n.children.forEach((c) => walk(c, [...trail, n.session.id]));
    };
    tree.forEach((n) => walk(n, []));
    return flattenSessionTree(tree).filter((n) => keep.has(n.session.id));
  }, [tree, collapsed, query]);

  const toggle = (id: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      try {
        localStorage.setItem(COLLAPSE_KEY, JSON.stringify([...next]));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const open = (id: string) => {
    setActiveSessionId(id);
    focusPanel('chat');
  };

  const startSub = (parentId: string) => {
    setAddingUnder(parentId);
    setBriefDraft('');
    setSubBusyError(null);
    expandParent(parentId);
    setTimeout(() => briefRef.current?.focus(), 30);
  };

  const submitSub = async () => {
    const parentId = addingUnder;
    if (!parentId) return;
    const brief = briefDraft.trim();
    if (brief && (turn.active || externalTurnActive)) {
      setSubBusyError('Otto is busy with an active turn — wait for it to finish, stop it, or submit blank for an empty sub-session.');
      return;
    }
    setSubBusyError(null);
    const newId = await createNewSession({ parentId, brief: brief || undefined });
    if (!newId) return;
    setAddingUnder(null);
    setBriefDraft('');
    expandParent(parentId);
    focusPanel('chat');
    // With a task, the sub-session starts on it right away.
    if (brief) void sendChatMessage(brief, { strideMode: config?.strideMode });
  };

  const report = async (id: string) => {
    const ok = await reportToParent(id);
    setFlash(ok ? id : null);
    if (ok) setTimeout(() => setFlash((f) => (f === id ? null : f)), 1800);
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[#0b0f17] text-zinc-200">
      <div className="p-2 border-b border-zinc-800/80 space-y-2 shrink-0">
        <button
          type="button"
          onClick={() => {
            void createNewSession();
            focusPanel('chat');
          }}
          className="w-full flex items-center justify-center gap-1.5 py-1.5 rounded-lg bg-[var(--sa-accent)]/15 border border-[var(--sa-accent)]/40 text-[var(--sa-accent)] hover:bg-[var(--sa-accent)]/25 text-xs font-medium transition"
        >
          <MessageSquarePlus className="w-3.5 h-3.5" />
          New chat
        </button>
        <label className="flex items-center gap-1.5 px-2 py-1 rounded-lg bg-zinc-900/80 border border-zinc-800 focus-within:border-zinc-600">
          <Search className="w-3 h-3 text-zinc-500" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search chats…"
            className="flex-1 min-w-0 bg-transparent text-xs focus:outline-none placeholder:text-zinc-600"
          />
        </label>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto py-1" role="tree" aria-label="Chat sessions">
        {rows.map((n) => {
          const s = n.session;
          const active = s.id === activeSessionId;
          const busy = turn.active && turn.sessionId === s.id;
          const hasKids = n.children.length > 0;
          const isCollapsed = collapsed.has(s.id);
          return (
            <React.Fragment key={s.id}>
              <div
                role="treeitem"
                aria-selected={active}
                aria-expanded={hasKids ? !isCollapsed : undefined}
                onClick={() => open(s.id)}
                style={{ paddingLeft: `${6 + n.depth * 14}px` }}
                className={`group relative flex items-center gap-1 pr-1.5 py-1 mx-1 rounded-md cursor-pointer text-xs transition ${
                  active ? 'bg-[var(--sa-accent)]/15 text-zinc-50' : 'hover:bg-zinc-800/60 text-zinc-300'
                }`}
              >
                {n.depth > 0 && (
                  <span
                    aria-hidden="true"
                    className="absolute top-0 bottom-0 border-l border-zinc-700/60"
                    style={{ left: `${n.depth * 14 - 4}px` }}
                  />
                )}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (hasKids) toggle(s.id);
                  }}
                  className={`w-4 h-4 shrink-0 flex items-center justify-center text-zinc-500 ${hasKids ? 'hover:text-zinc-200' : 'opacity-0 pointer-events-none'}`}
                  aria-label={isCollapsed ? 'Expand' : 'Collapse'}
                >
                  {isCollapsed ? <ChevronRight className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                </button>
                {busy && <Loader2 className="w-3 h-3 shrink-0 animate-spin text-[var(--sa-accent)]" />}
                {renaming === s.id ? (
                  <input
                    aria-label="Chat name"
                    autoFocus
                    value={nameDraft}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => setNameDraft(e.target.value)}
                    onBlur={() => {
                      void renameSession(s.id, nameDraft);
                      setRenaming(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                        void renameSession(s.id, nameDraft);
                        setRenaming(null);
                      } else if (e.key === 'Escape') setRenaming(null);
                    }}
                    className="flex-1 min-w-0 px-1 py-0 rounded bg-zinc-900 border border-zinc-600 text-xs focus:outline-none"
                  />
                ) : (
                  <span
                    className="flex-1 min-w-0 truncate"
                    title={
                      [s.brief ? `Task: ${s.brief}` : s.title, s.workspacePath ? `Folder: ${s.workspacePath}` : '']
                        .filter(Boolean)
                        .join('\n')
                    }
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      setRenaming(s.id);
                      setNameDraft(s.title);
                    }}
                  >
                    {s.title}
                    {s.workspacePath && (
                      <span
                        className={`ml-1.5 text-[9.5px] font-mono ${
                          s.workspaceKind === 'git-worktree' ? 'text-violet-400' : 'text-zinc-400'
                        }`}
                      >
                        {s.workspaceKind === 'git-worktree'
                          ? s.gitWorktreeBranch || 'worktree'
                          : s.workspaceKind === 'scratch' || /[\\/]otto_worktrees([\\/]|$)/i.test(s.workspacePath)
                            ? 'scratch'
                            : s.workspacePath.replace(/[\\/]+$/, '').split(/[\\/]/).pop()}
                      </span>
                    )}
                  </span>
                )}
                {flash === s.id ? (
                  <span className="text-[10px] text-emerald-300 shrink-0">reported</span>
                ) : (
                  <span
                    className={`text-[10px] text-zinc-400 shrink-0 ${
                      confirmDelete === s.id ? 'hidden' : 'group-hover:hidden'
                    }`}
                  >
                    {s.reportedAt ? '✓ ' : ''}
                    {ago(s.updatedAt)}
                  </span>
                )}
                <span
                  className={`${
                    confirmDelete === s.id ? 'flex' : 'hidden group-hover:flex group-focus-within:flex'
                  } items-center gap-0.5 shrink-0`}
                >
                  <button
                    type="button"
                    title="Add a sub-session for a sub-task"
                    aria-label="Add sub-session"
                    onClick={(e) => {
                      e.stopPropagation();
                      startSub(s.id);
                    }}
                    className="p-0.5 rounded text-zinc-400 hover:text-[var(--sa-accent)] hover:bg-zinc-800"
                  >
                    <GitBranchPlus className="w-3 h-3" />
                  </button>
                  {s.parentId && (
                    <button
                      type="button"
                      title="Report this sub-session's latest answer back to its parent chat"
                      aria-label="Report to parent"
                      onClick={(e) => {
                        e.stopPropagation();
                        void report(s.id);
                      }}
                      className="p-0.5 rounded text-zinc-400 hover:text-emerald-300 hover:bg-zinc-800"
                    >
                      <CornerUpLeft className="w-3 h-3" />
                    </button>
                  )}
                  <button
                    type="button"
                    title="Rename"
                    aria-label="Rename"
                    onClick={(e) => {
                      e.stopPropagation();
                      setRenaming(s.id);
                      setNameDraft(s.title);
                    }}
                    className="p-0.5 rounded text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800"
                  >
                    <Pencil className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    title={hasKids ? 'Delete (its sub-sessions move up a level)' : 'Delete'}
                    aria-label={confirmDelete === s.id ? 'Confirm delete session' : 'Delete'}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (confirmTimerRef.current) {
                        clearTimeout(confirmTimerRef.current);
                        confirmTimerRef.current = null;
                      }
                      if (confirmDelete === s.id) {
                        setConfirmDelete(null);
                        void deleteSession(s.id);
                      } else {
                        setConfirmDelete(s.id);
                        confirmTimerRef.current = setTimeout(() => {
                          setConfirmDelete((c) => (c === s.id ? null : c));
                          confirmTimerRef.current = null;
                        }, 3000);
                      }
                    }}
                    className={`p-0.5 rounded hover:bg-zinc-800 ${
                      confirmDelete === s.id
                        ? 'text-rose-200 bg-rose-600/25 border border-rose-500/45 px-1'
                        : 'text-zinc-400 hover:text-rose-300'
                    }`}
                  >
                    {confirmDelete === s.id ? <span className="text-[10px] font-medium">sure?</span> : <Trash2 className="w-3 h-3" />}
                  </button>
                </span>
              </div>
              {addingUnder === s.id && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void submitSub();
                  }}
                  style={{ paddingLeft: `${20 + (n.depth + 1) * 14}px` }}
                  className="pr-2 py-1"
                >
                  <input
                    aria-label="Sub-task"
                    ref={briefRef}
                    value={briefDraft}
                    onChange={(e) => {
                      setBriefDraft(e.target.value);
                      if (subBusyError) setSubBusyError(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        setAddingUnder(null);
                        setSubBusyError(null);
                      }
                    }}
                    onBlur={() => {
                      if (!briefDraft.trim()) {
                        setAddingUnder(null);
                        setSubBusyError(null);
                      }
                    }}
                    placeholder="Sub-task (Enter starts it; blank = empty chat)"
                    className="w-full px-2 py-1 rounded-md bg-zinc-900 border border-[var(--sa-accent)]/50 text-xs focus:outline-none placeholder:text-zinc-600"
                  />
                  {subBusyError && (
                    <div role="alert" className="mt-1 text-[10px] text-amber-300 leading-snug">
                      {subBusyError}
                    </div>
                  )}
                </form>
              )}
            </React.Fragment>
          );
        })}
        {rows.length === 0 && <div className="px-3 py-4 text-xs text-zinc-500">No chats match.</div>}
      </div>
      <div className="px-2.5 py-1.5 border-t border-zinc-800/80 text-[10px] text-zinc-400 shrink-0">
        Hover a chat: <GitBranchPlus className="inline w-2.5 h-2.5" /> sub-session ·{' '}
        <CornerUpLeft className="inline w-2.5 h-2.5" /> report back · double-click to rename
      </div>
    </div>
  );
};
