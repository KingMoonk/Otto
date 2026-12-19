import type { AutoTrainConfig } from './types';

export const DEFAULT_AUTO_TRAIN: AutoTrainConfig = {
  enabled: false,
  idleMinutes: 20,
  minNewExamples: 50,
  requireAcPower: true,
  autoSwitch: true,
  baseModel: 'unsloth/Qwen3-4B-Instruct-2507-bnb-4bit',
  epochs: 2,
  preferencePass: true,
};

export const BASE_MODEL_PRESETS: { id: string; label: string; size: string; slug: string; note: string }[] = [
  { id: 'unsloth/Qwen3-4B-Instruct-2507-bnb-4bit', label: 'Qwen3 4B Instruct', size: '4b', slug: 'qwen3-4b', note: 'Fast, good tool calling, ~4GB VRAM to train' },
  { id: 'unsloth/Qwen3-8B-bnb-4bit', label: 'Qwen3 8B', size: '8b', slug: 'qwen3-8b', note: 'Stronger, ~6GB VRAM, about 2x slower' },
  { id: 'unsloth/Qwen2.5-Coder-7B-Instruct-bnb-4bit', label: 'Qwen2.5 Coder 7B', size: '7b', slug: 'qwen2.5-coder-7b', note: 'Code-focused, ~5GB VRAM' },
  { id: 'unsloth/Llama-3.2-3B-Instruct-bnb-4bit', label: 'Llama 3.2 3B', size: '3b', slug: 'llama3.2-3b', note: 'Smallest and fastest, weaker at tools' },
];

/** Friendly label for a base model id (preset label, else the repo name). */
export function baseModelLabel(baseModel: string): string {
  const p = BASE_MODEL_PRESETS.find((x) => x.id === baseModel);
  return p ? p.label : baseModel.split('/').pop()!.replace(/-bnb-4bit$|-unsloth/gi, '');
}

/** Minimum usable examples before a run is allowed. */
export const MIN_TRAIN_EXAMPLES = 20;

/** One held-out request for the tool-choice check: what to send, and the tool the good answer used first. */
export interface EvalCase {
  prompt: { role: string; content: string }[];
  tools?: unknown[];
  /** Tool the recorded good answer called first, or null when it answered directly. */
  expectedTool: string | null;
}

/** Turns a held-out training row ({messages, tools}) into a tool-choice case, or null if unusable. */
export function evalCaseFromRow(row: {
  messages?: { role: string; content?: string; tool_calls?: { function?: { name?: string } }[] }[];
  tools?: unknown[] | null;
}): EvalCase | null {
  const msgs = row.messages || [];
  const u = msgs.findIndex((m) => m.role === 'user');
  if (u < 0) return null;
  const firstReply = msgs.slice(u + 1).find((m) => m.role === 'assistant');
  if (!firstReply) return null;
  const expectedTool = firstReply.tool_calls?.[0]?.function?.name || null;
  return {
    prompt: msgs.slice(0, u + 1).map((m) => ({ role: m.role, content: m.content || '' })),
    ...(row.tools && row.tools.length ? { tools: row.tools } : {}),
    expectedTool,
  };
}

/** What a base model looks like once its Hugging Face repo has been checked. */
export interface ResolvedBase {
  ok: boolean;
  /** Hugging Face repo id Unsloth can train, e.g. `unsloth/Qwen3-8B-bnb-4bit`. */
  repo?: string;
  /** Parameter count in billions, when Hugging Face reports it. */
  paramsB?: number;
  /** Rough VRAM needed to train it with 4-bit QLoRA. */
  vramGb?: number;
  /** Why nothing trainable was found (GGUF-only, gated, unknown family). */
  error?: string;
  /** Repos that were tried, in order. */
  tried?: string[];
}

/** Parameter size in billions from a name like `qwen3:8b`, `Qwen3.5-4B`, `gemma3:270m`. */
export function paramsFromName(name: string): number | undefined {
  const m = name.toLowerCase().match(/(?:^|[^a-z0-9.])(\d+(?:\.\d+)?)\s*([bm])(?![a-z])/);
  if (!m) return undefined;
  const n = Number(m[1]);
  return m[2] === 'm' ? n / 1000 : n;
}

/** Rough VRAM (GB) to QLoRA-train a model of this size: 4-bit weights, LoRA, activations, overhead. */
export function estimateTrainVramGb(paramsB: number): number {
  return Math.round((paramsB * 0.75 + 2.5) * 10) / 10;
}

const FAMILY_REPOS: { re: RegExp; repo: (size: string) => string }[] = [
  { re: /^qwen3\.5$/, repo: (s) => `unsloth/Qwen3.5-${s.toUpperCase()}` },
  { re: /^qwen3-coder$/, repo: (s) => `unsloth/Qwen3-Coder-${s.toUpperCase()}-Instruct` },
  { re: /^qwen3$/, repo: (s) => (s === '4b' ? 'unsloth/Qwen3-4B-Instruct-2507-bnb-4bit' : `unsloth/Qwen3-${s.toUpperCase()}-bnb-4bit`) },
  { re: /^qwen2\.5-coder$/, repo: (s) => `unsloth/Qwen2.5-Coder-${s.toUpperCase()}-Instruct-bnb-4bit` },
  { re: /^qwen2\.5$/, repo: (s) => `unsloth/Qwen2.5-${s.toUpperCase()}-Instruct-bnb-4bit` },
  { re: /^gemma3$/, repo: (s) => `unsloth/gemma-3-${s}-it-bnb-4bit` },
  { re: /^gemma3n$/, repo: (s) => `unsloth/gemma-3n-${s.toUpperCase()}-it` },
  { re: /^llama3\.2$/, repo: (s) => `unsloth/Llama-3.2-${s.toUpperCase()}-Instruct-bnb-4bit` },
  { re: /^llama3\.1$/, repo: (s) => `unsloth/Meta-Llama-3.1-${s.toUpperCase()}-Instruct-bnb-4bit` },
  { re: /^mistral$/, repo: () => 'unsloth/mistral-7b-instruct-v0.3-bnb-4bit' },
  { re: /^phi4-mini$/, repo: () => 'unsloth/Phi-4-mini-instruct-bnb-4bit' },
  { re: /^phi4$/, repo: () => 'unsloth/phi-4-unsloth-bnb-4bit' },
];

/**
 * Hugging Face repos worth trying for an installed Ollama model, best first.
 * Ollama runs GGUF files, which can't be trained; training needs the original
 * safetensors weights, so this maps the Ollama tag back to them.
 * - `hf.co/user/Name-GGUF:Q4_K_M` → `user/Name` (the un-quantized upload), then the family match.
 * - `qwen3:8b` → `unsloth/Qwen3-8B-bnb-4bit`.
 * - Otto's own tuned models can't be re-trained from GGUF: returns [].
 */
export function baseCandidatesForOllama(tag: string): string[] {
  const t = tag.trim();
  if (!t || /^otto-tuned[:/]/i.test(t)) return [];
  const out: string[] = [];
  const hf = t.match(/^(?:https?:\/\/)?(?:hf\.co|huggingface\.co)\/([^/:\s]+)\/([^:\s]+)/i);
  let familyName = t;
  if (hf) {
    const [, user, repoRaw] = hf;
    const base = repoRaw.replace(/[-_.]?gguf$/i, '').replace(/[-_.]?(?:i1|imat)$/i, '');
    if (base !== repoRaw) out.push(`${user}/${base}`);
    familyName = base;
  }
  const lower = familyName.toLowerCase();
  // `qwen3.5:9b` style Ollama tags, or a repo name like `Qwen3.5-4B-Claude-Distilled`.
  const ollama = lower.match(/^([a-z][a-z0-9.\-]*?):(\d+(?:\.\d+)?[bm])/);
  const named = lower.match(/^([a-z]+[0-9.]*(?:-coder)?)[-_](\d+(?:\.\d+)?[bm])(?![a-z])/);
  const fam = ollama || named;
  if (fam) {
    const [, family, size] = fam;
    const hit = FAMILY_REPOS.find((f) => f.re.test(family));
    if (hit) out.push(hit.repo(size));
  }
  return [...new Set(out)];
}
