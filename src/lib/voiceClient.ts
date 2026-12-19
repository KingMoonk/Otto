/**
 * Real-Time Browser/Electron Audio Capture + VAD + 16kHz Mono WAV Encoder
 * + Streaming Sentence Chunker for low-latency Voice -> Ollama -> Voice!
 */

export function encodePcmToWavBase64(samples: Float32Array, sourceSampleRate: number): string {
  // Downsample to 16000Hz mono for Whisper / Windows Speech optimal accuracy & minimal payload
  const targetRate = 16000;
  const ratio = sourceSampleRate / targetRate;
  const newLength = Math.max(1, Math.round(samples.length / ratio));
  const resampled = new Float32Array(newLength);
  if (samples.length > 0) {
    if (ratio > 1) {
      // Average every source sample that falls into each output slot (simple box low-pass)
      // instead of picking one sample, which aliased high-frequency noise into the speech band.
      for (let i = 0; i < newLength; i++) {
        const start = Math.floor(i * ratio);
        const end = Math.min(samples.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
        let sum = 0;
        for (let j = start; j < end; j++) sum += samples[j];
        resampled[i] = end > start ? sum / (end - start) : 0;
      }
    } else {
      for (let i = 0; i < newLength; i++) {
        resampled[i] = samples[Math.min(samples.length - 1, Math.floor(i * ratio))];
      }
    }
  }

  const buffer = new ArrayBuffer(44 + resampled.length * 2);
  const view = new DataView(buffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + resampled.length * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, targetRate, true);
  view.setUint32(28, targetRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // 16-bit
  writeStr(36, 'data');
  view.setUint32(40, resampled.length * 2, true);

  let offset = 44;
  for (let i = 0; i < resampled.length; i++) {
    const s = Math.max(-1, Math.min(1, resampled[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }

  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

/** Stops every track and closes the AudioContext without letting one failure skip the rest. */
function releaseAudio(parts: {
  processor?: ScriptProcessorNode | null;
  source?: MediaStreamAudioSourceNode | null;
  stream?: MediaStream | null;
  ctx?: AudioContext | null;
}): void {
  try {
    if (parts.processor) parts.processor.onaudioprocess = null;
    parts.processor?.disconnect();
  } catch {
    // ignore
  }
  try {
    parts.source?.disconnect();
  } catch {
    // ignore
  }
  try {
    parts.stream?.getTracks().forEach((t) => t.stop());
  } catch {
    // ignore
  }
  try {
    if (parts.ctx && parts.ctx.state !== 'closed') {
      void parts.ctx.close().catch(() => undefined);
    }
  } catch {
    // ignore
  }
}

const MIC_CONSTRAINTS: MediaStreamConstraints = {
  audio: {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    channelCount: 1,
  },
};

export class VoiceRecorder {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private processor: ScriptProcessorNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private chunks: Float32Array[] = [];
  private sampleRate = 48000;
  private speakingDetected = false;
  private lastVoiceTime = 0;
  private startedAt = 0;
  private active = false;
  private generation = 0;

  async start(opts: {
    vadThreshold: number;
    vadSilenceMs: number;
    onLevel: (level: number) => void;
    onAutoStop: (wavBase64: string) => void;
  }): Promise<void> {
    this.stop(true);
    const gen = ++this.generation;
    this.chunks = [];
    this.speakingDetected = false;
    this.startedAt = Date.now();
    this.lastVoiceTime = Date.now();
    this.active = true;

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia(MIC_CONSTRAINTS);
    } catch (err) {
      if (gen === this.generation) this.active = false;
      throw err;
    }
    // stop() (or a newer start()) ran while the permission prompt / device open was pending:
    // release this stream right away instead of leaving the mic open with nothing reading it.
    if (gen !== this.generation || !this.active) {
      releaseAudio({ stream });
      return;
    }
    this.stream = stream;

    this.ctx = new AudioContext();
    this.sampleRate = this.ctx.sampleRate;
    this.source = this.ctx.createMediaStreamSource(this.stream);
    this.processor = this.ctx.createScriptProcessor(2048, 1, 1);

    this.processor.onaudioprocess = (ev) => {
      if (!this.active) return;
      const input = ev.inputBuffer.getChannelData(0);
      const copy = new Float32Array(input.length);
      copy.set(input);
      this.chunks.push(copy);

      let sumSq = 0;
      for (let i = 0; i < input.length; i++) sumSq += input[i] * input[i];
      const rms = Math.sqrt(sumSq / input.length);
      opts.onLevel(Math.min(1, rms * 9));

      const now = Date.now();
      if (rms >= opts.vadThreshold) {
        this.speakingDetected = true;
        this.lastVoiceTime = now;
      } else if (
        this.speakingDetected &&
        now - this.lastVoiceTime >= opts.vadSilenceMs &&
        now - this.startedAt >= 900
      ) {
        const wav = this.finishAndEncode();
        if (wav) opts.onAutoStop(wav);
      }
    };

    this.source.connect(this.processor);
    this.processor.connect(this.ctx.destination);
  }

  finishAndEncode(): string | null {
    if (!this.active) return null;
    this.active = false;
    const totalLen = this.chunks.reduce((acc, c) => acc + c.length, 0);
    const merged = new Float32Array(totalLen);
    let offset = 0;
    for (const c of this.chunks) {
      merged.set(c, offset);
      offset += c.length;
    }
    this.cleanup();
    if (totalLen < this.sampleRate * 0.25) return null;
    return encodePcmToWavBase64(merged, this.sampleRate);
  }

  stop(discard = false): string | null {
    if (discard) {
      this.generation++;
      this.active = false;
      this.cleanup();
      return null;
    }
    this.generation++;
    const wav = this.finishAndEncode();
    // finishAndEncode() is a no-op when already inactive; make sure the mic is released anyway.
    this.cleanup();
    return wav;
  }

  private cleanup(): void {
    releaseAudio({
      processor: this.processor,
      source: this.source,
      stream: this.stream,
      ctx: this.ctx,
    });
    this.processor = null;
    this.source = null;
    this.stream = null;
    this.ctx = null;
    this.chunks = [];
  }
}

/**
 * Pulls every complete, speakable sentence off the front of a streaming text buffer.
 * A sentence ends at . ! or ? followed by whitespace (so "3.5" or "file.ts" mid-stream
 * never split). Very short fragments ("Sure.") are merged with the following sentence
 * instead of blocking the whole buffer until the stream ends.
 */
export function takeCompleteSentences(
  buffer: string,
  minLength = 10
): { sentences: string[]; rest: string } {
  const sentences: string[] = [];
  let rest = buffer;
  let carry = '';
  const boundary = /[.!?]+["')\]]*\s+/g;
  for (;;) {
    boundary.lastIndex = 0;
    const m = boundary.exec(rest);
    if (!m) break;
    const end = m.index + m[0].length;
    const piece = carry + rest.slice(0, end);
    rest = rest.slice(end);
    if (piece.trim().length >= minLength) {
      sentences.push(piece.trim());
      carry = '';
    } else {
      carry = piece;
    }
  }
  return { sentences, rest: carry + rest };
}

/**
 * Sentence-by-sentence streaming TTS queue so voice responses begin speaking
 * on the very first completed sentence while Ollama is still streaming tokens!
 */
export class StreamingSpeechQueue {
  private buffer = '';
  private queue: string[] = [];
  private speaking = false;
  private aborted = false;
  /** Bumped on cancel()/reset() so a pump loop still awaiting old speech can never resume. */
  private generation = 0;

  constructor(
    private speakFn: (sentence: string) => Promise<void>,
    private stopFn: () => void,
    private onSpeakingChange?: (speaking: boolean) => void
  ) {}

  get isSpeaking(): boolean {
    return this.speaking;
  }

  pushToken(token: string): void {
    if (this.aborted) return;
    this.buffer += token;
    const { sentences, rest } = takeCompleteSentences(this.buffer);
    if (sentences.length === 0) return;
    this.buffer = rest;
    for (const raw of sentences) {
      const sentence = cleanForSpeech(raw);
      if (sentence) this.queue.push(sentence);
    }
    void this.pump();
  }

  flush(): void {
    if (this.aborted) return;
    const rem = cleanForSpeech(this.buffer);
    this.buffer = '';
    if (rem) {
      this.queue.push(rem);
      void this.pump();
    }
  }

  cancel(): void {
    this.aborted = true;
    this.generation++;
    this.buffer = '';
    this.queue = [];
    const wasSpeaking = this.speaking;
    this.speaking = false;
    this.stopFn();
    if (wasSpeaking) this.onSpeakingChange?.(false);
  }

  reset(): void {
    this.aborted = false;
    this.generation++;
    this.buffer = '';
    this.queue = [];
    this.speaking = false;
  }

  private async pump(): Promise<void> {
    if (this.speaking || this.aborted) return;
    const gen = this.generation;
    this.speaking = true;
    this.onSpeakingChange?.(true);
    try {
      while (this.queue.length > 0 && !this.aborted && gen === this.generation) {
        const next = this.queue.shift()!;
        try {
          await this.speakFn(next);
        } catch {
          // A single failed sentence (TTS backend hiccup) must not stall the rest of the reply.
        }
      }
    } finally {
      if (gen === this.generation) {
        this.speaking = false;
        this.onSpeakingChange?.(false);
      }
    }
  }
}

export function cleanForSpeech(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, ' code block ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\((?:[^)]+)\)/g, '$1')
    .replace(/[*#_~>[\]]+/g, '')
    .replace(/https?:\/\/\S+/g, 'link')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Keeps utterances referenced until they finish: Chromium can GC them and never fire onend. */
const liveUtterances = new Set<SpeechSynthesisUtterance>();

export function speakViaWebSpeech(text: string, rate = 1.05, pitch = 1.0, voiceName?: string): Promise<void> {
  return new Promise((resolve) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window) || !text.trim()) {
      resolve();
      return;
    }
    const utter = new SpeechSynthesisUtterance(text);
    utter.rate = rate;
    utter.pitch = pitch;
    if (voiceName) {
      const found = window.speechSynthesis.getVoices().find((v) => v.name === voiceName);
      if (found) utter.voice = found;
    }
    let settled = false;
    // Chromium occasionally drops onend for long utterances; never let the speech queue hang.
    const fallback = window.setTimeout(done, Math.max(6000, text.length * 160));
    function done() {
      if (settled) return;
      settled = true;
      window.clearTimeout(fallback);
      liveUtterances.delete(utter);
      resolve();
    }
    utter.onend = done;
    utter.onerror = done;
    liveUtterances.add(utter);
    window.speechSynthesis.speak(utter);
  });
}

/**
 * Light validation for an Electron global-shortcut accelerator such as
 * "CommandOrControl+Space" or "Ctrl+Shift+V". Rejects half-typed values ("Ctrl+")
 * so the main process never unregisters a working hotkey for an invalid one.
 */
export function isValidAccelerator(raw: string): boolean {
  const value = (raw || '').trim();
  if (!value) return false;
  const parts = value.split('+').map((p) => p.trim());
  if (parts.some((p) => !p)) return false;
  const modifiers = new Set([
    'command', 'cmd', 'control', 'ctrl', 'commandorcontrol', 'cmdorctrl',
    'alt', 'option', 'altgr', 'shift', 'super', 'meta',
  ]);
  const keyCode = parts[parts.length - 1].toLowerCase();
  if (modifiers.has(keyCode)) return false;
  if (!parts.slice(0, -1).every((p) => modifiers.has(p.toLowerCase()))) return false;
  const namedKeys = new Set([
    'space', 'tab', 'backspace', 'delete', 'insert', 'return', 'enter', 'up', 'down', 'left',
    'right', 'home', 'end', 'pageup', 'pagedown', 'escape', 'esc', 'plus', 'capslock',
    'numlock', 'scrolllock', 'printscreen', 'volumeup', 'volumedown', 'volumemute',
    'medianexttrack', 'mediaprevioustrack', 'mediastop', 'mediaplaypause',
  ]);
  return (
    namedKeys.has(keyCode) ||
    /^f([1-9]|1[0-9]|2[0-4])$/.test(keyCode) ||
    /^num([0-9]|dec|add|sub|mult|div)$/.test(keyCode) ||
    /^[a-z0-9]$/.test(keyCode) ||
    /^[)!@#$%^&*(:;<=>?_~{}|"'`,.\/[\]\\-]$/.test(keyCode)
  );
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Matches a configured wake phrase (default: "hey otto") at the start or anywhere early
 * in a spoken transcript, including common Whisper/SAPI phonetic variants of "Otto"
 * ("auto", "ahto", "odo", "otta", "ottto") so hands-free triggering feels effortless.
 */
export function extractWakeWordCommand(
  transcript: string,
  wakePhrase = 'hey otto'
): { matched: boolean; command: string } {
  const raw = (transcript || '').trim();
  if (!raw) return { matched: false, command: '' };

  const cleanPhrase = (wakePhrase || 'hey otto').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!cleanPhrase) return { matched: false, command: '' };

  // Build resilient regexes: exact configured phrase + phonetic variants when phrase uses "otto"
  const variants = new Set<string>([cleanPhrase]);
  if (/\botto\b/i.test(cleanPhrase)) {
    const ottoAliases = ['otto', 'auto', 'ahto', 'odo', 'otta', 'ottto', 'oto', 'arto', 'alto'];
    const greetingAliases = /^\s*hey\s+/i.test(cleanPhrase)
      ? ['hey', 'hey,', 'a', 'ay', 'ok', 'okay', 'hi', 'yo']
      : null;

    for (const alias of ottoAliases) {
      variants.add(cleanPhrase.replace(/\botto\b/gi, alias));
      if (greetingAliases) {
        const rest = cleanPhrase.replace(/^\s*hey\s+/i, '').replace(/\botto\b/gi, alias);
        for (const g of greetingAliases) {
          variants.add(`${g} ${rest}`);
        }
      }
    }
  }

  for (const variant of variants) {
    const tokens = variant
      .split(/\s+/)
      .filter(Boolean)
      .map((t) => escapeRegExp(t.replace(/[,!.?]+$/g, '')));
    if (tokens.length === 0) continue;
    // Allow optional light leading filler (up to 16 chars) + punctuation between words
    const pattern = new RegExp(
      `^(?:[\\s"'([\\-]*|(?:um|uh|so|well|and)\\s+)?${tokens.join('[\\s,.-]+')}(?:['’]s)?(?:[\\s,.:;!?\\-]+|$)([\\s\\S]*)$`,
      'i'
    );
    const m = raw.match(pattern);
    if (m) {
      const command = (m[1] || '').replace(/^[\s,.:;!?-]+/, '').trim();
      return { matched: true, command };
    }
  }

  return { matched: false, command: '' };
}

/**
 * Plays a crisp, subtle futuristic two-tone WebAudio chime when the wake word triggers
 * (no external audio assets required).
 */
export function playWakeChime(kind: 'wake' | 'done' = 'wake'): void {
  if (typeof window === 'undefined' || typeof AudioContext === 'undefined') return;
  try {
    const ctx = new AudioContext();
    const now = ctx.currentTime;
    const notes = kind === 'wake' ? [660, 990] : [880, 660];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.085);
      gain.gain.setValueAtTime(0.0001, now + idx * 0.085);
      gain.gain.exponentialRampToValueAtTime(0.08, now + idx * 0.085 + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.085 + 0.14);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.085);
      osc.stop(now + idx * 0.085 + 0.16);
    });
    setTimeout(() => {
      if (ctx.state !== 'closed') void ctx.close().catch(() => undefined);
    }, 420);
  } catch {
    // ignore audio output restrictions
  }
}

/**
 * Low-CPU Always-On Wake Word Mic Listener:
 * - Keeps a 0.55s rolling pre-roll PCM buffer so the word "Hey" is never clipped.
 * - Uses adaptive noise-floor VAD so background fan hum doesn't trigger transcription.
 * - Emits a 16kHz mono WAV base64 chunk only when a real spoken utterance completes.
 */
export class AlwaysOnWakeWordListener {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private running = false;
  private sampleRate = 48000;

  private preRoll: Float32Array[] = [];
  private preRollSamples = 0;
  private captureChunks: Float32Array[] = [];
  private captureSamples = 0;
  private capturing = false;
  private lastSpeechAt = 0;
  private captureStartedAt = 0;
  private noiseFloor = 0.006;
  private generation = 0;

  async start(opts: {
    getThreshold: () => number;
    getSilenceMs: () => number;
    isPaused: () => boolean;
    onLevel: (level: number) => void;
    onUtterance: (wavBase64: string) => void;
    onError?: (err: string) => void;
  }): Promise<void> {
    this.stop();
    const gen = ++this.generation;
    this.running = true;
    this.preRoll = [];
    this.preRollSamples = 0;
    this.captureChunks = [];
    this.captureSamples = 0;
    this.capturing = false;
    this.noiseFloor = 0.006;

    try {
      const stream = await navigator.mediaDevices.getUserMedia(MIC_CONSTRAINTS);
      // stop() or a newer start() happened while the mic was opening: release this stream
      // instead of overwriting (and leaking) whichever stream the newer call owns.
      if (gen !== this.generation || !this.running) {
        releaseAudio({ stream });
        return;
      }
      this.stream = stream;

      this.ctx = new AudioContext();
      this.sampleRate = this.ctx.sampleRate;
      this.source = this.ctx.createMediaStreamSource(this.stream);
      this.processor = this.ctx.createScriptProcessor(2048, 1, 1);

      const maxPreRollSamples = Math.round(this.sampleRate * 0.55);
      const maxCaptureSamples = Math.round(this.sampleRate * 11.0);
      const minCaptureSamples = Math.round(this.sampleRate * 0.35);

      this.processor.onaudioprocess = (ev) => {
        if (!this.running) return;
        if (opts.isPaused()) {
          if (this.capturing) {
            this.capturing = false;
            this.captureChunks = [];
            this.captureSamples = 0;
          }
          opts.onLevel(0);
          return;
        }

        const input = ev.inputBuffer.getChannelData(0);
        const copy = new Float32Array(input.length);
        copy.set(input);

        let sumSq = 0;
        for (let i = 0; i < input.length; i++) sumSq += input[i] * input[i];
        const rms = Math.sqrt(sumSq / input.length);
        opts.onLevel(Math.min(1, rms * 9));

        const baseThresh = Math.max(0.006, opts.getThreshold());
        const effectiveThresh = Math.max(baseThresh, this.noiseFloor * 2.2);
        const now = Date.now();

        if (!this.capturing) {
          // Track ambient noise floor gently while idle
          this.noiseFloor = this.noiseFloor * 0.985 + Math.min(rms, baseThresh) * 0.015;
          this.preRoll.push(copy);
          this.preRollSamples += copy.length;
          while (this.preRollSamples > maxPreRollSamples && this.preRoll.length > 1) {
            const dropped = this.preRoll.shift()!;
            this.preRollSamples -= dropped.length;
          }

          if (rms >= effectiveThresh) {
            this.capturing = true;
            this.captureStartedAt = now;
            this.lastSpeechAt = now;
            this.captureChunks = [...this.preRoll];
            this.captureSamples = this.preRollSamples;
            this.preRoll = [];
            this.preRollSamples = 0;
          }
        } else {
          this.captureChunks.push(copy);
          this.captureSamples += copy.length;
          if (rms >= effectiveThresh * 0.78) {
            this.lastSpeechAt = now;
          }

          const silenceTarget = Math.max(650, Math.min(1800, opts.getSilenceMs()));
          const timedOut = this.captureSamples >= maxCaptureSamples;
          const silenceDone =
            now - this.lastSpeechAt >= silenceTarget && now - this.captureStartedAt >= 550;

          if (silenceDone || timedOut) {
            const chunks = this.captureChunks;
            const totalLen = this.captureSamples;
            this.capturing = false;
            this.captureChunks = [];
            this.captureSamples = 0;

            if (totalLen >= minCaptureSamples) {
              const merged = new Float32Array(totalLen);
              let offset = 0;
              for (const c of chunks) {
                merged.set(c, offset);
                offset += c.length;
              }
              const wav = encodePcmToWavBase64(merged, this.sampleRate);
              opts.onUtterance(wav);
            }
          }
        }
      };

      this.source.connect(this.processor);
      this.processor.connect(this.ctx.destination);
    } catch (err) {
      if (gen !== this.generation) return;
      this.running = false;
      this.cleanup();
      opts.onError?.(err instanceof Error ? err.message : 'Microphone access denied');
    }
  }

  stop(): void {
    this.generation++;
    this.running = false;
    this.capturing = false;
    this.preRoll = [];
    this.preRollSamples = 0;
    this.captureChunks = [];
    this.captureSamples = 0;
    this.cleanup();
  }

  private cleanup(): void {
    releaseAudio({
      processor: this.processor,
      source: this.source,
      stream: this.stream,
      ctx: this.ctx,
    });
    this.processor = null;
    this.source = null;
    this.stream = null;
    this.ctx = null;
  }
}
