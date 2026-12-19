import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  Code2,
  Cpu,
  Download,
  FolderOpen,
  MessageSquare,
  Play,
  Sparkles,
  X,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { getApi } from '../lib/ipc';
import { useFocusTrap } from './CommandPalette';

export const OnboardingWizard: React.FC = () => {
  const {
    onboardingOpen,
    setOnboardingOpen,
    config,
    updateConfig,
    ollamaStatus,
    refreshOllama,
    metrics,
    pullProgress,
    startModelPull,
    setViewMode,
  } = useApp();
  const api = getApi();

  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [nameInput, setNameInput] = useState(config?.assistantName || 'Otto');
  const [nickInput, setNickInput] = useState(config?.assistantNickname || 'Otto');
  const [startingOllama, setStartingOllama] = useState(false);
  const [ollamaError, setOllamaError] = useState<string | null>(null);
  const [finishing, setFinishing] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const isOpen = onboardingOpen && Boolean(config);

  // The wizard mounts before config has loaded, so the name fields used to start as "Otto" and
  // reopening it later (Command Palette) would overwrite a renamed assistant and resume on the last
  // step. Re-seed from the live config every time it opens.
  useEffect(() => {
    if (!isOpen) return;
    setStep(1);
    setNameInput(config?.assistantName || 'Otto');
    setNickInput(config?.assistantNickname || 'Otto');
    setOllamaError(null);
    const t = setTimeout(() => dialogRef.current?.focus(), 0);
    return () => clearTimeout(t);
    // Only on open; later config edits shouldn't clobber what the user is typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  useFocusTrap(dialogRef, isOpen);

  if (!onboardingOpen || !config) return null;

  const finish = async (mode: 'chat' | 'code') => {
    if (finishing) return;
    setFinishing(true);
    try {
      await updateConfig((c) => ({
        ...c,
        assistantName: nameInput.trim() || c.assistantName || 'Otto',
        assistantNickname:
          nickInput.trim() || nameInput.trim().split(/\s+/)[0] || c.assistantNickname || 'Otto',
        onboardingCompleted: true,
      }));
    } catch (err) {
      console.error('[Otto] Failed to save onboarding settings:', err);
    } finally {
      setFinishing(false);
    }
    setViewMode(mode);
    setOnboardingOpen(false);
  };

  const handleStartOllama = async () => {
    setStartingOllama(true);
    setOllamaError(null);
    try {
      await api.ollamaStart();
      await refreshOllama();
    } catch (err) {
      setOllamaError(err instanceof Error ? err.message : String(err));
    } finally {
      setStartingOllama(false);
    }
  };

  const gpuLabel = !metrics
    ? 'Detecting...'
    : metrics.gpuName && metrics.vramTotalMB > 0
      ? `${metrics.gpuName} (${(metrics.vramTotalMB / 1024).toFixed(1)} GB)`
      : 'No dedicated GPU detected (CPU mode)';

  return (
    <div
      className="fixed inset-0 z-[130] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          void finish('chat');
        }
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="onboarding-title"
        tabIndex={-1}
        className="w-full max-w-lg max-h-[calc(100vh-2rem)] flex flex-col rounded-2xl bg-[#10131a] border border-zinc-800 shadow-2xl overflow-hidden focus:outline-none"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-zinc-800 bg-[#0c0e13] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-lg bg-zinc-800 border border-zinc-700 flex items-center justify-center">
              <Sparkles className="w-4 h-4 text-zinc-200" />
            </div>
            <div>
              <h2 id="onboarding-title" className="text-sm font-semibold text-zinc-100">
                Welcome to Otto
              </h2>
              <p className="text-[11px] text-zinc-500">
                Step {step} of 3 — {step === 1 ? 'Check your setup' : step === 2 ? 'Pick a model' : 'Name & project'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void finish('chat')}
            className="p-1 rounded hover:bg-zinc-800 text-zinc-500 hover:text-zinc-200"
            title="Skip setup (Esc)"
            aria-label="Skip setup"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4 text-xs overflow-y-auto min-h-0">
          <div className="flex gap-1" aria-hidden="true">
            {[1, 2, 3].map((n) => (
              <div
                key={n}
                className={`h-1 flex-1 rounded-full transition-colors ${
                  n <= step ? 'bg-[var(--sa-accent)]' : 'bg-zinc-800'
                }`}
              />
            ))}
          </div>
          {step === 1 && (
            <>
              <p className="text-zinc-400 leading-relaxed">
                Otto runs locally on your own computer through Ollama — your code and chats stay on
                this machine unless you turn on a cloud model.
              </p>

              <div className="rounded-xl bg-[#0b0d12] border border-zinc-800 p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-zinc-400 shrink-0">Detected GPU</span>
                  <span className="font-mono text-zinc-100 truncate" title={gpuLabel}>
                    {gpuLabel}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-zinc-400">System RAM</span>
                  <span className="font-mono text-zinc-100">
                    {metrics ? `${metrics.ramTotalGB} GB` : '—'}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-zinc-400">Ollama Engine</span>
                  {ollamaStatus.online ? (
                    <span className="text-emerald-400 font-medium flex items-center gap-1">
                      <Check className="w-3.5 h-3.5" /> Online v{ollamaStatus.version}
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleStartOllama()}
                      disabled={startingOllama}
                      className="px-2.5 py-1 rounded-md bg-zinc-200 hover:bg-white disabled:opacity-60 disabled:cursor-wait text-zinc-950 font-medium flex items-center gap-1"
                    >
                      <Play className="w-3 h-3 fill-current" />
                      {startingOllama ? 'Starting...' : ollamaError ? 'Retry' : 'Start Ollama'}
                    </button>
                  )}
                </div>
                {ollamaError && !ollamaStatus.online && (
                  <p role="alert" className="text-[11px] text-rose-300 leading-relaxed">
                    Couldn't start Ollama ({ollamaError}). Make sure Ollama is installed from
                    ollama.com, then try again — you can also finish setup and start it later from the
                    title bar.
                  </p>
                )}
              </div>
            </>
          )}

          {step === 2 && (
            <>
              <p className="text-zinc-400 leading-relaxed">
                Pick a starter local model tuned for 8GB VRAM. You already have{' '}
                <span className="text-zinc-200 font-medium">
                  {ollamaStatus.installedModels.length}
                </span>{' '}
                model(s) installed locally.
              </p>

              <div className="space-y-2">
                {[
                  {
                    tag: 'qwen3.5:4b',
                    title: 'Qwen 3.5 4B (3.3 GB)',
                    desc: 'Fast vision + tool calling — ideal for Ctrl+Space voice & rapid coding.',
                  },
                  {
                    tag: 'ministral-3:8b',
                    title: 'Ministral 3 8B (6.0 GB)',
                    desc: 'Edge-agentic 8B powerhouse with strong coding, vision & 256K context.',
                  },
                ].map((m) => {
                  const installed = ollamaStatus.installedModels.some((im) =>
                    im.name.toLowerCase().startsWith(m.tag.toLowerCase())
                  );
                  const prog = pullProgress[m.tag];
                  const pulling = Boolean(prog && !prog.done);
                  return (
                    <div
                      key={m.tag}
                      className="rounded-xl bg-[#0b0d12] border border-zinc-800 p-3 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="font-medium text-zinc-100 flex items-center gap-2">
                          <Cpu className="w-3.5 h-3.5 text-zinc-400" />
                          {m.title}
                        </div>
                        <div className="text-[11px] text-zinc-500 mt-0.5">{m.desc}</div>
                        {prog && !prog.done && (
                          <div className="text-[11px] font-mono text-emerald-300 mt-1">
                            {prog.status} {prog.percent !== undefined ? `${prog.percent}%` : ''}
                          </div>
                        )}
                      </div>
                      {installed ? (
                        <span className="px-2.5 py-1 rounded-md bg-emerald-500/15 text-emerald-300 border border-emerald-500/35 shrink-0 flex items-center gap-1">
                          <Check className="w-3 h-3" /> Installed
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void startModelPull(m.tag).catch(() => {})}
                          disabled={pulling || !ollamaStatus.online}
                          title={!ollamaStatus.online ? 'Start Ollama first (step 1)' : undefined}
                          className="px-2.5 py-1 rounded-md bg-zinc-200 hover:bg-white disabled:opacity-50 disabled:cursor-not-allowed text-zinc-950 font-medium shrink-0 flex items-center gap-1"
                        >
                          <Download className="w-3 h-3" /> {pulling ? 'Installing…' : 'Install'}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}

          {step === 3 && (
            <>
              <p className="text-zinc-400 leading-relaxed">
                Customize your persistent code guide (you can always double-click its name or ask it
                to rename itself later) and pick your working project folder.
              </p>

              <div className="grid grid-cols-2 gap-2.5">
                <label className="space-y-1 block">
                  <span className="text-zinc-400">Assistant Name</span>
                  <input
                    value={nameInput}
                    maxLength={40}
                    onChange={(e) => setNameInput(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-lg bg-[#0b0d12] border border-zinc-700 focus:border-[var(--sa-accent)] focus:outline-none text-zinc-100"
                  />
                </label>
                <label className="space-y-1 block">
                  <span className="text-zinc-400">Nickname</span>
                  <input
                    value={nickInput}
                    maxLength={20}
                    onChange={(e) => setNickInput(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-lg bg-[#0b0d12] border border-zinc-700 focus:border-[var(--sa-accent)] focus:outline-none text-zinc-100"
                  />
                </label>
              </div>

              <div className="rounded-xl bg-[#0b0d12] border border-zinc-800 p-3 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[10px] uppercase text-zinc-500">Default Project</div>
                  <div className="font-mono text-zinc-200 truncate" title={config.workspacePath}>
                    {config.workspacePath || 'No folder selected'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void api.pickWorkspaceFolder().catch(() => {})}
                  className="px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 flex items-center gap-1 shrink-0"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  Browse
                </button>
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-zinc-800 bg-[#0c0e13] flex items-center justify-between shrink-0">
          <button
            type="button"
            onClick={() => (step > 1 ? setStep((s) => (s - 1) as 1 | 2 | 3) : void finish('chat'))}
            className="px-3 py-1.5 rounded-lg text-xs text-zinc-400 hover:text-zinc-100 transition"
          >
            {step > 1 ? 'Back' : 'Skip'}
          </button>

          {step < 3 ? (
            <button
              type="button"
              onClick={() => setStep((s) => (s + 1) as 1 | 2 | 3)}
              className="px-4 py-1.5 rounded-lg bg-zinc-200 hover:bg-white text-zinc-950 text-xs font-semibold flex items-center gap-1.5 transition"
            >
              Continue
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          ) : (
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={finishing}
                onClick={() => void finish('chat')}
                className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-60 text-zinc-100 text-xs font-medium flex items-center gap-1.5"
              >
                <MessageSquare className="w-3.5 h-3.5" />
                Open Chat
              </button>
              <button
                type="button"
                disabled={finishing}
                onClick={() => void finish('code')}
                className="px-3.5 py-1.5 rounded-lg bg-zinc-200 hover:bg-white disabled:opacity-60 text-zinc-950 text-xs font-semibold flex items-center gap-1.5"
              >
                <Code2 className="w-3.5 h-3.5" />
                Open Code IDE
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
