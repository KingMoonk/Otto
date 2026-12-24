import React, { useEffect, useState } from 'react';
import { errorText } from '../../shared/errorHelp';
import { useApp } from '../context/AppContext';
import { getApi } from '../lib/ipc';

/** Says that Ollama is not running, with a button that starts it. Nothing while it runs or a cloud model is in use. */
export const OllamaOfflineBar: React.FC = () => {
  const { config, ollamaStatus, refreshOllama } = useApp();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (ollamaStatus.online) setError(null);
  }, [ollamaStatus.online]);
  if (ollamaStatus.online || (config?.cloud.enabled && config?.cloud.hasApiKey)) return null;

  const start = async () => {
    setStarting(true);
    setError(null);
    try {
      const res = await getApi().ollamaStart();
      if (res.started) await refreshOllama();
      else setError(res.message || 'Could not start Ollama.');
    } catch (err) {
      setError(errorText(err) || 'Could not start Ollama.');
    } finally {
      setStarting(false);
    }
  };

  const text = error || 'Ollama is offline — start it to chat locally with your installed models.';
  return (
    <div className="px-3 py-1.5 bg-amber-500/10 border-b border-amber-500/25 flex items-center justify-between gap-2 text-[11px] text-amber-200 shrink-0">
      <span className="truncate" title={text} role={error ? 'alert' : undefined}>
        {text}
      </span>
      <button
        type="button"
        disabled={starting}
        onClick={() => void start()}
        className="px-2 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-100 font-medium shrink-0 disabled:opacity-50 transition"
      >
        {starting ? 'Starting…' : 'Start Ollama'}
      </button>
    </div>
  );
};
