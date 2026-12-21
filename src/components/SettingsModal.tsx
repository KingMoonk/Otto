import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Brain,
  Check,
  Cpu,
  Download,
  Keyboard,
  Layers,
  Loader2,
  Mic,
  Monitor,
  Palette,
  Plug,
  RotateCcw,
  Search,
  Settings as SettingsIcon,
  Shield,
  Sparkles,
  Trash2,
  User,
  Volume2,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import type { AgentStrideMode, AppThemeId, MCPServerConfig, UpdateState } from '../../shared/types';
import { SAFETY_PRESET_INFO, SAFETY_PRESET_ORDER, describeAllowEntry, summarizeSafety } from '../../shared/safetyPresets';
import { MCP_TEMPLATES } from '../../shared/defaults';
import { useApp } from '../context/AppContext';
import { getApi } from '../lib/ipc';
import { isValidAccelerator, playWakeChime } from '../lib/voiceClient';

/* -------------------------------------------------------------------------- */
/* Shared settings helpers (also used by the Permissions, Voice, Models,      */
/* Tools and Graphify panels and the Docs/Collab/Memory dialogs).             */
/* -------------------------------------------------------------------------- */

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Dialog accessibility: moves focus into the dialog when it opens, keeps Tab/Shift+Tab
 * inside it, closes on Escape, and returns focus to whatever was focused before.
 */
export function useDialogA11y(
  open: boolean,
  containerRef: React.RefObject<HTMLElement | null>,
  onClose: () => void
): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const focusTimer = window.setTimeout(() => {
      const el = containerRef.current;
      if (!el || el.contains(document.activeElement)) return;
      const first =
        el.querySelector<HTMLElement>('[data-autofocus]') ||
        el.querySelector<HTMLElement>(FOCUSABLE);
      (first || el).focus();
    }, 0);

    const onKey = (e: KeyboardEvent) => {
      const el = containerRef.current;
      if (!el) return;
      if (e.key === 'Escape') {
        if (e.defaultPrevented) return;
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const items = Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (n) => n.offsetParent !== null || n === document.activeElement
      );
      if (items.length === 0) {
        e.preventDefault();
        el.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (!active || !el.contains(active)) {
        e.preventDefault();
        first.focus();
      } else if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('keydown', onKey);
      if (previouslyFocused && document.contains(previouslyFocused)) {
        previouslyFocused.focus({ preventScroll: true });
      }
    };
  }, [open, containerRef]);
}

/**
 * Two-step confirmation for destructive buttons: the first click arms the action
 * (the button should switch to a "Click again to confirm" label), the second click
 * within `timeoutMs` runs it. Arming another key disarms the previous one.
 */
export function useConfirmClick(timeoutMs = 4000) {
  const [pending, setPending] = useState<string | null>(null);
  const timer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
    },
    []
  );

  const confirm = useCallback(
    (key: string, action: () => void) => {
      if (timer.current) window.clearTimeout(timer.current);
      if (pending === key) {
        setPending(null);
        action();
        return;
      }
      setPending(key);
      timer.current = window.setTimeout(() => setPending(null), timeoutMs);
    },
    [pending, timeoutMs]
  );

  const cancel = useCallback(() => {
    if (timer.current) window.clearTimeout(timer.current);
    setPending(null);
  }, []);

  return { pending, confirm, cancel };
}

export function isValidHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw.trim());
    return (u.protocol === 'http:' || u.protocol === 'https:') && Boolean(u.hostname);
  } catch {
    return false;
  }
}

export function httpUrlError(raw: string): string | null {
  if (!raw.trim()) return 'URL is required.';
  return isValidHttpUrl(raw) ? null : 'Enter a full http:// or https:// URL.';
}

export function optionalHttpUrlError(raw: string): string | null {
  return raw.trim() ? httpUrlError(raw) : null;
}

export function acceleratorError(raw: string): string | null {
  return isValidAccelerator(raw)
    ? null
    : 'Use modifiers + one key, e.g. CommandOrControl+Shift+Space or Ctrl+Shift+V.';
}

/** Formats Electron accelerator strings (e.g. CommandOrControl+Shift+Space) for display. */
export function formatVoiceHotkey(raw?: string | null): string {
  const value = (raw || '').trim();
  if (!value) return 'Ctrl+Shift+Space';
  return value
    .replace(/\bCommandOrControl\b/gi, 'Ctrl')
    .replace(/\bCmdOrCtrl\b/gi, 'Ctrl')
    .replace(/\bControl\b/gi, 'Ctrl');
}

/**
 * Local numeric draft state for range sliders so dragging stays instant while
 * config IPC writes are debounced (250ms) and flushed on release/blur/unmount.
 */
function useDebouncedRange(
  value: number,
  onCommit: (next: number) => void,
  debounceMs = 250
): [number, (next: number) => void, () => void] {
  const [draft, setDraft] = useState(value);
  const draftRef = useRef(value);
  const committedRef = useRef(value);
  const timerRef = useRef<number | null>(null);
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;

  useEffect(() => {
    committedRef.current = value;
    if (timerRef.current === null) {
      draftRef.current = value;
      setDraft(value);
    }
  }, [value]);

  const flush = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const next = draftRef.current;
    if (next === committedRef.current) return;
    committedRef.current = next;
    onCommitRef.current(next);
  }, []);

  useEffect(() => () => flush(), [flush]);

  const update = useCallback(
    (next: number) => {
      draftRef.current = next;
      setDraft(next);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(flush, debounceMs);
    },
    [debounceMs, flush]
  );

  return [draft, update, flush];
}

/**
 * Text field that edits a local draft and only commits to config after a short pause,
 * on blur, or on Enter. Committing every keystroke made each character an IPC save +
 * full config round-trip, and a late save response could overwrite characters typed
 * in the meantime. Invalid values (per `validate`) are shown but never committed.
 */
export const DraftField: React.FC<{
  value: string;
  onCommit: (value: string) => void;
  validate?: (value: string) => string | null;
  multiline?: boolean;
  rows?: number;
  debounceMs?: number;
  className?: string;
  placeholder?: string;
  id?: string;
  spellCheck?: boolean;
  list?: string;
  title?: string;
  'aria-label'?: string;
}> = ({
  value,
  onCommit,
  validate,
  multiline,
  rows,
  debounceMs = 600,
  className,
  placeholder,
  id,
  spellCheck,
  list,
  title,
  'aria-label': ariaLabel,
}) => {
  const [draft, setDraft] = useState(value);
  const focusedRef = useRef(false);
  const draftRef = useRef(value);
  const committedRef = useRef(value);
  const timerRef = useRef<number | null>(null);
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;
  const validateRef = useRef(validate);
  validateRef.current = validate;

  // Follow external changes (agent tools, other windows, presets) while not editing.
  useEffect(() => {
    committedRef.current = value;
    if (!focusedRef.current) {
      draftRef.current = value;
      setDraft(value);
    }
  }, [value]);

  const commit = useCallback(() => {
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const next = draftRef.current;
    if (next === committedRef.current) return;
    if (validateRef.current?.(next)) return;
    committedRef.current = next;
    onCommitRef.current(next);
  }, []);

  // Flush a pending edit if the field unmounts (tab switch, dialog close) mid-debounce.
  useEffect(() => () => commit(), [commit]);

  const error = validate ? validate(draft) : null;

  const handleChange = (next: string) => {
    draftRef.current = next;
    setDraft(next);
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(commit, debounceMs);
  };

  const shared = {
    id,
    value: draft,
    placeholder,
    spellCheck,
    title,
    'aria-label': ariaLabel,
    'aria-invalid': error ? true : undefined,
    onFocus: () => {
      focusedRef.current = true;
    },
    onBlur: () => {
      focusedRef.current = false;
      // Invalid drafts stay visible (with their error) so they can be fixed; they are never saved.
      commit();
    },
    className: `${className || ''}${error ? ' !border-rose-500/70' : ''}`,
  };

  return (
    <>
      {multiline ? (
        <textarea {...shared} rows={rows} onChange={(e) => handleChange(e.target.value)} />
      ) : (
        <input
          {...shared}
          list={list}
          onChange={(e) => handleChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit();
          }}
        />
      )}
      {error && (
        <span role="alert" className="block text-[10px] text-rose-300 mt-0.5">
          {error}
        </span>
      )}
    </>
  );
};

const THEMES: {
  id: AppThemeId;
  name: string;
  desc: string;
  swatches: [string, string, string];
}[] = [
  {
    id: 'cyberpunk',
    name: 'Cyberpunk (Default)',
    desc: 'Deep carbon obsidian with crisp neon-cyan, emerald, and magma-ember accents.',
    swatches: ['#07090f', '#22d3ee', '#f97316'],
  },
  {
    id: 'obsidian',
    name: 'Obsidian Studio',
    desc: 'Ultra-clean monochrome zinc studio look for zero-distraction coding.',
    swatches: ['#0a0c10', '#e4e4e7', '#34d399'],
  },
  {
    id: 'magma',
    name: 'Magma Forge',
    desc: 'Volcanic charcoal surfaces infused with ember orange and crimson glow.',
    swatches: ['#0c0808', '#fb923c', '#f43f5e'],
  },
  {
    id: 'matrix',
    name: 'Emerald Matrix',
    desc: 'Terminal black with crisp phosphor emerald awareness highlights.',
    swatches: ['#050a07', '#34d399', '#10b981'],
  },
  {
    id: 'nordic',
    name: 'Arctic Nordic',
    desc: 'Cool slate blue canvas with calm frost-cyan accents.',
    swatches: ['#0b1018', '#7dd3fc', '#38bdf8'],
  },
  {
    id: 'synthwave',
    name: 'Midnight Synthwave',
    desc: 'Deep violet-indigo surfaces with electric magenta and cyan trim.',
    swatches: ['#0b0814', '#e879f9', '#22d3ee'],
  },
];

const NAV_ITEMS = [
  {
    id: 'general',
    label: 'General & Identity',
    icon: User,
    keywords: 'name nickname ollama url endpoint workspace folder system prompt wizard export pack updates github auto update factory reset',
  },
  {
    id: 'appearance',
    label: 'Appearance & Themes',
    icon: Palette,
    keywords: 'theme color font typography text size density animation',
  },
  {
    id: 'stride',
    label: 'Stride & Harness',
    icon: Zap,
    keywords: 'mode instinct plan ask sprint spider model context num_ctx vram reflexion',
  },
  {
    id: 'marketplace',
    label: 'GitHub MCP Hub',
    icon: Plug,
    keywords: 'mcp plugin server connect playwright blender context7',
  },
  {
    id: 'safety',
    label: 'Permissions & Safety',
    icon: Shield,
    keywords: 'preset strict balanced autonomous windows os control browser power',
  },
  {
    id: 'voice',
    label: 'Voice & Shortcuts',
    icon: Mic,
    keywords: 'wake word hey otto mic microphone sensitivity chime speak hotkey keyboard',
  },
  {
    id: 'training',
    label: 'Playbook & QLoRA',
    icon: Brain,
    keywords: 'fine-tune traces jsonl export lora tools',
  },
] as const;

type SettingsTabId = (typeof NAV_ITEMS)[number]['id'];

/**
 * Maps loose section names (from the agent's app_open_panel tool, the command palette,
 * or the docs) onto a real Settings tab id. Returns null when nothing matches.
 */
export function resolveSettingsSection(raw: string | undefined | null): SettingsTabId | null {
  const key = (raw || '').trim().toLowerCase();
  if (!key) return null;
  const direct = NAV_ITEMS.find((n) => n.id === key);
  if (direct) return direct.id;
  const aliases: Record<string, SettingsTabId> = {
    identity: 'general',
    workspace: 'general',
    reset: 'general',
    theme: 'appearance',
    themes: 'appearance',
    font: 'appearance',
    fonts: 'appearance',
    typography: 'appearance',
    harness: 'stride',
    model: 'stride',
    models: 'stride',
    spider: 'stride',
    mcp: 'marketplace',
    mcps: 'marketplace',
    plugins: 'marketplace',
    hub: 'marketplace',
    permissions: 'safety',
    windows: 'safety',
    security: 'safety',
    shortcuts: 'voice',
    hotkeys: 'voice',
    wake: 'voice',
    playbook: 'training',
    qlora: 'training',
    traces: 'training',
    finetune: 'training',
  };
  return aliases[key] ?? null;
}

const NUM_CTX_OPTIONS: [number, string][] = [
  [4096, '4K'],
  [8192, '8K (8GB VRAM Sweet Spot)'],
  [16384, '16K'],
  [32768, '32K'],
  [65536, '64K'],
  [131072, '128K'],
];

export const SettingsModal: React.FC = () => {
  const {
    settingsOpen,
    settingsSection,
    closeSettings,
    config,
    updateConfig,
    tools,
    ollamaStatus,
    refreshOllama,
    wakeWordState,
    focusPanel,
    setViewMode,
    setOnboardingOpen,
  } = useApp();
  const api = getApi();
  const [updateState, setUpdateState] = useState<UpdateState | null>(null);
  const [updateActionNote, setUpdateActionNote] = useState('');

  useEffect(() => {
    if (!settingsOpen || !api.updaterState) return;
    api.updaterState().then(setUpdateState).catch(() => null);
    return api.onUpdaterState?.(setUpdateState);
  }, [settingsOpen, api]);

  const [section, setSection] = useState<SettingsTabId>('general');
  const [sidebarWidth, setSidebarWidth] = useState(215);
  const [query, setQuery] = useState('');
  const [connectingMcp, setConnectingMcp] = useState<string | null>(null);
  const [traceCount, setTraceCount] = useState(0);
  const [exportNote, setExportNote] = useState('');
  const [mcpError, setMcpError] = useState<{ name: string; text: string } | null>(null);
  const [exportTone, setExportTone] = useState<'ok' | 'err'>('ok');
  const [packNote, setPackNote] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  // Deleting multi-GB downloaded models is opt-in, never the default.
  const [resetClearOllama, setResetClearOllama] = useState(false);
  const [resettingApp, setResettingApp] = useState(false);
  const [resetStatus, setResetStatus] = useState('');
  const dialogRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const mountedRef = useRef(true);
  const sidebarDragCleanupRef = useRef<(() => void) | null>(null);

  const [fontSizeDraft, setFontSizeDraft, flushFontSize] = useDebouncedRange(
    Math.round(config?.uiFontSize ?? 14),
    (next) => {
      void updateConfig((c) => ({ ...c, uiFontSize: next }));
    }
  );
  const [spiderHealDraft, setSpiderHealDraft, flushSpiderHeal] = useDebouncedRange(
    config?.spiderHealSeconds ?? 2.5,
    (next) => {
      void updateConfig((c) => ({ ...c, spiderHealSeconds: next }));
    }
  );
  const [vadThresholdDraft, setVadThresholdDraft, flushVadThreshold] = useDebouncedRange(
    config?.voice?.vadThreshold ?? 0.018,
    (next) => {
      void updateConfig((c) => ({
        ...c,
        voice: { ...c.voice, vadThreshold: next },
      }));
    }
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      sidebarDragCleanupRef.current?.();
    };
  }, []);

  useEffect(() => {
    if (!settingsOpen) return;
    const resolved = resolveSettingsSection(settingsSection);
    if (resolved) setSection(resolved);
    setQuery('');
    let cancelled = false;
    api
      .tracesStats()
      .then((st) => {
        if (!cancelled) setTraceCount(st.totalTraces);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [api, settingsOpen, settingsSection]);

  // Leaving the dialog always disarms the factory-reset confirmation and drops any active drag.
  useEffect(() => {
    if (!settingsOpen) {
      sidebarDragCleanupRef.current?.();
      setResetConfirmOpen(false);
      setResetStatus('');
    } else {
      void refreshOllama();
    }
  }, [settingsOpen, refreshOllama]);

  useDialogA11y(settingsOpen && Boolean(config), dialogRef, () => {
    if (!resettingApp) closeSettings();
  });

  if (!settingsOpen || !config) return null;

  const startResizeSidebar = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const init = sidebarWidth;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    const onMove = (ev: MouseEvent) => {
      setSidebarWidth(Math.max(165, Math.min(310, init + (ev.clientX - startX))));
    };
    const cleanup = () => {
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', onUp);
      sidebarDragCleanupRef.current = null;
    };
    const onUp = () => {
      cleanup();
    };
    sidebarDragCleanupRef.current?.();
    sidebarDragCleanupRef.current = cleanup;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('blur', onUp);
  };

  const handleInstallMcp = async (tpl: (typeof MCP_TEMPLATES)[number]) => {
    setConnectingMcp(tpl.name);
    setMcpError(null);
    try {
      const existing = config.mcpServers.find(
        (s) => s.name.toLowerCase() === tpl.name.toLowerCase()
      );
      const srv: MCPServerConfig = existing
        ? { ...existing, enabled: true }
        : {
            ...tpl,
            id: `mcp-${Date.now().toString(36)}`,
            enabled: true,
            status: 'connecting',
          };
      if (!existing) {
        await updateConfig((c) => ({ ...c, mcpServers: [...c.mcpServers, srv] }));
      }
      await api.mcpConnect(srv);
    } catch (err) {
      if (mountedRef.current) {
        setMcpError({
          name: tpl.name,
          text: err instanceof Error ? err.message : 'Connection failed',
        });
      }
    } finally {
      if (mountedRef.current) setConnectingMcp(null);
    }
  };

  const handleFactoryReset = async () => {
    setResettingApp(true);
    setResetStatus(
      resetClearOllama
        ? 'Unloading & deleting Ollama models, resetting Otto data...'
        : 'Resetting Otto config, layout & sessions...'
    );
    try {
      const res = await api.appFactoryReset({
        clearOllamaModels: resetClearOllama,
        relaunchWindow: true,
      });
      if (!res.ok) {
        setResettingApp(false);
        setResetStatus(`Reset failed: ${res.error || 'Unknown error'}. Nothing else was changed.`);
        return;
      }
      // Only wipe renderer-side preferences once the main-process reset actually succeeded.
      try {
        localStorage.clear();
      } catch {
        // ignore
      }
      await refreshOllama();
      const failed = res.failedModels?.length
        ? ` ${res.failedModels.length} model(s) could not be deleted: ${res.failedModels.join(', ')}.`
        : '';
      const warn = res.error ? ` ${res.error}` : '';
      if (failed || warn) {
        setResettingApp(false);
        setResetConfirmOpen(false);
        setResetStatus(
          `Otto data reset (${res.clearedEntries.length} items, ${res.deletedModels.length} Ollama model(s) removed).${failed}${warn}`
        );
        return;
      }
      setResetStatus(
        `Reset complete (${res.clearedEntries.length} data items, ${res.deletedModels.length} Ollama model(s) removed). Reloading...`
      );
    } catch (err) {
      setResettingApp(false);
      setResetStatus(`Reset failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const q = query.trim().toLowerCase();
  const filteredNav = NAV_ITEMS.filter(
    (n) => !q || n.label.toLowerCase().includes(q) || n.keywords.includes(q)
  );

  const onNavKeyDown = (e: React.KeyboardEvent) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    if (filteredNav.length === 0) return;
    e.preventDefault();
    const idx = Math.max(
      0,
      filteredNav.findIndex((n) => n.id === section)
    );
    const nextIdx =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? filteredNav.length - 1
          : (idx + (e.key === 'ArrowDown' ? 1 : -1) + filteredNav.length) % filteredNav.length;
    const next = filteredNav[nextIdx];
    setSection(next.id);
    navRef.current?.querySelector<HTMLElement>(`[data-tab-id="${next.id}"]`)?.focus();
  };

  const installedNames = ollamaStatus.installedModels.map((m) => m.name);
  const normTag = (t: string) => {
    const v = t.trim().toLowerCase();
    return v.includes(':') ? v : `${v}:latest`;
  };
  // The saved model may not be in the installed list (Ollama offline, model deleted, or a
  // tag spelled without ":latest"); still render it so the select never shows the wrong model.
  const activeModelMissing =
    Boolean(config.activeModel) && !installedNames.includes(config.activeModel);
  const activeModelNotInstalled =
    activeModelMissing && !installedNames.some((n) => normTag(n) === normTag(config.activeModel));
  const numCtxOptions = NUM_CTX_OPTIONS.some(([v]) => v === config.numCtx)
    ? NUM_CTX_OPTIONS
    : [...NUM_CTX_OPTIONS, [config.numCtx, `${config.numCtx} (custom)`] as [number, string]].sort(
        (a, b) => a[0] - b[0]
      );

  return (
    <div
      className="fixed inset-0 z-[130] bg-black/70 backdrop-blur-md flex items-center justify-center p-2 sm:p-4"
      onClick={() => {
        if (!resettingApp) closeSettings();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Otto Settings"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-4xl h-[82vh] min-h-[320px] rounded-2xl bg-[var(--sa-surface)] border border-cyan-500/25 shadow-2xl shadow-black/90 flex overflow-hidden sa-cyber-grid focus:outline-none"
      >
        {/* Left Category Sidebar (Resizable!) */}
        <aside
          style={{ width: `${sidebarWidth}px` }}
          className="shrink-0 bg-[var(--sa-bg)]/95 border-r border-zinc-800/90 flex flex-col overflow-hidden"
        >
          <div className="px-3.5 py-3 border-b border-zinc-800/80 flex items-center gap-2">
            <SettingsIcon className="w-4 h-4 text-[var(--sa-accent)]" />
            <span className="text-xs font-semibold tracking-wide text-zinc-100 uppercase">
              Settings
            </span>
            <kbd className="ml-auto text-[10px] px-1.5 py-0.5 rounded bg-zinc-900 text-zinc-500 border border-zinc-800 font-mono">
              Ctrl+,
            </kbd>
          </div>

          <div className="p-2.5 border-b border-zinc-800/70">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && filteredNav[0]) setSection(filteredNav[0].id);
                }}
                placeholder="Search settings..."
                aria-label="Search settings"
                className="w-full pl-8 pr-2.5 py-1.5 rounded-lg bg-[#0d111a] border border-zinc-800 focus:border-[var(--sa-accent)] text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
              />
            </div>
          </div>

          <nav
            ref={navRef}
            role="tablist"
            aria-orientation="vertical"
            aria-label="Settings sections"
            onKeyDown={onNavKeyDown}
            className="flex-1 overflow-y-auto p-2 space-y-0.5"
          >
            {filteredNav.map((item, idx) => {
              const Icon = item.icon;
              const active = section === item.id;
              const activeVisible = filteredNav.some((n) => n.id === section);
              return (
                <button
                  key={item.id}
                  data-tab-id={item.id}
                  role="tab"
                  aria-selected={active}
                  tabIndex={active || (!activeVisible && idx === 0) ? 0 : -1}
                  onClick={() => setSection(item.id)}
                  title={item.label}
                  className={`w-full px-2.5 py-2 rounded-lg text-xs flex items-center gap-2.5 transition ${
                    active
                      ? 'bg-cyan-500/15 text-cyan-200 border border-cyan-500/35 font-medium'
                      : 'text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800/60 border border-transparent'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
            {filteredNav.length === 0 && (
              <div className="px-2.5 py-3 text-[11px] text-zinc-500">
                No settings match &quot;{query.trim()}&quot;.
              </div>
            )}
          </nav>

          <div className="p-2.5 border-t border-zinc-800/80 text-[10px] text-zinc-500 font-mono flex items-center justify-between">
            <span>Otto Desktop</span>
            <span className="text-[var(--sa-accent)]">{config.theme || 'cyberpunk'}</span>
          </div>
        </aside>

        {/* Tactile Resize Divider */}
        <div
          onMouseDown={startResizeSidebar}
          aria-hidden="true"
          className="w-1 cursor-col-resize bg-transparent hover:bg-cyan-500/50 transition shrink-0"
          title="Drag to resize settings sidebar"
        />

        {/* Right Content Pane */}
        <div className="flex-1 min-w-0 flex flex-col overflow-hidden bg-[var(--sa-surface)]/95">
          <div className="px-5 py-3 border-b border-zinc-800/80 flex items-center justify-between gap-3 shrink-0">
            <div className="min-w-0">
              <h2 id="settings-dialog-title" className="text-sm font-semibold text-white truncate">
                {NAV_ITEMS.find((n) => n.id === section)?.label}
              </h2>
              <p className="text-[11px] text-zinc-400">
                Changes save automatically and apply across Chat Mode, Code Mode, and Ottobots.
              </p>
            </div>
            <button
              onClick={closeSettings}
              disabled={resettingApp}
              aria-label="Close settings"
              title="Close (Esc)"
              className="p-1.5 rounded-lg hover:bg-zinc-800 text-zinc-400 hover:text-white transition shrink-0 disabled:opacity-40"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div role="tabpanel" aria-labelledby="settings-dialog-title" className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
            {section === 'general' && (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="space-y-1">
                    <span className="text-zinc-400">Lead Assistant Name</span>
                    <DraftField
                      value={config.assistantName}
                      validate={(v) => (v.trim() ? null : 'Name cannot be empty.')}
                      onCommit={(v) =>
                        void updateConfig((c) => ({ ...c, assistantName: v.trim() }))
                      }
                      className="w-full px-3 py-2 rounded-lg bg-[#090d16] border border-zinc-800 focus:border-cyan-400 text-zinc-100 focus:outline-none"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-zinc-400">Short Nickname</span>
                    <DraftField
                      value={config.assistantNickname}
                      validate={(v) => (v.trim() ? null : 'Nickname cannot be empty.')}
                      onCommit={(v) =>
                        void updateConfig((c) => ({ ...c, assistantNickname: v.trim() }))
                      }
                      className="w-full px-3 py-2 rounded-lg bg-[#090d16] border border-zinc-800 focus:border-cyan-400 text-zinc-100 focus:outline-none"
                    />
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="space-y-1">
                    <span className="text-zinc-400">Ollama Endpoint URL</span>
                    <DraftField
                      value={config.ollamaBaseUrl}
                      validate={httpUrlError}
                      onCommit={(v) =>
                        void updateConfig((c) => ({ ...c, ollamaBaseUrl: v.trim().replace(/\/+$/, '') }))
                      }
                      placeholder="http://127.0.0.1:11434"
                      spellCheck={false}
                      className="w-full px-3 py-2 rounded-lg bg-[#090d16] border border-zinc-800 focus:border-cyan-400 font-mono text-zinc-100 focus:outline-none"
                    />
                  </label>
                  <div className="space-y-1">
                    <span className="text-zinc-400 block">Active Workspace</span>
                    <div className="flex gap-1.5">
                      <input
                        readOnly
                        value={config.workspacePath}
                        title={config.workspacePath}
                        aria-label="Active workspace folder"
                        className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-[#090d16] border border-zinc-800 font-mono text-zinc-400 truncate"
                      />
                      <button
                        type="button"
                        onClick={() => void api.pickWorkspaceFolder().catch(() => null)}
                        className="px-3 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 shrink-0"
                      >
                        Browse
                      </button>
                    </div>
                  </div>
                </div>

                <label className="space-y-1 block">
                  <span className="text-zinc-400">Lead System Prompt</span>
                  <DraftField
                    multiline
                    rows={4}
                    value={config.systemPrompt}
                    onCommit={(v) => void updateConfig((c) => ({ ...c, systemPrompt: v }))}
                    className="w-full px-3 py-2 rounded-lg bg-[#090d16] border border-zinc-800 focus:border-cyan-400 text-zinc-200 leading-relaxed focus:outline-none resize-y"
                  />
                </label>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      closeSettings();
                      setOnboardingOpen(true);
                    }}
                    className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200"
                  >
                    Re-open Setup Wizard
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        const res = await api.exportAgentPack();
                        setPackNote(
                          res.ok
                            ? { tone: 'ok', text: `Exported pack to ${res.path}` }
                            : { tone: 'err', text: 'Export cancelled.' }
                        );
                      } catch (err) {
                        setPackNote({
                          tone: 'err',
                          text: `Export failed: ${err instanceof Error ? err.message : String(err)}`,
                        });
                      }
                    }}
                    className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200"
                  >
                    Export Otto Pack (.simpleagent.json)
                  </button>
                  {packNote && (
                    <span
                      role="status"
                      className={`text-[11px] break-all ${packNote.tone === 'ok' ? 'text-emerald-300' : 'text-rose-300'}`}
                    >
                      {packNote.text}
                    </span>
                  )}
                </div>

                {/* GitHub Auto-Update */}
                <div className="p-3.5 rounded-xl bg-zinc-900/60 border border-zinc-800 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="space-y-0.5">
                      <div className="font-semibold text-xs text-zinc-100 flex items-center gap-1.5">
                        <Download className="w-3.5 h-3.5 text-sky-400" />
                        Updates (GitHub {updateState?.branch || config.updates?.branch || 'master'})
                      </div>
                      <div className="text-[11px] text-zinc-400">
                        {updateState?.currentCommit ? `Current build: ${updateState.currentCommit}` : 'Checks GitHub for newer commits'}
                        {updateState?.status === 'checking' && ' · Checking…'}
                        {updateState?.status === 'none' && ' · Up to date'}
                        {updateState?.status === 'available' &&
                          ` · ${updateState.aheadBy || 1} commit${(updateState.aheadBy || 1) === 1 ? '' : 's'} behind (${updateState.latestCommit || 'new'})`}
                        {updateState?.status === 'updating' && ` · ${updateState.progressText || 'Updating…'}`}
                        {updateState?.status === 'ready' && ' · Ready to restart'}
                        {updateState?.status === 'error' && updateState.error && ` · ${updateState.error}`}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={updateState?.status === 'checking' || updateState?.status === 'updating'}
                        onClick={async () => {
                          setUpdateActionNote('');
                          const next = await api.updaterCheck?.().catch(() => null);
                          if (next) setUpdateState(next);
                        }}
                        className="px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-[11px] disabled:opacity-50"
                      >
                        {updateState?.status === 'checking' ? 'Checking…' : 'Check now'}
                      </button>
                      {(updateState?.status === 'available' || updateState?.status === 'ready') && (
                        <button
                          type="button"
                          onClick={async () => {
                            setUpdateActionNote('');
                            const res = await api.updaterApply?.().catch((e) => ({ ok: false, error: String(e) }));
                            if (res && !res.ok && res.error) setUpdateActionNote(res.error);
                          }}
                          className="px-2.5 py-1 rounded-lg bg-emerald-500/85 hover:bg-emerald-500 text-black font-medium text-[11px]"
                        >
                          {updateState.status === 'ready'
                            ? 'Restart now'
                            : updateState.canAutoApply
                              ? 'Update now'
                              : 'View on GitHub'}
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-4 pt-0.5 text-[11px] text-zinc-300">
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={config.updates?.autoCheck !== false}
                        onChange={(e) =>
                          void updateConfig((prev) => ({
                            ...prev,
                            updates: {
                              autoCheck: e.target.checked,
                              autoUpdate: prev.updates?.autoUpdate ?? false,
                              branch: prev.updates?.branch ?? '',
                              sourceRepoPath: prev.updates?.sourceRepoPath ?? '',
                            },
                          }))
                        }
                      />
                      Check GitHub on startup &amp; every 2h
                    </label>
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(config.updates?.autoUpdate)}
                        onChange={(e) =>
                          void updateConfig((prev) => ({
                            ...prev,
                            updates: {
                              autoCheck: prev.updates?.autoCheck !== false,
                              autoUpdate: e.target.checked,
                              branch: prev.updates?.branch ?? '',
                              sourceRepoPath: prev.updates?.sourceRepoPath ?? '',
                            },
                          }))
                        }
                      />
                      Auto-update when behind
                    </label>
                  </div>
                  <div className="flex items-center gap-2 text-[11px]">
                    <span className="text-zinc-400 shrink-0">Local repo (optional):</span>
                    <DraftField
                      value={config.updates?.sourceRepoPath || ''}
                      debounceMs={250}
                      placeholder="Auto-detected when running from repo or open workspace"
                      aria-label="Local repository path"
                      onCommit={(v) =>
                        void updateConfig((prev) => ({
                          ...prev,
                          updates: {
                            autoCheck: prev.updates?.autoCheck !== false,
                            autoUpdate: prev.updates?.autoUpdate ?? false,
                            branch: prev.updates?.branch ?? '',
                            sourceRepoPath: v,
                          },
                        }))
                      }
                      className="flex-1 px-2 py-1 rounded bg-zinc-950 border border-zinc-800 text-zinc-200 text-[11px]"
                    />
                  </div>
                  {updateActionNote && <div className="text-[11px] text-rose-300">{updateActionNote}</div>}
                </div>

                {/* Danger Zone: Factory Reset Otto (Config, Layout, Sessions, Memory + Optional Ollama Models) */}
                <div className="p-3.5 rounded-xl bg-rose-950/20 border border-rose-500/35 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="space-y-0.5">
                      <div className="font-semibold text-xs text-rose-200 flex items-center gap-1.5">
                        <AlertTriangle className="w-3.5 h-3.5 text-rose-400" />
                        Factory Reset Otto
                      </div>
                      <div className="text-[11px] text-zinc-400 leading-relaxed">
                        Resets config, workspace layout, chat sessions, Ottobots, Meta-Memory, RSI playbooks, and UI preferences back to clean defaults.
                      </div>
                    </div>
                  </div>

                  <label className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-[#090d16] border border-rose-500/25 cursor-pointer">
                    <div>
                      <div className="text-[11px] font-medium text-zinc-200">
                        Also delete all installed local Ollama models
                      </div>
                      <div className="text-[10px] text-zinc-500">
                        {ollamaStatus.online
                          ? `${ollamaStatus.installedModels.length} installed model${ollamaStatus.installedModels.length === 1 ? '' : 's'} will be removed from Ollama`
                          : 'Ollama is offline — start Ollama to also delete local models'}
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={resetClearOllama}
                      disabled={resettingApp}
                      onChange={(e) => setResetClearOllama(e.target.checked)}
                      aria-label="Also delete all installed local Ollama models"
                      className="accent-rose-500"
                    />
                  </label>

                  {resetStatus && (
                    <div
                      role="status"
                      className="text-[11px] font-mono text-rose-200/90 bg-black/30 px-2.5 py-1.5 rounded-lg border border-rose-500/25 break-words"
                    >
                      {resetStatus}
                    </div>
                  )}

                  {!resetConfirmOpen ? (
                    <button
                      type="button"
                      onClick={() => {
                        setResetStatus('');
                        setResetConfirmOpen(true);
                      }}
                      className="px-3 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/45 text-rose-200 font-medium flex items-center gap-1.5 transition"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      Reset App &amp; Clear Data...
                    </button>
                  ) : (
                    <div className="space-y-2 pt-1">
                      <div className="text-[11px] text-rose-100 leading-relaxed bg-rose-500/10 border border-rose-500/30 rounded-lg px-2.5 py-2">
                        This permanently erases your settings, chat history, Ottobots, memory and
                        playbooks
                        {resetClearOllama && ollamaStatus.online && ollamaStatus.installedModels.length > 0
                          ? `, and deletes ${ollamaStatus.installedModels.length} downloaded Ollama model${ollamaStatus.installedModels.length === 1 ? '' : 's'} (they must be re-downloaded)`
                          : ''}
                        . It cannot be undone. Your workspace files are not touched.
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={resettingApp}
                          onClick={() => void handleFactoryReset()}
                          className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white font-semibold flex items-center gap-1.5 transition"
                        >
                          {resettingApp ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="w-3.5 h-3.5" />
                          )}
                          {resettingApp
                            ? 'Resetting...'
                            : resetClearOllama
                              ? 'Erase Data & Delete Models'
                              : 'Confirm Full Factory Reset'}
                        </button>
                        <button
                          type="button"
                          data-autofocus
                          disabled={resettingApp}
                          onClick={() => setResetConfirmOpen(false)}
                          className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-zinc-300 transition"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}

            {section === 'appearance' && (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {THEMES.map((t) => {
                    const active = (config.theme || 'cyberpunk') === t.id;
                    return (
                      <button
                        key={t.id}
                        onClick={() => void updateConfig((c) => ({ ...c, theme: t.id }))}
                        className={`p-3 rounded-xl border text-left transition space-y-2 ${
                          active
                            ? 'bg-cyan-500/12 border-cyan-400/60 ring-1 ring-cyan-400/30'
                            : 'bg-[#090d16] border-zinc-800 hover:border-zinc-600'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-zinc-100">{t.name}</span>
                          <div className="flex items-center gap-1">
                            {t.swatches.map((hex) => (
                              <span
                                key={hex}
                                style={{ backgroundColor: hex }}
                                className="w-3.5 h-3.5 rounded-full border border-white/20"
                              />
                            ))}
                            {active && <Check className="w-3.5 h-3.5 text-cyan-300 ml-1" />}
                          </div>
                        </div>
                        <p className="text-[11px] text-zinc-400 leading-relaxed">{t.desc}</p>
                      </button>
                    );
                  })}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <label className="flex items-center justify-between p-3 rounded-xl bg-[#090d16] border border-zinc-800 cursor-pointer">
                    <div>
                      <div className="font-medium text-zinc-200">Reactive Glimmer &amp; Magma Effects</div>
                      <div className="text-[10px] text-zinc-500">
                        Situational green &amp; magma-flow dotted auras during thinking/editing
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={config.animationsEnabled !== false}
                      onChange={(e) =>
                        void updateConfig((c) => ({ ...c, animationsEnabled: e.target.checked }))
                      }
                      className="accent-cyan-400"
                    />
                  </label>
                  <label className="flex items-center justify-between p-3 rounded-xl bg-[#090d16] border border-zinc-800">
                    <div>
                      <div className="font-medium text-zinc-200">Interface Density</div>
                      <div className="text-[10px] text-zinc-500">Comfortable vs compact padding</div>
                    </div>
                    <select
                      value={config.uiDensity || 'comfortable'}
                      onChange={(e) =>
                        void updateConfig((c) => ({
                          ...c,
                          uiDensity: e.target.value as 'compact' | 'comfortable',
                        }))
                      }
                      className="px-2 py-1 rounded bg-zinc-900 border border-zinc-700 text-zinc-200"
                    >
                      <option value="comfortable">Comfortable</option>
                      <option value="compact">Compact</option>
                    </select>
                  </label>
                </div>

                {/* Typography & Live Text Scaling */}
                <div className="p-3.5 rounded-xl bg-[#090d16] border border-zinc-800 space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="font-semibold text-xs text-zinc-100">Typography &amp; Font Settings</div>
                      <div className="text-[10px] text-zinc-500">
                        Customize UI font, code monospace font, and global text scale (live-synced with spider text hitboxes)
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        void updateConfig((c) => ({
                          ...c,
                          uiFontFamily: 'inter',
                          codeFontFamily: 'jetbrains',
                          uiFontSize: 14,
                        }))
                      }
                      className="px-2 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[10px] text-zinc-400 hover:text-zinc-200 transition"
                    >
                      Reset
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <label className="space-y-1">
                      <span className="text-[11px] font-medium text-zinc-300">UI &amp; Chat Font</span>
                      <select
                        value={config.uiFontFamily || 'inter'}
                        onChange={(e) =>
                          void updateConfig((c) => ({
                            ...c,
                            uiFontFamily: e.target.value as 'inter' | 'system' | 'segoe' | 'mono' | 'serif',
                          }))
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-xs text-zinc-200"
                      >
                        <option value="inter">Inter (Clean Studio)</option>
                        <option value="segoe">Segoe UI Variable (Windows Native)</option>
                        <option value="system">System Sans</option>
                        <option value="mono">Monospace Terminal</option>
                        <option value="serif">Georgia Editorial Serif</option>
                      </select>
                    </label>

                    <label className="space-y-1">
                      <span className="text-[11px] font-medium text-zinc-300">Code &amp; Terminal Font</span>
                      <select
                        value={config.codeFontFamily || 'jetbrains'}
                        onChange={(e) =>
                          void updateConfig((c) => ({
                            ...c,
                            codeFontFamily: e.target.value as 'jetbrains' | 'cascadia' | 'fira' | 'consolas',
                          }))
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-xs text-zinc-200 font-mono"
                      >
                        <option value="jetbrains">JetBrains Mono</option>
                        <option value="cascadia">Cascadia Code</option>
                        <option value="fira">Fira Code</option>
                        <option value="consolas">Consolas</option>
                      </select>
                    </label>
                  </div>

                  <label className="block space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-medium text-zinc-300">Base Text Size</span>
                      <span className="font-mono text-cyan-300">{Math.round(fontSizeDraft)}px</span>
                    </div>
                    <input
                      type="range"
                      min={12}
                      max={18}
                      step={1}
                      value={Math.round(fontSizeDraft)}
                      onChange={(e) => setFontSizeDraft(Number(e.target.value))}
                      onPointerUp={flushFontSize}
                      onBlur={flushFontSize}
                      className="w-full accent-cyan-400 cursor-pointer"
                    />
                    <div className="flex justify-between text-[10px] text-zinc-500">
                      <span>12px Compact</span>
                      <span>14px Default</span>
                      <span>18px Large</span>
                    </div>
                  </label>
                </div>
              </>
            )}

            {section === 'stride' && (
              <>
                <div className="space-y-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                    Default Otto Stride Mode (Adaptive Dynamic Routing)
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {(
                      [
                        ['instinct', 'Instinct', 'Dynamically senses Ask, Plan, or Sprint per prompt'],
                        ['plan', 'Plan', 'Creates architecture blueprints + Ask User Question'],
                        ['ask', 'Ask', 'Fast read-only codebase Q&A & explanations'],
                        ['sprint', 'Sprint', 'Full autonomous edits, tools & Ottobots'],
                      ] as [AgentStrideMode, string, string][]
                    ).map(([id, label, desc]) => {
                      const active = (config.strideMode || 'instinct') === id;
                      return (
                        <button
                          key={id}
                          onClick={() => void updateConfig((c) => ({ ...c, strideMode: id }))}
                          className={`p-2.5 rounded-xl border text-left transition ${
                            active
                              ? 'bg-cyan-500/15 border-cyan-400/60 text-white'
                              : 'bg-[#090d16] border-zinc-800 text-zinc-300 hover:border-zinc-600'
                          }`}
                        >
                          <div className="font-semibold text-xs">{label}</div>
                          <div className="text-[10px] text-zinc-400 mt-0.5">{desc}</div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Interactive Otto Spider Companion */}
                <div className="p-3.5 rounded-xl bg-[#090d16] border border-cyan-500/30 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="font-semibold text-xs text-[#00D4FF]">
                        Interactive Otto Spider Companion (Self-Play Vision AI + Webs &amp; Laser)
                      </div>
                      <div className="text-[10px] text-zinc-400">
                        24-ray sight perception &amp; self-play skill learning: acrobatic Spider-Man swings, calculated fall-catch webs, multi-strand drag tug-of-war, web-yank chunks, and mischievous self-healing plasma bursts.
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      aria-label="Enable interactive Otto spider companion"
                      checked={config.spiderEnabled !== false}
                      onChange={(e) =>
                        void updateConfig((c) => ({ ...c, spiderEnabled: e.target.checked }))
                      }
                      className="accent-cyan-400"
                    />
                  </div>
                  <div className="flex items-center justify-between gap-3 pt-2 border-t border-white/10">
                    <div>
                      <div className="text-[11px] text-zinc-300">
                        UI Fracture Self-Heal Time
                      </div>
                      <div className="text-[10px] text-zinc-500">
                        How fast laser &amp; web-yank cell fractures stitch back to clean ({spiderHealDraft.toFixed(1)}s)
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <input
                        type="range"
                        aria-label="UI fracture self-heal time in seconds"
                        min={1.0}
                        max={6.0}
                        step={0.5}
                        value={spiderHealDraft}
                        onChange={(e) => setSpiderHealDraft(Number(e.target.value))}
                        onPointerUp={flushSpiderHeal}
                        onBlur={flushSpiderHeal}
                        className="w-24 accent-cyan-400"
                      />
                      <span className="font-mono text-[11px] text-cyan-300 w-9 text-right">
                        {spiderHealDraft.toFixed(1)}s
                      </span>
                    </div>
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                    8GB VRAM Intelligence Amplifiers ({tools.length} Tools Loaded with Deferred Compression)
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {(
                      [
                        ['reflexionEnabled', 'Reflexion Auto-Playbook', true],
                        ['astPrefetchEnabled', 'AST Type & Import Prefetch', true],
                        ['kvCacheStablePrefix', 'KV-Cache Stable Prefix', true],
                        ['compressToolOutputs', 'Tool Output Micro-Compressor', true],
                        ['stuckStepEscalation', 'Stuck-Step MoE Auto-Escalation', true],
                        ['criticVerifyEnabled', 'Fresh-Context Diff Critic', false],
                        ['fimEnabled', 'Inline FIM Tab Autocomplete', true],
                        ['pinEmbeddingsToCpu', 'Pin Embeddings to CPU RAM', true],
                      ] as const
                    ).map(([key, label, defVal]) => {
                      const val =
                        config.intelligence[key] !== undefined
                          ? Boolean(config.intelligence[key])
                          : defVal;
                      return (
                        <label
                          key={key}
                          className="flex items-center justify-between px-3 py-2 rounded-xl bg-[#090d16] border border-zinc-800 cursor-pointer"
                        >
                          <span className="text-zinc-200">{label}</span>
                          <input
                            type="checkbox"
                            checked={val}
                            onChange={(e) =>
                              void updateConfig((c) => ({
                                ...c,
                                intelligence: { ...c.intelligence, [key]: e.target.checked },
                              }))
                            }
                            className="accent-cyan-400"
                          />
                        </label>
                      );
                    })}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="space-y-1">
                    <span className="text-zinc-400">
                      Active Model (
                      {ollamaStatus.online
                        ? `${ollamaStatus.installedModels.length} installed`
                        : 'Ollama offline'}
                      )
                    </span>
                    <select
                      value={config.activeModel}
                      disabled={installedNames.length === 0 && !config.activeModel}
                      onChange={(e) =>
                        void updateConfig((c) => ({ ...c, activeModel: e.target.value }))
                      }
                      className="w-full px-2.5 py-1.5 rounded-lg bg-[#090d16] border border-zinc-800 font-mono text-zinc-100 disabled:opacity-50"
                    >
                      {activeModelMissing && (
                        <option value={config.activeModel}>
                          {config.activeModel}
                          {activeModelNotInstalled && ollamaStatus.online ? ' (not installed)' : ''}
                        </option>
                      )}
                      {installedNames.map((name) => (
                        <option key={name} value={name}>
                          {name}
                        </option>
                      ))}
                      {installedNames.length === 0 && !config.activeModel && (
                        <option value="">No models installed</option>
                      )}
                    </select>
                    {activeModelNotInstalled && ollamaStatus.online && (
                      <span className="block text-[10px] text-amber-300">
                        The selected model is not installed. Pick another or install it from the Models panel.
                      </span>
                    )}
                  </label>
                  <label className="space-y-1">
                    <span className="text-zinc-400">Context Window (num_ctx)</span>
                    <select
                      value={config.numCtx}
                      onChange={(e) =>
                        void updateConfig((c) => ({ ...c, numCtx: Number(e.target.value) }))
                      }
                      className="w-full px-2.5 py-1.5 rounded-lg bg-[#090d16] border border-zinc-800 font-mono text-cyan-300"
                    >
                      {numCtxOptions.map(([v, label]) => (
                        <option key={v} value={v}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              </>
            )}

            {section === 'marketplace' && (
              <div className="space-y-3">
                <div className="p-3 rounded-xl bg-cyan-500/10 border border-cyan-500/30 text-cyan-100 flex items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold">Curated Open-Source GitHub MCP Marketplace</div>
                    <div className="text-[11px] text-cyan-200/80">
                      1-click connect Blender 3D, Playwright Browser, Context7 Docs, Windows OS Control, OpenStreetMap, Serena LSP, MarkItDown, Word &amp; Mermaid — all deferred cleanly so context stays tiny.
                    </div>
                  </div>
                  <Sparkles className="w-5 h-5 text-cyan-300 shrink-0" />
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  {MCP_TEMPLATES.map((tpl) => {
                    const existing = config.mcpServers.find(
                      (s) => s.name.toLowerCase() === tpl.name.toLowerCase()
                    );
                    const connected = existing?.status === 'connected';
                    const busy = connectingMcp === tpl.name;
                    return (
                      <div
                        key={tpl.name}
                        className="p-3 rounded-xl bg-[#090d16] border border-zinc-800 flex flex-col justify-between gap-2"
                      >
                        <div>
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-zinc-100">{tpl.name}</span>
                            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-400">
                              {tpl.command || tpl.transport}
                            </span>
                          </div>
                          <p className="text-[11px] text-zinc-400 mt-1 leading-relaxed">
                            {tpl.description}
                          </p>
                          <div className="text-[10px] font-mono text-zinc-500 mt-1 truncate">
                            {tpl.command ? `${tpl.command} ${(tpl.args || []).join(' ')}` : tpl.url}
                          </div>
                        </div>
                        <div className="flex items-center justify-between pt-1.5 border-t border-zinc-800/70">
                          <span
                            className={`text-[10px] font-mono min-w-0 truncate ${
                              connected
                                ? 'text-emerald-400'
                                : existing?.status === 'error' || mcpError?.name === tpl.name
                                  ? 'text-rose-400'
                                  : 'text-zinc-500'
                            }`}
                            title={
                              mcpError?.name === tpl.name
                                ? mcpError.text
                                : existing?.lastError || undefined
                            }
                          >
                            {busy
                              ? 'Starting server...'
                              : connected
                                ? `Connected (${existing?.discoveredTools?.length || 0} tools)`
                                : mcpError?.name === tpl.name
                                  ? mcpError.text
                                  : existing?.lastError
                                    ? existing.lastError
                                    : 'Ready to connect'}
                          </span>
                          <button
                            onClick={() => void handleInstallMcp(tpl)}
                            disabled={busy || connectingMcp !== null}
                            className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition shrink-0 disabled:opacity-60 disabled:cursor-not-allowed ${
                              connected
                                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                                : 'bg-cyan-400 hover:bg-cyan-300 text-zinc-950'
                            }`}
                          >
                            {busy ? 'Connecting...' : connected ? 'Reconnect' : 'Connect'}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {section === 'safety' && (
              <div className="space-y-4">
                {/* Windows-Level OS Control Tools Setup Card */}
                <div className="rounded-xl bg-[#090d16] border border-amber-500/30 p-3.5 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Monitor className="w-4 h-4 text-amber-300" />
                      <div>
                        <div className="font-semibold text-zinc-100">Windows-Level OS Control Tools</div>
                        <div className="text-[11px] text-zinc-400">
                          Let Otto sleep/lock your PC, open YouTube videos or tabs in Brave/Chrome/Edge, launch apps, adjust volume/media, and manage desktop windows. Also toggleable anytime from the top bar.
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      aria-pressed={config.windowsControlEnabled !== false}
                      aria-label="Windows-level OS control tools"
                      onClick={() =>
                        void updateConfig((c) => ({
                          ...c,
                          windowsControlEnabled: c.windowsControlEnabled === false ? true : false,
                        }))
                      }
                      className={`px-3 py-1.5 rounded-lg text-[11px] font-semibold border transition shrink-0 ${
                        config.windowsControlEnabled !== false
                          ? 'bg-amber-500/20 border-amber-400/50 text-amber-200'
                          : 'bg-zinc-900 border-zinc-700 text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {config.windowsControlEnabled !== false ? 'Enabled' : 'Disabled'}
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1 border-t border-zinc-800/80">
                    <label className="space-y-1">
                      <span className="text-[11px] text-zinc-400">Preferred Browser for Tabs &amp; YouTube</span>
                      <select
                        value={config.windowsPreferredBrowser || 'default'}
                        onChange={(e) =>
                          void updateConfig((c) => ({
                            ...c,
                            windowsPreferredBrowser: e.target.value as
                              | 'default'
                              | 'brave'
                              | 'chrome'
                              | 'edge'
                              | 'firefox',
                          }))
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg bg-[#0c111d] border border-zinc-800 text-zinc-100 focus:outline-none focus:border-amber-400/60"
                      >
                        <option value="default">Windows Default Browser</option>
                        <option value="brave">Brave Browser</option>
                        <option value="chrome">Google Chrome</option>
                        <option value="edge">Microsoft Edge</option>
                        <option value="firefox">Mozilla Firefox</option>
                      </select>
                    </label>

                    <label className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#0c111d] border border-zinc-800 cursor-pointer self-end">
                      <div>
                        <div className="text-[11px] font-medium text-zinc-200">Confirm Power Actions</div>
                        <div className="text-[10px] text-zinc-500">Ask before Sleep / Shutdown / Restart</div>
                      </div>
                      <input
                        type="checkbox"
                        checked={Boolean(config.windowsControlConfirmPower)}
                        onChange={(e) =>
                          void updateConfig((c) => ({
                            ...c,
                            windowsControlConfirmPower: e.target.checked,
                          }))
                        }
                        className="accent-amber-400 w-3.5 h-3.5"
                      />
                    </label>
                  </div>

                  <div className="flex flex-wrap gap-1.5 text-[10px] font-mono text-zinc-400">
                    {[
                      'windows_browser_open (Brave / YouTube)',
                      'windows_power_control (Sleep / Lock)',
                      'windows_launch_app',
                      'windows_media_volume',
                      'windows_window_manage',
                      'windows_system_settings',
                    ].map((cap) => (
                      <span
                        key={cap}
                        className="px-2 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-300"
                      >
                        {cap}
                      </span>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {SAFETY_PRESET_ORDER.map((p) => (
                    <button
                      key={p}
                      aria-pressed={config.safety.preset === p}
                      onClick={() => void api.slashCommand(`/safety ${p}`).catch(() => undefined)}
                      className={`p-3 rounded-xl border text-left transition ${
                        config.safety.preset === p
                          ? 'bg-cyan-500/15 border-cyan-400/60 text-white'
                          : 'bg-[#090d16] border-zinc-800 text-zinc-300 hover:border-zinc-600'
                      }`}
                    >
                      <div className="font-semibold">{SAFETY_PRESET_INFO[p].title}</div>
                      <div className="text-[10px] text-zinc-400 mt-0.5 leading-snug">{SAFETY_PRESET_INFO[p].desc}</div>
                    </button>
                  ))}
                </div>
                {(() => {
                  const sum = summarizeSafety(config.safety);
                  const mine = config.safety.alwaysAllowed ?? [];
                  return (
                    <div className="rounded-xl bg-[#090d16] border border-zinc-800 p-3 grid grid-cols-1 sm:grid-cols-3 gap-3 text-[11px]">
                      <div>
                        <div className="font-semibold text-emerald-300 mb-1">Does without asking</div>
                        <ul className="space-y-0.5 text-zinc-300">
                          {sum.free.map((x) => (
                            <li key={x}>{x}</li>
                          ))}
                          {mine.map((x) => (
                            <li key={x} className="flex items-center gap-1">
                              <span className="min-w-0 truncate" title="You chose Always allow">
                                {describeAllowEntry(x)}
                              </span>
                              <button
                                className="text-zinc-500 hover:text-rose-300 shrink-0"
                                title="Ask about this again"
                                onClick={() =>
                                  void updateConfig((c) => ({
                                    ...c,
                                    safety: { ...c.safety, alwaysAllowed: (c.safety.alwaysAllowed ?? []).filter((e) => e !== x) },
                                  }))
                                }
                              >
                                ×
                              </button>
                            </li>
                          ))}
                        </ul>
                      </div>
                      <div>
                        <div className="font-semibold text-amber-300 mb-1">Asks you first</div>
                        <ul className="space-y-0.5 text-zinc-300">
                          {sum.asks.map((x) => (
                            <li key={x}>{x}</li>
                          ))}
                        </ul>
                      </div>
                      <div>
                        <div className="font-semibold text-rose-300 mb-1">Never does</div>
                        <ul className="space-y-0.5 text-zinc-300">
                          {sum.never.map((x) => (
                            <li key={x}>{x}</li>
                          ))}
                        </ul>
                      </div>
                    </div>
                  );
                })()}
                <button
                  onClick={() => {
                    closeSettings();
                    setViewMode('chat');
                    focusPanel('permissions');
                  }}
                  className="px-3 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 flex items-center gap-1.5"
                >
                  <Shield className="w-3.5 h-3.5 text-cyan-300" />
                  Open Full Permissions, Connectors &amp; LangChain Panel
                </button>
              </div>
            )}

            {section === 'voice' && (
              <div className="space-y-4">
                {/* Hands-Free Always-On Wake Word Setup Card ("Hey Otto...") */}
                <div className="rounded-xl bg-[#090d16] border border-cyan-500/35 p-3.5 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Mic className="w-4 h-4 text-cyan-300" />
                      <div>
                        <div className="font-semibold text-zinc-100">Always-On Wake Word (&quot;Hey Otto...&quot;)</div>
                        <div className="text-[11px] text-zinc-400">
                          Hands-free local listening using your GPU/CPU STT. Say &quot;Hey Otto, put my computer to sleep&quot; or &quot;Hey Otto, open Fireship&apos;s latest YouTube video in Brave&quot;.
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      aria-pressed={Boolean(config.voice.wakeWordEnabled)}
                      aria-label="Always-on wake word listening"
                      onClick={() =>
                        void updateConfig((c) => ({
                          ...c,
                          voice: {
                            ...c.voice,
                            wakeWordEnabled: !c.voice.wakeWordEnabled,
                          },
                        }))
                      }
                      className={`px-3 py-1.5 rounded-lg text-[11px] font-semibold border transition shrink-0 ${
                        config.voice.wakeWordEnabled
                          ? 'bg-cyan-500/20 border-cyan-400/55 text-cyan-200'
                          : 'bg-zinc-900 border-zinc-700 text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {config.voice.wakeWordEnabled ? 'Mic Listening' : 'Mic Off'}
                    </button>
                  </div>

                  {/* Live Mic Meter & Wake Status */}
                  <div className="flex items-center gap-2.5 px-2.5 py-2 rounded-lg bg-[#0c111d] border border-zinc-800/90">
                    <span
                      className={`w-2 h-2 rounded-full shrink-0 ${
                        wakeWordState.status === 'error'
                          ? 'bg-rose-400'
                          : wakeWordState.status === 'armed' || wakeWordState.status === 'executing'
                            ? 'bg-emerald-400 animate-ping'
                            : config.voice.wakeWordEnabled
                              ? 'bg-cyan-400 animate-pulse'
                              : 'bg-zinc-600'
                      }`}
                    />
                    <div className="flex-1 h-1.5 rounded-full bg-zinc-800 overflow-hidden">
                      <div
                        className="h-full bg-gradient-to-r from-cyan-400 to-emerald-400 transition-all duration-75"
                        style={{ width: `${Math.round(wakeWordState.level * 100)}%` }}
                      />
                    </div>
                    <span className="text-[10px] font-mono text-zinc-400 uppercase shrink-0">
                      {wakeWordState.status}
                    </span>
                  </div>
                  {(wakeWordState.lastHeard || wakeWordState.error) && (
                    <div className="text-[11px] font-mono text-zinc-400 truncate">
                      {wakeWordState.error ? (
                        <span className="text-rose-300">Mic error: {wakeWordState.error}</span>
                      ) : (
                        <>
                          Last heard: <span className="text-cyan-300">&quot;{wakeWordState.lastHeard}&quot;</span>
                        </>
                      )}
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                    <div className="space-y-1.5">
                      <label htmlFor="settings-wake-phrase" className="text-[11px] text-zinc-400 block">
                        Wake Word Phrase
                      </label>
                      {/* No "|| 'hey otto'" fallback in the value: it made the field impossible to
                          clear and retype. An empty phrase falls back to "hey otto" when matching. */}
                      <DraftField
                        id="settings-wake-phrase"
                        value={config.voice.wakeWordPhrase ?? ''}
                        onCommit={(v) =>
                          void updateConfig((c) => ({
                            ...c,
                            voice: { ...c.voice, wakeWordPhrase: v.trim().toLowerCase() },
                          }))
                        }
                        placeholder="hey otto"
                        className="w-full px-2.5 py-1.5 rounded-lg bg-[#0c111d] border border-zinc-800 focus:border-cyan-400 text-zinc-100 focus:outline-none"
                      />
                      <div className="flex flex-wrap gap-1">
                        {['hey otto', 'okay otto', 'otto'].map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            onClick={() =>
                              void updateConfig((c) => ({
                                ...c,
                                voice: { ...c.voice, wakeWordPhrase: preset },
                              }))
                            }
                            className="px-2 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[10px] text-zinc-300 transition"
                          >
                            {preset}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-2">
                      <label className="space-y-1 block">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-zinc-400">Mic Sensitivity (VAD Threshold)</span>
                          <span className="font-mono text-cyan-300">
                            {vadThresholdDraft.toFixed(3)}
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0.008}
                          max={0.06}
                          step={0.002}
                          value={vadThresholdDraft}
                          onChange={(e) => setVadThresholdDraft(Number(e.target.value))}
                          onPointerUp={flushVadThreshold}
                          onBlur={flushVadThreshold}
                          className="w-full accent-cyan-400"
                        />
                      </label>
                      <div className="flex items-center justify-between gap-2">
                        <label className="flex items-center gap-2 text-[11px] text-zinc-300 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={config.voice.autoSpeakResponses}
                            onChange={(e) =>
                              void updateConfig((c) => ({
                                ...c,
                                voice: { ...c.voice, autoSpeakResponses: e.target.checked },
                              }))
                            }
                            className="accent-cyan-400"
                          />
                          Speak replies aloud
                        </label>
                        <button
                          type="button"
                          onClick={() => playWakeChime('wake')}
                          className="px-2 py-1 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-[10px] flex items-center gap-1"
                        >
                          <Volume2 className="w-3 h-3 text-cyan-300" />
                          Test Chime
                        </button>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="rounded-xl bg-[#090d16] border border-zinc-800 p-3 space-y-2">
                  <div className="font-semibold text-zinc-200 flex items-center gap-1.5">
                    <Keyboard className="w-3.5 h-3.5 text-cyan-300" />
                    Global &amp; In-App Shortcuts
                  </div>
                  <div className="grid grid-cols-2 gap-1.5 text-[11px] font-mono">
                    <div className="text-zinc-400">Voice Companion HUD (edit in Voice Studio)</div>
                    <div className="text-cyan-300">{formatVoiceHotkey(config.voice.hotkey)}</div>
                    <div className="text-zinc-400">Code Mode Otto Bubble</div>
                    <div className="text-cyan-300">Shift + Space</div>
                    <div className="text-zinc-400">Command Palette</div>
                    <div className="text-cyan-300">Ctrl + K</div>
                    <div className="text-zinc-400">Settings Menu</div>
                    <div className="text-cyan-300">Ctrl + ,</div>
                    <div className="text-zinc-400">Toggle Chat / Code Mode</div>
                    <div className="text-cyan-300">Ctrl + Shift + M</div>
                  </div>
                </div>
                <button
                  onClick={() => {
                    closeSettings();
                    setViewMode('chat');
                    focusPanel('voice');
                  }}
                  className="px-3 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 flex items-center gap-1.5"
                >
                  <Mic className="w-3.5 h-3.5 text-cyan-300" />
                  Open Voice Studio (Whisper CUDA &amp; Neural TTS)
                </button>
              </div>
            )}

            {section === 'training' && (
              <div className="space-y-3">
                <div className="p-3.5 rounded-xl bg-[#090d16] border border-zinc-800 space-y-2">
                  <div className="font-semibold text-zinc-100 flex items-center gap-2">
                    <Cpu className="w-4 h-4 text-cyan-300" />
                    Local fine-tune kit (8GB GPU)
                  </div>
                  <p className="text-[11px] text-zinc-400 leading-relaxed">
                    Recorded <span className="text-emerald-300 font-mono">{traceCount}</span> secret-scrubbed traces (with the tool calls Otto made). Once you have 100+, run{' '}
                    <code className="font-mono text-cyan-300">scripts/finetune-jack/run-finetune.ps1</code> to train a 4B–9B model on them, or use the{' '}
                    <button className="text-emerald-300 underline" onClick={() => { closeSettings(); setViewMode('chat'); focusPanel('training'); }}>Training tab</button>{' '}
                    to do it all in the app (with Auto Train while idle). It teaches Otto's tool habits and your conventions, not new raw ability.
                  </p>
                  <div className="flex flex-wrap gap-2 pt-1">
                    <button
                      disabled={traceCount === 0}
                      title={traceCount === 0 ? 'No traces recorded yet' : undefined}
                      onClick={async () => {
                        try {
                          const res = await api.tracesExport();
                          setExportTone(res.ok ? 'ok' : res.error ? 'err' : 'ok');
                          setExportNote(
                            res.ok ? `Exported ${res.count} traces.` : res.error || 'Export cancelled.'
                          );
                        } catch (err) {
                          setExportTone('err');
                          setExportNote(
                            `Export failed: ${err instanceof Error ? err.message : String(err)}`
                          );
                        }
                      }}
                      className="px-3 py-1.5 rounded-lg bg-cyan-400 hover:bg-cyan-300 disabled:opacity-40 disabled:cursor-not-allowed text-zinc-950 font-semibold flex items-center gap-1.5"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Export JSONL Dataset
                    </button>
                    <button
                      onClick={() => {
                        closeSettings();
                        setViewMode('chat');
                        focusPanel('tools');
                      }}
                      className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 flex items-center gap-1.5"
                    >
                      <Wrench className="w-3.5 h-3.5" />
                      Open Tool Studio ({tools.length} tools)
                    </button>
                    <button
                      onClick={() => {
                        closeSettings();
                        setViewMode('code');
                      }}
                      className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 flex items-center gap-1.5"
                    >
                      <Layers className="w-3.5 h-3.5" />
                      Open Code Mode
                    </button>
                  </div>
                  {exportNote && (
                    <div
                      role="status"
                      className={`text-[11px] ${exportTone === 'ok' ? 'text-emerald-300' : 'text-rose-300'}`}
                    >
                      {exportNote}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
