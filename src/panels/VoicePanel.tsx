import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Download,
  Keyboard,
  Loader2,
  Mic,
  Radio,
  RefreshCw,
  Volume2,
  VolumeX,
  Zap,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { getApi } from '../lib/ipc';
import {
  speakViaWebSpeech,
  StreamingSpeechQueue,
  VoiceRecorder,
} from '../lib/voiceClient';
import { acceleratorError, DraftField, formatVoiceHotkey } from '../components/dialogHelpers';

type InstallTarget = 'whisper' | 'kokoro' | 'piper' | 'edge-tts';

export const VoicePanel: React.FC = () => {
  const { config, updateConfig, voiceCaps, refreshVoiceCaps, sendChatMessage, wakeWordState } = useApp();
  const api = getApi();

  const [listening, setListening] = useState(false);
  const [busyText, setBusyText] = useState('');
  const [level, setLevel] = useState(0);
  const [lastTranscript, setLastTranscript] = useState('');
  const [lastReply, setLastReply] = useState('');
  const [installing, setInstalling] = useState<InstallTarget | null>(null);
  const [installLog, setInstallLog] = useState('');
  const [installResult, setInstallResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [refreshingCaps, setRefreshingCaps] = useState(false);

  const recorderRef = useRef<VoiceRecorder | null>(null);
  const queueRef = useRef<StreamingSpeechQueue | null>(null);
  const streamingActiveRef = useRef(false);
  const mountedRef = useRef(true);
  // Read voice settings at speak time so mid-reply changes (rate, voice, mute) apply
  // and the TTS callback never holds a stale config snapshot.
  const configRef = useRef(config);
  configRef.current = config;

  useEffect(() => {
    mountedRef.current = true;
    const unsubLog = api.onVoiceInstallLog((chunk) => {
      setInstallLog((prev) => (prev + chunk).slice(-4000));
    });
    const unsubToken = api.onAgentToken(({ token }) => {
      if (streamingActiveRef.current) {
        setLastReply((prev) => prev + token);
        queueRef.current?.pushToken(token);
      }
    });
    return () => {
      mountedRef.current = false;
      unsubLog();
      unsubToken();
      // Leaving the panel must release the microphone and stop any queued speech.
      recorderRef.current?.stop(true);
      recorderRef.current = null;
      streamingActiveRef.current = false;
      queueRef.current?.cancel();
    };
  }, [api]);

  const speakSentence = useCallback(
    async (sentence: string) => {
      const v = configRef.current?.voice;
      if (!v?.autoSpeakResponses) return;
      if (v.ttsEngine === 'web-speech') {
        await speakViaWebSpeech(sentence, v.ttsRate, v.ttsPitch, v.ttsVoice || undefined);
      } else {
        await api.voiceSpeak(sentence, v.ttsVoice || undefined, v.ttsRate);
      }
    },
    [api]
  );

  const processWav = useCallback(
    async (wav: string) => {
      setBusyText('Transcribing audio...');
      try {
        const res = await api.voiceTranscribe(wav);
        if (!mountedRef.current) return;
        if (!res.text.trim()) {
          setBusyText('No speech captured. Try again a little closer to the mic.');
          return;
        }
        setLastTranscript(`${res.text}  (${res.engine}, ${res.latencyMs}ms)`);
        setLastReply('');
        setBusyText('Streaming Ollama -> Voice...');

        queueRef.current?.cancel();
        const queue = new StreamingSpeechQueue(speakSentence, () => {
          void api.voiceStopSpeaking();
          if ('speechSynthesis' in window) window.speechSynthesis.cancel();
        });
        queueRef.current = queue;
        streamingActiveRef.current = true;

        const msg = await sendChatMessage(res.text, { isVoice: true });
        streamingActiveRef.current = false;
        queue.flush();
        if (!mountedRef.current) return;
        setBusyText(
          msg ? `Completed via ${msg.model || configRef.current?.activeModel}` : 'Reply stopped.'
        );
      } catch (err) {
        streamingActiveRef.current = false;
        if (mountedRef.current) {
          setBusyText(`Error: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    },
    [api, sendChatMessage, speakSentence]
  );

  const toggleMic = async () => {
    if (listening) {
      setListening(false);
      setLevel(0);
      const wav = recorderRef.current?.stop(false);
      if (wav) void processWav(wav);
      else setBusyText('Recording too short. Hold the mic a bit longer.');
      return;
    }

    queueRef.current?.cancel();
    void api.voiceStopSpeaking();
    setListening(true);
    setBusyText('Listening... speak now');
    try {
      const rec = new VoiceRecorder();
      recorderRef.current = rec;
      await rec.start({
        vadThreshold: config?.voice.vadThreshold ?? 0.018,
        vadSilenceMs: config?.voice.vadSilenceMs ?? 1350,
        onLevel: setLevel,
        onAutoStop: (wav) => {
          setListening(false);
          setLevel(0);
          void processWav(wav);
        },
      });
    } catch (err) {
      setListening(false);
      setLevel(0);
      setBusyText(
        `Mic error: ${err instanceof Error ? err.message : String(err)}. Check Windows microphone permissions.`
      );
    }
  };

  const runInstall = async (target: InstallTarget) => {
    setInstalling(target);
    setInstallLog('');
    setInstallResult(null);
    const label = target === 'whisper' ? 'faster-whisper' : target;
    try {
      const res =
        target === 'whisper'
          ? await api.voiceInstallWhisper()
          : await api.voiceInstallNeuralTts(target);
      if (!mountedRef.current) return;
      setInstallResult(
        res.ok
          ? { ok: true, text: `${label} installed.` }
          : { ok: false, text: `${label} install failed: ${res.error || 'see log below'}` }
      );
      await refreshVoiceCaps();
    } catch (err) {
      if (mountedRef.current) {
        setInstallResult({
          ok: false,
          text: `${label} install failed: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    } finally {
      if (mountedRef.current) setInstalling(null);
    }
  };

  const handleRefreshCaps = async () => {
    setRefreshingCaps(true);
    try {
      await refreshVoiceCaps();
    } catch {
      // status cards simply keep their last values
    } finally {
      if (mountedRef.current) setRefreshingCaps(false);
    }
  };

  const handleTestVoice = () => {
    const v = config?.voice;
    if (!v) return;
    const line = 'Otto voice companion is online and ready.';
    if (v.ttsEngine === 'web-speech') {
      void speakViaWebSpeech(line, v.ttsRate, v.ttsPitch, v.ttsVoice || undefined);
    } else {
      void api.voiceSpeak(line, v.ttsVoice || undefined, v.ttsRate).catch((err: unknown) => {
        setBusyText(`Voice test failed: ${err instanceof Error ? err.message : String(err)}`);
      });
    }
  };

  if (!config) return null;

  return (
    <div className="@container flex-1 min-h-0 flex flex-col bg-[#0e131e] overflow-y-auto p-4 space-y-4">
      {/* Live Voice Companion Card */}
      <div className="rounded-2xl bg-gradient-to-br from-[#121a2d] via-[#101624] to-[#0d1720] border border-cyan-500/30 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Radio className="w-4 h-4 text-cyan-400" />
            <h2 className="text-sm font-semibold text-white">Real-Time Voice Pipeline</h2>
            <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
              {config.voice.hotkey}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              onClick={() => void api.toggleVoiceHud(true)}
              className="px-2.5 py-1 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-200 border border-cyan-500/35 text-xs font-medium transition"
            >
              Open Floating HUD
            </button>
            <button
              onClick={() => {
                queueRef.current?.cancel();
                void api.voiceStopSpeaking();
                if ('speechSynthesis' in window) window.speechSynthesis.cancel();
              }}
              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 transition"
              title="Stop speaking"
              aria-label="Stop speaking"
            >
              <VolumeX className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div className="flex items-center gap-4">
          <button
            onClick={() => void toggleMic()}
            aria-pressed={listening}
            aria-label={listening ? 'Stop recording and send' : 'Start voice recording'}
            title={listening ? 'Stop recording and send' : 'Start voice recording'}
            className={`w-14 h-14 rounded-full flex items-center justify-center shrink-0 transition shadow-lg ${
              listening
                ? 'bg-cyan-400 text-slate-950 shadow-cyan-500/40 scale-105'
                : 'bg-slate-800 hover:bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
            }`}
          >
            <Mic className="w-6 h-6" />
          </button>

          <div className="flex-1 min-w-0 space-y-1.5">
            <div className="flex items-center gap-2 min-w-0">
              <div className="flex-1 min-w-[60px] h-2 rounded-full bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-cyan-400 to-indigo-400 transition-all duration-75"
                  style={{ width: `${Math.round(Math.min(1, Math.max(0, level)) * 100)}%` }}
                />
              </div>
              <span
                role="status"
                className="text-[11px] text-slate-400 min-w-0 max-w-[60%] truncate"
                title={busyText || undefined}
              >
                {busyText || `Ready (press ${config.voice.hotkey} anywhere)`}
              </span>
            </div>
            {lastTranscript && (
              <div className="text-xs text-cyan-200 truncate">Heard: {lastTranscript}</div>
            )}
            {lastReply && (
              <div className="text-xs text-slate-300 line-clamp-2 bg-black/30 rounded-lg p-2 border border-slate-800">
                {lastReply}
              </div>
            )}
          </div>
        </div>

        {/* Always-On Wake Word ("Hey Otto...") Inline Control Strip */}
        <div className="pt-2.5 border-t border-cyan-500/20 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              aria-pressed={Boolean(config.voice.wakeWordEnabled)}
              onClick={() =>
                void updateConfig((c) => ({
                  ...c,
                  voice: { ...c.voice, wakeWordEnabled: !c.voice.wakeWordEnabled },
                }))
              }
              className={`px-2.5 py-1 rounded-lg border text-[11px] font-medium flex items-center gap-1.5 transition shrink-0 ${
                config.voice.wakeWordEnabled
                  ? 'bg-cyan-500/20 border-cyan-400/50 text-cyan-200'
                  : 'bg-slate-800/80 border-slate-700 text-slate-400 hover:text-slate-200'
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  config.voice.wakeWordEnabled ? 'bg-cyan-400 animate-pulse' : 'bg-slate-500'
                }`}
              />
              {config.voice.wakeWordEnabled ? 'Always-On Wake Word: ON' : 'Always-On Wake Word: OFF'}
            </button>
            <div className="w-32">
              <DraftField
                value={config.voice.wakeWordPhrase ?? ''}
                onCommit={(v) =>
                  void updateConfig((c) => ({
                    ...c,
                    voice: { ...c.voice, wakeWordPhrase: v.trim().toLowerCase() },
                  }))
                }
                placeholder="hey otto"
                aria-label="Custom wake phrase"
                title="Custom wake phrase (blank = hey otto)"
                className="w-full px-2 py-1 rounded-lg bg-[#0b0f18] border border-slate-700/80 text-[11px] font-mono text-cyan-200 focus:outline-none focus:border-cyan-400"
              />
            </div>
          </div>
          <span
            className="text-[10px] font-mono text-slate-400 truncate max-w-[260px]"
            title={wakeWordState.error || wakeWordState.lastHeard || undefined}
          >
            {wakeWordState.status === 'off'
              ? `Turn ON to say "${config.voice.wakeWordPhrase || 'hey otto'}..." hands-free`
              : wakeWordState.status === 'error' && wakeWordState.error
                ? `Mic error: ${wakeWordState.error}`
                : wakeWordState.lastHeard
                ? `${wakeWordState.status.toUpperCase()} • "${wakeWordState.lastHeard}"`
                : `Status: ${wakeWordState.status.toUpperCase()}`}
          </span>
        </div>
      </div>

      {/* Local Whisper / Hardware Capabilities */}
      <div className="rounded-xl bg-[#121826] border border-slate-800 p-3.5 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Zap className="w-4 h-4 text-amber-400" />
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Local STT / TTS Engine Status
            </h3>
          </div>
          <button
            onClick={() => void handleRefreshCaps()}
            disabled={refreshingCaps}
            className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-white transition disabled:opacity-60"
            title="Re-check installed voice engines"
            aria-label="Re-check installed voice engines"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshingCaps ? 'animate-spin' : ''}`} />
          </button>
        </div>

        <div className="grid grid-cols-2 @2xl:grid-cols-4 gap-2 text-xs">
          <div className="rounded-lg bg-[#0b0f18] border border-slate-800 p-2.5">
            <div className="text-[10px] text-slate-500">faster-whisper</div>
            <div
              className={`font-medium mt-0.5 flex items-center gap-1 ${
                voiceCaps?.hasFasterWhisper ? 'text-emerald-400' : 'text-amber-300'
              }`}
            >
              {voiceCaps?.hasFasterWhisper ? (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5" /> Installed
                </>
              ) : (
                'Not installed'
              )}
            </div>
          </div>
          <div className="rounded-lg bg-[#0b0f18] border border-slate-800 p-2.5">
            <div className="text-[10px] text-slate-500">CUDA GPU Accel</div>
            <div
              className={`font-medium mt-0.5 ${
                voiceCaps?.hasCuda ? 'text-emerald-400' : 'text-slate-300'
              }`}
            >
              {voiceCaps?.hasCuda ? 'RTX CUDA Active' : 'CPU int8'}
            </div>
          </div>
          <div className="rounded-lg bg-[#0b0f18] border border-slate-800 p-2.5">
            <div className="text-[10px] text-slate-500">Windows Speech</div>
            <div
              className={`font-medium mt-0.5 ${
                voiceCaps?.hasWindowsSpeech ? 'text-emerald-400' : 'text-slate-400'
              }`}
            >
              {!voiceCaps ? 'Checking...' : voiceCaps.hasWindowsSpeech ? 'Ready (Zero Setup)' : 'Unavailable'}
            </div>
          </div>
          <div className="rounded-lg bg-[#0b0f18] border border-slate-800 p-2.5">
            <div className="text-[10px] text-slate-500">Neural TTS</div>
            <div className="font-medium mt-0.5 text-cyan-300 truncate">
              {voiceCaps?.hasKokoro
                ? 'Kokoro Local'
                : voiceCaps?.hasPiper
                  ? 'Piper ONNX'
                  : voiceCaps?.hasEdgeTts
                    ? 'Edge Neural'
                    : `${voiceCaps?.windowsVoices.length || 0} SAPI`}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-lg bg-[#0b0f18] border border-zinc-800">
          <div className="text-xs text-zinc-300">
            Upgrade voice output from Windows SAPI to natural local neural voices (Kokoro / Piper / Edge-TTS):
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {(['kokoro', 'piper', 'edge-tts'] as const).map((be) => {
              const installed =
                (be === 'kokoro' && voiceCaps?.hasKokoro) ||
                (be === 'piper' && voiceCaps?.hasPiper) ||
                (be === 'edge-tts' && voiceCaps?.hasEdgeTts);
              return (
                <button
                  key={be}
                  disabled={installing !== null}
                  aria-pressed={installed ? config.voice.ttsEngine === be : undefined}
                  onClick={() => {
                    if (installed) {
                      void updateConfig((c) => ({ ...c, voice: { ...c.voice, ttsEngine: be } }));
                      return;
                    }
                    void runInstall(be);
                  }}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-medium flex items-center gap-1 transition disabled:opacity-50 disabled:cursor-not-allowed ${
                    installed
                      ? config.voice.ttsEngine === be
                        ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                        : 'bg-zinc-800 hover:bg-zinc-700 text-zinc-200'
                      : 'bg-zinc-200 hover:bg-white text-zinc-950'
                  }`}
                >
                  {installing === be ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : installed ? (
                    <CheckCircle2 className="w-3 h-3" />
                  ) : (
                    <Download className="w-3 h-3" />
                  )}
                  {installing === be
                    ? `Installing ${be}...`
                    : installed
                      ? config.voice.ttsEngine === be
                        ? `${be} Active`
                        : `Use ${be}`
                      : `Install ${be}`}
                </button>
              );
            })}
          </div>
        </div>

        {!voiceCaps?.hasFasterWhisper && (
          <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-lg bg-indigo-500/10 border border-indigo-500/25">
            <div className="text-xs text-indigo-200">
              Install <span className="font-mono font-semibold">faster-whisper</span> for sub-250ms
              offline Whisper transcription on your local GPU or CPU.
            </div>
            <button
              onClick={() => void runInstall('whisper')}
              disabled={installing !== null}
              className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 disabled:cursor-not-allowed text-white text-xs font-medium flex items-center gap-1.5 transition"
            >
              {installing === 'whisper' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              {installing === 'whisper' ? 'Installing...' : 'One-Click Install faster-whisper'}
            </button>
          </div>
        )}

        {installing && (
          <div role="status" className="text-[11px] text-slate-400 flex items-center gap-1.5">
            <Loader2 className="w-3 h-3 animate-spin text-cyan-400" />
            Installing {installing === 'whisper' ? 'faster-whisper' : installing} with pip. This can
            take a few minutes; you can keep using Otto meanwhile.
          </div>
        )}
        {installResult && !installing && (
          <div
            role="status"
            className={`text-[11px] rounded-lg px-2.5 py-1.5 border ${
              installResult.ok
                ? 'text-emerald-300 bg-emerald-500/10 border-emerald-500/30'
                : 'text-rose-300 bg-rose-500/10 border-rose-500/30'
            }`}
          >
            {installResult.text}
          </div>
        )}

        {installLog && (
          <pre className="text-[11px] font-mono bg-black/50 border border-slate-800 rounded-lg p-2.5 max-h-36 overflow-y-auto text-slate-300 whitespace-pre-wrap break-all">
            {installLog}
          </pre>
        )}
      </div>

      {/* Voice Settings */}
      <div className="rounded-xl bg-[#121826] border border-slate-800 p-3.5 grid grid-cols-1 @2xl:grid-cols-2 gap-3 text-xs">
        <label className="space-y-1">
          <span className="text-slate-400 flex items-center gap-1">
            <Keyboard className="w-3 h-3" /> Global Voice Hotkey
          </span>
          {/* Committed on pause/blur and only when valid: every keystroke used to re-register
              the global shortcut, and a half-typed value ("Ctrl+") unregistered the hotkey. */}
          <DraftField
            value={config.voice.hotkey}
            validate={acceleratorError}
            onCommit={(v) =>
              void updateConfig((c) => ({ ...c, voice: { ...c.voice, hotkey: v.trim() } }))
            }
            placeholder="CommandOrControl+Shift+Space"
            spellCheck={false}
            debounceMs={900}
            className="w-full px-2.5 py-1.5 rounded-lg bg-[#0b0f18] border border-slate-700 font-mono text-slate-100 focus:outline-none focus:border-cyan-400"
          />
        </label>

        <label className="space-y-1">
          <span className="text-slate-400">STT Engine</span>
          <select
            value={config.voice.sttEngine}
            onChange={(e) =>
              void updateConfig((c) => ({
                ...c,
                voice: { ...c.voice, sttEngine: e.target.value as typeof c.voice.sttEngine },
              }))
            }
            className="w-full px-2.5 py-1.5 rounded-lg bg-[#0b0f18] border border-slate-700 text-slate-100"
          >
            <option value="auto">Auto (faster-whisper → Windows Speech)</option>
            <option value="faster-whisper">Local faster-whisper (CUDA/CPU)</option>
            <option value="windows-speech">Windows Speech (Zero Setup)</option>
          </select>
        </label>

        <label className="space-y-1">
          <span className="text-slate-400">Whisper Model Size (VRAM Impact)</span>
          <select
            value={config.voice.whisperModel}
            onChange={(e) =>
              void updateConfig((c) => ({
                ...c,
                voice: { ...c.voice, whisperModel: e.target.value as typeof c.voice.whisperModel },
              }))
            }
            className="w-full px-2.5 py-1.5 rounded-lg bg-[#0b0f18] border border-slate-700 text-slate-100"
          >
            <option value="tiny.en">tiny.en (~150MB — Fastest)</option>
            <option value="base.en">base.en (~290MB — Best 8GB Balance)</option>
            <option value="distil-small.en">distil-small.en (~450MB — High Accuracy)</option>
            <option value="small.en">small.en (~600MB — Sharpest)</option>
          </select>
        </label>

        <div className="space-y-1">
          <span className="text-slate-400 flex items-center gap-1">
            <Volume2 className="w-3 h-3" /> TTS Engine & Voice
          </span>
          <div className="flex gap-1.5 min-w-0">
            <select
              aria-label="TTS engine"
              value={config.voice.ttsEngine}
              onChange={(e) =>
                void updateConfig((c) => ({
                  ...c,
                  voice: { ...c.voice, ttsEngine: e.target.value as typeof c.voice.ttsEngine },
                }))
              }
              className="w-32 px-2 py-1.5 rounded-lg bg-[#0b0f18] border border-slate-700 text-slate-100"
            >
              <option value="auto">Auto</option>
              <option value="kokoro">Kokoro Neural</option>
              <option value="piper">Piper ONNX</option>
              <option value="edge-tts">Edge Neural</option>
              <option value="windows-sapi">Windows SAPI</option>
              <option value="web-speech">Browser TTS</option>
            </select>
            <select
              aria-label="TTS voice"
              value={config.voice.ttsVoice}
              onChange={(e) =>
                void updateConfig((c) => ({
                  ...c,
                  voice: { ...c.voice, ttsVoice: e.target.value },
                }))
              }
              className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg bg-[#0b0f18] border border-slate-700 text-slate-100"
            >
              <option value="">System Default Voice</option>
              {config.voice.ttsVoice &&
                !(voiceCaps?.windowsVoices || []).includes(config.voice.ttsVoice) && (
                  <option value={config.voice.ttsVoice}>{config.voice.ttsVoice}</option>
                )}
              {(voiceCaps?.windowsVoices || []).map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={handleTestVoice}
              title="Speak a test sentence with the selected engine and voice"
              className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-300 shrink-0"
            >
              Test
            </button>
          </div>
        </div>

        <label className="space-y-1">
          <span className="text-slate-400">Speech Rate ({config.voice.ttsRate.toFixed(2)}x)</span>
          <input
            type="range"
            min={0.7}
            max={1.6}
            step={0.05}
            value={config.voice.ttsRate}
            onChange={(e) =>
              void updateConfig((c) => ({
                ...c,
                voice: { ...c.voice, ttsRate: Number(e.target.value) },
              }))
            }
            className="w-full accent-cyan-400"
          />
        </label>

        <label className="space-y-1">
          <span className="text-slate-400">
            VAD Auto-Send Silence ({config.voice.vadSilenceMs} ms)
          </span>
          <input
            type="range"
            min={600}
            max={2500}
            step={100}
            value={config.voice.vadSilenceMs}
            onChange={(e) =>
              void updateConfig((c) => ({
                ...c,
                voice: { ...c.voice, vadSilenceMs: Number(e.target.value) },
              }))
            }
            className="w-full accent-indigo-400"
          />
        </label>

        <div className="@2xl:col-span-2 flex flex-wrap gap-4 pt-1">
          <label className="flex items-center gap-2 cursor-pointer">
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
            <span className="text-slate-200">Auto-speak responses sentence-by-sentence</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={config.voice.conciseVoicePrompt}
              onChange={(e) =>
                void updateConfig((c) => ({
                  ...c,
                  voice: { ...c.voice, conciseVoicePrompt: e.target.checked },
                }))
              }
              className="accent-cyan-400"
            />
            <span className="text-slate-200">Concise spoken replies (faster TTS start)</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={config.voice.floatingHudOnHotkey}
              onChange={(e) =>
                void updateConfig((c) => ({
                  ...c,
                  voice: { ...c.voice, floatingHudOnHotkey: e.target.checked },
                }))
              }
              className="accent-cyan-400"
            />
            <span className="text-slate-200">
              Pop floating HUD overlay on {formatVoiceHotkey(config.voice.hotkey)}
            </span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={Boolean(config.voice.wakeWordEnabled)}
              onChange={(e) =>
                void updateConfig((c) => ({
                  ...c,
                  voice: { ...c.voice, wakeWordEnabled: e.target.checked },
                }))
              }
              className="accent-emerald-400"
            />
            <span className="text-slate-200">
              Always-on wake word (&quot;{config.voice.wakeWordPhrase || 'hey otto'}&quot;)
            </span>
          </label>
        </div>
      </div>
    </div>
  );
};
