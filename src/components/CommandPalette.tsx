import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Brain,
  Code2,
  Cpu,
  FolderOpen,
  MessageSquare,
  MessagesSquare,
  Mic,
  Network,
  Palette,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  Shield,
  Wrench,
  X,
  Bot,
} from 'lucide-react';
import type { AppThemeId } from '../../shared/types';
import { useApp } from '../context/AppContext';
import { getApi } from '../lib/ipc';

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Keeps Tab / Shift+Tab focus inside `containerRef` while `active`, and restores focus to the element
 * that was focused before the dialog opened once it closes. Shared by the shell's modal dialogs.
 */
export function useFocusTrap(containerRef: React.RefObject<HTMLElement | null>, active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      const container = containerRef.current;
      if (!container) return;
      const focusables = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (el) => el.offsetParent !== null || el === document.activeElement
      );
      if (focusables.length === 0) {
        e.preventDefault();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const current = document.activeElement as HTMLElement | null;
      const inside = current ? container.contains(current) : false;
      if (e.shiftKey && (current === first || !inside)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (current === last || !inside)) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      if (previouslyFocused && previouslyFocused !== document.body && document.contains(previouslyFocused)) {
        // Deferred so the closing click/keypress finishes before focus moves back.
        setTimeout(() => previouslyFocused.focus?.(), 0);
      }
    };
  }, [active, containerRef]);
}

interface PaletteAction {
  id: string;
  label: string;
  subtitle: string;
  icon: React.ReactNode;
  run: () => void | Promise<void>;
}

export const CommandPalette: React.FC = () => {
  const {
    commandPaletteOpen,
    setCommandPaletteOpen,
    viewMode,
    setViewMode,
    openSettings,
    openDocs,
    continueInCodeMode,
    updateConfig,
    focusPanel,
    resetActiveModeLayout,
    rebuildGraph,
    rebuildCodeIndex,
    sessions,
    activeSessionId,
    refreshMemory,
    setOnboardingOpen,
    runDiagnostics,
    rabbits,
    activeThreadId,
    selectThread,
    cycleThread,
    config,
  } = useApp();
  const api = getApi();
  const [query, setQuery] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(0);
  const dialogRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const leadName = config?.assistantNickname || config?.assistantName || 'Otto';

  useFocusTrap(dialogRef, commandPaletteOpen);

  useEffect(() => {
    if (!commandPaletteOpen) {
      setQuery('');
      setSelectedIdx(0);
    }
  }, [commandPaletteOpen]);

  useEffect(() => {
    if (!commandPaletteOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCommandPaletteOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [commandPaletteOpen, setCommandPaletteOpen]);

  const actions = useMemo<PaletteAction[]>(() => {
    const activeSess = sessions.find((s) => s.id === activeSessionId) || sessions[0];
    return [
      {
        id: 'open-docs',
        label: 'Open Otto Field Manual & Shortcuts',
        subtitle: 'F1 • Interactive in-app docs for Otto Chat, Otto Code, Otto CLI & shortcuts',
        icon: <BookOpen className="w-4 h-4 text-emerald-400" />,
        run: () => openDocs(),
      },
      {
        id: 'open-settings',
        label: 'Open Settings & Themes',
        subtitle: 'Ctrl+, • Appearance, models, voice, safety and MCP servers',
        icon: <Settings className="w-4 h-4 text-cyan-400" />,
        run: () => openSettings('general'),
      },
      {
        id: 'continue-in-code',
        label: 'Continue Conversation in Code Mode',
        subtitle: 'Hand off recent Chat context directly into the Code IDE Shift+Space bubble',
        icon: <ArrowRight className="w-4 h-4 text-emerald-400" />,
        run: () => {
          const last = activeSess?.messages
            .slice(-2)
            .map((m) => `${m.role}: ${m.content.slice(0, 260)}`)
            .join('\n');
          continueInCodeMode({ summary: last });
        },
      },
      {
        id: 'open-mcp-hub',
        label: 'Open MCP Server Marketplace',
        subtitle: '1-click connect Blender, Playwright, Context7, DesktopCommander, OpenStreetMap, Serena & more',
        icon: <Wrench className="w-4 h-4 text-fuchsia-400" />,
        run: () => openSettings('marketplace'),
      },
      ...(['cyberpunk', 'obsidian', 'magma', 'matrix', 'nordic', 'synthwave'] as AppThemeId[]).map(
        (t) => ({
          id: `theme-${t}`,
          label: `Switch UI Theme → ${t.charAt(0).toUpperCase() + t.slice(1)}`,
          subtitle: `Instantly restyle Otto with the ${t} color palette`,
          icon: <Palette className="w-4 h-4 text-fuchsia-300" />,
          run: () => updateConfig((prev) => ({ ...prev, theme: t })),
        })
      ),
      {
        id: 'reset-mode-layout',
        label: `Reset ${viewMode === 'code' ? 'Code' : 'Chat'} Layout to Default`,
        subtitle: `Restore default panel positions and sizes for ${viewMode === 'code' ? 'Code IDE' : 'Chat'} mode`,
        icon: <RotateCcw className="w-4 h-4 text-emerald-400" />,
        run: () => resetActiveModeLayout(),
      },
      {
        id: 'toggle-mode',
        label: viewMode === 'chat' ? 'Switch to Otto Code' : 'Switch to Otto Chat',
        subtitle: 'Ctrl+Shift+M • Toggle between Otto Chat and Otto Code',
        icon:
          viewMode === 'chat' ? (
            <Code2 className="w-4 h-4 text-cyan-400" />
          ) : (
            <MessageSquare className="w-4 h-4 text-indigo-400" />
          ),
        run: () => setViewMode(viewMode === 'chat' ? 'code' : 'chat'),
      },
      ...(activeThreadId !== 'lead'
        ? [
            {
              id: 'back-to-lead',
              label: `Back to ${leadName} (Lead Thread)`,
              subtitle: `Leave the Ottobot subagent thread and return to the main chat with ${leadName}`,
              icon: <Bot className="w-4 h-4 text-emerald-400" />,
              run: () => selectThread('lead', true),
            },
          ]
        : []),
      ...(rabbits.length > 0
        ? [
            {
              id: 'next-rabbit-thread',
              label: `Cycle Next Thread (${rabbits.length} Ottobot${rabbits.length === 1 ? '' : 's'})`,
              subtitle: `Rotate between ${leadName} (Lead) and active Ottobot subagents`,
              icon: <Bot className="w-4 h-4 text-zinc-300" />,
              run: () => cycleThread(1),
            },
          ]
        : []),
      {
        id: 'pick-project',
        label: 'Select Project Folder...',
        subtitle: 'Open a local repository and auto-build the RepoMap + Graphify index',
        icon: <FolderOpen className="w-4 h-4 text-sky-400" />,
        run: async () => {
          await api.pickWorkspaceFolder();
        },
      },
      {
        id: 'rebuild-index',
        label: 'Rebuild RepoMap & Graphify Index',
        subtitle: 'Re-scan the project: code skeletons, symbol ranking and search chunks',
        icon: <RefreshCw className="w-4 h-4 text-fuchsia-400" />,
        run: async () => {
          await Promise.all([rebuildCodeIndex(), rebuildGraph()]);
        },
      },
      {
        id: 'compact-memory',
        label: 'Compact Conversation into Memory Now',
        subtitle: 'Summarize older turns into rolling summary & episodic memory to free up context',
        icon: <Brain className="w-4 h-4 text-amber-400" />,
        run: async () => {
          if (activeSess) {
            await api.memoryCompactNow(activeSess.messages, { sessionId: activeSess.id });
            await refreshMemory();
          }
        },
      },
      {
        id: 'voice-hud',
        label: 'Launch Voice Companion (Ctrl+Shift+Space)',
        subtitle: 'Talk to Otto: speech-to-text → Ollama → spoken reply, in a floating overlay',
        icon: <Mic className="w-4 h-4 text-cyan-300" />,
        run: () => api.toggleVoiceHud(true),
      },
      {
        id: 'open-models',
        label: 'Open Model Hub',
        subtitle: 'Install or switch Ollama models & tune context size',
        icon: <Cpu className="w-4 h-4 text-violet-400" />,
        run: () => {
          setViewMode('chat');
          focusPanel('models');
        },
      },
      {
        id: 'open-training',
        label: 'Open Training',
        subtitle: 'Fine-tune a local model on your Otto history; Auto Train while idle',
        icon: <Cpu className="w-4 h-4 text-emerald-400" />,
        run: () => {
          setViewMode('chat');
          focusPanel('training');
        },
      },
      {
        id: 'open-boards',
        label: 'Open Message Boards',
        subtitle: 'Shared boards Otto and its Ottobots join, post to and leave; @name wakes an Ottobot',
        icon: <MessagesSquare className="w-4 h-4 text-teal-400" />,
        run: () => {
          setViewMode('chat');
          focusPanel('boards');
        },
      },
      {
        id: 'open-tools',
        label: 'Open Tool Studio',
        subtitle: 'Create or edit custom JS tools side-by-side with Ollama',
        icon: <Wrench className="w-4 h-4 text-amber-400" />,
        run: () => {
          setViewMode('chat');
          focusPanel('tools');
        },
      },
      {
        id: 'open-graphify',
        label: 'Open Graphify Knowledge Graph',
        subtitle: 'Explore workspace symbols, imports, and long-term memories',
        icon: <Network className="w-4 h-4 text-fuchsia-400" />,
        run: () => {
          setViewMode('chat');
          focusPanel('graphify');
        },
      },
      {
        id: 'run-diagnostics',
        label: 'Run Workspace Typecheck & Diagnostics',
        subtitle: 'Scan project with tsc / py_compile / cargo check and update Problems tab',
        icon: <Code2 className="w-4 h-4 text-zinc-300" />,
        run: async () => {
          await runDiagnostics();
        },
      },
      {
        id: 'open-onboarding',
        label: 'Open Setup & Onboarding Wizard',
        subtitle: `Check hardware, install a starter Ollama model, rename ${leadName} & pick a project`,
        icon: <Cpu className="w-4 h-4 text-zinc-300" />,
        run: () => setOnboardingOpen(true),
      },
      {
        id: 'open-permissions',
        label: 'Open Permissions & Safety',
        subtitle: 'Configure safety rules, system prompt, MCP servers, and connectors',
        icon: <Shield className="w-4 h-4 text-rose-400" />,
        run: () => {
          setViewMode('chat');
          focusPanel('permissions');
        },
      },
    ];
  }, [
    activeSessionId,
    activeThreadId,
    api,
    continueInCodeMode,
    cycleThread,
    focusPanel,
    leadName,
    openDocs,
    openSettings,
    rabbits.length,
    rebuildCodeIndex,
    rebuildGraph,
    refreshMemory,
    resetActiveModeLayout,
    runDiagnostics,
    selectThread,
    sessions,
    setOnboardingOpen,
    setViewMode,
    updateConfig,
    viewMode,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions;
    const terms = q.split(/\s+/);
    return actions.filter((a) => {
      const hay = `${a.label} ${a.subtitle}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }, [actions, query]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [query]);

  useEffect(() => {
    if (!commandPaletteOpen) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-idx="${selectedIdx}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [commandPaletteOpen, selectedIdx]);

  if (!commandPaletteOpen) return null;

  const activeIdx = Math.min(selectedIdx, Math.max(0, filtered.length - 1));
  const runAction = (a: PaletteAction | undefined) => {
    if (!a) return;
    setCommandPaletteOpen(false);
    Promise.resolve()
      .then(() => a.run())
      .catch((err) => console.error(`[Otto] Command "${a.label}" failed:`, err));
  };

  return (
    <div
      className="fixed inset-0 z-[120] bg-black/65 backdrop-blur-sm flex items-start justify-center pt-[min(5rem,12vh)] px-4"
      onClick={() => setCommandPaletteOpen(false)}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        className="w-full max-w-xl rounded-2xl bg-[#111726] border border-slate-700/80 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3 border-b border-slate-800 flex items-center gap-2.5">
          <Search className="w-4 h-4 text-indigo-400 shrink-0" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                if (filtered.length) setSelectedIdx((activeIdx + 1) % filtered.length);
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                if (filtered.length) setSelectedIdx((activeIdx - 1 + filtered.length) % filtered.length);
              } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                runAction(filtered[activeIdx]);
              }
            }}
            role="combobox"
            aria-expanded="true"
            aria-controls="command-palette-list"
            aria-activedescendant={filtered[activeIdx] ? `cmd-${filtered[activeIdx].id}` : undefined}
            aria-label="Search commands"
            placeholder="Type a command (switch mode, pick project, rebuild index, compact memory)..."
            className="flex-1 min-w-0 bg-transparent text-sm text-white placeholder:text-slate-500 focus:outline-none"
          />
          <kbd className="hidden sm:inline text-[10px] px-1 rounded bg-slate-900 text-slate-500 border border-slate-800 font-mono shrink-0">
            Esc
          </kbd>
          <button
            type="button"
            onClick={() => setCommandPaletteOpen(false)}
            className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-slate-200 shrink-0"
            aria-label="Close command palette"
            title="Close (Esc)"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div
          ref={listRef}
          id="command-palette-list"
          role="listbox"
          aria-label="Commands"
          className="max-h-[min(20rem,60vh)] overflow-y-auto p-2 space-y-0.5"
        >
          {filtered.length === 0 ? (
            <div className="text-xs text-slate-500 text-center py-8 px-4">
              No commands match “{query.trim()}”. Try “theme”, “model”, “memory” or “layout”.
            </div>
          ) : (
            filtered.map((a, idx) => (
              <button
                key={a.id}
                id={`cmd-${a.id}`}
                data-idx={idx}
                type="button"
                role="option"
                aria-selected={idx === activeIdx}
                tabIndex={-1}
                onMouseMove={() => {
                  if (idx !== activeIdx) setSelectedIdx(idx);
                }}
                onClick={() => runAction(a)}
                className={`w-full px-3 py-2 rounded-xl text-left flex items-center gap-3 transition group ${
                  idx === activeIdx ? 'bg-indigo-500/15' : 'hover:bg-indigo-500/10'
                }`}
              >
                <div className="w-8 h-8 rounded-lg bg-slate-900 border border-slate-800 flex items-center justify-center shrink-0">
                  {a.icon}
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-medium text-slate-100 group-hover:text-white truncate">
                    {a.label}
                  </div>
                  <div className="text-[11px] text-slate-400 truncate">{a.subtitle}</div>
                </div>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
