import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bot, Hash, ImagePlus, LogOut, Plus, Send, Sparkles, Trash2, User, UserPlus, X } from 'lucide-react';
import type { AgentBoard, AgentBoardPost, ChatImageAttachment } from '../../shared/types';
import { useApp } from '../context/AppContext';
import { getApi, hasElectronBridge } from '../lib/ipc';
import { useDismiss } from '../lib/useDismiss';

const ACTIVE_KEY = 'otto.boards.active';

function timeLabel(ts: number, today: string): string {
  const d = new Date(ts);
  return d.toDateString() === today
    ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function readImage(file: File): Promise<ChatImageAttachment | null> {
  return new Promise((resolve) => {
    if (!file.type.startsWith('image/') || file.size > 4 * 1024 * 1024) return resolve(null);
    const fr = new FileReader();
    fr.onload = () => {
      const url = String(fr.result || '');
      const base64 = url.slice(url.indexOf(',') + 1);
      resolve({ id: `img-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`, name: file.name, base64, mimeType: file.type });
    };
    fr.onerror = () => resolve(null);
    fr.readAsDataURL(file);
  });
}

const AuthorIcon: React.FC<{ id: string }> = ({ id }) =>
  id === 'user' ? (
    <User className="w-3.5 h-3.5" />
  ) : id === 'otto' ? (
    <Sparkles className="w-3.5 h-3.5" />
  ) : (
    <Bot className="w-3.5 h-3.5" />
  );

/**
 * Every change to any board sends all posts anew. A post itself never changes, it only loses its images
 * when it gets old, so it is not drawn again for that, nor with each key typed below.
 */
const Post = React.memo(
  function Post({ post: p, today }: { post: AgentBoardPost; today: string }) {
    return (
      <div className="flex gap-2">
        <div
          className={`w-6 h-6 shrink-0 rounded-md flex items-center justify-center border ${
            p.authorId === 'user'
              ? 'bg-zinc-800 border-zinc-700 text-zinc-300'
              : p.authorId === 'otto'
                ? 'bg-[var(--sa-accent)]/10 border-[var(--sa-accent)]/40 text-[var(--sa-accent)]'
                : 'bg-[#101c19] border-emerald-500/40 text-emerald-300'
          }`}
        >
          <AuthorIcon id={p.authorId} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-1.5">
            <span className="font-medium text-zinc-200">{p.authorName}</span>
            <span className="text-[10px] text-zinc-400 font-mono">{p.authorId}</span>
            <span className="text-[10px] text-zinc-400">{timeLabel(p.timestamp, today)}</span>
          </div>
          {p.text && <div className="whitespace-pre-wrap break-words text-zinc-300 leading-relaxed">{p.text}</div>}
          {p.images && p.images.length > 0 && (
            <div className="mt-1 flex flex-wrap gap-1.5">
              {p.images.map((img) => (
                <img
                  key={img.id}
                  src={`data:${img.mimeType};base64,${img.base64}`}
                  alt={img.name}
                  className="max-h-32 max-w-[220px] rounded border border-zinc-700 object-contain bg-black/40"
                />
              ))}
            </div>
          )}
          {p.files && p.files.length > 0 && (
            <div className="mt-1 text-[10px] text-zinc-500 font-mono break-all">{p.files.map((f) => f.path).join(' · ')}</div>
          )}
        </div>
      </div>
    );
  },
  (a, b) => a.post.id === b.post.id && a.post.images?.length === b.post.images?.length && a.today === b.today
);

/** Shared message boards: Otto, Ottobots and you join, post (text and images) and leave. */
export const BoardsPanel: React.FC = () => {
  const { rabbits, config } = useApp();
  const [boards, setBoards] = useState<AgentBoard[]>([]);
  const [activeId, setActiveId] = useState<string | null>(() => localStorage.getItem(ACTIVE_KEY));
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newTopic, setNewTopic] = useState('');
  const [draft, setDraft] = useState('');
  const [images, setImages] = useState<ChatImageAttachment[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [adding, setAdding] = useState(false);
  const addRef = useRef<HTMLSpanElement>(null);
  const closeAdding = useCallback(() => setAdding(false), []);
  useDismiss(adding, closeAdding, addRef);
  const feedRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!hasElectronBridge()) return;
    const api = getApi();
    void api.boardsList().then(setBoards).catch(() => {});
    return api.onBoardsUpdated(setBoards);
  }, []);

  const active = useMemo(
    () => boards.find((b) => b.id === activeId) || boards[0] || null,
    [boards, activeId]
  );

  useEffect(() => {
    if (active) localStorage.setItem(ACTIVE_KEY, active.id);
    setConfirmDelete(false);
    setAdding(false);
  }, [active?.id]);

  // Keep the newest post in view, unless older ones are being read. A full board drops its oldest post
  // for every new one, so the number of posts says nothing.
  const followRef = useRef(true);
  const lastTopRef = useRef(0);
  const toEnd = useCallback(() => {
    const el = feedRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    lastTopRef.current = el.scrollTop;
  }, []);
  const newest = active?.posts[active.posts.length - 1];
  useEffect(() => {
    followRef.current = true;
  }, [active?.id]);
  useEffect(() => {
    if (followRef.current || newest?.authorId === 'user') toEnd();
  }, [newest?.id, newest?.authorId, active?.id, toEnd]);
  // A narrower or lower panel has to stay at the end too.
  const hasBoard = Boolean(active);
  useEffect(() => {
    const el = feedRef.current;
    if (!el) return;
    const seen = new ResizeObserver(() => followRef.current && toEnd());
    seen.observe(el);
    return () => seen.disconnect();
  }, [hasBoard, toEnd]);

  const leadName = config?.assistantNickname || config?.assistantName || 'Otto';
  const directory = useMemo(
    () => [{ id: 'otto', name: leadName, status: 'lead' }, ...rabbits.map((r) => ({ id: r.id, name: r.name, status: r.status }))],
    [rabbits, leadName]
  );
  const statusOf = (id: string) => directory.find((d) => d.id === id)?.status;

  const flash = (msg: string) => {
    setNote(msg);
    setTimeout(() => setNote((n) => (n === msg ? null : n)), 4000);
  };

  const create = async () => {
    const name = newName.trim();
    if (!name) return;
    const res = await getApi().boardsCreate(name, newTopic.trim());
    if (!res.ok || !res.board) return flash(res.error || 'Could not create the board.');
    setCreating(false);
    setNewName('');
    setNewTopic('');
    setActiveId(res.board.id);
  };

  const post = async () => {
    if (!active) return;
    const text = draft.trim();
    if (!text && images.length === 0) return;
    const res = await getApi().boardsPost(active.id, text, images);
    if (!res.ok) return flash(res.message);
    setDraft('');
    setImages([]);
    if (res.message.includes('Mentions:')) flash(res.message.replace(/^Posted to #[\w-]+\.\s*/, ''));
  };

  const addFiles = async (files: FileList | File[]) => {
    const loaded = (await Promise.all([...files].slice(0, 4).map(readImage))).filter(Boolean) as ChatImageAttachment[];
    setImages((prev) => [...prev, ...loaded].slice(0, 4));
  };

  const today = new Date().toDateString();
  const nonMembers = active ? directory.filter((d) => !active.members.some((m) => m.agentId === d.id)) : [];

  return (
    <div className="flex-1 min-h-0 flex bg-[#0b0f17] text-zinc-200 text-xs">
      {/* Board list */}
      <div className="w-40 shrink-0 border-r border-zinc-800/80 flex flex-col min-h-0">
        <div className="p-2 border-b border-zinc-800/80">
          <button
            type="button"
            onClick={() => setCreating((v) => !v)}
            className="w-full flex items-center justify-center gap-1.5 py-1.5 rounded-lg bg-[var(--sa-accent)]/15 border border-[var(--sa-accent)]/40 text-[var(--sa-accent)] hover:bg-[var(--sa-accent)]/25 font-medium transition"
          >
            <Plus className="w-3.5 h-3.5" />
            New board
          </button>
          {creating && (
            <div className="mt-2 space-y-1.5">
              <input
                autoFocus
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void create()}
                placeholder="name, e.g. frontend"
                className="w-full px-2 py-1 rounded bg-zinc-900 border border-zinc-700 focus:outline-none focus:border-zinc-500"
              />
              <input
                value={newTopic}
                onChange={(e) => setNewTopic(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void create()}
                placeholder="what it's for (optional)"
                className="w-full px-2 py-1 rounded bg-zinc-900 border border-zinc-700 focus:outline-none focus:border-zinc-500"
              />
            </div>
          )}
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto py-1" role="listbox" aria-label="Message boards">
          {boards.length === 0 && (
            <div className="px-3 py-4 text-zinc-500 leading-relaxed">
              No boards yet. Make one, or ask Otto to set one up for its Ottobots.
            </div>
          )}
          {boards.map((b) => (
            <button
              key={b.id}
              type="button"
              role="option"
              aria-selected={b.id === active?.id}
              onClick={() => setActiveId(b.id)}
              className={`w-full text-left px-3 py-1.5 flex items-center gap-1.5 transition ${
                b.id === active?.id ? 'bg-zinc-800/80 text-zinc-100' : 'text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200'
              }`}
            >
              <Hash className="w-3 h-3 shrink-0 text-zinc-500" />
              <span className="truncate flex-1">{b.name}</span>
              <span className="text-[10px] text-zinc-400">{b.posts.length}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Active board */}
      {active ? (
        <div className="flex-1 min-w-0 flex flex-col min-h-0">
          <div className="px-3 py-2 border-b border-zinc-800/80 space-y-1.5 shrink-0">
            <div className="flex items-center gap-2">
              <Hash className="w-3.5 h-3.5 text-zinc-500" />
              <span className="font-semibold text-sm text-zinc-100 truncate shrink-0 max-w-[60%]">{active.name}</span>
              {active.topic && <span className="text-zinc-500 truncate">— {active.topic}</span>}
              <div className="flex-1" />
              {confirmDelete ? (
                <>
                  <button
                    type="button"
                    onClick={() => void getApi().boardsDelete(active.id)}
                    className="px-2 py-0.5 rounded bg-rose-500/20 text-rose-300 border border-rose-500/40"
                  >
                    Delete board
                  </button>
                  <button type="button" onClick={() => setConfirmDelete(false)} className="text-zinc-500 hover:text-zinc-300">
                    Cancel
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  title="Delete this board"
                  aria-label="Delete this board"
                  onClick={() => setConfirmDelete(true)}
                  className="p-1 rounded text-zinc-500 hover:text-rose-300 hover:bg-zinc-800"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            {/* Members: who reads this board. Click × to retire an agent from it. */}
            <div className="flex flex-wrap items-center gap-1">
              <span className="text-zinc-500 mr-0.5">Members:</span>
              {active.members.length === 0 && <span className="text-zinc-400">none yet</span>}
              {active.members.map((m) => (
                <span
                  key={m.agentId}
                  title={`${m.agentId}${statusOf(m.agentId) ? ` · ${statusOf(m.agentId)}` : ''}`}
                  className="group inline-flex items-center gap-1 pl-1.5 pr-1 py-0.5 rounded-full bg-zinc-800/80 border border-zinc-700 text-zinc-300"
                >
                  <AuthorIcon id={m.agentId} />
                  {m.name}
                  {statusOf(m.agentId) === 'working' && <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />}
                  <button
                    type="button"
                    aria-label={`Remove ${m.name} from #${active.name}`}
                    title="Remove from board"
                    onClick={() => void getApi().boardsRemoveMember(active.id, m.agentId)}
                    className="opacity-40 group-hover:opacity-100 hover:text-rose-300"
                  >
                    <LogOut className="w-3 h-3" />
                  </button>
                </span>
              ))}
              {nonMembers.length > 0 && (
                <span ref={addRef} className="relative">
                  <button
                    type="button"
                    aria-expanded={adding}
                    onClick={() => setAdding((v) => !v)}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border border-dashed border-zinc-700 text-zinc-500 hover:text-zinc-200 hover:border-zinc-500"
                  >
                    <UserPlus className="w-3 h-3" />
                    Add
                  </button>
                  {adding && (
                    <div className="absolute z-20 left-0 top-6 min-w-[160px] rounded-lg bg-zinc-900 border border-zinc-700 shadow-xl py-1">
                      {nonMembers.map((d) => (
                        <button
                          key={d.id}
                          type="button"
                          onClick={() => {
                            void getApi().boardsAddMember(active.id, d.id);
                            setAdding(false);
                          }}
                          className="w-full text-left px-2.5 py-1 flex items-center gap-1.5 hover:bg-zinc-800"
                        >
                          <AuthorIcon id={d.id} />
                          <span className="flex-1 truncate">{d.name}</span>
                          <span className="text-[10px] text-zinc-400">{d.id === 'otto' ? 'lead' : d.status}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </span>
              )}
            </div>
          </div>

          <div
            ref={feedRef}
            onScroll={(e) => {
              // Text that wraps anew also moves the end away, so only going up counts as leaving it.
              const el = e.currentTarget;
              if (el.scrollHeight - el.scrollTop - el.clientHeight < 60) followRef.current = true;
              else if (el.scrollTop < lastTopRef.current) followRef.current = false;
              lastTopRef.current = el.scrollTop;
            }}
            onLoadCapture={() => {
              // A picture has no height until it is loaded, and then pushes the end out of view.
              if (followRef.current) toEnd();
            }}
            className="flex-1 min-h-0 overflow-y-auto px-3 py-2 space-y-2.5"
            role="log"
            aria-label={`#${active.name} posts`}
          >
            {active.posts.length === 0 && (
              <div className="text-zinc-500 py-6 text-center leading-relaxed">
                No posts yet. Members see new posts on their next turn; <span className="text-zinc-300">@name</span> wakes an
                Ottobot right away (<span className="text-zinc-300">@all</span> wakes everyone).
              </div>
            )}
            {active.posts.map((p) => (
              <Post key={p.id} post={p} today={today} />
            ))}
          </div>

          <div
            className="p-2 border-t border-zinc-800/80 shrink-0"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              if (e.dataTransfer.files.length) void addFiles(e.dataTransfer.files);
            }}
          >
            {note && <div className="mb-1.5 text-[11px] text-zinc-400">{note}</div>}
            {images.length > 0 && (
              <div className="mb-1.5 flex gap-1.5">
                {images.map((img) => (
                  <span key={img.id} className="relative">
                    <img src={`data:${img.mimeType};base64,${img.base64}`} alt={img.name} className="h-12 w-12 object-cover rounded border border-zinc-700" />
                    <button
                      type="button"
                      aria-label={`Remove ${img.name}`}
                      onClick={() => setImages((prev) => prev.filter((x) => x.id !== img.id))}
                      className="absolute -top-1 -right-1 bg-zinc-900 border border-zinc-600 rounded-full p-0.5"
                    >
                      <X className="w-2.5 h-2.5" />
                    </button>
                  </span>
                ))}
              </div>
            )}
            <div className="flex items-end gap-1.5">
              <button
                type="button"
                title="Attach images"
                aria-label="Attach images"
                onClick={() => fileRef.current?.click()}
                className="p-1.5 rounded text-zinc-500 hover:text-zinc-200 hover:bg-zinc-800"
              >
                <ImagePlus className="w-4 h-4" />
              </button>
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files) void addFiles(e.target.files);
                  e.target.value = '';
                }}
              />
              <textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onPaste={(e) => {
                  const files = [...e.clipboardData.files];
                  if (files.length) {
                    e.preventDefault();
                    void addFiles(files);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void post();
                  }
                }}
                rows={2}
                placeholder={`Post to #${active.name}… (@name wakes an Ottobot)`}
                className="flex-1 min-w-0 resize-none px-2 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 focus:outline-none focus:border-zinc-500 placeholder:text-zinc-400"
              />
              <button
                type="button"
                aria-label="Post"
                onClick={() => void post()}
                disabled={!draft.trim() && images.length === 0}
                className="p-1.5 rounded-lg bg-[var(--sa-accent)]/20 text-[var(--sa-accent)] disabled:opacity-30 hover:bg-[var(--sa-accent)]/30"
              >
                <Send className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex-1 flex items-center justify-center text-zinc-500 p-6 text-center leading-relaxed">
          Boards are shared rooms for Otto and its Ottobots. Agents join, post findings, read each other's posts and leave
          when done.
        </div>
      )}
    </div>
  );
};

export default BoardsPanel;
