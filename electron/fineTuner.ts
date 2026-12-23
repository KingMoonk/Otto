import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AgentConfig,
  FineTuneCheck,
  FineTuneRun,
  FineTuneStage,
  FineTuneState,
} from '../shared/types';
import { isPreviewOn } from '../shared/featureStage';
import {
  BASE_MODEL_PRESETS,
  DEFAULT_AUTO_TRAIN,
  MIN_TRAIN_EXAMPLES,
  baseCandidatesForOllama,
  estimateTrainVramGb,
  evalCaseFromRow,
  paramsFromName,
  type EvalCase,
  type ResolvedBase,
} from '../shared/fineTune';
import type { OllamaClient } from './ollama';
import { resolveOllamaKeepAlive } from './modelMemoryManager';
import type { TraceRecorder } from './traceRecorder';

/**
 * In-app local fine-tuning: sets up a private Python env (CUDA PyTorch + Unsloth), trains a
 * QLoRA on Otto's own traces, imports the GGUF into Ollama, checks it, and can switch Otto to it.
 * Auto Train runs the same pipeline while the machine is idle.
 */

export { BASE_MODEL_PRESETS };

const MIN_EXAMPLES = MIN_TRAIN_EXAMPLES;
const LOG_LINES = 80;
const POLL_MS = 60_000;
const AUTO_FAIL_BACKOFF_MS = 6 * 60 * 60 * 1000;
const KEEP_AUTO_MODELS = 2;

interface PersistedState {
  runs: FineTuneRun[];
  lastTrainedAt: number;
  lastAutoFailAt?: number;
  switchedTo?: FineTuneState['switchedTo'];
}

interface PowerLike {
  getSystemIdleTime(): number;
  isOnBatteryPower(): boolean;
}

export interface FineTunerDeps {
  dataDir: string;
  kitDirs: string[];
  traces: TraceRecorder;
  ollama: OllamaClient;
  getConfig: () => AgentConfig;
  saveConfig: (cfg: AgentConfig) => void;
  isAgentBusy: () => boolean;
  power: PowerLike;
  onState: (s: FineTuneState) => void;
  log: (msg: string) => void;
}

const HF_REPO_RE = /^[A-Za-z0-9][\w.-]*\/[\w.-]+$/;

/** One Hugging Face repo checked: does it exist, hold trainable safetensors weights, and is it open? */
async function checkHfRepo(repo: string, fetchImpl: typeof fetch): Promise<ResolvedBase> {
  try {
    const res = await fetchImpl(`https://huggingface.co/api/models/${repo}`, { signal: AbortSignal.timeout(12_000) });
    if (res.status === 401 || res.status === 404) return { ok: false, error: `${repo} was not found on Hugging Face` };
    if (!res.ok) return { ok: false, error: `Hugging Face answered ${res.status} for ${repo}` };
    const info = (await res.json()) as {
      gated?: boolean | string;
      safetensors?: { total?: number; parameters?: Record<string, number> };
      siblings?: { rfilename: string }[];
    };
    if (info.gated) return { ok: false, error: `${repo} is gated (needs a Hugging Face login and approval)` };
    const files = (info.siblings || []).map((f) => f.rfilename);
    if (!files.some((f) => f.endsWith('.safetensors'))) {
      return { ok: false, error: files.some((f) => f.endsWith('.gguf')) ? `${repo} only has GGUF files, which can't be trained` : `${repo} has no safetensors weights` };
    }
    // bnb-4bit repos pack two weights per byte, so their reported total is off: trust the name first.
    const packed = /bnb-4bit/i.test(repo) || Boolean(info.safetensors?.parameters?.U8);
    const paramsB = paramsFromName(repo) ?? (!packed && info.safetensors?.total ? Math.round(info.safetensors.total / 1e8) / 10 : undefined);
    return { ok: true, repo, paramsB, vramGb: paramsB ? estimateTrainVramGb(paramsB) : undefined };
  } catch (err) {
    return { ok: false, error: `Couldn't reach Hugging Face: ${(err as Error).message}` };
  }
}

/**
 * Finds trainable weights for anything the user picks: a Hugging Face repo id, or an installed
 * Ollama model (mapped back to its original safetensors upload or its Unsloth family repo).
 */
export async function resolveTrainableBase(input: string, fetchImpl: typeof fetch = fetch): Promise<ResolvedBase> {
  const raw = input.trim();
  if (!raw) return { ok: false, error: 'No model given' };
  const preset = BASE_MODEL_PRESETS.find((p) => p.id === raw);
  if (preset) return { ok: true, repo: raw, paramsB: paramsFromName(preset.size), vramGb: estimateTrainVramGb(paramsFromName(preset.size) || 4) };
  const looksOllama = /:/.test(raw) || /^(?:hf\.co|huggingface\.co)\//i.test(raw) || !raw.includes('/');
  if (/^otto-tuned[:/]/i.test(raw)) {
    return { ok: false, error: 'Otto-tuned models are already trained. Pick the model they were trained from instead.' };
  }
  const tried = looksOllama ? baseCandidatesForOllama(raw) : HF_REPO_RE.test(raw) ? [raw] : [];
  if (!tried.length) {
    return { ok: false, error: `Couldn't map "${raw}" to a Hugging Face model. Paste its Hugging Face repo id instead (like Qwen/Qwen3-8B).` };
  }
  let last: ResolvedBase = { ok: false };
  for (const repo of tried) {
    last = await checkHfRepo(repo, fetchImpl);
    if (last.ok) return { ...last, tried };
  }
  return { ...last, tried };
}

/** Short tag-safe name of the base model, e.g. `qwen3-4b`. */
function slugOf(baseModel: string): string {
  const preset = BASE_MODEL_PRESETS.find((p) => p.id === baseModel);
  if (preset) return preset.slug;
  return (
    (baseModel.split('/').pop() || 'custom')
      .toLowerCase()
      .replace(/-bnb-4bit|-unsloth|-instruct(-\d+)?/g, '')
      .replace(/[^a-z0-9.]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 28) || 'custom'
  );
}

function stamp(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

/** The training script's OTTO_RESULT line. */
interface TrainResult {
  evalLossBefore?: number | null;
  evalLossAfter?: number | null;
  modelfile?: string;
  evalFile?: string;
  dpoPairs?: number;
  dpoError?: string | null;
}

/** Held-out cases for the tool-choice check (at most 10, tool-using ones first). */
function loadEvalCases(file: string): EvalCase[] {
  const cases: EvalCase[] = [];
  try {
    for (const ln of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      if (!ln.trim()) continue;
      try {
        const c = evalCaseFromRow(JSON.parse(ln));
        if (c) cases.push(c);
      } catch {
        // skip
      }
    }
  } catch {
    return [];
  }
  return [...cases.filter((c) => c.expectedTool), ...cases.filter((c) => !c.expectedTool)].slice(0, 10);
}

/** Runs a command and resolves with its exit code and output (no shell). */
function run(
  cmd: string,
  args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv; onLine?: (line: string) => void; timeoutMs?: number } = {}
): { child: ChildProcess; done: Promise<{ code: number; out: string }> } {
  const child = spawn(cmd, args, {
    cwd: opts.cwd,
    env: opts.env || process.env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  let pending = '';
  const feed = (buf: Buffer) => {
    const text = buf.toString('utf8');
    if (out.length < 200_000) out += text;
    pending += text;
    const parts = pending.split(/\r\n|\n|\r/);
    pending = parts.pop() || '';
    for (const p of parts) if (p.trim()) opts.onLine?.(p);
  };
  child.stdout?.on('data', feed);
  child.stderr?.on('data', feed);
  const done = new Promise<{ code: number; out: string }>((resolve) => {
    let timer: NodeJS.Timeout | undefined;
    if (opts.timeoutMs) timer = setTimeout(() => killTree(child), opts.timeoutMs);
    child.on('error', (err) => {
      if (timer) clearTimeout(timer);
      resolve({ code: -1, out: `${out}\n${err.message}` });
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      if (pending.trim()) opts.onLine?.(pending);
      resolve({ code: code ?? -1, out });
    });
  });
  return { child, done };
}

function killTree(child: ChildProcess): void {
  if (!child.pid || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  } else {
    child.kill('SIGTERM');
  }
}

export class FineTuner {
  private deps: FineTunerDeps;
  private dir: string;
  private venvDir: string;
  private persisted: PersistedState = { runs: [], lastTrainedAt: 0 };
  private state: FineTuneState;
  private child: ChildProcess | null = null;
  private cancelRequested = false;
  private timer: NodeJS.Timeout | null = null;
  private emitTimer: NodeJS.Timeout | null = null;
  private warmPending: string | null = null;

  constructor(deps: FineTunerDeps) {
    this.deps = deps;
    this.dir = path.join(deps.dataDir, 'finetune');
    this.venvDir = path.join(this.dir, '.venv');
    fs.mkdirSync(this.dir, { recursive: true });
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(this.dir, 'state.json'), 'utf8')) as Partial<PersistedState>;
      this.persisted = {
        runs: Array.isArray(raw.runs) ? raw.runs.slice(0, 50) : [],
        lastTrainedAt: Number(raw.lastTrainedAt) || 0,
        lastAutoFailAt: raw.lastAutoFailAt,
        switchedTo: raw.switchedTo,
      };
    } catch {
      // first run
    }
    this.state = {
      stage: 'idle',
      message: '',
      logTail: [],
      checks: [],
      envReady: this.envReady(),
      runs: this.persisted.runs,
      trainableTotal: 0,
      trainableNew: 0,
      switchedTo: this.persisted.switchedTo,
    };
  }

  // ---------- state ----------

  getState(): FineTuneState {
    this.refreshCounts();
    return { ...this.state, logTail: [...this.state.logTail], runs: [...this.persisted.runs] };
  }

  private refreshCounts(): void {
    try {
      this.state.trainableTotal = this.deps.traces.countTrainable(0);
      this.state.trainableNew = this.deps.traces.countTrainable(this.persisted.lastTrainedAt);
    } catch {
      // dataset unreadable; keep old counts
    }
  }

  private save(): void {
    try {
      fs.writeFileSync(path.join(this.dir, 'state.json'), JSON.stringify(this.persisted, null, 2), 'utf8');
    } catch {
      // ignore disk errors
    }
  }

  private emit(now = false): void {
    if (now) {
      if (this.emitTimer) clearTimeout(this.emitTimer);
      this.emitTimer = null;
      this.deps.onState(this.getState());
      return;
    }
    if (this.emitTimer) return;
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null;
      this.deps.onState(this.getState());
    }, 400);
  }

  private setStage(stage: FineTuneStage, message: string, progress?: number): void {
    this.state.stage = stage;
    this.state.message = message;
    this.state.progress = progress;
    if (stage !== 'training') {
      this.state.step = undefined;
      this.state.totalSteps = undefined;
    }
    this.pushLog(`== ${message}`);
    this.emit(true);
  }

  private pushLog(line: string): void {
    // Strip every terminal control sequence (colours, cursor moves, spinner redraws).
    const clean = line
      .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
      .replace(/[⠀-⣿]/g, '')
      .replace(/[\x00-\x08\x0b-\x1f]/g, '')
      .trim()
      .slice(0, 400);
    if (!clean) return;
    const tail = this.state.logTail;
    // Progress lines ("copying file sha256:... 62%", "step 3/9 ...") replace the previous one.
    const key = (s: string) => s.replace(/\d+(\.\d+)?%.*$|\d+\s*\/\s*\d+.*$/, '').trim();
    const prev = tail[tail.length - 1];
    if (prev !== undefined && /\d%|\d+\s*\/\s*\d+/.test(clean) && key(prev) === key(clean) && key(clean)) {
      tail[tail.length - 1] = clean;
    } else if (prev === clean) {
      return;
    } else {
      tail.push(clean);
    }
    if (this.state.logTail.length > LOG_LINES) this.state.logTail.splice(0, this.state.logTail.length - LOG_LINES);
    this.emit();
  }

  isBusy(): boolean {
    return ['checking', 'installing', 'preparing', 'training', 'exporting', 'importing', 'testing'].includes(
      this.state.stage
    );
  }

  // ---------- environment ----------

  private venvPython(): string {
    return process.platform === 'win32'
      ? path.join(this.venvDir, 'Scripts', 'python.exe')
      : path.join(this.venvDir, 'bin', 'python');
  }

  private envReady(): boolean {
    return fs.existsSync(path.join(this.venvDir, '.otto-ready')) && fs.existsSync(this.venvPython());
  }

  private kitScript(): string | null {
    for (const d of this.deps.kitDirs) {
      const p = path.join(d, 'train_jack_qlora.py');
      if (fs.existsSync(p)) return p;
    }
    return null;
  }

  /** Finds a Python 3.10-3.13 interpreter: the py launcher first (Windows), then python3/python. */
  private async findPython(): Promise<{ cmd: string; args: string[]; version: string } | null> {
    const candidates: { cmd: string; args: string[] }[] =
      process.platform === 'win32'
        ? [
            { cmd: 'py', args: ['-3.12'] },
            { cmd: 'py', args: ['-3.11'] },
            { cmd: 'py', args: ['-3.13'] },
            { cmd: 'py', args: ['-3.10'] },
            { cmd: 'python', args: [] },
          ]
        : [
            { cmd: 'python3.12', args: [] },
            { cmd: 'python3.11', args: [] },
            { cmd: 'python3', args: [] },
          ];
    for (const c of candidates) {
      const r = await run(c.cmd, [...c.args, '--version'], { timeoutMs: 8000 }).done;
      const m = /Python (3)\.(\d+)\.\d+/.exec(r.out);
      if (r.code === 0 && m && Number(m[2]) >= 10 && Number(m[2]) <= 13) {
        return { ...c, version: `${m[1]}.${m[2]}` };
      }
    }
    return null;
  }

  async check(): Promise<FineTuneState> {
    if (this.isBusy()) return this.getState();
    const checks: FineTuneCheck[] = [];
    const gpu = await run('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'], {
      timeoutMs: 8000,
    }).done;
    const gpuLine = gpu.code === 0 ? gpu.out.trim().split(/\r?\n/)[0] : '';
    const [gpuName, memStr] = gpuLine.split(',').map((x) => x.trim());
    const memGb = Number(memStr) / 1024;
    checks.push({
      id: 'gpu',
      label: 'NVIDIA GPU',
      ok: Boolean(gpuName) && memGb >= 5.5,
      detail: gpuName
        ? `${gpuName} · ${memGb.toFixed(1)} GB${memGb < 5.5 ? ' (need about 6 GB+)' : ''}`
        : 'No NVIDIA GPU found (nvidia-smi). Training needs CUDA.',
    });
    const py = await this.findPython();
    checks.push({
      id: 'python',
      label: 'Python 3.10–3.13',
      ok: Boolean(py),
      detail: py ? `Python ${py.version}` : 'Not found. Install Python 3.12 from python.org, then re-check.',
    });
    const ol = await run('ollama', ['--version'], { timeoutMs: 8000 }).done;
    checks.push({
      id: 'ollama',
      label: 'Ollama CLI',
      ok: ol.code === 0,
      detail: ol.code === 0 ? ol.out.trim().split(/\r?\n/).pop() || 'found' : 'ollama not on PATH',
    });
    const ready = this.envReady();
    checks.push({
      id: 'env',
      label: 'Training environment',
      ok: ready && Boolean(this.kitScript()),
      detail: !this.kitScript()
        ? 'Training script missing from this install.'
        : ready
          ? `Ready (${this.venvDir})`
          : 'Not set up yet. Set up installs CUDA PyTorch + Unsloth (~6 GB download).',
    });
    this.state.checks = checks;
    this.state.envReady = ready;
    this.emit(true);
    return this.getState();
  }

  /** Creates the private venv and installs CUDA PyTorch + Unsloth. */
  async setup(): Promise<{ ok: boolean; error?: string }> {
    if (this.isBusy()) return { ok: false, error: 'Busy' };
    this.cancelRequested = false;
    this.setStage('installing', 'Setting up the training environment');
    const py = await this.findPython();
    if (!py) return this.fail('Python 3.10–3.13 not found. Install Python 3.12 and try again.');
    const vpy = this.venvPython();
    const total = 5;
    const step = async (i: number, label: string, cmd: string, args: string[]): Promise<{ code: number; out: string }> => {
      this.setStage('installing', label, i / total);
      const r = run(cmd, args, { cwd: this.dir, onLine: (l) => this.pushLog(l) });
      this.child = r.child;
      const res = await r.done;
      this.child = null;
      return res;
    };

    if (!fs.existsSync(vpy)) {
      const r = await step(0, 'Creating a private Python environment', py.cmd, [...py.args, '-m', 'venv', this.venvDir]);
      if (this.cancelRequested) return this.cancelled();
      if (r.code !== 0) return this.fail('Creating the Python environment failed. See the log.');
    }
    let r = await step(1, 'Updating pip', vpy, ['-m', 'pip', 'install', '--upgrade', 'pip']);
    if (this.cancelRequested) return this.cancelled();
    if (r.code !== 0) return this.fail('Updating pip failed. See the log.');

    // Unsloth first: it pins its own torch / xformers versions (and on Windows pulls the CPU build).
    r = await step(2, 'Installing Unsloth and training libraries (large download)', vpy, [
      '-m', 'pip', 'install', '--upgrade', 'unsloth', 'trl', 'datasets', 'transformers', 'accelerate', 'bitsandbytes',
    ]);
    if (this.cancelRequested) return this.cancelled();
    if (r.code !== 0) return this.fail('Installing Unsloth failed. See the log.');

    // Then swap in the CUDA build of exactly the torch version Unsloth chose.
    if (process.platform !== 'darwin') {
      const ver = await run(vpy, ['-c', 'import torch, torchvision; print(torch.__version__, torchvision.__version__)'], { timeoutMs: 120_000 }).done;
      const m = /(\d+\.\d+\.\d+)(\+\w+)?\s+(\d+\.\d+\.\d+)/.exec(ver.out);
      if (!m) return this.fail('Could not read the installed PyTorch version. See the log.');
      const [, torchVer, localTag, visionVer] = m;
      if (!localTag || !/cu\d+/.test(localTag)) {
        const indexes = await this.cudaIndexes();
        if (indexes.length === 0) {
          return this.fail('Your NVIDIA driver is too old for current PyTorch (needs CUDA 12.6+). Update the driver, then run Set up again.');
        }
        let swapped = false;
        for (const idx of indexes) {
          if (this.cancelRequested) return this.cancelled();
          r = await step(3, `Installing PyTorch ${torchVer} with GPU support (${idx}, large download)`, vpy, [
            '-m', 'pip', 'install', '--force-reinstall', '--no-deps',
            `torch==${torchVer}`, `torchvision==${visionVer.split('.').slice(0, 2).join('.')}.*`,
            '--index-url', `https://download.pytorch.org/whl/${idx}`,
          ]);
          if (r.code === 0) {
            swapped = true;
            break;
          }
          this.pushLog(`No ${idx} build of torch ${torchVer}; trying the next one.`);
        }
        if (this.cancelRequested) return this.cancelled();
        if (!swapped) return this.fail(`No GPU build of PyTorch ${torchVer} was found for your driver. See the log.`);
      }
    }

    r = await step(4, 'Checking the GPU and Unsloth from Python', vpy, [
      '-c',
      'import torch,sys; ok=torch.cuda.is_available(); print("CUDA", ok, torch.__version__, torch.version.cuda); sys.exit(0 if ok else 3)',
    ]);
    if (this.cancelRequested) return this.cancelled();
    if (r.code !== 0) {
      return this.fail(
        r.code === 3
          ? 'PyTorch cannot see the GPU. Update the NVIDIA driver, then run Set up again.'
          : 'Checking the GPU failed. See the log.'
      );
    }
    r = await step(4, 'Checking Unsloth loads', vpy, ['-c', 'import unsloth; print("unsloth", unsloth.__version__)']);
    if (this.cancelRequested) return this.cancelled();
    if (r.code !== 0) return this.fail('Unsloth is installed but does not load. See the log.');
    fs.writeFileSync(path.join(this.venvDir, '.otto-ready'), new Date().toISOString(), 'utf8');
    this.state.envReady = true;
    this.setStage('idle', 'Training environment ready');
    await this.check();
    return { ok: true };
  }

  /** CUDA wheel indexes this driver can run, best first (from nvidia-smi's CUDA version). */
  private async cudaIndexes(): Promise<string[]> {
    const res = await run('nvidia-smi', [], { timeoutMs: 8000 }).done;
    const m = /CUDA(?: UMD)? Version:\s*(\d+)\.(\d+)/.exec(res.out);
    if (!m) return ['cu128', 'cu126'];
    const v = Number(m[1]) + Number(m[2]) / 10;
    const out: string[] = [];
    if (v >= 13.0) out.push('cu130');
    if (v >= 12.8) out.push('cu128');
    if (v >= 12.6) out.push('cu126');
    return out;
  }

  private fail(message: string): { ok: false; error: string } {
    this.setStage('error', message);
    return { ok: false, error: message };
  }

  private cancelled(): { ok: false; error: string } {
    this.setStage('cancelled', 'Cancelled');
    return { ok: false, error: 'Cancelled' };
  }

  cancel(): void {
    if (!this.isBusy()) return;
    this.cancelRequested = true;
    if (this.child) killTree(this.child);
    this.pushLog('Cancelling...');
  }

  // ---------- training ----------

  async train(opts: { baseModel?: string; epochs?: number; auto?: boolean } = {}): Promise<{ ok: boolean; error?: string }> {
    if (this.isBusy()) return { ok: false, error: 'A training job is already running.' };
    const script = this.kitScript();
    if (!script) return this.fail('Training script missing from this install.');
    if (!this.envReady()) return this.fail('Set up the training environment first.');
    const cfg = this.deps.getConfig();
    const auto = Boolean(opts.auto);
    const at = { ...DEFAULT_AUTO_TRAIN, ...(cfg.intelligence.autoTrain || {}) };
    const baseModel = (opts.baseModel || at.baseModel).trim();
    const epochs = Math.min(5, Math.max(1, Math.round(opts.epochs || at.epochs)));
    const startedAt = Date.now();
    const runId = `ft-${stamp(startedAt)}`;
    const version = 1 + this.persisted.runs.reduce((mx, r) => Math.max(mx, r.version || 0), 0);
    // e.g. otto-tuned:v3-qwen3-4b-20261218-1405 (version, base, when).
    const tag = `otto-tuned:v${version}-${slugOf(baseModel)}-${stamp(startedAt)}`;
    const runDir = path.join(this.dir, 'runs', runId);
    const runRec: FineTuneRun = { id: runId, startedAt, baseModel, tag, version, epochs, examples: 0, auto, status: 'error' };

    this.cancelRequested = false;
    this.state.logTail = [];
    this.state.runId = runId;
    this.state.auto = auto;
    this.setStage('preparing', auto ? 'Auto Train: preparing examples' : 'Preparing examples');

    const finish = (status: FineTuneRun['status'], error?: string) => {
      runRec.status = status;
      runRec.finishedAt = Date.now();
      if (error) runRec.error = error;
      this.persisted.runs = [runRec, ...this.persisted.runs.filter((r) => r.id !== runId)].slice(0, 50);
      if (auto && status === 'error') this.persisted.lastAutoFailAt = Date.now();
      this.save();
    };

    try {
      const datasetPath = path.join(runDir, 'train.jsonl');
      const examples = this.deps.traces.buildTrainingSet(datasetPath);
      runRec.examples = examples;
      if (examples < MIN_EXAMPLES) {
        finish('error', `Only ${examples} usable examples`);
        return this.fail(`Only ${examples} usable examples; need at least ${MIN_EXAMPLES} (100+ is better).`);
      }
      this.pushLog(`${examples} examples (de-duplicated, failed turns and excluded examples left out)`);
      let pairsPath = '';
      if (at.preferencePass !== false) {
        pairsPath = path.join(runDir, 'pairs.jsonl');
        const pairs = this.deps.traces.buildPreferenceSet(pairsPath);
        this.pushLog(
          pairs > 0
            ? `${pairs} preference pairs (answers you turned down or redid, next to the better answer)`
            : 'No preference pairs yet (they come from answers you reject in review or regenerate)'
        );
        if (pairs === 0) pairsPath = '';
      }

      // Free the GPU: Ollama models and training can't share 8GB.
      const st = await this.deps.ollama.getStatus(cfg.ollamaBaseUrl);
      for (const m of st.runningModels || []) {
        this.pushLog(`Unloading ${m.name} from GPU`);
        await this.deps.ollama.unloadModel(cfg.ollamaBaseUrl, m.name);
      }
      if (this.cancelRequested) {
        finish('cancelled');
        return this.cancelled();
      }

      // ---- train + export (one Python process) ----
      this.setStage('training', `Training ${baseModel.split('/').pop()} on ${examples} examples`, 0);
      const outDir = path.join(runDir, 'out');
      let result: TrainResult | null = null;
      const r = run(
        this.venvPython(),
        [
          '-u', script, '--dataset', datasetPath, '--base-model', baseModel, '--output-dir', outDir,
          '--ollama-name', tag, '--epochs', String(epochs), '--min-examples', String(MIN_EXAMPLES),
          ...(pairsPath ? ['--dpo', pairsPath] : []),
        ],
        {
          cwd: runDir,
          env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1', TOKENIZERS_PARALLELISM: 'false' },
          onLine: (line) => {
            const m = /^OTTO_(STAGE|PROGRESS|RESULT) (.*)$/.exec(line.trim());
            if (!m) {
              this.pushLog(line);
              return;
            }
            if (m[1] === 'PROGRESS') {
              const [step, total] = m[2].split(' ').map(Number);
              if (total > 0) {
                this.state.step = step;
                this.state.totalSteps = total;
                this.state.progress = step / total;
                this.state.message = `Training: step ${step} of ${total}`;
                this.emit();
              }
            } else if (m[1] === 'STAGE') {
              const stageName = m[2].trim();
              if (stageName === 'exporting') this.setStage('exporting', 'Merging and exporting GGUF (several minutes)');
              else if (stageName === 'preference') {
                this.state.message = 'Preference pass: learning from answers you turned down';
                this.pushLog(this.state.message);
              }
              else if (stageName === 'evaluating') {
                this.state.message = 'Measuring held-out loss';
                this.pushLog('Measuring held-out loss');
              } else if (stageName === 'loading') {
                this.state.message = 'Loading the base model (first run downloads it)';
                this.pushLog(this.state.message);
              }
            } else {
              try {
                result = JSON.parse(m[2]);
              } catch {
                // ignore
              }
            }
          },
        }
      );
      this.child = r.child;
      const res = await r.done;
      this.child = null;
      if (this.cancelRequested) {
        finish('cancelled');
        return this.cancelled();
      }
      const out = result as TrainResult | null;
      if (res.code !== 0 || !out?.modelfile) {
        const oom = /out of memory|CUDA error: out of memory/i.test(res.out);
        const msg = oom
          ? 'The GPU ran out of memory. Close other GPU apps or pick a smaller base model.'
          : `Training failed (exit ${res.code}). See the log.`;
        finish('error', msg);
        return this.fail(msg);
      }
      runRec.evalLossBefore = out.evalLossBefore ?? undefined;
      runRec.evalLossAfter = out.evalLossAfter ?? undefined;
      if (out.dpoPairs) runRec.preferencePairs = out.dpoPairs;
      if (out.dpoError) this.pushLog(`Preference pass skipped: ${out.dpoError}`);

      // ---- import into Ollama ----
      this.setStage('importing', `Adding ${tag} to Ollama`);
      const c = run('ollama', ['create', tag, '-f', out.modelfile], { cwd: runDir, onLine: (l) => this.pushLog(l) });
      this.child = c.child;
      const cres = await c.done;
      this.child = null;
      if (cres.code !== 0) {
        finish('error', 'ollama create failed');
        return this.fail('Importing into Ollama failed. See the log.');
      }

      // ---- check it still calls tools ----
      this.setStage('testing', 'Checking the new model can still call tools');
      runRec.toolSmokeOk = await this.toolSmokeTest(cfg.ollamaBaseUrl, tag);
      const lossOk =
        runRec.evalLossBefore === undefined ||
        runRec.evalLossAfter === undefined ||
        runRec.evalLossAfter < runRec.evalLossBefore * 0.97;

      // Re-ask held-out requests to the new model and to the model in use now: does it still
      // pick the right tool as often?
      let toolsOk = true;
      if (runRec.toolSmokeOk && out.evalFile && !this.cancelRequested) {
        const cases = loadEvalCases(out.evalFile);
        if (cases.length >= 3) {
          this.setStage('testing', `Comparing tool choices on ${cases.length} held-out requests`);
          runRec.toolAgreement = await this.toolAgreement(cfg.ollamaBaseUrl, tag, cases);
          const current = cfg.activeModel;
          const installed = (await this.deps.ollama.getStatus(cfg.ollamaBaseUrl)).installedModels || [];
          if (current && current !== tag && installed.some((m) => m.name === current || m.name === `${current}:latest`)) {
            runRec.comparedWith = current;
            runRec.toolAgreementBase = await this.toolAgreement(cfg.ollamaBaseUrl, current, cases);
          }
          const pct = (v?: number) => (v === undefined ? '?' : `${Math.round(v * 100)}%`);
          this.pushLog(
            `Right tool picked: new model ${pct(runRec.toolAgreement)}` +
              (runRec.comparedWith ? `, ${runRec.comparedWith} ${pct(runRec.toolAgreementBase)}` : '')
          );
          if (runRec.toolAgreement !== undefined) {
            const floor = runRec.toolAgreementBase !== undefined ? runRec.toolAgreementBase - 0.1 : 0.5;
            toolsOk = runRec.toolAgreement >= floor;
          }
        }
      }
      runRec.passedGate = Boolean(runRec.toolSmokeOk) && lossOk && toolsOk;
      this.persisted.lastTrainedAt = startedAt;
      this.persisted.lastAutoFailAt = undefined;

      // Remove the large intermediate files; the model now lives in Ollama.
      try {
        fs.rmSync(outDir, { recursive: true, force: true });
      } catch {
        // ignore
      }

      if (runRec.passedGate && auto && at.autoSwitch) {
        const prev = this.deps.getConfig().activeModel;
        runRec.previousModel = prev;
        this.switchTo(tag, prev, runId);
        await this.pruneOldAutoModels(tag);
      }
      finish('done');
      this.setStage(
        'done',
        runRec.passedGate
          ? `${tag} is ready${this.persisted.switchedTo?.runId === runId ? ' and now active' : ''}`
          : `${tag} trained but did not pass the check (${
              !runRec.toolSmokeOk ? 'tool calling broke' : !toolsOk ? 'it picks the right tool less often' : 'no clear improvement'
            }); Otto keeps your current model`,
        1
      );
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      finish('error', msg);
      return this.fail(msg);
    } finally {
      this.child = null;
      this.refreshCounts();
      this.emit(true);
    }
  }

  /**
   * Share of held-out requests where `model`'s first move matches the recorded good answer:
   * the same tool, or answering directly when the good answer used no tool.
   */
  private async toolAgreement(baseUrl: string, model: string, cases: EvalCase[]): Promise<number | undefined> {
    const url = `${(baseUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '')}/api/chat`;
    let asked = 0;
    let agree = 0;
    for (const c of cases) {
      if (this.cancelRequested) break;
      const body: Record<string, unknown> = {
        model,
        stream: false,
        think: false,
        options: { temperature: 0, num_ctx: 8192, num_predict: 512 },
        messages: c.prompt,
        ...(c.tools && c.tools.length ? { tools: c.tools } : {}),
      };
      try {
        let res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(120_000), body: JSON.stringify(body) });
        if (res.status === 400) {
          // Models without a thinking switch reject `think`.
          delete body.think;
          res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(120_000), body: JSON.stringify(body) });
        }
        if (!res.ok) continue;
        const data = (await res.json()) as { message?: { tool_calls?: { function?: { name?: string } }[] } };
        const got = data.message?.tool_calls?.[0]?.function?.name || null;
        asked++;
        if (got === c.expectedTool) agree++;
      } catch {
        // timeouts count as not asked
      }
    }
    try {
      // Free the GPU again.
      await fetch(url.replace(/\/api\/chat$/, '/api/generate'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, keep_alive: 0 }) });
    } catch {
      // ignore
    }
    return asked >= 3 ? agree / asked : undefined;
  }

  /** Asks the model to read a file with a read_file tool; passes if it answers with a tool call. */
  private async toolSmokeTest(baseUrl: string, model: string): Promise<boolean> {
    const url = `${(baseUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '')}/api/chat`;
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(180_000),
        body: JSON.stringify({
          model,
          stream: false,
          keep_alive: 0,
          options: { temperature: 0.2, num_ctx: 4096 },
          messages: [{ role: 'user', content: 'Open package.json in this project and tell me its name.' }],
          tools: [
            {
              type: 'function',
              function: {
                name: 'read_file',
                description: 'Read a file from the workspace',
                parameters: {
                  type: 'object',
                  properties: { path: { type: 'string', description: 'Workspace-relative path' } },
                  required: ['path'],
                },
              },
            },
          ],
        }),
      });
      if (!res.ok) {
        this.pushLog(`Tool check: HTTP ${res.status} ${(await res.text().catch(() => '')).slice(0, 200)}`);
        return false;
      }
      const data = (await res.json()) as { message?: { tool_calls?: { function?: { name?: string } }[] } };
      const ok = Boolean(data.message?.tool_calls?.some((c) => c.function?.name === 'read_file'));
      this.pushLog(ok ? 'Tool check passed: the model called read_file' : 'Tool check failed: no tool call');
      return ok;
    } catch (err) {
      this.pushLog(`Tool check error: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }

  // ---------- switching ----------

  private switchTo(tag: string, from: string, runId: string): void {
    const cfg = this.deps.getConfig();
    this.deps.saveConfig({ ...cfg, activeModel: tag });
    this.persisted.switchedTo = { tag, from, runId };
    this.state.switchedTo = this.persisted.switchedTo;
    this.warmPending = tag;
    this.save();
  }

  /** Make a trained model Otto's active model (from the runs list). */
  useModel(tag: string): void {
    const cfg = this.deps.getConfig();
    if (cfg.activeModel === tag) return;
    const run = this.persisted.runs.find((r) => r.tag === tag);
    this.switchTo(tag, cfg.activeModel, run?.id || '');
    this.emit(true);
  }

  /** Undo an automatic switch: go back to the model Otto used before. */
  undoSwitch(): void {
    const sw = this.persisted.switchedTo;
    if (!sw) return;
    const cfg = this.deps.getConfig();
    if (cfg.activeModel === sw.tag) this.deps.saveConfig({ ...cfg, activeModel: sw.from });
    this.dismissSwitch();
  }

  dismissSwitch(): void {
    this.persisted.switchedTo = undefined;
    this.state.switchedTo = undefined;
    this.save();
    this.emit(true);
  }

  async deleteRun(runId: string): Promise<void> {
    const rec = this.persisted.runs.find((r) => r.id === runId);
    if (!rec) return;
    const cfg = this.deps.getConfig();
    if (rec.status === 'done' && cfg.activeModel !== rec.tag) {
      await this.deps.ollama.deleteModel(cfg.ollamaBaseUrl, rec.tag).catch(() => undefined);
    }
    try {
      fs.rmSync(path.join(this.dir, 'runs', runId), { recursive: true, force: true });
    } catch {
      // ignore
    }
    this.persisted.runs = this.persisted.runs.filter((r) => r.id !== runId);
    this.save();
    this.emit(true);
  }

  /** Keeps disk use bounded: older auto-trained models that aren't active are removed. */
  private async pruneOldAutoModels(keepTag: string): Promise<void> {
    const cfg = this.deps.getConfig();
    const autoDone = this.persisted.runs.filter((r) => r.auto && r.status === 'done' && r.tag !== keepTag);
    for (const old of autoDone.slice(KEEP_AUTO_MODELS - 1)) {
      if (old.tag === cfg.activeModel || old.tag === this.persisted.switchedTo?.from) continue;
      await this.deps.ollama.deleteModel(cfg.ollamaBaseUrl, old.tag).catch(() => undefined);
      old.status = 'cancelled';
      old.error = 'Removed to save disk space (older auto-trained model)';
    }
  }

  // ---------- auto train ----------

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), POLL_MS);
    this.refreshCounts();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.cancel();
  }

  /** Called when the user starts an agent turn: an auto run gives the GPU back. */
  onUserTurn(): void {
    if (this.isBusy() && this.state.auto) {
      this.pushLog('You started using Otto, so Auto Train stopped. It will try again next time you are idle.');
      this.cancel();
    }
  }

  private async tick(): Promise<void> {
    const idleSec = this.deps.power.getSystemIdleTime();
    // User is back: preload the freshly switched model so the first reply is fast.
    if (this.warmPending && idleSec < 60) {
      const tag = this.warmPending;
      this.warmPending = null;
      const base = this.deps.getConfig().ollamaBaseUrl.replace(/\/+$/, '');
      const keepAlive = resolveOllamaKeepAlive(this.deps.getConfig().intelligence.idleUnloadMinutes);
      fetch(`${base}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: tag, prompt: '', keep_alive: keepAlive }),
      }).catch(() => undefined);
      this.emit(true);
    }
    const cfg = this.deps.getConfig();
    const at = { ...DEFAULT_AUTO_TRAIN, ...(cfg.intelligence.autoTrain || {}) };
    if (!at.enabled || !isPreviewOn(cfg, 'training') || this.isBusy() || !this.envReady()) return;
    if (idleSec < at.idleMinutes * 60) return;
    if (at.requireAcPower && this.deps.power.isOnBatteryPower()) return;
    if (this.deps.isAgentBusy()) return;
    if (this.persisted.lastAutoFailAt && Date.now() - this.persisted.lastAutoFailAt < AUTO_FAIL_BACKOFF_MS) return;
    this.refreshCounts();
    if (this.state.trainableNew < at.minNewExamples) return;
    this.deps.log(`Auto Train starting: ${this.state.trainableNew} new examples, idle ${Math.round(idleSec / 60)} min`);
    void this.train({ auto: true, baseModel: at.baseModel, epochs: at.epochs });
  }
}
