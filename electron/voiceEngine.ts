import { psSingleQuoteEscape } from './psQuote';
import { execFile, spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { VoiceCapabilities, VoiceConfig } from '../shared/types';

/**
 * High-speed local Voice STT & TTS Engine:
 * - Warm persistent Python `faster-whisper` daemon (CUDA RTX 4060 / CPU int8) for <250ms transcription
 * - Instant zero-setup Windows Speech Synthesis (SAPI) helper with sentence-by-sentence streaming & barge-in interrupt
 * - One-click `faster-whisper` local installer
 */
export class VoiceEngine {
  private whisperProc: ChildProcessWithoutNullStreams | null = null;
  private whisperReady = false;
  private whisperModelLoaded = '';
  private whisperPending = new Map<
    string,
    { resolve: (text: string) => void; reject: (err: Error) => void }
  >();
  private whisperStdoutBuf = '';
  /** In-flight worker startup, shared so concurrent transcriptions don't kill each other's worker. */
  private whisperStarting: { model: string; promise: Promise<void> } | null = null;
  private lastWhisperUsedAt = 0;

  private ttsProc: ChildProcessWithoutNullStreams | null = null;
  private ttsSynthProc: ChildProcess | null = null;
  private ttsSeq = 0;
  private tempDir: string;

  constructor(dataDir: string) {
    this.tempDir = path.join(dataDir, 'voice-tmp');
    fs.mkdirSync(this.tempDir, { recursive: true });
  }

  async detectCapabilities(): Promise<VoiceCapabilities> {
    const isWin = os.platform() === 'win32';
    const caps: VoiceCapabilities = {
      hasPython: false,
      hasFasterWhisper: false,
      hasWhisperCli: false,
      hasWindowsSpeech: isWin,
      hasCuda: false,
      hasKokoro: false,
      hasPiper: false,
      hasEdgeTts: false,
      windowsVoices: [],
    };

    // Run Python, whisper CLI, and Windows SAPI voice probes IN PARALLEL (not sequentially!)
    const probes: Promise<void>[] = [
      new Promise<void>((resolve) => {
        execFile(
          'python',
          [
            '-c',
            'import json, shutil\ndef has(m):\n try:\n  __import__(m); return True\n except Exception:\n  return False\ncuda=False\ntry:\n import ctranslate2; cuda=ctranslate2.get_cuda_device_count()>0\nexcept Exception: pass\nprint(json.dumps({"fw":has("faster_whisper"),"cuda":cuda,"kokoro":has("kokoro") or has("kokoro_onnx"),"piper":has("piper") or bool(shutil.which("piper")),"edge":has("edge_tts"),"py":shutil.which("python")}))',
          ],
          { timeout: 6000, windowsHide: true },
          (err, stdout) => {
            if (!err && stdout.trim()) {
              caps.hasPython = true;
              try {
                const info = JSON.parse(stdout.trim()) as {
                  fw?: boolean;
                  cuda?: boolean;
                  kokoro?: boolean;
                  piper?: boolean;
                  edge?: boolean;
                  py?: string;
                };
                caps.hasFasterWhisper = Boolean(info.fw);
                caps.hasCuda = Boolean(info.cuda);
                caps.hasKokoro = Boolean(info.kokoro);
                caps.hasPiper = Boolean(info.piper);
                caps.hasEdgeTts = Boolean(info.edge);
                caps.pythonPath = info.py || 'python';
              } catch {
                // ignore
              }
            }
            resolve();
          }
        );
      }),
      new Promise<void>((resolve) => {
        execFile('where', ['whisper'], { timeout: 2000, windowsHide: true }, (err) => {
          if (!err) caps.hasWhisperCli = true;
          resolve();
        });
      }),
    ];

    if (isWin) {
      probes.push(
        new Promise<void>((resolve) => {
          execFile(
            'powershell.exe',
            [
              '-NoProfile',
              '-Command',
              'Add-Type -AssemblyName System.Speech; (New-Object System.Speech.Synthesis.SpeechSynthesizer).GetInstalledVoices() | ForEach-Object { $_.VoiceInfo.Name }',
            ],
            { timeout: 5000, windowsHide: true },
            (err, stdout) => {
              if (!err && stdout.trim()) {
                caps.windowsVoices = stdout
                  .split(/\r?\n/)
                  .map((s) => s.trim())
                  .filter(Boolean);
              }
              resolve();
            }
          );
        })
      );
    }

    await Promise.all(probes);

    return caps;
  }

  /**
   * Installs `faster-whisper` locally into the user's Python environment.
   */
  installFasterWhisper(onLog: (msg: string) => void): Promise<{ ok: boolean; error?: string }> {
    return new Promise((resolve) => {
      onLog('Installing faster-whisper via pip (for fast local GPU / CPU transcription)...\n');
      const proc = spawn('python', ['-m', 'pip', 'install', '--upgrade', 'faster-whisper'], {
        windowsHide: true,
      });
      proc.stdout.on('data', (d: Buffer) => onLog(d.toString('utf8')));
      proc.stderr.on('data', (d: Buffer) => onLog(d.toString('utf8')));
      proc.on('close', (code) => {
        if (code === 0) {
          onLog('\nfaster-whisper installed successfully! Ready for ultra-fast local voice.\n');
          resolve({ ok: true });
        } else {
          resolve({ ok: false, error: `pip exited with code ${code}` });
        }
      });
      proc.on('error', (err) => resolve({ ok: false, error: err.message }));
    });
  }

  /**
   * One-click installer for neural TTS backends (`kokoro`, `piper-tts`, or `edge-tts`).
   */
  installNeuralTts(
    backend: 'kokoro' | 'piper' | 'edge-tts',
    onLog: (msg: string) => void
  ): Promise<{ ok: boolean; error?: string }> {
    const pkgs =
      backend === 'kokoro'
        ? ['kokoro', 'soundfile']
        : backend === 'piper'
          ? ['piper-tts']
          : ['edge-tts'];
    return new Promise((resolve) => {
      onLog(`Installing ${pkgs.join(' ')} via pip for neural voice synthesis...\n`);
      const proc = spawn('python', ['-m', 'pip', 'install', '--upgrade', ...pkgs], {
        windowsHide: true,
      });
      proc.stdout.on('data', (d: Buffer) => onLog(d.toString('utf8')));
      proc.stderr.on('data', (d: Buffer) => onLog(d.toString('utf8')));
      proc.on('close', (code) => {
        if (code === 0) {
          onLog(`\n${backend} neural TTS installed successfully!\n`);
          resolve({ ok: true });
        } else {
          resolve({ ok: false, error: `pip exited with code ${code}` });
        }
      });
      proc.on('error', (err) => resolve({ ok: false, error: err.message }));
    });
  }

  private ensureWhisperWorker(model: string, device: string): Promise<void> {
    if (this.whisperProc && this.whisperReady && this.whisperModelLoaded === model) {
      return Promise.resolve();
    }
    if (this.whisperStarting && this.whisperStarting.model === model) {
      return this.whisperStarting.promise;
    }

    this.stopWhisperWorker();
    const promise = this.startWhisperWorker(model, device).finally(() => {
      if (this.whisperStarting?.promise === promise) this.whisperStarting = null;
    });
    this.whisperStarting = { model, promise };
    return promise;
  }

  private startWhisperWorker(model: string, device: string): Promise<void> {

    const workerScript = path.join(this.tempDir, 'whisper_worker.py');
    fs.writeFileSync(
      workerScript,
      `import sys, json, os
from faster_whisper import WhisperModel

model_name = sys.argv[1] if len(sys.argv) > 1 else "base.en"
req_device = sys.argv[2] if len(sys.argv) > 2 else "auto"

device = "cpu"
compute_type = "int8"
if req_device in ("cuda", "auto"):
    try:
        import ctranslate2
        if ctranslate2.get_cuda_device_count() > 0:
            device = "cuda"
            compute_type = "float16"
    except Exception:
        pass

try:
    model = WhisperModel(model_name, device=device, compute_type=compute_type)
except Exception:
    model = WhisperModel(model_name, device="cpu", compute_type="int8")

print(json.dumps({"ready": True, "device": device, "model": model_name}), flush=True)

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    try:
        req = json.loads(line)
        req_id = req["id"]
        wav_path = req["path"]
        segments, _ = model.transcribe(wav_path, beam_size=1, vad_filter=True)
        text = " ".join(seg.text.strip() for seg in segments).strip()
        print(json.dumps({"id": req_id, "text": text}), flush=True)
    except Exception as e:
        print(json.dumps({"id": req.get("id", ""), "error": str(e)}), flush=True)
`,
      'utf8'
    );

    return new Promise((resolve, reject) => {
      const proc = spawn('python', [workerScript, model, device], { windowsHide: true });
      this.whisperProc = proc;
      this.whisperStdoutBuf = '';
      let settled = false;
      const isCurrent = () => this.whisperProc === proc;

      const timeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          // Don't leave a half-started worker (possibly mid model download) running in the background.
          if (isCurrent()) this.stopWhisperWorker();
          else {
            try {
              proc.kill();
            } catch {
              // ignore
            }
          }
          reject(new Error('Whisper worker startup timed out'));
        }
      }, 60000);

      proc.stdin.on('error', () => {
        // ignore EPIPE from a dead worker; exit handler rejects pending requests
      });
      // Without an 'error' listener a missing `python` (ENOENT) crashed the whole main process.
      proc.on('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          reject(new Error(`Could not start faster-whisper worker: ${err.message}`));
        }
        if (isCurrent()) {
          this.whisperReady = false;
          this.whisperProc = null;
        }
      });

      proc.stdout.on('data', (chunk: Buffer) => {
        if (!isCurrent()) return;
        this.whisperStdoutBuf += chunk.toString('utf8');
        const lines = this.whisperStdoutBuf.split(/\r?\n/);
        this.whisperStdoutBuf = lines.pop() || '';
        for (const line of lines) {
          if (!line.trim().startsWith('{')) continue;
          try {
            const msg = JSON.parse(line.trim()) as {
              ready?: boolean;
              id?: string;
              text?: string;
              error?: string;
            };
            if (msg.ready && !settled) {
              settled = true;
              clearTimeout(timeout);
              this.whisperReady = true;
              this.whisperModelLoaded = model;
              resolve();
            } else if (msg.id && this.whisperPending.has(msg.id)) {
              const p = this.whisperPending.get(msg.id)!;
              this.whisperPending.delete(msg.id);
              if (msg.error) p.reject(new Error(msg.error));
              else p.resolve(msg.text || '');
            }
          } catch {
            // ignore non-JSON stdout
          }
        }
      });

      proc.stderr.on('data', () => {
        // model download progress logs go to stderr
      });

      proc.on('exit', () => {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          reject(new Error('faster-whisper worker exited (is faster-whisper installed?)'));
        }
        // A replaced worker exiting late must not null out / fail requests of its successor.
        if (!isCurrent()) return;
        this.whisperReady = false;
        this.whisperProc = null;
        for (const p of this.whisperPending.values()) {
          p.reject(new Error('Whisper worker exited'));
        }
        this.whisperPending.clear();
      });
    });
  }

  /**
   * Transcribes a recorded WAV buffer (16kHz mono PCM) using local Faster-Whisper or Windows Speech fallback.
   */
  async transcribeWav(
    wavBase64: string,
    voiceCfg: VoiceConfig
  ): Promise<{ text: string; engine: string; latencyMs: number }> {
    const start = Date.now();
    const wavBytes = Buffer.from(wavBase64 || '', 'base64');
    // Under ~0.25 s of 16-bit mono 16 kHz audio (a click, a stray key press): nothing to recognise.
    // Spawning a recogniser for it used to surface "speech recognition failed" with no voice use.
    if (wavBytes.length < 44 + 8000) return { text: '', engine: 'none', latencyMs: 0 };
    const wavPath = path.join(this.tempDir, `utt-${Date.now()}.wav`);
    fs.writeFileSync(wavPath, wavBytes);

    try {
      // Try warm Faster-Whisper worker first if selected or auto
      if (voiceCfg.sttEngine === 'faster-whisper' || voiceCfg.sttEngine === 'auto') {
        this.lastWhisperUsedAt = Date.now();
        try {
          await this.ensureWhisperWorker(voiceCfg.whisperModel, voiceCfg.whisperDevice);
          const text = await new Promise<string>((resolve, reject) => {
            const worker = this.whisperProc;
            if (!worker) {
              reject(new Error('Whisper worker is not running'));
              return;
            }
            const id = `req-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            // A hung worker used to leave the voice UI waiting forever.
            const timer = setTimeout(() => {
              if (this.whisperPending.delete(id)) reject(new Error('Whisper transcription timed out'));
            }, 90_000);
            this.whisperPending.set(id, {
              resolve: (t) => {
                clearTimeout(timer);
                resolve(t);
              },
              reject: (e) => {
                clearTimeout(timer);
                reject(e);
              },
            });
            try {
              worker.stdin.write(`${JSON.stringify({ id, path: wavPath })}\n`);
            } catch (err) {
              this.whisperPending.delete(id);
              clearTimeout(timer);
              reject(err instanceof Error ? err : new Error(String(err)));
            }
          });
          this.lastWhisperUsedAt = Date.now();
          return {
            text: text.trim(),
            engine: `faster-whisper (${voiceCfg.whisperModel})`,
            latencyMs: Date.now() - start,
          };
        } catch (err) {
          if (voiceCfg.sttEngine === 'faster-whisper') {
            throw err;
          }
        }
      }

      // Fallback on Windows: System.Speech.Recognition WAV file recognition
      if (os.platform() === 'win32') {
        const text = await new Promise<string>((resolve, reject) => {
          const ps = `
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Speech
  $rec = New-Object System.Speech.Recognition.SpeechRecognitionEngine
  $rec.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))
  $rec.SetInputToWaveFile('${psSingleQuoteEscape(wavPath)}')
  $out = @()
  # Bounded: a Recognize() that keeps throwing used to spin forever, flooding stderr.
  for ($i = 0; $i -lt 200; $i++) {
    $res = $rec.Recognize()
    if ($null -eq $res) { break }
    $out += $res.Text
  }
  $rec.Dispose()
  Write-Output ($out -join ' ')
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
`;
          execFile(
            'powershell.exe',
            ['-NoProfile', '-NonInteractive', '-Command', ps],
            // A cold PowerShell loading System.Speech while Ollama loads a model can take well over 15 s.
            { timeout: 40000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
            (err, stdout, stderr) => {
              if (err) {
                const timedOut = (err as NodeJS.ErrnoException & { killed?: boolean }).killed;
                const detail = String(stderr || '').trim().split(/\r?\n/)[0];
                reject(
                  new Error(
                    timedOut
                      ? 'Windows speech recognition took too long (the PC may be busy loading a model). Try again, or install Whisper in Settings > Voice for faster local speech-to-text.'
                      : `Windows speech recognition failed${detail ? `: ${detail.slice(0, 300)}` : ''}`
                  )
                );
              } else resolve(stdout.trim());
            }
          );
        });
        return {
          text,
          engine: 'windows-speech',
          latencyMs: Date.now() - start,
        };
      }

      return { text: '', engine: 'none', latencyMs: Date.now() - start };
    } finally {
      try {
        fs.unlinkSync(wavPath);
      } catch {
        // ignore
      }
    }
  }

  private safeUnlink(filePath: string): void {
    try {
      fs.unlinkSync(filePath);
    } catch {
      // ignore
    }
  }

  private killProc(proc: ChildProcess | null): void {
    if (!proc) return;
    try {
      proc.kill();
    } catch {
      // ignore
    }
  }

  private playWavFile(wavPath: string, expectedSeq?: number): Promise<void> {
    if (expectedSeq !== undefined && expectedSeq !== this.ttsSeq) {
      this.safeUnlink(wavPath);
      return Promise.resolve();
    }
    if (os.platform() !== 'win32' || !fs.existsSync(wavPath)) {
      this.safeUnlink(wavPath);
      return Promise.resolve();
    }
    this.killProc(this.ttsProc);
    this.ttsProc = null;
    const escaped = psSingleQuoteEscape(wavPath);
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        if (this.ttsProc === proc) this.ttsProc = null;
        this.safeUnlink(wavPath);
        resolve();
      };
      const proc = spawn(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          `$p = New-Object System.Media.SoundPlayer '${escaped}'; $p.PlaySync(); $p.Dispose()`,
        ],
        { windowsHide: true }
      );
      this.ttsProc = proc;
      proc.on('close', done);
      proc.on('error', done);
    });
  }

  /**
   * Smart TTS router: prefers local neural Kokoro / Piper / Edge-TTS when configured or available,
   * seamlessly falling back to zero-setup Windows SAPI with instant barge-in interrupt.
   */
  async speakWithEngine(
    text: string,
    voiceCfg: VoiceConfig
  ): Promise<void> {
    const clean = text.trim().slice(0, 1400);
    if (!clean) return;
    this.stopSpeaking();
    const seq = this.ttsSeq;

    const engine = voiceCfg.ttsEngine || 'auto';

    // Try Kokoro local neural TTS
    if (engine === 'kokoro') {
      const wavPath = path.join(this.tempDir, `tts-kokoro-${Date.now()}-${seq}.wav`);
      const ok = await new Promise<boolean>((resolve) => {
        const py = `import sys, soundfile as sf
from kokoro import KPipeline
p = KPipeline(lang_code='a')
chunks = [audio for _, _, audio in p(sys.argv[1], voice=sys.argv[3] or 'af_heart', speed=float(sys.argv[4]))]
import numpy as np
if chunks:
  sf.write(sys.argv[2], np.concatenate(chunks), 24000)
`;
        const child = execFile(
          'python',
          ['-c', py, clean, wavPath, voiceCfg.ttsVoice || 'af_heart', String(voiceCfg.ttsRate || 1.0)],
          { timeout: 20000, windowsHide: true },
          (err) => {
            if (this.ttsSynthProc === child) this.ttsSynthProc = null;
            resolve(!err && fs.existsSync(wavPath));
          }
        );
        this.ttsSynthProc = child;
      });
      if (seq !== this.ttsSeq) {
        this.safeUnlink(wavPath);
        return;
      }
      if (ok) {
        await this.playWavFile(wavPath, seq);
        return;
      }
      this.safeUnlink(wavPath);
    }

    // Try Edge Neural TTS (Microsoft high-quality neural voices via edge-tts Python CLI)
    if (engine === 'edge-tts') {
      const mp3Path = path.join(this.tempDir, `tts-edge-${Date.now()}-${seq}.mp3`);
      const ok = await new Promise<boolean>((resolve) => {
        const voice = voiceCfg.ttsVoice && voiceCfg.ttsVoice.includes('-') ? voiceCfg.ttsVoice : 'en-US-AriaNeural';
        const child = execFile(
          'python',
          ['-m', 'edge_tts', '--voice', voice, '--text', clean, '--write-media', mp3Path],
          { timeout: 12000, windowsHide: true },
          (err) => {
            if (this.ttsSynthProc === child) this.ttsSynthProc = null;
            resolve(!err && fs.existsSync(mp3Path));
          }
        );
        this.ttsSynthProc = child;
      });
      if (seq !== this.ttsSeq) {
        this.safeUnlink(mp3Path);
        return;
      }
      if (ok && os.platform() === 'win32') {
        this.killProc(this.ttsProc);
        this.ttsProc = null;
        const escaped = psSingleQuoteEscape(mp3Path);
        await new Promise<void>((resolve) => {
          let settled = false;
          const done = () => {
            if (settled) return;
            settled = true;
            if (this.ttsProc === proc) this.ttsProc = null;
            this.safeUnlink(mp3Path);
            resolve();
          };
          const ps = `Add-Type -AssemblyName presentationCore; $m = New-Object System.Windows.Media.MediaPlayer; $m.Open([uri]'${escaped}'); $m.Play(); Start-Sleep -Milliseconds 350; while($m.NaturalDuration.HasTimeSpan -and $m.Position -lt $m.NaturalDuration.TimeSpan){ Start-Sleep -Milliseconds 120 }; $m.Close()`;
          const proc = spawn('powershell.exe', ['-NoProfile', '-Command', ps], { windowsHide: true });
          this.ttsProc = proc;
          proc.on('close', done);
          proc.on('error', done);
        });
        return;
      }
      this.safeUnlink(mp3Path);
    }

    // Try Piper local ONNX TTS if installed
    if (engine === 'piper') {
      const wavPath = path.join(this.tempDir, `tts-piper-${Date.now()}-${seq}.wav`);
      const ok = await new Promise<boolean>((resolve) => {
        let settled = false;
        const args = voiceCfg.ttsVoice ? ['--model', voiceCfg.ttsVoice, '--output_file', wavPath] : ['--output_file', wavPath];
        const proc = spawn('piper', args, { windowsHide: true });
        this.ttsSynthProc = proc;
        const finish = (success: boolean) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (this.ttsSynthProc === proc) this.ttsSynthProc = null;
          resolve(success);
        };
        const timer = setTimeout(() => {
          this.killProc(proc);
          finish(false);
        }, 20000);
        proc.stdin.on('error', () => {
          // piper missing / exited early: handled by 'error'/'close'
        });
        proc.stdin.write(clean);
        proc.stdin.end();
        proc.on('close', (code) => finish(code === 0 && fs.existsSync(wavPath)));
        proc.on('error', () => finish(false));
      });
      if (seq !== this.ttsSeq) {
        this.safeUnlink(wavPath);
        return;
      }
      if (ok) {
        await this.playWavFile(wavPath, seq);
        return;
      }
      this.safeUnlink(wavPath);
    }

    if (seq !== this.ttsSeq) return;
    // Default / fallback: instant zero-setup Windows SAPI
    await this.speakWindowsSapi(clean, voiceCfg.ttsVoice || undefined, voiceCfg.ttsRate || 1.0, seq);
  }

  /**
   * Speaks a sentence immediately using native Windows SAPI TTS (low latency, supports instant stop/barge-in).
   */
  speakWindowsSapi(text: string, voiceName?: string, rate = 1.0, expectedSeq?: number): Promise<void> {
    if (os.platform() !== 'win32' || !text.trim()) return Promise.resolve();
    if (expectedSeq !== undefined) {
      if (expectedSeq !== this.ttsSeq) return Promise.resolve();
      this.killProc(this.ttsProc);
      this.ttsProc = null;
    } else {
      this.stopSpeaking();
    }

    // SAPI rate is -10..10 (map 0.5..2.0 roughly to -4..6)
    const sapiRate = Math.max(-6, Math.min(8, Math.round((rate - 1.0) * 6)));
    const safeText = psSingleQuoteEscape(text.replace(/[`"$\r\n]/g, ' ').slice(0, 1400));
    const voiceCmd = voiceName
      ? `try { $s.SelectVoice('${psSingleQuoteEscape(voiceName)}') } catch {}`
      : '';

    const script = `
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
${voiceCmd}
$s.Rate = ${sapiRate}
$s.Speak('${safeText}')
$s.Dispose()
`;

    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        if (this.ttsProc === proc) this.ttsProc = null;
        resolve();
      };
      const proc = spawn('powershell.exe', ['-NoProfile', '-Command', script], {
        windowsHide: true,
      });
      this.ttsProc = proc;
      proc.on('close', done);
      proc.on('error', done);
    });
  }

  stopSpeaking(): void {
    this.ttsSeq += 1;
    this.killProc(this.ttsSynthProc);
    this.ttsSynthProc = null;
    this.killProc(this.ttsProc);
    this.ttsProc = null;
  }

  stopWhisperWorker(): void {
    if (this.whisperProc) {
      try {
        this.whisperProc.kill();
      } catch {
        // ignore
      }
      this.whisperProc = null;
      this.whisperReady = false;
      this.whisperModelLoaded = '';
    }
    for (const p of this.whisperPending.values()) {
      p.reject(new Error('Whisper worker stopped'));
    }
    this.whisperPending.clear();
  }

  /** Stops the persistent Faster-Whisper Python daemon if unused for `maxIdleMs`. */
  unloadWhisperIfIdle(maxIdleMs: number, now = Date.now()): boolean {
    if (!this.whisperProc || this.whisperStarting || this.whisperPending.size > 0) return false;
    if (this.lastWhisperUsedAt <= 0 || now - this.lastWhisperUsedAt < maxIdleMs) return false;
    this.stopWhisperWorker();
    return true;
  }

  dispose(): void {
    this.stopSpeaking();
    this.stopWhisperWorker();
  }
}
