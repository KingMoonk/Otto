import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  Code2,
  Command,
  Loader2,
  MessageSquare,
  Mic,
  MicOff,
  Minus,
  Monitor,
  Play,
  Plus,
  RotateCcw,
  Settings,
  Sparkles,
  Square,
  Timer,
  Trash2,
  Users,
  X,
  Bot,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { getApi } from '../lib/ipc';
import { MascotMark } from './MascotMark';
import { animalOf } from '../../shared/mascots';
import { isPreviewOn } from '../../shared/featureStage';
import { formatVoiceHotkey } from './dialogHelpers';

export const Titlebar: React.FC = () => {
  const {
    viewMode,
    setViewMode,
    setCommandPaletteOpen,
    setCollabModalOpen,
    collabState,
    openSettings,
    activeTimers,
    config,
    updateConfig,
    wakeWordState,
    ollamaStatus,
    focusPanel,
    resetActiveModeLayout,
    refreshOllama,
    rabbits,
    activeThreadId,
    selectThread,
    cycleThread,
    spawnRabbit,
    stopRabbit,
    deleteRabbit,
    clearFinishedRabbits,
  } = useApp();
  const api = getApi();

  const [rabbitsMenuOpen, setRabbitsMenuOpen] = useState(false);
  const [spawnFormOpen, setSpawnFormOpen] = useState(false);
  const [newRole, setNewRole] = useState('Code Researcher');
  const [newTask, setNewTask] = useState('');
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [startingOllama, setStartingOllama] = useState(false);
  const [ollamaStartError, setOllamaStartError] = useState<string | null>(null);
  const [layoutResetDone, setLayoutResetDone] = useState(false);
  const layoutResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    return () => {
      if (layoutResetTimerRef.current) clearTimeout(layoutResetTimerRef.current);
    };
  }, []);

  const handleResetLayout = () => {
    resetActiveModeLayout();
    setLayoutResetDone(true);
    if (layoutResetTimerRef.current) clearTimeout(layoutResetTimerRef.current);
    layoutResetTimerRef.current = setTimeout(() => setLayoutResetDone(false), 1200);
  };

  useEffect(() => {
    if (activeTimers.length === 0) return;
    const t = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(t);
  }, [activeTimers.length]);

  const nextTimer = activeTimers.length > 0
    ? [...activeTimers].sort((a, b) => a.firesAt - b.firesAt)[0]
    : null;
  const nextTimerRemainSec = nextTimer ? Math.max(0, Math.ceil((nextTimer.firesAt - nowTick) / 1000)) : 0;
  const formatTimer = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return m > 0 ? `${m}m ${String(s).padStart(2, '0')}s` : `${s}s`;
  };

  const assistantNick = config?.assistantNickname || 'Otto';
  const companionName = animalOf(config?.mascot)?.name ?? `${assistantNick}'s spider`;
  const workingCount = rabbits.filter((r) => r.status === 'working').length;
  const unreadTotal = rabbits.reduce((sum, r) => sum + (r.unreadCount || 0), 0);
  const activeRabbit =
    activeThreadId !== 'lead' ? rabbits.find((r) => r.id === activeThreadId) || null : null;

  useEffect(() => {
    if (!rabbitsMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setRabbitsMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setRabbitsMenuOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [rabbitsMenuOpen]);

  useEffect(() => {
    if (ollamaStatus.online) setOllamaStartError(null);
  }, [ollamaStatus.online]);

  // Starting Ollama takes a few seconds; show progress and surface failures instead of a dead button.
  const handleStartOllama = async () => {
    if (startingOllama) return;
    setStartingOllama(true);
    setOllamaStartError(null);
    try {
      const res = await api.ollamaStart();
      await refreshOllama();
      if (!res.started) {
        setOllamaStartError(res.message || 'Could not start Ollama.');
      }
    } catch (err) {
      setOllamaStartError(err instanceof Error ? err.message : String(err));
    } finally {
      setStartingOllama(false);
    }
  };

  const handleManualSpawn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTask.trim()) return;
    const task = newTask.trim();
    const role = newRole.trim() || 'Specialist';
    setNewTask('');
    setSpawnFormOpen(false);
    setRabbitsMenuOpen(false);
    await spawnRabbit({ role, task, openImmediately: true });
  };

  return (
    <header className="drag-region h-10 shrink-0 bg-[var(--sa-panel)] border-b border-[var(--sa-border)] px-2.5 flex items-center justify-between gap-2 select-none relative z-50 min-w-0">
      {/* Thin 4px no-drag strip along top window border so Windows native top-edge resize always works */}
      <div className="no-drag absolute top-0 left-0 right-0 h-[4px] pointer-events-none" />

      {/* Left: Brand + Chat | Code Switcher */}
      <div className="flex items-center gap-2 shrink-0">
        <div className="flex items-center gap-2">
          <div className="w-6 h-6 rounded-md bg-[var(--sa-accent-soft)] border border-[var(--sa-border-strong)] flex items-center justify-center">
            <MascotMark state="idle" size={20} animate={false} />
          </div>
          <span className="font-semibold text-xs tracking-tight text-[var(--sa-text)]">Otto</span>
        </div>

        {/* Clean 2-Mode Navigation: Chat | Code */}
        <div
          className="no-drag flex items-center bg-[var(--sa-surface)] p-0.5 rounded-lg border border-[var(--sa-border)]"
          title="Switch between Otto Chat and Otto Code (Ctrl+Shift+M)"
        >
          <button
            onClick={() => {
              setViewMode('chat');
              focusPanel('chat');
            }}
            className={`px-2.5 py-0.5 rounded-md text-[11px] font-medium flex items-center gap-1.5 transition ${
              viewMode === 'chat'
                ? 'bg-[var(--sa-accent)] text-zinc-950 font-semibold shadow-sm'
                : 'text-[var(--sa-text-muted)] hover:text-[var(--sa-text)]'
            }`}
            title="Otto Chat"
          >
            <MessageSquare className="w-3 h-3" />
            Chat
          </button>
          <button
            onClick={() => setViewMode('code')}
            className={`px-2.5 py-0.5 rounded-md text-[11px] font-medium flex items-center gap-1.5 transition ${
              viewMode === 'code'
                ? 'bg-[var(--sa-accent)] text-zinc-950 font-semibold shadow-sm'
                : 'text-[var(--sa-text-muted)] hover:text-[var(--sa-text)]'
            }`}
            title="Otto Code"
          >
            <Code2 className="w-3 h-3" />
            Code
          </button>
        </div>

        {/* Reset panels/UI layout to defaults for the active mode (Chat or Code) */}
        <button
          type="button"
          onClick={handleResetLayout}
          aria-label={
            viewMode === 'code'
              ? 'Reset Code layout to default'
              : 'Reset Chat layout to default'
          }
          className={`no-drag flex items-center gap-1 px-1.5 py-1 rounded-lg border text-[11px] transition ${
            layoutResetDone
              ? 'bg-emerald-500/15 border-emerald-500/45 text-emerald-300'
              : 'bg-[var(--sa-surface)] hover:bg-white/10 border-[var(--sa-border)] text-[var(--sa-text-muted)] hover:text-[var(--sa-text)]'
          }`}
          title={
            layoutResetDone
              ? `${viewMode === 'code' ? 'Code' : 'Chat'} layout reset to default`
              : `Reset ${viewMode === 'code' ? 'Code' : 'Chat'} panels to default layout`
          }
        >
          {layoutResetDone ? (
            <Check className="w-3 h-3 text-emerald-400" />
          ) : (
            <RotateCcw className="w-3 h-3" />
          )}
          <span className="hidden 2xl:inline">Reset layout</span>
        </button>
      </div>

      {/* Center: Compact Command Palette + Spider Toggle/Slider + Mic + Win + Collab */}
      <div className="no-drag hidden sm:flex items-center gap-1 min-w-0 shrink overflow-hidden">
        <button
          type="button"
          onClick={() => setCommandPaletteOpen(true)}
          aria-label="Open command palette (Ctrl+K)"
          className="flex items-center gap-1.5 px-2 py-1 rounded-lg bg-[#13161e] hover:bg-[#191d28] border border-zinc-800/90 text-[11px] text-zinc-400 hover:text-zinc-200 transition shrink-0"
          title="Command Palette — jump to Models, Tools, Graph, Layouts, Docs (Ctrl+K)"
        >
          <Command className="w-3 h-3 text-zinc-500" />
          <span className="hidden lg:inline">Search</span>
          <kbd className="hidden xl:inline text-[10px] px-1 rounded bg-zinc-900 text-zinc-500 border border-zinc-800 font-mono">
            Ctrl+K
          </kbd>
        </button>

        {config && (
          <div
            className={`flex items-center rounded-lg border transition overflow-hidden shrink-0 ${
              config.spiderEnabled !== false
                ? 'bg-cyan-500/10 border-cyan-500/35 text-cyan-200'
                : 'bg-[#13161e] border-zinc-800/90 text-zinc-500'
            }`}
          >
            <button
              type="button"
              onClick={() =>
                void updateConfig((prev) => ({
                  ...prev,
                  spiderEnabled: prev.spiderEnabled === false ? true : false,
                }))
              }
              aria-pressed={config.spiderEnabled !== false}
              aria-label={config.spiderEnabled !== false ? 'Hide companion' : 'Show companion'}
              className="flex items-center gap-1 px-1.5 py-1 hover:bg-white/5 text-[11px] transition"
              title={
                config.spiderEnabled !== false
                  ? `Hide ${companionName}`
                  : `Show ${companionName}`
              }
            >
              <span className={config.spiderEnabled !== false ? 'opacity-100' : 'opacity-40 grayscale'}>
                <MascotMark state="idle" size={16} animate={false} />
              </span>
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  config.spiderEnabled !== false
                    ? 'bg-cyan-400 shadow-[0_0_6px_rgba(34,211,238,0.85)]'
                    : 'bg-zinc-600'
                }`}
              />
            </button>
          </div>
        )}

        {config && (
          <>
            {/* Always-On Wake Word Mic Toggle ("Hey Otto...") */}
            <button
              type="button"
              onClick={() =>
                void updateConfig((prev) => ({
                  ...prev,
                  voice: {
                    ...prev.voice,
                    wakeWordEnabled: !prev.voice.wakeWordEnabled,
                  },
                }))
              }
              onContextMenu={(e) => {
                e.preventDefault();
                openSettings('voice');
              }}
              aria-pressed={Boolean(config.voice.wakeWordEnabled)}
              aria-label={`Always-on wake word mic${config.voice.wakeWordEnabled ? ` (${wakeWordState.status})` : ''}`}
              className={`flex items-center gap-1.5 px-2 py-1 rounded-lg border text-[11px] transition ${
                wakeWordState.status === 'armed' || wakeWordState.status === 'executing'
                  ? 'bg-emerald-500/20 border-emerald-400/55 text-emerald-200 font-medium'
                  : config.voice.wakeWordEnabled
                    ? 'bg-cyan-500/12 hover:bg-cyan-500/20 border-cyan-500/40 text-cyan-200'
                    : 'bg-[#13161e] hover:bg-[#191d28] border-zinc-800/90 text-zinc-500 hover:text-zinc-300'
              }`}
              title={
                config.voice.wakeWordEnabled
                  ? `Always-On Mic ON ("${config.voice.wakeWordPhrase || 'Hey Otto'}") • Status: ${wakeWordState.status} • Click to mute (Right-click for Voice Settings)`
                  : `Always-On Mic OFF • Click to listen for "${config.voice.wakeWordPhrase || 'Hey Otto'}" (Right-click for Voice Settings)`
              }
            >
              {config.voice.wakeWordEnabled ? (
                <Mic className="w-3 h-3" />
              ) : (
                <MicOff className="w-3 h-3" />
              )}
              <span className="hidden xl:inline">
                {wakeWordState.status === 'armed'
                  ? 'Speak...'
                  : wakeWordState.status === 'executing'
                    ? 'Running'
                    : wakeWordState.status === 'transcribing'
                      ? 'Hearing'
                      : 'Mic'}
              </span>
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  wakeWordState.status === 'error'
                    ? 'bg-rose-400'
                    : wakeWordState.status === 'armed' || wakeWordState.status === 'executing'
                      ? 'bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.9)] animate-ping'
                      : config.voice.wakeWordEnabled
                        ? 'bg-cyan-400 shadow-[0_0_6px_rgba(34,211,238,0.85)] animate-pulse'
                        : 'bg-zinc-600'
                }`}
              />
            </button>

            {/* Windows-Level OS Control Master Toggle */}
            <button
              type="button"
              onClick={() =>
                void updateConfig((prev) => ({
                  ...prev,
                  windowsControlEnabled: prev.windowsControlEnabled === false ? true : false,
                }))
              }
              onContextMenu={(e) => {
                e.preventDefault();
                openSettings('safety');
              }}
              aria-pressed={config.windowsControlEnabled !== false}
              aria-label="Allow Otto to control Windows apps, browser tabs and power"
              className={`flex items-center gap-1.5 px-2 py-1 rounded-lg border text-[11px] transition ${
                config.windowsControlEnabled !== false
                  ? 'bg-amber-500/12 hover:bg-amber-500/20 border-amber-500/40 text-amber-200'
                  : 'bg-[#13161e] hover:bg-[#191d28] border-zinc-800/90 text-zinc-500 hover:text-zinc-300'
              }`}
              title={
                config.windowsControlEnabled !== false
                  ? 'Windows OS Control Tools ON (Sleep, Browser Tabs, Apps, Media, Windows) • Click to disable (Right-click for Settings)'
                  : 'Windows OS Control Tools OFF • Click to allow Otto to control Windows apps, browser tabs & power'
              }
            >
              <Monitor className="w-3 h-3" />
              <span className="hidden xl:inline">Win</span>
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  config.windowsControlEnabled !== false
                    ? 'bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.85)]'
                    : 'bg-zinc-600'
                }`}
              />
            </button>
          </>
        )}

        {(isPreviewOn(config, 'collaboration') || collabState.mode !== 'off') && (
        <button
          type="button"
          onClick={() => setCollabModalOpen(true)}
          aria-label="Live collaboration"
          className={`flex items-center gap-1 px-2 py-1 rounded-lg border text-[11px] transition shrink-0 ${
            collabState.mode !== 'off'
              ? 'bg-emerald-500/15 hover:bg-emerald-500/22 border-emerald-500/40 text-emerald-200 font-medium'
              : 'bg-[#13161e] hover:bg-[#191d28] border-zinc-800/90 text-zinc-400 hover:text-zinc-200'
          }`}
          title={
            collabState.mode === 'hosting'
              ? `Hosting a live session (${collabState.peers.length} connected)`
              : collabState.mode === 'joined'
                ? `Joined ${collabState.roomName} (${collabState.peers.length} online)`
                : 'Edit a project together with other people (Preview)'
          }
        >
          <Users className="w-3 h-3" />
          <span className="hidden xl:inline">
            {collabState.mode !== 'off'
              ? `${collabState.peers.length} live`
              : 'Collab'}
          </span>
          {collabState.mode !== 'off' && (
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.85)] animate-pulse" />
          )}
        </button>
        )}
      </div>

      {/* Right: Top-Right Thread Nav + Ottobots + Telemetry + Window Controls */}
      <div className="no-drag flex items-center gap-1 shrink-0">
        {/* Top-Right Thread Navigation: Instant Back-to-Otto & Prev/Next Thread Swap */}
        {activeRabbit && (
          <button
            type="button"
            onClick={() => selectThread('lead', true)}
            className="flex items-center gap-1 px-2 py-1 rounded-md bg-zinc-200 hover:bg-white text-zinc-950 text-[11px] font-medium transition"
            title={`Swap back to lead thread (${assistantNick})`}
          >
            <ArrowLeft className="w-3 h-3" />
            <span>{assistantNick}</span>
          </button>
        )}

        {rabbits.length > 0 && (
          <div
            className="flex items-center bg-[#14171f] border border-zinc-800 rounded-md overflow-hidden"
            title="Cycle between Otto (Lead) and active Ottobot subagents"
          >
            <button
              type="button"
              aria-label="Previous thread"
              onClick={() => cycleThread(-1)}
              className="p-1 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 transition"
              title="Previous thread"
            >
              <ChevronLeft className="w-3 h-3" />
            </button>
            <button
              type="button"
              aria-label="Next thread"
              onClick={() => cycleThread(1)}
              className="p-1 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 transition border-l border-zinc-800"
              title="Next thread"
            >
              <ChevronRight className="w-3 h-3" />
            </button>
          </div>
        )}

        {/* Always-Visible Ottobots Subagent Counter & Popover Roster */}
        <div ref={menuRef} className="relative">
          <button
            type="button"
            onClick={() => setRabbitsMenuOpen((v) => !v)}
            aria-haspopup="dialog"
            aria-expanded={rabbitsMenuOpen}
            className={`flex items-center gap-1.5 px-2 py-1 rounded-md border text-[11px] transition ${
              activeRabbit
                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-200'
                : workingCount > 0
                  ? 'bg-[#141c1a] border-emerald-500/40 text-emerald-200'
                  : 'bg-[#14171f] hover:bg-zinc-800 border-zinc-800 text-zinc-300'
            }`}
            title={`Ottobots under ${assistantNick}: ${rabbits.length} total (${workingCount} working)`}
          >
            {workingCount > 0 ? (
              <Loader2 className="w-3 h-3 text-emerald-400 animate-spin" />
            ) : (
              <Bot className="w-3 h-3 text-zinc-300" />
            )}
            <span className="font-medium max-w-[110px] truncate">
              {activeRabbit ? activeRabbit.name : 'Ottobots'}
            </span>
            <span className="font-mono text-[10px] px-1 rounded bg-zinc-900/90 text-zinc-300 border border-zinc-700/80">
              {rabbits.length}
            </span>
            {unreadTotal > 0 && !activeRabbit && (
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
            )}
          </button>

          {rabbitsMenuOpen && (
            <div
              role="dialog"
              aria-label="Ottobot subagents"
              className="absolute right-0 top-9 w-80 max-w-[calc(100vw-1rem)] rounded-xl bg-[#11141c] border border-zinc-700/90 shadow-2xl shadow-black/80 overflow-hidden z-50"
            >
              <div className="px-3 py-2 border-b border-zinc-800 bg-[#0d1016] flex items-center justify-between">
                <div className="flex items-center gap-1.5">
                  <Bot className="w-3.5 h-3.5 text-zinc-300" />
                  <span className="text-xs font-medium text-zinc-100">
                    Ottobots ({rabbits.length})
                  </span>
                  {workingCount > 0 && (
                    <span className="text-[10px] font-mono text-emerald-400">
                      {workingCount} active
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    aria-expanded={spawnFormOpen}
                    onClick={() => setSpawnFormOpen((v) => !v)}
                    className="px-2 py-0.5 rounded bg-zinc-200 hover:bg-white text-zinc-950 text-[10px] font-medium flex items-center gap-1"
                  >
                    <Plus className="w-2.5 h-2.5" />
                    Spawn
                  </button>
                  {rabbits.some((r) => r.status !== 'working') && (
                    <button
                      type="button"
                      onClick={() => void clearFinishedRabbits()}
                      className="px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-400 hover:text-zinc-200 text-[10px]"
                      title="Clear finished Ottobots"
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>

              {spawnFormOpen && (
                <form
                  onSubmit={(e) => void handleManualSpawn(e)}
                  className="p-2.5 border-b border-zinc-800 bg-[#0b0e14] space-y-1.5"
                >
                  <input
                    autoFocus
                    aria-label="Ottobot role"
                    value={newRole}
                    onChange={(e) => setNewRole(e.target.value)}
                    placeholder="Role (e.g. Code Researcher, Bug Hunter)"
                    className="w-full px-2 py-1 rounded bg-zinc-900 border border-zinc-800 text-[11px] text-zinc-100 focus:outline-none focus:border-zinc-600"
                  />
                  <textarea
                    rows={2}
                    aria-label="Ottobot task"
                    value={newTask}
                    onChange={(e) => setNewTask(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && newTask.trim()) {
                        e.preventDefault();
                        void handleManualSpawn(e as unknown as React.FormEvent);
                      }
                    }}
                    placeholder="Task for this Ottobot..."
                    className="w-full px-2 py-1 rounded bg-zinc-900 border border-zinc-800 text-[11px] text-zinc-100 resize-none focus:outline-none focus:border-zinc-600"
                  />
                  <div className="flex justify-end gap-1">
                    <button
                      type="button"
                      onClick={() => setSpawnFormOpen(false)}
                      className="px-2 py-0.5 rounded text-[10px] text-zinc-400 hover:text-zinc-200"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={!newTask.trim()}
                      className="px-2.5 py-0.5 rounded bg-zinc-200 hover:bg-white disabled:opacity-40 text-zinc-950 text-[10px] font-medium"
                    >
                      Launch Ottobot
                    </button>
                  </div>
                </form>
              )}

              <div className="max-h-72 overflow-y-auto p-1.5 space-y-1">
                {/* Lead Thread Row */}
                <button
                  type="button"
                  onClick={() => {
                    selectThread('lead', true);
                    setRabbitsMenuOpen(false);
                  }}
                  className={`w-full px-2.5 py-2 rounded-lg text-left flex items-center justify-between gap-2 transition ${
                    activeThreadId === 'lead'
                      ? 'bg-zinc-800 text-white border border-zinc-700'
                      : 'hover:bg-zinc-800/60 text-zinc-300 border border-transparent'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-xs font-medium truncate flex items-center gap-1.5">
                      <Sparkles className="w-3 h-3 text-zinc-300 shrink-0" />
                      {config?.assistantName || 'Otto'}
                    </div>
                    <div className="text-[10px] text-zinc-500">Lead Orchestrator • Main Thread</div>
                  </div>
                  <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-zinc-900 text-zinc-400 border border-zinc-800">
                    LEAD
                  </span>
                </button>

                {rabbits.length === 0 ? (
                  <div className="text-[11px] text-zinc-500 text-center py-5 px-3">
                    No Ottobots spawned yet. Ask {assistantNick} to spawn an Ottobot, click{' '}
                    <span className="text-zinc-300">Spawn</span> above, or steer mid-task.
                  </div>
                ) : (
                  rabbits.map((r) => {
                    const isSelected = activeThreadId === r.id;
                    return (
                      <div
                        key={r.id}
                        role="button"
                        tabIndex={0}
                        aria-pressed={isSelected}
                        onClick={() => {
                          selectThread(r.id, true);
                          setRabbitsMenuOpen(false);
                        }}
                        onKeyDown={(e) => {
                          if (e.target !== e.currentTarget) return;
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            selectThread(r.id, true);
                            setRabbitsMenuOpen(false);
                          }
                        }}
                        className={`px-2.5 py-2 rounded-lg cursor-pointer flex items-start justify-between gap-2 transition border ${
                          isSelected
                            ? 'bg-emerald-500/12 border-emerald-500/40 text-white'
                            : 'bg-[#151822] hover:bg-zinc-800/80 border-zinc-800/80 text-zinc-200'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                r.status === 'working'
                                  ? 'bg-emerald-400 animate-pulse'
                                  : r.status === 'error'
                                    ? 'bg-rose-400'
                                    : r.status === 'completed'
                                      ? 'bg-emerald-500/70'
                                      : 'bg-zinc-500'
                              }`}
                            />
                            <span className="text-xs font-medium truncate">{r.name}</span>
                            <span className="text-[10px] text-zinc-500 truncate">• {r.role}</span>
                          </div>
                          <div className="text-[10px] text-zinc-400 truncate mt-0.5">
                            {r.lastReport || r.task}
                          </div>
                          <div className="text-[9px] font-mono text-zinc-500 mt-0.5 flex items-center gap-2">
                            <span>{r.model}</span>
                            <span>{r.messages.length} msgs</span>
                            {r.unreadCount > 0 && (
                              <span className="text-emerald-400">{r.unreadCount} new</span>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-0.5 shrink-0">
                          {r.status === 'working' && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void stopRabbit(r.id);
                              }}
                              className="p-1 rounded hover:bg-zinc-700 text-amber-300"
                              title="Stop Ottobot"
                              aria-label={`Stop ${r.name}`}
                            >
                              <Square className="w-3 h-3 fill-current" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void deleteRabbit(r.id);
                            }}
                            className="p-1 rounded hover:bg-rose-500/20 text-zinc-500 hover:text-rose-300"
                            title="Delete Ottobot"
                            aria-label={`Delete ${r.name}`}
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>

        {!ollamaStatus.online && (
          <div className="relative">
            <button
              type="button"
              onClick={() => void handleStartOllama()}
              disabled={startingOllama}
              className={`flex items-center gap-1.5 px-2 py-1 rounded-md bg-zinc-800 hover:bg-zinc-700 disabled:opacity-70 disabled:cursor-wait border text-[11px] transition ${
                ollamaStartError ? 'border-rose-500/50 text-rose-200' : 'border-zinc-700 text-amber-200'
              }`}
              title={
                ollamaStartError
                  ? `Couldn't start Ollama: ${ollamaStartError}. Click to retry.`
                  : 'Ollama is offline — click to start the local Ollama server'
              }
            >
              {startingOllama ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <Play className="w-3 h-3 fill-current" />
              )}
              <span className="hidden md:inline">
                {startingOllama ? 'Starting…' : ollamaStartError ? 'Retry Ollama' : 'Start Ollama'}
              </span>
            </button>
            {ollamaStartError && (
              <div
                role="alert"
                className="absolute right-0 top-9 z-50 w-72 max-w-[calc(100vw-1rem)] rounded-lg bg-[#161118] border border-rose-500/45 shadow-xl px-2.5 py-2 text-[11px] text-rose-200 flex items-start justify-between gap-2"
              >
                <span className="leading-snug break-words min-w-0">
                  Couldn&apos;t start Ollama: {ollamaStartError}
                </span>
                <button
                  type="button"
                  onClick={() => setOllamaStartError(null)}
                  className="p-0.5 rounded hover:bg-rose-500/20 text-rose-300 shrink-0"
                  aria-label="Dismiss Ollama start error"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            )}
          </div>
        )}

        {nextTimer && (
          <div
            className="flex items-center gap-1 px-2 py-1 rounded-md bg-orange-500/12 border border-orange-500/35 text-orange-200 text-[10px] font-mono"
            title={`Active Timer: ${nextTimer.label}${activeTimers.length > 1 ? ` (+${activeTimers.length - 1} more)` : ''}`}
          >
            <Timer className="w-3 h-3 text-orange-400 animate-pulse" />
            <span className="max-w-[75px] truncate">{nextTimer.label}</span>
            <span className="text-orange-300 font-semibold">{formatTimer(nextTimerRemainSec)}</span>
          </div>
        )}

        <button
          type="button"
          aria-label="Settings"
          onClick={() => openSettings('general')}
          className="p-1.5 rounded-md bg-[var(--sa-surface)] hover:bg-white/10 border border-[var(--sa-border)] text-[var(--sa-text-muted)] hover:text-[var(--sa-text)] transition"
          title={`Settings, Themes & Docs (Ctrl+, • F1 for Manual • ${formatVoiceHotkey(config?.voice?.hotkey)} for Voice)`}
        >
          <Settings className="w-3.5 h-3.5" />
        </button>

        {/* Window Controls */}
        <div className="flex items-center ml-0.5 pl-1.5 border-l border-zinc-800/80">
          <button
            type="button"
            onClick={() => void api.windowMinimize()}
            className="w-7 h-7 flex items-center justify-center rounded hover:bg-zinc-800 text-zinc-500 hover:text-zinc-200 transition"
            title="Minimize"
            aria-label="Minimize window"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void api.windowMaximize()}
            className="w-7 h-7 flex items-center justify-center rounded hover:bg-zinc-800 text-zinc-500 hover:text-zinc-200 transition"
            title="Maximize / restore"
            aria-label="Maximize or restore window"
          >
            <Square className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => void api.windowClose()}
            className="w-7 h-7 flex items-center justify-center rounded hover:bg-rose-600 text-zinc-500 hover:text-white transition"
            title="Close"
            aria-label="Close window"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </header>
  );
};
