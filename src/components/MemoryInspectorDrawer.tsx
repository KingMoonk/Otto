import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Brain,
  Check,
  Database,
  Download,
  Layers,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  ShieldAlert,
  Sparkles,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import type {
  CoreMemoryBlock,
  PlaybookRule,
  RsiDashboardState,
  TraceDatasetStats,
} from '../../shared/types';
import { useApp } from '../context/AppContext';
import { getApi } from '../lib/ipc';
import { useConfirmClick, useDialogA11y } from './SettingsModal';

interface MemoryInspectorDrawerProps {
  open: boolean;
  onClose: () => void;
  activeFileRel?: string;
}

export const MemoryInspectorDrawer: React.FC<MemoryInspectorDrawerProps> = ({
  open,
  onClose,
  activeFileRel,
}) => {
  const {
    config,
    updateConfig,
    memoryState,
    refreshMemory,
    lastBudget,
    repoStats,
    rebuildCodeIndex,
    sessions,
    activeSessionId,
  } = useApp();
  const api = getApi();

  const [tab, setTab] = useState<'memory' | 'repomap' | 'harness' | 'rsi'>('memory');
  const [editingCore, setEditingCore] = useState<Record<string, string>>({});
  const [compacting, setCompacting] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newSummary, setNewSummary] = useState('');
  const [repoMapText, setRepoMapText] = useState('');
  const [repoMapTokens, setRepoMapTokens] = useState(0);
  const [playbookRules, setPlaybookRules] = useState<PlaybookRule[]>([]);
  const [newRule, setNewRule] = useState('');
  const [traceStats, setTraceStats] = useState<TraceDatasetStats | null>(null);
  const [exportMsg, setExportMsg] = useState('');
  const [rsiState, setRsiState] = useState<RsiDashboardState | null>(null);
  const [rsiBusy, setRsiBusy] = useState(false);
  const [rsiBanner, setRsiBanner] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [exportTone, setExportTone] = useState<'ok' | 'err'>('ok');
  const [savedCore, setSavedCore] = useState<string | null>(null);
  // Server-side content of each core block as last seen, used to tell which drafts are dirty.
  const serverCoreRef = useRef<Record<string, string>>({});
  const drawerRef = useRef<HTMLDivElement>(null);
  const { pending: pendingConfirm, confirm } = useConfirmClick();

  useDialogA11y(open, drawerRef, onClose);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const guard = <T,>(fn: (v: T) => void) => (v: T) => {
      if (!cancelled) fn(v);
    };
    const ignore = () => undefined;
    void refreshMemory().catch(ignore);
    api.playbookList().then(guard(setPlaybookRules)).catch(ignore);
    api.tracesStats().then(guard(setTraceStats)).catch(ignore);
    api.rsiDashboard().then(guard(setRsiState)).catch(ignore);
    api
      .codeIndexRepoMap({ activeFileRel, tokenBudget: 1000 })
      .then(
        guard((res: { text: string; tokens: number }) => {
          setRepoMapText(res.text);
          setRepoMapTokens(res.tokens);
        })
      )
      .catch(ignore);
    return () => {
      cancelled = true;
    };
  }, [open, activeFileRel, api, refreshMemory]);

  // Sync drafts with the server, but never clobber a block the user is mid-edit on
  // (memory updates arrive live while the agent runs).
  useEffect(() => {
    if (!memoryState) return;
    const prevServer = serverCoreRef.current;
    setEditingCore((prev) => {
      const next: Record<string, string> = {};
      for (const b of memoryState.coreBlocks) {
        const draft = prev[b.key];
        const dirty = draft !== undefined && draft !== (prevServer[b.key] ?? draft);
        next[b.key] = dirty ? draft : b.content;
      }
      return next;
    });
    const map: Record<string, string> = {};
    for (const b of memoryState.coreBlocks) map[b.key] = b.content;
    serverCoreRef.current = map;
  }, [memoryState]);

  if (!open) return null;

  const activeSession = sessions.find((s) => s.id === activeSessionId) || sessions[0];
  const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

  /** Runs one drawer action with a busy key and a visible error instead of an unhandled rejection. */
  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setErrorMsg('');
    try {
      await fn();
    } catch (err) {
      setErrorMsg(errText(err));
    } finally {
      setBusy(null);
    }
  };

  const handleSaveCore = (key: CoreMemoryBlock['key']) =>
    run(`core:${key}`, async () => {
      await api.memoryUpdateCore(key, editingCore[key] || '');
      serverCoreRef.current = { ...serverCoreRef.current, [key]: editingCore[key] || '' };
      await refreshMemory();
      setSavedCore(key);
      window.setTimeout(() => setSavedCore((k) => (k === key ? null : k)), 1500);
    });

  const handleCompactNow = async () => {
    if (!activeSession) return;
    setCompacting(true);
    setErrorMsg('');
    try {
      await api.memoryCompactNow(activeSession.messages, { sessionId: activeSession.id });
      await refreshMemory();
    } catch (err) {
      setErrorMsg(`Compaction failed: ${errText(err)}`);
    } finally {
      setCompacting(false);
    }
  };

  const handleAddEpisode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim() || !newSummary.trim()) return;
    await run('episode', async () => {
      await api.memoryAddEpisode({
        title: newTitle.trim(),
        summary: newSummary.trim(),
        filesTouched: activeFileRel ? [activeFileRel] : [],
        importance: 8,
      });
      setNewTitle('');
      setNewSummary('');
      await refreshMemory();
    });
  };

  const budgetMax = Math.max(1, lastBudget?.maxBudget || 0);
  const segPct = (n: number) => `${Math.min(100, Math.max(0, (n / budgetMax) * 100))}%`;
  const budgetPct = lastBudget
    ? Math.min(100, Math.round((lastBudget.total / budgetMax) * 100))
    : 0;

  const tabBtn = (id: typeof tab) => ({
    role: 'tab' as const,
    'aria-selected': tab === id,
    tabIndex: tab === id ? 0 : -1,
    'data-tab-id': id,
  });
  const TAB_ORDER: (typeof tab)[] = ['memory', 'repomap', 'harness', 'rsi'];
  const onTabKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const idx = TAB_ORDER.indexOf(tab);
    const next = TAB_ORDER[(idx + (e.key === 'ArrowRight' ? 1 : -1) + TAB_ORDER.length) % TAB_ORDER.length];
    setTab(next);
    if (next === 'rsi') api.rsiDashboard().then(setRsiState).catch(() => undefined);
    (e.currentTarget.querySelector(`[data-tab-id="${next}"]`) as HTMLElement | null)?.focus();
  };

  return (
    <div
      className="fixed inset-0 z-[110] bg-black/60 backdrop-blur-sm flex justify-end"
      onClick={onClose}
    >
      <div
        ref={drawerRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="memory-drawer-title"
        tabIndex={-1}
        className="w-full max-w-xl h-full bg-[#0e1421] border-l border-slate-700/80 shadow-2xl flex flex-col overflow-hidden focus:outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 py-3 border-b border-slate-800 bg-[#0b101b] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Brain className="w-4 h-4 text-fuchsia-400 shrink-0" />
            <h2 id="memory-drawer-title" className="text-sm font-semibold text-white truncate">
              Frontier Harness: 4-Tier Memory & Compressed RepoMap
            </h2>
          </div>
          <button
            onClick={onClose}
            aria-label="Close memory inspector"
            title="Close (Esc)"
            className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-white shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tab Bar */}
        <div
          role="tablist"
          aria-label="Memory inspector sections"
          onKeyDown={onTabKeyDown}
          className="px-4 py-2 border-b border-slate-800 bg-[#101624] flex items-center gap-2 overflow-x-auto whitespace-nowrap shrink-0"
        >
          <button
            {...tabBtn('memory')}
            onClick={() => setTab('memory')}
            className={`shrink-0 px-3 py-1 rounded-lg text-xs font-medium flex items-center gap-1.5 transition ${
              tab === 'memory'
                ? 'bg-fuchsia-500/20 text-fuchsia-200 border border-fuchsia-500/40'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <Database className="w-3.5 h-3.5" />
            4-Tier Memory ({memoryState?.episodes.length || 0} episodes)
          </button>
          <button
            {...tabBtn('repomap')}
            onClick={() => setTab('repomap')}
            className={`shrink-0 px-3 py-1 rounded-lg text-xs font-medium flex items-center gap-1.5 transition ${
              tab === 'repomap'
                ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/40'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            RepoMap ({repoStats?.totalSymbols || 0})
          </button>
          <button
            {...tabBtn('harness')}
            onClick={() => setTab('harness')}
            className={`shrink-0 px-3 py-1 rounded-lg text-xs font-medium flex items-center gap-1.5 transition ${
              tab === 'harness'
                ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-500/40'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <Zap className="w-3.5 h-3.5" />
            Playbook & LoRA ({playbookRules.length})
          </button>
          <button
            {...tabBtn('rsi')}
            onClick={() => {
              setTab('rsi');
              api.rsiDashboard().then(setRsiState).catch(() => undefined);
            }}
            className={`shrink-0 px-3 py-1 rounded-lg text-xs font-medium flex items-center gap-1.5 transition ${
              tab === 'rsi'
                ? 'bg-amber-500/20 text-amber-200 border border-amber-500/40'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            RSI ({rsiState?.quarantineRules.length || 0}q / {rsiState?.liveRules.length || 0}l)
          </button>
        </div>

        {/* Content */}
        <div role="tabpanel" className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
          {errorMsg && (
            <div
              role="alert"
              className="flex items-start justify-between gap-2 rounded-lg bg-rose-500/10 border border-rose-500/35 px-3 py-2 text-[11px] text-rose-200"
            >
              <span className="break-words min-w-0">{errorMsg}</span>
              <button
                onClick={() => setErrorMsg('')}
                aria-label="Dismiss error"
                className="shrink-0 opacity-70 hover:opacity-100"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
          {/* Live Token Budget Breakdown */}
          {lastBudget && (
            <div className="rounded-xl bg-[#090d16] border border-slate-800 p-3 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-200 flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-cyan-400" />
                  Last Turn Context Budget
                </span>
                <span className="font-mono text-cyan-300">
                  {lastBudget.total} / {lastBudget.maxBudget} tokens ({budgetPct}%)
                </span>
              </div>
              <div className="h-2 rounded-full bg-slate-800 overflow-hidden flex">
                <div
                  className="bg-indigo-500"
                  style={{ width: segPct(lastBudget.system) }}
                  title={`System: ${lastBudget.system} tok`}
                />
                <div
                  className="bg-fuchsia-500"
                  style={{ width: segPct(lastBudget.coreMemory) }}
                  title={`Tier-1/2 Core Memory: ${lastBudget.coreMemory} tok`}
                />
                <div
                  className="bg-cyan-400"
                  style={{ width: segPct(lastBudget.repoMap) }}
                  title={`PageRank RepoMap: ${lastBudget.repoMap} tok`}
                />
                <div
                  className="bg-emerald-400"
                  style={{ width: segPct(lastBudget.activeFile) }}
                  title={`Active File: ${lastBudget.activeFile} tok`}
                />
                <div
                  className="bg-amber-400"
                  style={{ width: segPct(lastBudget.history) }}
                  title={`History: ${lastBudget.history} tok`}
                />
              </div>
              <div className="flex flex-wrap gap-x-3 gap-y-1 text-[10px] font-mono text-slate-400">
                <span className="text-indigo-300">Sys {lastBudget.system}</span>
                <span className="text-fuchsia-300">Core {lastBudget.coreMemory}</span>
                <span className="text-cyan-300">RepoMap {lastBudget.repoMap}</span>
                <span className="text-emerald-300">File {lastBudget.activeFile}</span>
                <span className="text-violet-300">Recall {lastBudget.retrievedMemory}</span>
                <span className="text-amber-300">History {lastBudget.history}</span>
              </div>
            </div>
          )}

          {tab === 'memory' ? (
            <>
              {/* Tier 1: Core Pinned Blocks */}
              <section className="space-y-2.5">
                <div className="text-xs font-semibold uppercase tracking-wider text-fuchsia-300">
                  Tier 1 — Core Pinned Memory (Always Active in Prompt)
                </div>
                {!memoryState && (
                  <div className="text-[11px] text-slate-500 flex items-center gap-1.5">
                    <Loader2 className="w-3 h-3 animate-spin" /> Loading memory...
                  </div>
                )}
                {memoryState?.coreBlocks.map((block) => {
                  const value = editingCore[block.key] ?? block.content;
                  const dirty = value !== block.content;
                  const saving = busy === `core:${block.key}`;
                  return (
                    <div
                      key={block.key}
                      className="rounded-xl bg-[#121826] border border-slate-800 p-2.5 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <label
                          htmlFor={`core-mem-${block.key}`}
                          className="font-medium text-slate-200 truncate"
                        >
                          {block.label}
                          {dirty && <span className="ml-1.5 text-[10px] text-amber-300">unsaved</span>}
                        </label>
                        <div className="flex items-center gap-1 shrink-0">
                          {dirty && (
                            <button
                              onClick={() =>
                                setEditingCore((prev) => ({ ...prev, [block.key]: block.content }))
                              }
                              className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px]"
                            >
                              Revert
                            </button>
                          )}
                          <button
                            onClick={() => void handleSaveCore(block.key)}
                            disabled={!dirty || saving}
                            className="px-2 py-0.5 rounded bg-indigo-600/80 hover:bg-indigo-500 disabled:opacity-40 disabled:cursor-not-allowed text-white text-[11px] flex items-center gap-1"
                          >
                            {saving ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : savedCore === block.key ? (
                              <Check className="w-3 h-3" />
                            ) : (
                              <Save className="w-3 h-3" />
                            )}
                            {savedCore === block.key && !dirty ? 'Saved' : 'Save'}
                          </button>
                        </div>
                      </div>
                      <textarea
                        id={`core-mem-${block.key}`}
                        rows={2}
                        value={value}
                        onChange={(e) =>
                          setEditingCore((prev) => ({ ...prev, [block.key]: e.target.value }))
                        }
                        onKeyDown={(e) => {
                          if ((e.ctrlKey || e.metaKey) && e.key === 's') {
                            e.preventDefault();
                            if (dirty) void handleSaveCore(block.key);
                          }
                        }}
                        className="w-full p-2 rounded-lg bg-[#080b12] border border-slate-700/80 text-xs text-slate-200 resize-y focus:outline-none focus:border-fuchsia-500"
                      />
                    </div>
                  );
                })}
              </section>

              {/* Tier 2: Rolling Compactor */}
              <section className="rounded-xl bg-[#121826] border border-slate-800 p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <div className="text-xs font-semibold text-amber-300">
                    Tier 2 — Rolling Session Summary ({memoryState?.compactedCount || 0} turns compacted)
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      onClick={() => void handleCompactNow()}
                      disabled={compacting || !activeSession}
                      title={!activeSession ? 'No active chat session to compact' : undefined}
                      className="px-2.5 py-1 rounded-lg bg-amber-600/85 hover:bg-amber-500 disabled:opacity-50 disabled:cursor-not-allowed text-white text-[11px] font-medium flex items-center gap-1"
                    >
                      {compacting ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Sparkles className="w-3 h-3" />
                      )}
                      Compact Now
                    </button>
                    {memoryState?.rollingSummary && (
                      <button
                        onClick={() =>
                          confirm('rolling', () =>
                            void run('rolling', async () => {
                              await api.memoryClearRolling();
                              await refreshMemory();
                            })
                          )
                        }
                        disabled={busy === 'rolling'}
                        className={`rounded flex items-center gap-1 text-[10px] ${
                          pendingConfirm === 'rolling'
                            ? 'px-1.5 py-1 bg-rose-600 text-white'
                            : 'p-1 bg-slate-800 hover:bg-rose-500/20 text-slate-400 hover:text-rose-300'
                        }`}
                        title={
                          pendingConfirm === 'rolling'
                            ? 'Click again to permanently clear the rolling summary'
                            : 'Clear rolling summary'
                        }
                        aria-label="Clear rolling summary"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        {pendingConfirm === 'rolling' && 'Clear?'}
                      </button>
                    )}
                  </div>
                </div>
                <pre className="text-[11px] text-slate-300 bg-[#080b12] rounded-lg p-2.5 whitespace-pre-wrap max-h-36 overflow-y-auto m-0 font-sans leading-relaxed">
                  {memoryState?.rollingSummary ||
                    'No turns compacted yet. SimpleAgent automatically distills older turns when your conversation approaches the 8GB VRAM context threshold.'}
                </pre>
              </section>

              {/* Tier 3: Episodic Archive */}
              <section className="space-y-2.5">
                <div className="text-xs font-semibold uppercase tracking-wider text-cyan-300">
                  Tier 3 — Long-Term Episodic Archive (Recency × Importance × Relevance)
                </div>

                <form
                  onSubmit={handleAddEpisode}
                  className="rounded-xl bg-[#121826] border border-slate-800 p-2.5 space-y-2"
                >
                  <input
                    value={newTitle}
                    aria-label="Episode title"
                    onChange={(e) => setNewTitle(e.target.value)}
                    placeholder="Pin a decision or insight (e.g. 'Auth middleware expects JWT header')"
                    className="w-full px-2.5 py-1.5 rounded-lg bg-[#080b12] border border-slate-700 text-xs text-slate-100"
                  />
                  <div className="flex gap-2">
                    <input
                      value={newSummary}
                      aria-label="Episode summary"
                      onChange={(e) => setNewSummary(e.target.value)}
                      placeholder="Concise architectural detail..."
                      className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg bg-[#080b12] border border-slate-700 text-xs text-slate-100"
                    />
                    <button
                      type="submit"
                      disabled={!newTitle.trim() || !newSummary.trim() || busy === 'episode'}
                      className="px-3 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-medium flex items-center gap-1 shrink-0"
                    >
                      {busy === 'episode' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Plus className="w-3.5 h-3.5" />
                      )}
                      Add
                    </button>
                  </div>
                </form>

                <div className="space-y-1.5">
                  {memoryState && memoryState.episodes.length === 0 && (
                    <div className="text-[11px] text-slate-500 py-1">
                      No episodes yet. Pin a decision above, or Otto adds them as you work.
                    </div>
                  )}
                  {(memoryState?.episodes || []).map((ep) => (
                    <div
                      key={ep.id}
                      className="rounded-xl bg-[#121826] border border-slate-800 p-2.5 text-xs space-y-1"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="font-semibold text-slate-100 break-words min-w-0">{ep.title}</span>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="text-[10px] text-slate-500">
                            imp {ep.importance}/10 • hits {ep.accessCount}
                          </span>
                          <button
                            onClick={() =>
                              confirm(`ep:${ep.id}`, () =>
                                void run(`ep:${ep.id}`, async () => {
                                  await api.memoryDeleteEpisode(ep.id);
                                  await refreshMemory();
                                })
                              )
                            }
                            disabled={busy === `ep:${ep.id}`}
                            className={`flex items-center gap-1 text-[10px] rounded ${
                              pendingConfirm === `ep:${ep.id}`
                                ? 'px-1.5 py-0.5 bg-rose-600 text-white'
                                : 'text-slate-500 hover:text-rose-400'
                            }`}
                            title={pendingConfirm === `ep:${ep.id}` ? 'Click again to delete' : 'Delete episode'}
                            aria-label={`Delete episode ${ep.title}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            {pendingConfirm === `ep:${ep.id}` && 'Delete?'}
                          </button>
                        </div>
                      </div>
                      <p className="text-[11px] text-slate-400 leading-relaxed">{ep.summary}</p>
                    </div>
                  ))}
                </div>
              </section>
            </>
          ) : tab === 'repomap' ? (
            /* PageRank RepoMap Compression Inspector */
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <div className="text-xs text-slate-300">
                  <span className="font-semibold text-cyan-300">
                    {repoStats?.totalFiles || 0} files
                  </span>{' '}
                  • {repoStats?.totalSymbols || 0} symbols • {repoStats?.totalChunks || 0} BM25
                  chunks • Compressed skeleton:{' '}
                  <span className="font-mono text-emerald-300">{repoMapTokens} tok</span>
                </div>
                <button
                  onClick={() =>
                    void run('reindex', async () => {
                      await rebuildCodeIndex();
                      const res = (await api.codeIndexRepoMap({
                        activeFileRel,
                        tokenBudget: 1000,
                      })) as { text: string; tokens: number };
                      setRepoMapText(res.text);
                      setRepoMapTokens(res.tokens);
                    })
                  }
                  disabled={busy === 'reindex'}
                  className="px-2.5 py-1 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-60 disabled:cursor-wait text-white text-xs flex items-center gap-1 shrink-0"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${busy === 'reindex' ? 'animate-spin' : ''}`} />
                  {busy === 'reindex' ? 'Indexing...' : 'Re-index'}
                </button>
              </div>

              <pre className="p-3 rounded-xl bg-[#070a10] border border-slate-800 text-[11px] font-mono text-cyan-100/90 whitespace-pre-wrap leading-relaxed max-h-[65vh] overflow-y-auto">
                {repoMapText || 'No RepoMap built yet. Click Re-index to build one for this workspace.'}
              </pre>
            </section>
          ) : tab === 'rsi' ? (
            /* Adaptive RSI Journal, Quarantine Playbook & Harness Self-Tuning Dashboard */
            <div className="space-y-4 text-xs">
              {/* Top Controls & Telemetry */}
              <section className="rounded-xl bg-[#121826] border border-zinc-800 p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div>
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-amber-300">
                      Adaptive RSI Journal & Self-Tuning Harness
                    </div>
                    <div className="text-[10px] text-zinc-400 mt-0.5 font-mono">
                      Next depth:{' '}
                      <span className="text-cyan-300">{rsiState?.nextTurnDepth || 'standard'}</span> •
                      Recent avg score:{' '}
                      <span className="text-emerald-300">
                        {Math.round((rsiState?.recentAvgScore ?? 0.55) * 100)}%
                      </span>{' '}
                      • Turns: {rsiState?.turns.length || 0} • Shadow cases:{' '}
                      {rsiState?.shadowCases.length || 0}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      disabled={rsiBusy}
                      onClick={async () => {
                        setRsiBusy(true);
                        setErrorMsg('');
                        try {
                          const res = await api.rsiRunShadowEval(false);
                          setRsiState(res.dashboard);
                          setRsiBanner(res.report.summary);
                        } catch (err) {
                          setErrorMsg(`Shadow gate failed: ${errText(err)}`);
                        } finally {
                          setRsiBusy(false);
                        }
                      }}
                      className="px-2.5 py-1 rounded-lg bg-cyan-600/80 hover:bg-cyan-500 disabled:opacity-40 text-white text-[11px] font-medium"
                    >
                      Run Shadow Gate
                    </button>
                    <button
                      disabled={rsiBusy}
                      onClick={async () => {
                        setRsiBusy(true);
                        setErrorMsg('');
                        try {
                          const res = await api.rsiRunConsolidation(false);
                          setRsiState(res.dashboard);
                          setTraceStats(res.traceStats);
                          setRsiBanner(res.report.summary);
                        } catch (err) {
                          setErrorMsg(`Consolidation failed: ${errText(err)}`);
                        } finally {
                          setRsiBusy(false);
                        }
                      }}
                      className="px-2.5 py-1 rounded-lg bg-zinc-200 hover:bg-white disabled:opacity-40 text-zinc-950 text-[11px] font-medium"
                    >
                      Sleep Consolidate
                    </button>
                  </div>
                </div>
                {rsiBanner && (
                  <div className="text-[11px] text-emerald-300 bg-emerald-950/30 border border-emerald-800/50 rounded-lg px-2.5 py-1.5">
                    {rsiBanner}
                  </div>
                )}
                {rsiState?.lastShadowReport && !rsiBanner && (
                  <div className="text-[10px] text-zinc-400 font-mono">
                    Last shadow eval: {rsiState.lastShadowReport.summary}
                  </div>
                )}
              </section>

              {/* Quarantine Lessons (Need 2nd matching recovery or manual promote) */}
              <section className="space-y-2">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-amber-300 flex items-center gap-1.5">
                  <ShieldAlert className="w-3.5 h-3.5" />
                  Quarantine Lessons ({rsiState?.quarantineRules.length || 0}) — Promote or wait for 2nd verified recovery
                </div>
                {!rsiState || rsiState.quarantineRules.length === 0 ? (
                  <div className="text-zinc-500 text-[11px] py-2">
                    No quarantined lessons. A lesson enters quarantine only when Otto recovers from a real compiler/tool error.
                  </div>
                ) : (
                  <div className="space-y-1.5 max-h-48 overflow-y-auto">
                    {rsiState.quarantineRules.map((r) => (
                      <div
                        key={r.id}
                        className="p-2.5 rounded-lg bg-[#121826] border border-amber-500/30 space-y-1"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-[10px] font-mono text-amber-300 truncate">
                              {r.signature || 'reflexion'}
                            </div>
                            <div className="text-zinc-200 leading-relaxed">{r.rule}</div>
                            {r.evidence && (
                              <div className="text-[10px] font-mono text-cyan-200/80 bg-[#080c14] rounded px-2 py-1 mt-1 break-all">
                                Evidence: {r.evidence}
                              </div>
                            )}
                            <div className="text-[10px] text-zinc-500 font-mono mt-1">
                              conf {r.confidence}/10 • helped {r.helpCount ?? 0} • failed-while-injected{' '}
                              {r.failCount ?? 0}
                            </div>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              onClick={async () => {
                                const next = await api.rsiPromoteRule(r.id);
                                setRsiState(next);
                                setPlaybookRules(await api.playbookList());
                              }}
                              title="Promote to Live"
                              className="px-2 py-1 rounded bg-emerald-600/80 hover:bg-emerald-500 text-white text-[10px] flex items-center gap-1"
                            >
                              <Check className="w-3 h-3" />
                              Promote
                            </button>
                            <button
                              onClick={async () => {
                                const next = await api.rsiRejectRule(r.id);
                                setRsiState(next);
                                setPlaybookRules(await api.playbookList());
                              }}
                              title="Reject / Archive"
                              className="px-2 py-1 rounded bg-zinc-800 hover:bg-rose-600/80 text-zinc-300 hover:text-white text-[10px]"
                            >
                              Reject
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Live Learned Lessons (Match-Only Volatile Injection) */}
              <section className="space-y-2">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
                  Live Learned Lessons ({rsiState?.liveRules.length || 0}) — Injected only on matching error
                </div>
                {!rsiState || rsiState.liveRules.length === 0 ? (
                  <div className="text-zinc-500 text-[11px] py-2">
                    No live learned lessons yet.
                  </div>
                ) : (
                  <div className="space-y-1.5 max-h-48 overflow-y-auto">
                    {rsiState.liveRules.map((r) => (
                      <div
                        key={r.id}
                        className="p-2.5 rounded-lg bg-[#121826] border border-emerald-500/25 flex items-start justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="text-[10px] font-mono text-emerald-300 truncate">
                            {r.signature || 'reflexion'}
                          </div>
                          <div className="text-zinc-200 leading-relaxed">{r.rule}</div>
                          {r.evidence && (
                            <div className="text-[10px] font-mono text-zinc-400 truncate mt-0.5">
                              Evidence: {r.evidence}
                            </div>
                          )}
                          <div className="text-[10px] text-zinc-400 font-mono mt-1">
                            conf {r.confidence}/10 • helped {r.helpCount ?? 0} • failed-while-injected{' '}
                            {r.failCount ?? 0} • hits {r.hitCount}
                          </div>
                        </div>
                        <button
                          onClick={async () => {
                            const next = await api.rsiRejectRule(r.id);
                            setRsiState(next);
                            setPlaybookRules(await api.playbookList());
                          }}
                          className="px-2 py-1 rounded bg-zinc-800 hover:bg-rose-600/80 text-zinc-300 hover:text-white text-[10px] shrink-0"
                        >
                          Reject
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Verified Workflow Macros */}
              {rsiState && rsiState.macros.length > 0 && (
                <section className="space-y-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-cyan-300">
                    Workflow Macros ({rsiState.macros.length})
                  </div>
                  <div className="space-y-1.5 max-h-36 overflow-y-auto">
                    {rsiState.macros.map((m) => (
                      <div
                        key={m.id}
                        className="p-2 rounded-lg bg-[#121826] border border-zinc-800 flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="text-zinc-200 font-mono">
                            {m.name}{' '}
                            <span
                              className={`text-[10px] px-1.5 py-0.5 rounded ${
                                m.status === 'live'
                                  ? 'bg-emerald-500/20 text-emerald-300'
                                  : m.status === 'quarantine'
                                    ? 'bg-amber-500/20 text-amber-300'
                                    : 'bg-zinc-700 text-zinc-400'
                              }`}
                            >
                              {m.status}
                            </span>
                          </div>
                          <div className="text-[10px] text-zinc-400 truncate">
                            {m.steps.map((s) => s.tool).join(' → ')} • seen {m.occurrences}x • ok{' '}
                            {m.successCount}/{m.successCount + m.failCount}
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          {m.status !== 'live' && (
                            <button
                              onClick={async () =>
                                setRsiState(await api.rsiSetMacroStatus(m.id, 'live'))
                              }
                              className="px-2 py-0.5 rounded bg-emerald-600/80 hover:bg-emerald-500 text-white text-[10px]"
                            >
                              Promote
                            </button>
                          )}
                          {m.status !== 'archived' && (
                            <button
                              onClick={async () =>
                                setRsiState(await api.rsiSetMacroStatus(m.id, 'archived'))
                              }
                              className="px-2 py-0.5 rounded bg-zinc-800 hover:bg-rose-600/80 text-zinc-300 text-[10px]"
                            >
                              Archive
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* Model Capability Matrix & Co-Edit / Router Telemetry */}
              {rsiState && (rsiState.modelMatrix.length > 0 || rsiState.routerWeights.length > 0 || rsiState.coEditEdges.length > 0) && (
                <section className="rounded-xl bg-[#121826] border border-zinc-800 p-3 space-y-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-300">
                    Self-Tuning Harness Telemetry
                  </div>
                  {rsiState.modelMatrix.length > 0 && (
                    <div className="space-y-1">
                      <div className="text-[10px] text-zinc-400 font-semibold">
                        Model × Task Capability Matrix
                      </div>
                      {rsiState.modelMatrix.slice(0, 6).map((e, i) => (
                        <div
                          key={`${e.model}-${e.taskClass}-${i}`}
                          className="text-[10px] font-mono text-zinc-300 flex items-center justify-between bg-[#0a0e16] px-2 py-1 rounded"
                        >
                          <span className="truncate">
                            {e.model} · {e.taskClass}
                          </span>
                          <span className="text-cyan-300 shrink-0">
                            {Math.round(e.avgScore * 100)}% ({e.compileClean}/{e.turns} clean,{' '}
                            {e.avgSteps} steps)
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                  {rsiState.routerWeights.length > 0 && (
                    <div className="text-[10px] text-zinc-400 font-mono">
                      Learned Tool Router boosts:{' '}
                      {rsiState.routerWeights
                        .slice(0, 5)
                        .map((w) => `${w.toolName}(${w.score})`)
                        .join(', ')}
                    </div>
                  )}
                  {rsiState.coEditEdges.length > 0 && (
                    <div className="text-[10px] text-zinc-400 font-mono">
                      Top Co-Edit Graphify pairs:{' '}
                      {rsiState.coEditEdges
                        .slice(0, 4)
                        .map((e) => `${e.fileA.split('/').pop()}↔${e.fileB.split('/').pop()}(${e.weight})`)
                        .join(', ')}
                    </div>
                  )}
                </section>
              )}

              {/* Recent Journal Turn Cards */}
              <section className="space-y-1.5">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-300">
                  Recent Journal Turn Cards ({rsiState?.turns.length || 0})
                </div>
                {!rsiState || rsiState.turns.length === 0 ? (
                  <div className="text-zinc-500 text-[11px] py-2">No turns logged yet.</div>
                ) : (
                  <div className="space-y-1.5 max-h-56 overflow-y-auto">
                    {rsiState.turns.slice(0, 15).map((t) => (
                      <div
                        key={t.turnId}
                        className="p-2 rounded-lg bg-[#0c111c] border border-zinc-800 space-y-0.5"
                      >
                        <div className="flex items-center justify-between gap-2 text-[10px] font-mono">
                          <span className="text-zinc-300 truncate">{t.model} · {t.taskClass}</span>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <span className="px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-300">
                              {t.depth}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded ${
                                t.traceTag === 'user_accepted'
                                  ? 'bg-emerald-500/20 text-emerald-300'
                                  : t.traceTag === 'failed_turn'
                                    ? 'bg-rose-500/20 text-rose-300'
                                    : 'bg-cyan-500/20 text-cyan-300'
                              }`}
                            >
                              {t.traceTag}
                            </span>
                            <span className="text-amber-300">{Math.round(t.score * 100)}%</span>
                          </div>
                        </div>
                        <div className="text-[11px] text-zinc-400 truncate">{t.promptPreview}</div>
                        {t.errorTemplates.length > 0 && (
                          <div className="text-[10px] font-mono text-rose-300/80 truncate">
                            {t.errorTemplates[0]}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          ) : (
            /* Hyper-Harness Modulators + Reflexion Playbook + One-Time Fine-Tune Trace Exporter */
            <div className="space-y-4 text-xs">
              {/* Hyper-Harness Intelligence Modulators */}
              {config && (
                <section className="rounded-xl bg-[#121826] border border-zinc-800 p-3 space-y-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-300">
                    Hyper-Harness Intelligence Amplifiers (Zero Fine-Tuning)
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                    {(
                      [
                        ['reflexionEnabled', 'Reflexion Auto-Playbook', true],
                        ['rsiJournalEnabled', 'Adaptive RSI Journal', true],
                        ['rsiSelfTuningEnabled', 'Harness Self-Tuning (Router/Co-Edit)', true],
                        ['rsiHorizonLedgerEnabled', 'Long-Horizon Working Ledger', true],
                        ['rsiIdleConsolidationEnabled', 'Idle Sleep Consolidation', true],
                        ['rsiJudgeOnFailure', 'FastModel Lesson Polish (Off)', false],
                        ['astPrefetchEnabled', 'AST Type & Import Prefetch', true],
                        ['kvCacheStablePrefix', 'KV-Cache Stable Prefix', true],
                        ['compressToolOutputs', 'Tool Output Compressor', true],
                        ['stuckStepEscalation', 'Stuck-Step MoE Escalation', true],
                        ['criticVerifyEnabled', 'Fresh-Context Diff Critic', false],
                        ['recordTrainingTraces', 'Record Fine-Tune Traces', true],
                      ] as const
                    ).map(([key, label, defVal]) => {
                      const val =
                        config.intelligence[key] !== undefined
                          ? Boolean(config.intelligence[key])
                          : defVal;
                      return (
                        <label
                          key={key}
                          className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[#0a0e16] border border-zinc-800 cursor-pointer"
                        >
                          <span className="text-[11px] text-zinc-200">{label}</span>
                          <input
                            type="checkbox"
                            checked={val}
                            onChange={(e) =>
                              void updateConfig((c) => ({
                                ...c,
                                intelligence: { ...c.intelligence, [key]: e.target.checked },
                              }))
                            }
                            className="accent-emerald-500"
                          />
                        </label>
                      );
                    })}
                  </div>
                </section>
              )}

              {/* Reflexion Self-Learning Playbook Rules */}
              <section className="space-y-2">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
                  Reflexion Workspace Playbook ({playbookRules.length} rules — also reads .simpleagent/rules.md &amp; AGENTS.md)
                </div>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!newRule.trim()) return;
                    void run('rule', async () => {
                      const next = await api.playbookAdd(newRule.trim());
                      setPlaybookRules(next);
                      setNewRule('');
                    });
                  }}
                  className="flex gap-1.5"
                >
                  <input
                    value={newRule}
                    aria-label="New playbook rule"
                    onChange={(e) => setNewRule(e.target.value)}
                    placeholder="Add workspace rule (e.g. 'Use PowerShell 5.1 syntax, no &&')"
                    className="flex-1 px-2.5 py-1.5 rounded-lg bg-[#080b12] border border-zinc-800 text-xs text-zinc-100"
                  />
                  <button
                    type="submit"
                    disabled={!newRule.trim() || busy === 'rule'}
                    className="px-3 py-1.5 rounded-lg bg-zinc-200 hover:bg-white disabled:opacity-40 disabled:cursor-not-allowed text-zinc-950 font-medium flex items-center gap-1 shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add
                  </button>
                </form>

                <div className="space-y-1.5 max-h-48 overflow-y-auto">
                  {playbookRules.length === 0 ? (
                    <div className="text-zinc-500 text-center py-4">
                      No playbook rules yet. Jack automatically learns rules whenever it recovers from a compiler/edit error or you state a preference.
                    </div>
                  ) : (
                    playbookRules.map((r) => (
                      <div
                        key={r.id}
                        className="px-2.5 py-2 rounded-lg bg-[#121826] border border-zinc-800 flex items-start justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="text-zinc-200 leading-relaxed">{r.rule}</div>
                          <div className="text-[10px] text-zinc-500 font-mono mt-0.5">
                            {r.source} • conf {r.confidence}/10 • hits {r.hitCount}
                          </div>
                        </div>
                        {r.source !== 'workspace_file' && (
                          <button
                            onClick={() =>
                              confirm(`rule:${r.id}`, () =>
                                void run(`rule:${r.id}`, async () => {
                                  setPlaybookRules(await api.playbookDelete(r.id));
                                })
                              )
                            }
                            className={`shrink-0 flex items-center gap-1 text-[10px] rounded ${
                              pendingConfirm === `rule:${r.id}`
                                ? 'px-1.5 py-0.5 bg-rose-600 text-white'
                                : 'text-zinc-500 hover:text-rose-400'
                            }`}
                            title={pendingConfirm === `rule:${r.id}` ? 'Click again to delete' : 'Delete rule'}
                            aria-label="Delete playbook rule"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            {pendingConfirm === `rule:${r.id}` && 'Delete?'}
                          </button>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </section>

              {/* High-Signal Training Trace Recorder (One-Time QLoRA Fine-Tune Export) */}
              <section className="rounded-xl bg-[#121826] border border-zinc-800 p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-200">
                      One-Time Local QLoRA Training Traces (Secret-Scrubbed JSONL)
                    </div>
                    <div className="text-[10px] text-zinc-400 mt-0.5">
                      {traceStats?.totalTraces || 0} traces ({traceStats?.compileCleanTurns ?? traceStats?.verifiedTurns ?? 0} compile_clean •{' '}
                      {traceStats?.failedTurns || 0} failed_turn •{' '}
                      {traceStats?.userAcceptedTurns ?? traceStats?.likedReplies ?? 0} user_accepted •{' '}
                      {traceStats?.dpoPairCount || 0} DPO pairs) — feed into{' '}
                      <code className="font-mono text-zinc-300">scripts/finetune-jack/run-finetune.ps1</code>
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    onClick={() =>
                      void run('sft', async () => {
                        const res = await api.tracesExport();
                        setExportTone(res.ok || !res.error ? 'ok' : 'err');
                        setExportMsg(
                          res.ok
                            ? `Exported ${res.count} secret-scrubbed traces.`
                            : res.error || 'Export cancelled.'
                        );
                      })
                    }
                    disabled={!traceStats || traceStats.totalTraces === 0}
                    className="px-3 py-1.5 rounded-lg bg-zinc-200 hover:bg-white disabled:opacity-40 text-zinc-950 font-medium flex items-center gap-1.5"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Export SFT JSONL
                  </button>
                  <button
                    onClick={() =>
                      void run('dpo', async () => {
                        const res = await api.rsiExportDpo();
                        setTraceStats(await api.tracesStats());
                        setExportTone(res.ok || !res.error ? 'ok' : 'err');
                        setExportMsg(
                          res.ok
                            ? `Exported ${res.count} DPO preference pair(s).`
                            : res.error || 'Export cancelled.'
                        );
                      })
                    }
                    disabled={!traceStats || traceStats.totalTraces === 0}
                    className="px-3 py-1.5 rounded-lg bg-cyan-600/80 hover:bg-cyan-500 disabled:opacity-40 text-white font-medium flex items-center gap-1.5"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Export DPO Pairs
                  </button>
                  <button
                    onClick={() =>
                      confirm('traces', () =>
                        void run('traces', async () => {
                          setTraceStats(await api.tracesClear());
                          setExportTone('ok');
                          setExportMsg('Cleared recorded traces.');
                        })
                      )
                    }
                    disabled={!traceStats || traceStats.totalTraces === 0 || busy === 'traces'}
                    title={
                      pendingConfirm === 'traces'
                        ? 'Click again to permanently delete all recorded training traces'
                        : 'Delete all recorded training traces'
                    }
                    className={`px-2.5 py-1.5 rounded-lg disabled:opacity-40 ${
                      pendingConfirm === 'traces'
                        ? 'bg-rose-600 hover:bg-rose-500 text-white'
                        : 'bg-zinc-800 hover:bg-zinc-700 text-zinc-300'
                    }`}
                  >
                    {pendingConfirm === 'traces'
                      ? `Delete ${traceStats?.totalTraces ?? 0} traces?`
                      : 'Clear'}
                  </button>
                </div>
                {exportMsg && (
                  <div
                    role="status"
                    className={`text-[11px] ${exportTone === 'ok' ? 'text-emerald-300' : 'text-rose-300'}`}
                  >
                    {exportMsg}
                  </div>
                )}
              </section>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
