import React, { useEffect, useState } from 'react';
import { Download, ExternalLink, Loader2, RefreshCw, X } from 'lucide-react';
import type { UpdateState } from '../../shared/types';
import { getApi, hasElectronBridge } from '../lib/ipc';

const LEGACY_DISMISS_KEY = 'otto.legacyInstallDismissed';
const DISMISSED_COMMIT_KEY = 'otto.updateDismissedCommit';

/** A thin strip under the title bar: GitHub branch updates, downloading/installing progress, restart, or legacy install cleanup. */
export const UpdateBanner: React.FC = () => {
  const [state, setState] = useState<UpdateState | null>(null);
  const [hidden, setHidden] = useState(false);
  const [dismissedCommit, setDismissedCommit] = useState(() => localStorage.getItem(DISMISSED_COMMIT_KEY) || '');
  const [legacyDismissed, setLegacyDismissed] = useState(() => localStorage.getItem(LEGACY_DISMISS_KEY) === '1');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');

  useEffect(() => {
    if (!hasElectronBridge()) return;
    const api = getApi();
    if (!api.updaterState) return;
    api.updaterState().then(setState).catch(() => null);
    return api.onUpdaterState(setState);
  }, []);

  if (!state || hidden) return null;
  const api = getApi();

  if (state.status === 'ready') {
    return (
      <div className="flex items-center gap-2 px-3 py-1 text-xs bg-sky-500/10 border-b border-sky-500/30 text-sky-200">
        <Download size={13} />
        <span className="flex-1">
          Otto {state.version || state.latestCommit || ''} is ready. Restart to update (your chats stay as they are).
        </span>
        <button className="px-2 py-0.5 rounded bg-sky-500/80 hover:bg-sky-500 text-white" onClick={() => void api.updaterInstall()}>
          Restart now
        </button>
        <button className="opacity-60 hover:opacity-100" title="Later (it installs when you quit)" onClick={() => setHidden(true)}>
          <X size={13} />
        </button>
      </div>
    );
  }

  if (state.status === 'updating' || state.status === 'downloading') {
    const label =
      state.progressText ||
      (typeof state.percent === 'number' ? `Downloading Otto update… ${state.percent}%` : 'Updating Otto…');
    return (
      <div className="flex items-center gap-2 px-3 py-1 text-xs bg-sky-500/10 border-b border-sky-500/30 text-sky-200">
        <Loader2 size={13} className="animate-spin shrink-0" />
        <span className="flex-1 truncate">{label}</span>
      </div>
    );
  }

  if (state.status === 'available' && (!state.latestCommit || dismissedCommit !== state.latestCommit)) {
    const count = state.aheadBy || 1;
    const branch = state.branch || 'master';
    const summary = state.latestCommitMessage ? ` — “${state.latestCommitMessage.slice(0, 72)}”` : '';
    const dismissCommit = () => {
      if (state.latestCommit) {
        localStorage.setItem(DISMISSED_COMMIT_KEY, state.latestCommit);
        setDismissedCommit(state.latestCommit);
      } else {
        setHidden(true);
      }
    };
    return (
      <div className="flex items-center gap-2 px-3 py-1 text-xs bg-emerald-500/10 border-b border-emerald-500/30 text-emerald-200">
        <RefreshCw size={13} className="shrink-0" />
        <span className="flex-1 truncate">
          {note ||
            `Update available: ${count} new ${count === 1 ? 'commit' : 'commits'} on GitHub (${branch})${summary}`}
        </span>
        <button
          disabled={busy}
          className="px-2 py-0.5 rounded bg-emerald-500/80 hover:bg-emerald-500 text-black font-medium disabled:opacity-50 inline-flex items-center gap-1 shrink-0"
          onClick={async () => {
            setBusy(true);
            setNote('');
            const res = await api.updaterApply().catch((e) => ({ ok: false, error: String(e) }));
            setBusy(false);
            if (!res.ok && res.error) setNote(res.error);
          }}
        >
          {state.canAutoApply ? (
            busy ? 'Updating…' : 'Update now'
          ) : (
            <>
              View on GitHub <ExternalLink size={11} />
            </>
          )}
        </button>
        <button className="opacity-60 hover:opacity-100" title="Dismiss until a newer commit lands" onClick={dismissCommit}>
          <X size={13} />
        </button>
      </div>
    );
  }

  if (state.legacyInstall && !legacyDismissed) {
    const dismiss = () => {
      localStorage.setItem(LEGACY_DISMISS_KEY, '1');
      setLegacyDismissed(true);
    };
    return (
      <div className="flex items-center gap-2 px-3 py-1 text-xs bg-amber-500/10 border-b border-amber-500/30 text-amber-200">
        <span className="flex-1">
          {note ||
            `An older Otto is still installed for all users (${state.legacyInstall}), so Windows search shows two. Remove it? Windows asks for permission once; updates won't after that.`}
        </span>
        <button
          disabled={busy}
          className="px-2 py-0.5 rounded bg-amber-500/80 hover:bg-amber-500 text-black disabled:opacity-50"
          onClick={async () => {
            setBusy(true);
            const res = await api.updaterRemoveLegacy().catch((e) => ({ ok: false, error: String(e) }));
            setBusy(false);
            if (res.ok) dismiss();
            else setNote(res.error || 'Could not remove the old copy.');
          }}
        >
          {busy ? 'Removing…' : 'Remove old copy'}
        </button>
        <button className="opacity-60 hover:opacity-100" title="Keep both" onClick={dismiss}>
          <X size={13} />
        </button>
      </div>
    );
  }
  return null;
};
