/**
 * Vendor-recommended sampling per model family. Small local models are sensitive to sampling:
 * e.g. Qwen thinking models loop at low temperature, Gemma is tuned for temperature 1.0 and
 * Mistral's coding models for ~0.15. When "use model's recommended settings" is on (default),
 * these replace the global temperature / top_p for matching models.
 *
 * Matching works on any tag form: `qwen3.5:9b`, `hf.co/unsloth/Qwen3.5-9B-GGUF:Q4_K_M`,
 * `huihui_ai/qwen3.5-abliterated:9b` all match the Qwen 3.x profile.
 */

export interface SamplingProfile {
  temperature: number;
  top_p: number;
  top_k?: number;
  min_p?: number;
  repeat_penalty?: number;
}

export interface ModelProfile {
  id: string;
  label: string;
  match: RegExp;
  /** Used when thinking is on (or the model always reasons). */
  thinking: SamplingProfile;
  /** Used when thinking is off. */
  instant: SamplingProfile;
  source: string;
}

const same = (p: SamplingProfile) => ({ thinking: p, instant: p });

export const MODEL_PROFILES: ModelProfile[] = [
  {
    id: 'qwen-coder',
    label: 'Qwen Coder',
    match: /qwen[\d.]*-?coder/,
    ...same({ temperature: 0.7, top_p: 0.8, top_k: 20, repeat_penalty: 1.05 }),
    source: 'Qwen2.5/Qwen3-Coder model cards',
  },
  {
    id: 'qwen',
    label: 'Qwen 3.x / 4',
    match: /qwen-?(3|4)(?![\d.]*-?embed)/,
    thinking: { temperature: 0.6, top_p: 0.95, top_k: 20, min_p: 0, repeat_penalty: 1.0 },
    instant: { temperature: 0.7, top_p: 0.8, top_k: 20, min_p: 0, repeat_penalty: 1.0 },
    source: 'Qwen3 / Qwen3.5 model cards (coding settings)',
  },
  {
    id: 'gemma',
    label: 'Gemma 3 / 4',
    match: /gemma-?[34]/,
    ...same({ temperature: 1.0, top_p: 0.95, top_k: 64 }),
    source: 'Gemma model cards',
  },
  {
    id: 'gpt-oss',
    label: 'gpt-oss',
    match: /gpt-oss/,
    ...same({ temperature: 1.0, top_p: 1.0 }),
    source: 'OpenAI gpt-oss model card',
  },
  {
    id: 'magistral',
    label: 'Magistral',
    match: /magistral/,
    ...same({ temperature: 0.7, top_p: 0.95 }),
    source: 'Mistral Magistral model card',
  },
  {
    id: 'mistral-code',
    label: 'Devstral / Mistral Small / Ministral',
    match: /devstral|mistral-small|ministral/,
    ...same({ temperature: 0.15, top_p: 0.95 }),
    source: 'Mistral model cards',
  },
  {
    id: 'deepseek-r1',
    label: 'DeepSeek R1 distills',
    match: /deepseek-r1/,
    ...same({ temperature: 0.6, top_p: 0.95 }),
    source: 'DeepSeek-R1 model card',
  },
  {
    id: 'llama3',
    label: 'Llama 3.x',
    match: /llama-?3/,
    ...same({ temperature: 0.6, top_p: 0.9 }),
    source: 'Meta Llama 3 generation config',
  },
];

export function profileForModel(model: string): ModelProfile | null {
  const t = (model || '').toLowerCase();
  if (!t || /embed/.test(t)) return null;
  return MODEL_PROFILES.find((p) => p.match.test(t)) || null;
}

/**
 * The sampling options to send to Ollama for one request. With profiles off (or an unknown
 * model) the user's own global settings are used unchanged.
 */
export function resolveSampling(
  cfg: { temperature: number; topP: number; repeatPenalty: number; intelligence?: { useModelProfiles?: boolean } },
  model: string,
  thinking: boolean
): SamplingProfile {
  const base: SamplingProfile = { temperature: cfg.temperature, top_p: cfg.topP, repeat_penalty: cfg.repeatPenalty };
  if (cfg.intelligence?.useModelProfiles === false) return base;
  const prof = profileForModel(model);
  if (!prof) return base;
  const p = thinking ? prof.thinking : prof.instant;
  return { ...p, repeat_penalty: p.repeat_penalty ?? cfg.repeatPenalty };
}
