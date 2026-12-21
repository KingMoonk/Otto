import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, Mic, MicOff, Sparkles, Volume2, VolumeX, X } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { getApi } from '../lib/ipc';
import {
  speakViaWebSpeech,
  StreamingSpeechQueue,
  VoiceRecorder,
} from '../lib/voiceClient';
import { formatVoiceHotkey } from './SettingsModal';

type VoicePhase = 'idle' | 'listening' | 'transcribing' | 'thinking' | 'speaking' | 'error';

export const VoiceHud: React.FC = () => {
  const { config, sendChatMessage, abortChat } = useApp();
  const api = getApi();

  const [phase, setPhase] = useState<VoicePhase>('idle');
  const [level, setLevel] = useState(0);
  const [transcript, setTranscript] = useState('');
  const [replyText, setReplyText] = useState('');
  const hotkeyLabel = formatVoiceHotkey(config?.voice.hotkey);
  const [metaText, setMetaText] = useState('');

  const recorderRef = useRef<VoiceRecorder | null>(null);
  const speechQueueRef = useRef<StreamingSpeechQueue | null>(null);
  const phaseRef = useRef<VoicePhase>('idle');
  phaseRef.current = phase;
  const configRef = useRef(config);
  configRef.current = config;
  // Every new listen / barge-in / stop bumps this so a reply that finishes late can't
  // overwrite the state of the newer turn (e.g. flip a fresh "listening" back to idle).
  const turnRef = useRef(0);

  const setPhaseNow = useCallback((next: VoicePhase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  const stopAllAudio = useCallback(() => {
    turnRef.current++;
    recorderRef.current?.stop(true);
    speechQueueRef.current?.cancel();
    void api.voiceStopSpeaking().catch(() => undefined);
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    setLevel(0);
    const wasBusy = phaseRef.current === 'thinking' || phaseRef.current === 'speaking';
    if (wasBusy) void abortChat();
    if (phaseRef.current !== 'idle' && phaseRef.current !== 'error') {
      setPhaseNow('idle');
      setMetaText('Stopped.');
    }
  }, [abortChat, api, setPhaseNow]);

  // Release the mic and silence speech if the HUD unmounts mid-turn.
  useEffect(
    () => () => {
      turnRef.current++;
      recorderRef.current?.stop(true);
      speechQueueRef.current?.cancel();
    },
    []
  );

  const speakSentence = useCallback(
    async (sentence: string) => {
      const vCfg = configRef.current?.voice;
      if (!vCfg?.autoSpeakResponses) return;
      if (vCfg.ttsEngine === 'web-speech') {
        await speakViaWebSpeech(sentence, vCfg.ttsRate, vCfg.ttsPitch, vCfg.ttsVoice || undefined);
      } else {
        // Default / Windows SAPI fast native voice
        await api.voiceSpeak(sentence, vCfg.ttsVoice || undefined, vCfg.ttsRate);
      }
    },
    [api]
  );

  // Subscribe to streaming tokens from Ollama while Voice HUD is active to speak sentence-by-sentence!
  useEffect(() => {
    const unsubToken = api.onAgentToken(({ token }) => {
      if (phaseRef.current === 'thinking' || phaseRef.current === 'speaking') {
        setReplyText((prev) => prev + token);
        speechQueueRef.current?.pushToken(token);
      }
    });
    return () => unsubToken();
  }, [api]);

  const handleAudioReady = useCallback(
    async (wavBase64: string) => {
      const turn = ++turnRef.current;
      const stale = () => turn !== turnRef.current;
      setPhaseNow('transcribing');
      setMetaText('Transcribing locally...');
      try {
        const res = await api.voiceTranscribe(wavBase64);
        if (stale()) return;
        const text = res.text.trim();
        if (!text) {
          setPhaseNow('idle');
          setMetaText(`No speech detected. Press ${formatVoiceHotkey(configRef.current?.voice.hotkey)} to try again.`);
          return;
        }
        setTranscript(text);
        setReplyText('');
        setPhaseNow('thinking');
        setMetaText(`STT: ${res.engine} (${res.latencyMs}ms) → Ollama streaming...`);

        let replyDone = false;
        const queue = new StreamingSpeechQueue(
          speakSentence,
          () => {
            void api.voiceStopSpeaking().catch(() => undefined);
            if ('speechSynthesis' in window) window.speechSynthesis.cancel();
          },
          (isSpeaking) => {
            if (stale()) return;
            if (isSpeaking) setPhaseNow('speaking');
            // Between sentences the reply may still be streaming; once it is done and the
            // last sentence has been spoken, settle back to idle.
            else setPhaseNow(replyDone ? 'idle' : 'thinking');
          }
        );
        speechQueueRef.current = queue;

        const msg = await sendChatMessage(text, { isVoice: true });
        if (stale()) return;
        replyDone = true;
        if (msg) {
          setReplyText(msg.content);
        }
        queue.flush();
        setMetaText(
          msg
            ? `Done • ${msg.model || configRef.current?.activeModel || ''}`
            : 'Reply stopped.'
        );
        // Stay in "speaking" while queued sentences are still being read aloud.
        if (!queue.isSpeaking) setPhaseNow('idle');
      } catch (err) {
        if (stale()) return;
        setPhaseNow('error');
        setMetaText(err instanceof Error ? err.message : 'Voice pipeline error');
      }
    },
    [api, sendChatMessage, setPhaseNow, speakSentence]
  );

  const startListening = useCallback(async () => {
    stopAllAudio();
    const turn = turnRef.current;
    setTranscript('');
    setReplyText('');
    setPhaseNow('listening');
    setMetaText('Listening... speak naturally (auto-sends on pause)');

    try {
      const rec = new VoiceRecorder();
      recorderRef.current = rec;
      const vCfg = configRef.current?.voice;
      await rec.start({
        vadThreshold: vCfg?.vadThreshold ?? 0.018,
        vadSilenceMs: vCfg?.vadSilenceMs ?? 1350,
        onLevel: (lvl) => setLevel(lvl),
        onAutoStop: (wav) => {
          setLevel(0);
          void handleAudioReady(wav);
        },
      });
    } catch (err) {
      if (turn !== turnRef.current) return;
      setLevel(0);
      setPhaseNow('error');
      setMetaText(
        `Microphone error: ${err instanceof Error ? err.message : 'Check mic permissions'}`
      );
    }
  }, [handleAudioReady, setPhaseNow, stopAllAudio]);

  const handleToggle = useCallback(() => {
    if (phaseRef.current === 'listening') {
      const wav = recorderRef.current?.stop(false);
      setLevel(0);
      if (wav) void handleAudioReady(wav);
      else {
        setPhaseNow('idle');
        setMetaText('Too short to transcribe. Try again and speak a little longer.');
      }
    } else {
      // From idle/error this starts listening; while thinking/speaking it barges in:
      // the current reply is interrupted and the mic opens immediately.
      void startListening();
    }
  }, [handleAudioReady, setPhaseNow, startListening]);

  // Listen to global hotkey events from Electron main process
  useEffect(() => {
    const unsub = api.onVoiceHotkey(() => {
      handleToggle();
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        stopAllAudio();
        void api.hideVoiceHud();
      } else if ((e.key === ' ' || e.key === 'Enter') && e.target === document.body) {
        // Keyboard users can toggle the mic without the global hotkey.
        e.preventDefault();
        handleToggle();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      unsub();
      window.removeEventListener('keydown', onKey);
    };
  }, [api, handleToggle, stopAllAudio]);

  const bars = [0.45, 0.75, 1.0, 0.85, 0.6, 0.9, 0.55, 0.8, 0.5];

  return (
    <div className="w-full h-full p-2 select-none">
      <div className="w-full h-full rounded-2xl bg-[#0d121d]/95 backdrop-blur-xl border border-cyan-500/35 shadow-2xl shadow-cyan-950/50 flex flex-col overflow-hidden">
        {/* Draggable HUD Header */}
        <div className="drag-region px-3.5 py-2 border-b border-slate-800/80 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Sparkles className="w-3.5 h-3.5 text-cyan-400" />
            <span className="text-xs font-semibold text-white">Otto Voice Companion</span>
            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-indigo-300">
              {config?.intelligence.dualModelRouting
                ? config.intelligence.fastModel
                : config?.activeModel || 'qwen3.5:9b'}
            </span>
          </div>
          <div className="no-drag flex items-center gap-1">
            <button
              onClick={stopAllAudio}
              className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-amber-300 transition"
              title="Stop listening / speaking"
              aria-label="Stop listening and speaking"
            >
              <VolumeX className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => {
                stopAllAudio();
                void api.hideVoiceHud();
              }}
              className="p-1 rounded hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 transition"
              title="Close Voice HUD (Esc)"
              aria-label="Close Voice HUD"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Main Interactive Visualizer + Transcript */}
        <div className="flex-1 min-h-0 px-4 py-3 flex items-center gap-4">
          <button
            onClick={handleToggle}
            className={`relative w-14 h-14 rounded-full flex items-center justify-center shrink-0 transition shadow-xl ${
              phase === 'listening'
                ? 'bg-cyan-500 text-slate-950 shadow-cyan-500/40'
                : phase === 'speaking'
                  ? 'bg-emerald-500 text-slate-950 shadow-emerald-500/30'
                  : phase === 'thinking' || phase === 'transcribing'
                    ? 'bg-indigo-600 text-white'
                    : 'bg-slate-800 hover:bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
            }`}
            title={`Click or press ${hotkeyLabel} to toggle listening / barge-in`}
            aria-label={
              phase === 'listening'
                ? 'Stop listening and send'
                : phase === 'thinking' || phase === 'speaking'
                  ? 'Interrupt reply and listen'
                  : 'Start listening'
            }
            aria-pressed={phase === 'listening'}
          >
            {phase === 'listening' && (
              <span className="absolute inset-0 rounded-full border-2 border-cyan-300 animate-pulse-ring" />
            )}
            {phase === 'transcribing' || phase === 'thinking' ? (
              <Loader2 className="w-6 h-6 animate-spin" />
            ) : phase === 'speaking' ? (
              <Volume2 className="w-6 h-6" />
            ) : phase === 'listening' ? (
              <Mic className="w-6 h-6" />
            ) : (
              <MicOff className="w-6 h-6" />
            )}
          </button>

          <div className="flex-1 min-w-0 space-y-1.5 overflow-hidden">
            {/* Waveform Bars */}
            <div className="flex items-center gap-1 h-5 min-w-0">
              {bars.map((mult, idx) => {
                const h =
                  phase === 'listening'
                    ? Math.max(4, Math.round(level * 20 * mult))
                    : phase === 'speaking'
                      ? Math.max(5, Math.round((Math.sin(Date.now() / 120 + idx) * 0.5 + 0.5) * 16))
                      : 4;
                return (
                  <div
                    key={idx}
                    className={`w-1 rounded-full transition-all duration-75 ${
                      phase === 'listening'
                        ? 'bg-cyan-400'
                        : phase === 'speaking'
                          ? 'bg-emerald-400'
                          : 'bg-slate-700'
                    }`}
                    style={{ height: `${h}px` }}
                  />
                );
              })}
              <span
                role="status"
                aria-live="polite"
                className={`ml-2 text-[11px] truncate ${phase === 'error' ? 'text-rose-300' : 'text-slate-400'}`}
                title={metaText || undefined}
              >
                {metaText || `Press ${hotkeyLabel} or click the mic to speak`}
              </span>
            </div>

            {transcript && (
              <div className="text-xs text-cyan-200 font-medium truncate">
                You: <span className="text-slate-100 font-normal">{transcript}</span>
              </div>
            )}
            {replyText && (
              <div className="text-xs text-slate-200 line-clamp-3 leading-relaxed bg-slate-900/70 rounded-lg px-2.5 py-1.5 border border-slate-800">
                {replyText}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
