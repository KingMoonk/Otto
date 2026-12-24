import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ArrowDownLeft, Link2, Loader2, Pin, PinOff, RotateCcw, X } from 'lucide-react';
import { PANEL_CATALOG, type PanelId } from '../shared/types';
import { animalOf } from '../shared/mascots';
import { AppProvider, useApp } from './context/AppContext';
import { Titlebar } from './components/Titlebar';
import { UpdateBanner } from './components/UpdateBanner';
import { DockLayout } from './components/DockLayout';
import { ApprovalModal } from './components/ApprovalModal';
import { PanelErrorBoundary } from './components/ErrorBoundary';
import { PanelIcon } from './components/PanelIcon';
import { getApi, hasElectronBridge } from './lib/ipc';

const ChatPanel = lazy(() => import('./panels/ChatPanel').then((m) => ({ default: m.ChatPanel })));
const CommandPalette = lazy(() =>
  import('./components/CommandPalette').then((m) => ({ default: m.CommandPalette }))
);
const OnboardingWizard = lazy(() =>
  import('./components/OnboardingWizard').then((m) => ({ default: m.OnboardingWizard }))
);
const CompanionOverlay = lazy(() =>
  import('./components/CompanionOverlay').then((m) => ({ default: m.CompanionOverlay }))
);
const RoamSpiderOverlay = lazy(() =>
  import('./components/RoamSpiderOverlay').then((m) => ({ default: m.RoamSpiderOverlay }))
);

const VoiceHud = lazy(() => import('./components/VoiceHud').then((m) => ({ default: m.VoiceHud })));
const TrainingPanel = lazy(() => import('./panels/TrainingPanel').then((m) => ({ default: m.TrainingPanel })));
const SessionsPanel = lazy(() => import('./panels/SessionsPanel').then((m) => ({ default: m.SessionsPanel })));
const BoardsPanel = lazy(() => import('./panels/BoardsPanel').then((m) => ({ default: m.BoardsPanel })));
const ModelsPanel = lazy(() => import('./panels/ModelsPanel').then((m) => ({ default: m.ModelsPanel })));
const ShellPanel = lazy(() => import('./panels/ShellPanel').then((m) => ({ default: m.ShellPanel })));
const ToolsPanel = lazy(() => import('./panels/ToolsPanel').then((m) => ({ default: m.ToolsPanel })));
const FilesPanel = lazy(() => import('./panels/FilesPanel').then((m) => ({ default: m.FilesPanel })));
const GraphifyPanel = lazy(() => import('./panels/GraphifyPanel').then((m) => ({ default: m.GraphifyPanel })));
const PermissionsPanel = lazy(() =>
  import('./panels/PermissionsPanel').then((m) => ({ default: m.PermissionsPanel }))
);
const VoicePanel = lazy(() => import('./panels/VoicePanel').then((m) => ({ default: m.VoicePanel })));
const CodeIdeView = lazy(() => import('./panels/CodeIdeView').then((m) => ({ default: m.CodeIdeView })));
const SettingsModal = lazy(() =>
  import('./components/SettingsModal').then((m) => ({ default: m.SettingsModal }))
);
const DocsModal = lazy(() =>
  import('./components/DocsModal').then((m) => ({ default: m.DocsModal }))
);
const CollabModal = lazy(() =>
  import('./components/CollabModal').then((m) => ({ default: m.CollabModal }))
);

const PanelLoadingFallback: React.FC<{ label?: string }> = ({ label = 'Loading view...' }) => (
  <div
    role="status"
    aria-live="polite"
    className="flex-1 flex items-center justify-center bg-[var(--sa-bg)] text-zinc-500 text-xs gap-2"
  >
    <Loader2 className="w-3.5 h-3.5 animate-spin" />
    <span>{label}</span>
  </div>
);

const BootErrorScreen: React.FC<{ message: string }> = ({ message }) => (
  <div role="alert" className="flex-1 flex items-center justify-center bg-[var(--sa-bg)] p-6">
    <div className="max-w-md w-full text-center space-y-3 rounded-2xl bg-[var(--sa-surface)] border border-[var(--sa-border)] p-6">
      <div className="mx-auto w-10 h-10 rounded-xl bg-zinc-900 border border-zinc-800 flex items-center justify-center">
        <AlertTriangle className="w-5 h-5 text-amber-400" />
      </div>
      <h1 className="text-sm font-semibold text-zinc-100">Otto couldn't load its settings</h1>
      <p className="text-xs text-zinc-400 leading-relaxed">
        The background process didn't return your configuration. Reloading usually fixes this. If it
        keeps happening, restart the app.
      </p>
      <p className="text-[11px] font-mono text-zinc-500 break-words">{message}</p>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="mx-auto px-3 py-1.5 rounded-lg bg-zinc-200 hover:bg-white text-zinc-950 text-xs font-medium flex items-center gap-1.5 transition"
      >
        <RotateCcw className="w-3.5 h-3.5" />
        Reload Otto
      </button>
    </div>
  </div>
);

/**
 * Renderer-wide navigation guard. Links in model/tool/web output (rendered markdown) must never
 * navigate the Electron window: that unloads the app, and the preload bridge would be exposed to the
 * remote page. Web links are copied to the clipboard with a short notice instead.
 * Also blocks Chromium's default "navigate to a dropped file/link" behaviour.
 */
const ExternalLinkGuard: React.FC = () => {
  const [notice, setNotice] = useState<string | null>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const onLinkActivate = (e: MouseEvent) => {
      if (e.defaultPrevented) return;
      const target = e.target as Element | null;
      const anchor = target?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!anchor) return;
      const rawHref = anchor.getAttribute('href') || '';
      if (rawHref.startsWith('#') || anchor.hasAttribute('download')) return;
      e.preventDefault();
      if (e.type === 'auxclick' && e.button !== 1) return;
      let url: URL;
      try {
        url = new URL(rawHref, window.location.href);
      } catch {
        return;
      }
      if (url.protocol !== 'http:' && url.protocol !== 'https:' && url.protocol !== 'mailto:') return;
      const text = url.protocol === 'mailto:' ? url.href.slice('mailto:'.length) : url.href;
      const show = (msg: string) => {
        setNotice(msg);
        if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
        hideTimerRef.current = setTimeout(() => setNotice(null), 4500);
      };
      const copyFallback = () => {
        if (navigator.clipboard?.writeText) {
          navigator.clipboard
            .writeText(text)
            .then(() => show(`Link copied — paste it into your browser: ${text}`))
            .catch(() => show(`Open this link in your browser: ${text}`));
        } else {
          show(`Open this link in your browser: ${text}`);
        }
      };
      // Prefer the system browser (main validates the URL); copy only when the bridge is missing.
      if (window.simpleAgent?.openExternal) {
        window.simpleAgent
          .openExternal(url.href)
          .then((ok) => (ok ? show(`Opened in your browser: ${text}`) : copyFallback()))
          .catch(copyFallback);
        return;
      }
      if (navigator.clipboard?.writeText) {
        navigator.clipboard
          .writeText(text)
          .then(() => show(`Link copied — paste it into your browser: ${text}`))
          .catch(() => show(`Open this link in your browser: ${text}`));
      } else {
        show(`Open this link in your browser: ${text}`);
      }
    };
    const blockNavigationDrop = (e: DragEvent) => {
      if (!e.defaultPrevented) e.preventDefault();
    };
    document.addEventListener('click', onLinkActivate);
    document.addEventListener('auxclick', onLinkActivate);
    window.addEventListener('dragover', blockNavigationDrop);
    window.addEventListener('drop', blockNavigationDrop);
    return () => {
      document.removeEventListener('click', onLinkActivate);
      document.removeEventListener('auxclick', onLinkActivate);
      window.removeEventListener('dragover', blockNavigationDrop);
      window.removeEventListener('drop', blockNavigationDrop);
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    };
  }, []);

  if (!notice) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[210] max-w-[min(90vw,560px)] px-3 py-2 rounded-xl bg-[#111520] border border-zinc-700/90 shadow-2xl text-xs text-zinc-200 flex items-center gap-2"
    >
      <Link2 className="w-3.5 h-3.5 text-[var(--sa-accent)] shrink-0" />
      <span className="truncate">{notice}</span>
    </div>
  );
};

function renderPanelById(panelId: PanelId): React.ReactNode {
  const wrap = (node: React.ReactNode) => (
    <PanelErrorBoundary name={PANEL_CATALOG[panelId].title}>
      <Suspense fallback={<PanelLoadingFallback />}>{node}</Suspense>
    </PanelErrorBoundary>
  );
  switch (panelId) {
    case 'chat':
      return wrap(<ChatPanel />);
    case 'models':
      return wrap(<ModelsPanel />);
    case 'shell':
      return wrap(<ShellPanel />);
    case 'tools':
      return wrap(<ToolsPanel />);
    case 'files':
      return wrap(<FilesPanel />);
    case 'graphify':
      return wrap(<GraphifyPanel />);
    case 'permissions':
      return wrap(<PermissionsPanel />);
    case 'voice':
      return wrap(<VoicePanel />);
    case 'training':
      return wrap(<TrainingPanel />);
    case 'sessions':
      return wrap(<SessionsPanel />);
    case 'boards':
      return wrap(<BoardsPanel />);
  }
}

const AppNoticeToast: React.FC = () => {
  const { appNotice, dismissAppNotice } = useApp();
  if (!appNotice) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[215] max-w-[min(92vw,600px)] px-3 py-2 rounded-xl bg-[#111520] border border-amber-500/40 shadow-2xl text-xs text-amber-100 flex items-center gap-2"
    >
      <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
      <span className="truncate" title={appNotice}>{appNotice}</span>
      <button
        type="button"
        onClick={dismissAppNotice}
        className="p-0.5 rounded hover:bg-slate-800 text-slate-400 hover:text-white shrink-0"
        aria-label="Dismiss notice"
      >
        <X className="w-3 h-3" />
      </button>
    </div>
  );
};

const DetachedWindowShell: React.FC<{ panelId: PanelId }> = ({ panelId }) => {
  const api = getApi();
  const [pinned, setPinned] = useState(false);
  const meta = PANEL_CATALOG[panelId];

  return (
    <div className="w-full h-full flex flex-col bg-[#0b0e14] text-slate-100 overflow-hidden">
      <header className="drag-region h-10 shrink-0 bg-[#0d111a] border-b border-slate-800 px-3 flex items-center justify-between select-none">
        <div className="flex items-center gap-2">
          <PanelIcon panelId={panelId} className="w-4 h-4" />
          <span className="text-xs font-semibold text-white">{meta.title}</span>
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
            Floating Window
          </span>
        </div>

        <div className="no-drag flex items-center gap-1">
          <button
            onClick={() => {
              const next = !pinned;
              setPinned(next);
              void api.windowSetAlwaysOnTop(next).catch(() => setPinned(!next));
            }}
            aria-pressed={pinned}
            aria-label={pinned ? 'Unpin always-on-top' : 'Pin window always-on-top'}
            className={`p-1.5 rounded hover:bg-slate-800 transition ${
              pinned ? 'text-cyan-300 bg-cyan-500/15' : 'text-slate-400'
            }`}
            title={pinned ? 'Unpin always-on-top' : 'Pin window always-on-top'}
          >
            {pinned ? <PinOff className="w-3.5 h-3.5" /> : <Pin className="w-3.5 h-3.5" />}
          </button>
          <button
            onClick={() => void api.dockPanelBack(panelId)}
            className="px-2 py-1 rounded bg-indigo-600/85 hover:bg-indigo-500 text-white text-[11px] font-medium flex items-center gap-1 transition"
            title="Dock panel back into main window"
          >
            <ArrowDownLeft className="w-3 h-3" />
            Dock Back
          </button>
          <button
            onClick={() => void api.windowClose()}
            className="p-1.5 rounded hover:bg-rose-500/80 text-slate-400 hover:text-white transition"
            title="Close window"
            aria-label="Close window"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </header>
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">{renderPanelById(panelId)}</div>
      <ApprovalModal />
      <AppNoticeToast />
      <ExternalLinkGuard />
    </div>
  );
};

const MainWorkspaceRouter: React.FC = () => {
  const {
    viewMode,
    config,
    bootError,
    commandPaletteOpen,
    onboardingOpen,
    settingsOpen,
    docsOpen,
    collabModalOpen,
  } = useApp();
  const [companionReady, setCompanionReady] = useState(false);

  // Let the initial shell and chat composer paint first before mounting the companion bundle/WebGL.
  useEffect(() => {
    if (!config || config.spiderEnabled === false) return;
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => setCompanionReady(true));
    });
    return () => {
      cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
    };
  }, [Boolean(config && config.spiderEnabled !== false)]);

  return (
    <div className="w-full h-full flex flex-col bg-[var(--sa-bg)] text-[var(--sa-text)] overflow-hidden">
      <Titlebar />
      <UpdateBanner />
      {!config ? (
        bootError ? (
          <BootErrorScreen message={bootError} />
        ) : (
          <PanelLoadingFallback label="Starting Otto..." />
        )
      ) : viewMode === 'code' ? (
        <PanelErrorBoundary name="Code IDE">
          <Suspense fallback={<PanelLoadingFallback />}>
            <CodeIdeView />
          </Suspense>
        </PanelErrorBoundary>
      ) : (
        <DockLayout renderPanel={renderPanelById} />
      )}
      <ApprovalModal />
      <AppNoticeToast />
      <ExternalLinkGuard />
      <Suspense fallback={null}>
        {commandPaletteOpen && <CommandPalette />}
        {onboardingOpen && <OnboardingWizard />}
        {companionReady && config && config.spiderEnabled !== false && <Companion mascot={config.mascot} />}
        {settingsOpen && <SettingsModal />}
        {docsOpen && <DocsModal />}
        {collabModalOpen && <CollabModal />}
      </Suspense>
    </div>
  );
};

/** Otto's own spider, or the animal picked in Settings. Without 3D graphics it is always the spider. */
const Companion: React.FC<{ mascot?: string }> = ({ mascot }) => {
  const animal = animalOf(mascot);
  const [failed, setFailed] = useState(false);
  return animal && !failed ? <CompanionOverlay animal={animal.id} onFail={() => setFailed(true)} /> : <RoamSpiderOverlay />;
};

export const App: React.FC = () => {
  const windowMode = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    const mode = params.get('mode');
    const detached = params.get('detached') as PanelId | null;
    if (mode === 'voice-hud') return { type: 'voice-hud' as const };
    if (detached && PANEL_CATALOG[detached]) return { type: 'detached' as const, panelId: detached };
    return { type: 'main' as const };
  }, []);

  if (!hasElectronBridge()) {
    return (
      <div className="w-full h-full flex items-center justify-center bg-[#0b0e14] text-slate-200 p-6">
        <div className="max-w-md text-center space-y-2 rounded-2xl bg-[#111622] border border-slate-800 p-6">
          <h1 className="text-base font-semibold text-white">Otto Desktop Runtime Required</h1>
          <p className="text-xs text-slate-400">
            Otto needs its desktop app to run. Start it with{' '}
            <code className="font-mono text-slate-300">npm run dev</code> or{' '}
            <code className="font-mono text-slate-300">npm run start</code> so the terminal, Ollama
            connection, Ctrl+Shift+Space voice, MCP plugins and floating windows are available.
          </p>
        </div>
      </div>
    );
  }

  return (
    <AppProvider>
      {windowMode.type === 'voice-hud' ? (
        <Suspense fallback={<PanelLoadingFallback />}>
          <VoiceHud />
        </Suspense>
      ) : windowMode.type === 'detached' ? (
        <DetachedWindowShell panelId={windowMode.panelId} />
      ) : (
        <MainWorkspaceRouter />
      )}
    </AppProvider>
  );
};

export default App;
