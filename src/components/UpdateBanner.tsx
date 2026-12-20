import React, { useEffect, useState } from 'react';
import { Download, X } from 'lucide-react';
import type { UpdateState } from '../../shared/types';
import { getApi, hasElectronBridge } from '../lib/ipc';

const LEGACY_DISMISS_KEY = 'otto.legacyInstallDismissed';

/** A thin strip under the title bar: "update ready, restart", or "remove the old all-users copy". */
export const UpdateBanner: React.FC = () => {
  const [state, setState] = useState<UpdateState | null>(null);
  const [hidden, setHidden] = useState(false);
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
        <span className="flex-1">Otto {state.version} is ready. Restart to update (your chats stay as they are).</span>
        <button className="px-2 py-0.5 rounded bg-sky-500/80 hover:bg-sky-500 text-white" onClick={() => void api.updaterInstall()}>
          Restart now
        </button>
        <button className="opacity-60 hover:opacity-100" title="Later (it installs when you quit)" onClick={() => setHidden(true)}>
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
