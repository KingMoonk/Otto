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
import { useDialogA11y } from './dialogHelpers';
import { STARTER_MODELS, SAMPLE_TASK_PROMPT, isChatModel, recommendStarterModel } from '../../shared/starterModels';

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
    sendChatMessage,
    pickWorkspaceForActiveSession,
    pendingApproval,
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

  const finishRef = useRef<() => void>(() => {});
  useDialogA11y(isOpen && !pendingApproval, dialogRef, () => finishRef.current());

  if (!onboardingOpen || !config) return null;

  const finish = async (mode: 'chat' | 'code', sample = false) => {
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
    if (sample) void sendChatMessage(SAMPLE_TASK_PROMPT, { strideMode: 'sprint' }).catch(() => null);
  };
  finishRef.current = () => {
    void finish('chat');
  };

  const useModel = (tag: string) => void updateConfig((c) => ({ ...c, activeModel: tag })).catch(() => null);
  const chatModels = ollamaStatus.installedModels.filter((m) => isChatModel(m.name));
  const recommended = recommendStarterModel(metrics?.vramTotalMB ?? 0);
  const activeInstalled = chatModels.some((m) => m.name === config?.activeModel);
  const canTrySample = ollamaStatus.online && activeInstalled && Boolean(config?.workspacePath);

  const handleStartOllama = async () => {
    if (startingOllama) return;
    setStartingOllama(true);
    setOllamaError(null);
    try {
      const res = await api.ollamaStart();
      await refreshOllama();
      if (!res.started) {
        setOllamaError(res.message || 'Could not start Ollama.');
      }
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
                    title bar.{' '}
                    <button
                      type="button"
                      className="underline text-rose-200 hover:text-white"
                      onClick={() => void api.openExternal('https://ollama.com/download').catch(() => {})}
                    >
                      Get Ollama
                    </button>
                  </p>
                )}
              </div>
            </>
          )}

          {step === 2 && (
            <>
              <p className="text-zinc-400 leading-relaxed">
                Otto needs one model to think with. The marked one fits your graphics card; you can
                add others later in Models.
              </p>

              <div className="space-y-2">
                {STARTER_MODELS.map((m) => {
                  const installedAs = ollamaStatus.installedModels.find((im) =>
                    im.name.toLowerCase().startsWith(m.tag.toLowerCase())
                  )?.name;
                  const installed = Boolean(installedAs);
                  const inUse = installed && config.activeModel === installedAs;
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
                          {m.title} <span className="text-zinc-500 font-normal">({m.sizeGB} GB)</span>
                          {m.tag === recommended.tag && (
                            <span className="px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30 text-[10px] font-normal">
                              Best fit for your PC
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-zinc-500 mt-0.5">{m.desc}</div>
                        {prog && !prog.done && (
                          <div className="text-[11px] font-mono text-emerald-300 mt-1">
                            {prog.status} {prog.percent !== undefined ? `${prog.percent}%` : ''}
                          </div>
                        )}
                      </div>
                      {inUse ? (
                        <span className="px-2.5 py-1 rounded-md bg-emerald-500/15 text-emerald-300 border border-emerald-500/35 shrink-0 flex items-center gap-1">
                          <Check className="w-3 h-3" /> In use
                        </span>
                      ) : installed ? (
                        <button
                          type="button"
                          onClick={() => useModel(installedAs!)}
                          className="px-2.5 py-1 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-100 shrink-0"
                        >
                          Use this
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() =>
                            void startModelPull(m.tag)
                              .then((r) => {
                                // First model on this PC: start using it straight away.
                                if (r.ok && !activeInstalled) useModel(m.tag);
                              })
                              .catch(() => {})
                          }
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
              {chatModels.some((im) => !STARTER_MODELS.some((m) => im.name.startsWith(m.tag))) && (
                <label className="block space-y-1">
                  <span className="text-zinc-400">Or use one you already have</span>
                  <select
                    value={activeInstalled ? config.activeModel : ''}
                    onChange={(e) => e.target.value && useModel(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-lg bg-[#0b0d12] border border-zinc-700 text-zinc-100"
                  >
                    <option value="">Choose a model…</option>
                    {chatModels.map((im) => (
                      <option key={im.name} value={im.name}>
                        {im.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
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
                  onClick={() => void pickWorkspaceForActiveSession().catch(() => {})}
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
                disabled={finishing || !canTrySample}
                onClick={() => void finish('chat', true)}
                title={
                  canTrySample
                    ? 'Otto builds a small to-do page in your project folder so you can see how it works'
                    : 'Needs Ollama running, a model in use, and a project folder'
                }
                className="px-3 py-1.5 rounded-lg bg-sky-600/80 hover:bg-sky-500 disabled:opacity-40 text-white text-xs font-medium flex items-center gap-1.5"
              >
                <Play className="w-3.5 h-3.5" />
                Try a sample task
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
