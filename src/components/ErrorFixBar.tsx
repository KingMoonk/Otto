import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Loader2 } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { getApi } from '../lib/ipc';
import { explainError, FIX_LABELS, pickSmallerModel, type ErrorFix } from '../../shared/errorHelp';

/**
 * A failed turn in plain words, with one-click fixes. Rendered only on error replies, so its context
 * subscription does not touch the other (memoized) bubbles.
 */
export default function ErrorFixBar({
  raw,
  onRetry,
  onNewChat,
  compact = false,
}: {
  raw: string;
  onRetry?: () => void;
  onNewChat?: () => void | Promise<void>;
  compact?: boolean;
}) {
  const { config, updateConfig, focusPanel, setViewMode, createNewSession, refreshOllama } = useApp();
  const [busy, setBusy] = useState<ErrorFix | null>(null);
  const [note, setNote] = useState('');
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const help = explainError(raw);
  const api = getApi();
  const openModelsPanel = () => {
    setViewMode('chat');
    focusPanel('models');
  };

  const run = async (fix: ErrorFix) => {
    setBusy(fix);
    setNote('');
    try {
      if (fix === 'retry') onRetry?.();
      else if (fix === 'free_and_retry') {
        if (config?.activeModel) await api.ollamaUnload(config.activeModel).catch(() => null);
        if (mountedRef.current) onRetry?.();
      } else if (fix === 'start_ollama') {
        const r = await api.ollamaStart();
        await refreshOllama().catch(() => {});
        if (!mountedRef.current) return;
        if (r.started) onRetry?.();
        else setNote(r.message || 'Ollama could not be started. Is it installed? Get it from ollama.com.');
      } else if (fix === 'smaller_model') {
        const status = await api.ollamaStatus();
        if (!mountedRef.current) return;
        const next = pickSmallerModel(config?.activeModel || '', status.installedModels);
        if (!next) {
          setNote('No smaller model is installed. Open Models to download one.');
          openModelsPanel();
        } else {
          await updateConfig((prev) => ({ ...prev, activeModel: next }));
          if (!mountedRef.current) return;
          setNote(`Switched to ${next}.`);
          onRetry?.();
        }
      } else if (fix === 'pull_model' && help.model) {
        setNote(`Downloading ${help.model}… (progress is in Models)`);
        openModelsPanel();
        const r = await api.ollamaPull(help.model);
        // Only update state / auto-retry if this ErrorFixBar is still mounted (e.g. not unmounted by switching Code -> Chat).
        if (!mountedRef.current) return;
        setNote(r.ok ? `${help.model} is ready.` : `Download failed: ${r.error || 'unknown error'}`);
        if (r.ok) onRetry?.();
      } else if (fix === 'pick_model') openModelsPanel();
      else if (fix === 'new_chat') {
        if (onNewChat) await onNewChat();
        else await createNewSession();
      }
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  };

  const fixes = help.fixes.filter((f) => (f === 'retry' || f === 'free_and_retry' ? Boolean(onRetry) : true));
  return (
    <div className={`rounded-xl border border-amber-500/35 bg-amber-500/[0.07] ${compact ? 'p-2 text-[11px]' : 'p-3 text-xs'} space-y-2`} role="alert">
      <div className="flex items-start gap-2">
        <AlertTriangle className="w-4 h-4 shrink-0 text-amber-300 mt-0.5" />
        <div className="space-y-1 min-w-0">
          <div className="font-semibold text-amber-100">{help.title}</div>
          <div className="text-zinc-300 leading-relaxed">{help.detail}</div>
          {help.kind !== 'unknown' && (
            <details className="text-[10px] text-zinc-500">
              <summary className="cursor-pointer select-none">Error details</summary>
              <code className="break-all">{raw}</code>
            </details>
          )}
        </div>
      </div>
      {fixes.length > 0 && (
        <div className="flex flex-wrap gap-1.5 pl-6">
          {fixes.map((f) => (
            <button
              key={f}
              type="button"
              disabled={busy !== null}
              onClick={() => void run(f)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-white/5 border border-white/15 text-zinc-100 hover:bg-white/10 disabled:opacity-50 transition"
            >
              {busy === f && <Loader2 className="w-3 h-3 animate-spin" />}
              {f === 'pull_model' && help.model ? `Download ${help.model}` : FIX_LABELS[f]}
            </button>
          ))}
        </div>
      )}
      {note && <div className="pl-6 text-[11px] text-zinc-400">{note}</div>}
    </div>
  );
}
