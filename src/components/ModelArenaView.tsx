import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  FlaskConical,
  Loader2,
  Play,
  Square,
  Trophy,
  Wrench,
  XCircle,
} from 'lucide-react';
import {
  ARENA_PRESETS,
  type ArenaPresetId,
  type ArenaProgressEvent,
} from '../../shared/modelArena';
import { useApp } from '../context/AppContext';
import { getApi } from '../lib/ipc';

interface Props {
  onSelectModel: (model: string) => void;
}

export const ModelArenaView: React.FC<Props> = ({ onSelectModel }) => {
  const { ollamaStatus, config } = useApp();
  const api = getApi();

  const chatModels = useMemo(
    () => ollamaStatus.installedModels.filter((m) => !/embed/i.test(m.name)),
    [ollamaStatus.installedModels]
  );

  const [selectedModels, setSelectedModels] = useState<string[]>(() =>
    chatModels.slice(0, Math.min(3, chatModels.length)).map((m) => m.name)
  );
  const [presetId, setPresetId] = useState<ArenaPresetId>('coding');
  const [customPrompt, setCustomPrompt] = useState('');
  const [enableThinking, setEnableThinking] = useState(false);
  const [includeToolsInCustom, setIncludeToolsInCustom] = useState(false);
  const [runState, setRunState] = useState<ArenaProgressEvent | null>(null);
  const [busy, setBusy] = useState(false);
  const [winnerModel, setWinnerModel] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Sync default selection once models load
  useEffect(() => {
    setSelectedModels((prev) => {
      const valid = prev.filter((name) => chatModels.some((m) => m.name === name));
      if (valid.length > 0) return valid;
      return chatModels.slice(0, Math.min(3, chatModels.length)).map((m) => m.name);
    });
  }, [chatModels]);

  useEffect(() => {
    const unsub = api.onArenaProgress((ev) => {
      setRunState(ev);
      if (ev.status !== 'running') setBusy(false);
    });
    return () => unsub();
  }, [api]);

  const toggleModel = (name: string) => {
    setSelectedModels((prev) => {
      if (prev.includes(name)) return prev.filter((m) => m !== name);
      if (prev.length >= 4) return [...prev.slice(1), name];
      return [...prev, name];
    });
  };

  const activePreset = ARENA_PRESETS.find((p) => p.id === presetId) || ARENA_PRESETS[0];

  const handleRun = async () => {
    if (busy || selectedModels.length === 0) return;
    setErrorMsg(null);
    setWinnerModel(null);
    setBusy(true);
    try {
      const res = await api.arenaRun({
        models: selectedModels,
        presetId,
        customPrompt: presetId === 'custom' ? customPrompt : undefined,
        enableThinking,
        includeToolsInCustom,
        numCtx: Math.min(config?.numCtx || 8192, 8192),
      });
      setRunState(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleStop = () => {
    void api.arenaAbort();
  };

  const handlePickWinner = async (model: string) => {
    setWinnerModel(model);
    await api.arenaPickWinner(model, presetId).catch(() => {});
  };

  return (
    <div className="space-y-4">
      {/* Setup Card */}
      <div className="rounded-xl bg-[#121826] border border-slate-800/90 p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
              <FlaskConical className="w-3.5 h-3.5 text-cyan-400" />
              Compare models on the same prompt, one after the other
            </h3>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Compare up to 4 installed models head-to-head. Otto unloads VRAM cleanly between each model for fair tok/s &amp; quality numbers.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setEnableThinking((v) => !v)}
              aria-pressed={enableThinking}
              className={`px-2 py-1 rounded-lg border text-[11px] transition ${
                enableThinking
                  ? 'bg-orange-500/15 border-orange-500/40 text-orange-200'
                  : 'bg-zinc-900 border-zinc-700 text-zinc-400'
              }`}
              title="Enable thinking/reasoning traces during the Arena run"
            >
              Thinking: {enableThinking ? 'ON' : 'OFF'}
            </button>
            {busy ? (
              <button
                type="button"
                onClick={handleStop}
                className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium flex items-center gap-1.5 transition"
              >
                <Square className="w-3 h-3 fill-current" />
                Stop Arena
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleRun()}
                disabled={
                  !ollamaStatus.online ||
                  selectedModels.length === 0 ||
                  (presetId === 'custom' && !customPrompt.trim())
                }
                className="px-3.5 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-semibold flex items-center gap-1.5 transition"
              >
                <Play className="w-3 h-3 fill-current" />
                Run Arena ({selectedModels.length})
              </button>
            )}
          </div>
        </div>

        {/* Model Selector Pills */}
        {chatModels.length === 0 ? (
          <div className="text-xs text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2">
            Install at least one chat/coding model in the Catalog tab to run Arena benchmarks.
          </div>
        ) : (
          <div className="space-y-1.5">
            <div className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold">
              Select 1–4 Installed Models ({selectedModels.length} selected)
            </div>
            <div className="flex flex-wrap gap-1.5">
              {chatModels.map((m) => {
                const picked = selectedModels.includes(m.name);
                const gb = (m.size / 1024 ** 3).toFixed(1);
                return (
                  <button
                    key={m.name}
                    type="button"
                    disabled={busy}
                    onClick={() => toggleModel(m.name)}
                    className={`px-2.5 py-1 rounded-lg border text-xs font-mono flex items-center gap-1.5 transition ${
                      picked
                        ? 'bg-cyan-500/15 border-cyan-500/50 text-cyan-100'
                        : 'bg-[#0b0f18] border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                    }`}
                  >
                    {picked && <Check className="w-3 h-3 text-cyan-400" />}
                    <span>{m.name}</span>
                    <span className="text-[10px] opacity-65">{gb}GB</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Benchmark Suite Selector */}
        <div className="space-y-1.5">
          <div className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold">
            Benchmark Suite
          </div>
          <div className="grid grid-cols-2 @lg:grid-cols-5 gap-1.5">
            {ARENA_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                disabled={busy}
                onClick={() => setPresetId(p.id)}
                className={`p-2 rounded-lg border text-left transition ${
                  presetId === p.id
                    ? 'bg-indigo-500/15 border-indigo-500/50 text-indigo-100'
                    : 'bg-[#0b0f18] border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                }`}
              >
                <div className="text-xs font-medium">{p.label}</div>
                <div className="text-[10px] opacity-70 truncate">{p.tagline}</div>
              </button>
            ))}
          </div>

          {presetId === 'custom' ? (
            <div className="space-y-1.5 pt-1">
              <textarea
                aria-label="Your own test prompt"
                rows={3}
                value={customPrompt}
                onChange={(e) => setCustomPrompt(e.target.value)}
                disabled={busy}
                placeholder="Type any coding, reasoning, or writing prompt to test across all selected models..."
                className="w-full px-3 py-2 rounded-lg bg-[#0b0f18] border border-slate-800 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500 resize-y"
              />
              <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-400 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeToolsInCustom}
                  onChange={(e) => setIncludeToolsInCustom(e.target.checked)}
                  disabled={busy}
                />
                Include mock agent tool schemas (read_file, search_files, run_shell)
              </label>
            </div>
          ) : (
            <div className="rounded-lg bg-[#0b0f18] border border-slate-800/80 px-3 py-2 text-[11px] text-slate-300 space-y-1">
              <div>
                <span className="text-slate-500 uppercase text-[10px] mr-1.5">Prompt:</span>
                {activePreset.prompt}
              </div>
              <div className="text-[10px] text-cyan-300/80">
                Auto-check: {activePreset.checkHint}
              </div>
            </div>
          )}
        </div>

        {errorMsg && (
          <div className="text-xs text-rose-300 bg-rose-500/10 border border-rose-500/35 rounded-lg px-3 py-2">
            {errorMsg}
          </div>
        )}
      </div>

      {/* Scorecard Table */}
      {runState && (
        <div className="rounded-xl bg-[#121826] border border-slate-800/90 overflow-hidden">
          <div className="px-3.5 py-2 border-b border-slate-800 flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-200 flex items-center gap-2">
              {runState.status === 'running' ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 text-cyan-400 animate-spin" />
                  Benchmarking {runState.activeIndex + 1} of {runState.total}:{' '}
                  <span className="font-mono text-cyan-300">
                    {runState.results[runState.activeIndex]?.model}
                  </span>
                </>
              ) : (
                <>
                  <Trophy className="w-3.5 h-3.5 text-amber-400" />
                  Arena Scorecard ({runState.results.length} models)
                </>
              )}
            </span>
            {winnerModel && (
              <span className="text-[11px] text-emerald-300">
                Winner saved to Otto routing: <span className="font-mono">{winnerModel}</span>
              </span>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#0b0f18] text-[10px] uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-3 py-2">Model</th>
                  <th className="px-3 py-2">Speed</th>
                  <th className="px-3 py-2">TTFT</th>
                  <th className="px-3 py-2">Load</th>
                  <th className="px-3 py-2">VRAM / GPU</th>
                  <th className="px-3 py-2">Auto Check</th>
                  <th className="px-3 py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {runState.results.map((r) => {
                  const isWinner = winnerModel === r.model;
                  return (
                    <tr key={r.model} className={isWinner ? 'bg-amber-500/8' : ''}>
                      <td className="px-3 py-2 font-mono text-slate-100 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          {r.status === 'running' && (
                            <Loader2 className="w-3 h-3 text-cyan-400 animate-spin" />
                          )}
                          <span>{r.model}</span>
                        </div>
                      </td>
                      <td className="px-3 py-2 font-mono text-emerald-300 whitespace-nowrap">
                        {r.tokensPerSec ? `${r.tokensPerSec} tok/s` : '—'}
                      </td>
                      <td className="px-3 py-2 font-mono text-slate-300 whitespace-nowrap">
                        {r.ttftMs ? `${(r.ttftMs / 1000).toFixed(2)}s` : '—'}
                      </td>
                      <td className="px-3 py-2 font-mono text-slate-400 whitespace-nowrap">
                        {r.loadDurationMs !== undefined
                          ? `${(r.loadDurationMs / 1000).toFixed(2)}s`
                          : '—'}
                      </td>
                      <td className="px-3 py-2 font-mono text-slate-300 whitespace-nowrap">
                        {r.vramGB !== undefined
                          ? `${r.vramGB} GB${r.gpuPercent !== undefined ? ` (${r.gpuPercent}% GPU)` : ''}`
                          : '—'}
                      </td>
                      <td className="px-3 py-2">
                        {r.status === 'error' ? (
                          <span className="text-rose-400 text-[11px]">{r.error}</span>
                        ) : r.checkPassed === true ? (
                          <span className="inline-flex items-center gap-1 text-emerald-300 text-[11px]">
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                            {r.checkNote}
                          </span>
                        ) : r.checkPassed === false ? (
                          <span className="inline-flex items-center gap-1 text-rose-300 text-[11px]">
                            <XCircle className="w-3.5 h-3.5 shrink-0" />
                            {r.checkNote}
                          </span>
                        ) : (
                          <span className="text-slate-500 text-[11px]">
                            {r.checkNote || r.status}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-right whitespace-nowrap">
                        {r.status === 'done' && (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => void handlePickWinner(r.model)}
                              className={`px-2 py-0.5 rounded text-[11px] border transition inline-flex items-center gap-1 ${
                                isWinner
                                  ? 'bg-amber-500/20 border-amber-400/50 text-amber-200'
                                  : 'bg-zinc-900 border-zinc-700 text-zinc-300 hover:border-amber-500/50 hover:text-amber-200'
                              }`}
                              title="Mark this model as the winner (saves to Otto's routing matrix)"
                            >
                              <Trophy className="w-3 h-3" />
                              {isWinner ? 'Winner' : 'Vote'}
                            </button>
                            <button
                              type="button"
                              onClick={() => onSelectModel(r.model)}
                              className="px-2 py-0.5 rounded bg-indigo-600 hover:bg-indigo-500 text-white text-[11px]"
                            >
                              Use
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Side-by-Side Answers */}
      {runState && (
        <div
          className={`grid gap-2.5 ${
            runState.results.length === 1 ? 'grid-cols-1' : 'grid-cols-1 @4xl:grid-cols-2'
          }`}
        >
          {runState.results.map((r) => (
            <div
              key={r.model}
              className={`rounded-xl border p-3 flex flex-col gap-2 bg-[#121826] ${
                winnerModel === r.model
                  ? 'border-amber-400/60 ring-1 ring-amber-400/25'
                  : 'border-slate-800/90'
              }`}
            >
              <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-slate-800/80">
                <span className="font-mono text-xs font-semibold text-white truncate">
                  {r.model}
                </span>
                <span className="text-[10px] font-mono text-slate-400 shrink-0">
                  {r.tokensPerSec ? `${r.tokensPerSec} tok/s` : r.status}
                  {r.evalCount ? ` · ${r.evalCount} tok` : ''}
                </span>
              </div>

              {r.toolCalls.length > 0 && (
                <div className="space-y-1">
                  {r.toolCalls.map((tc, idx) => (
                    <div
                      key={`${tc.name}-${idx}`}
                      className="rounded-lg bg-emerald-500/10 border border-emerald-500/30 px-2.5 py-1.5 text-[11px] font-mono text-emerald-200 flex items-start gap-1.5"
                    >
                      <Wrench className="w-3 h-3 mt-0.5 shrink-0 text-emerald-400" />
                      <span className="break-all">
                        {tc.name}({JSON.stringify(tc.arguments)})
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {r.thinking && (
                <details className="rounded-lg bg-[#0b0f18] border border-slate-800/80 px-2.5 py-1.5 text-[11px] text-slate-400">
                  <summary className="cursor-pointer select-none text-[10px] uppercase tracking-wider text-orange-300/80">
                    Thinking trace ({r.thinking.length} chars)
                  </summary>
                  <pre className="mt-1.5 whitespace-pre-wrap break-words font-mono text-[10px] max-h-40 overflow-y-auto">
                    {r.thinking}
                  </pre>
                </details>
              )}

              <pre className="text-xs text-slate-200 whitespace-pre-wrap break-words font-sans leading-relaxed max-h-80 overflow-y-auto bg-[#0b0f18] rounded-lg p-2.5 border border-slate-800/70">
                {r.content ||
                  (r.status === 'running'
                    ? 'Generating...'
                    : r.status === 'pending'
                      ? 'Queued...'
                      : r.error || '(no text output)')}
              </pre>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
