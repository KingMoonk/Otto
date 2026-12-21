import type { OllamaToolSchema } from './ollama';

/**
 * Extracts approximate parameter count (in billions) from an Ollama or Hugging Face model tag,
 * e.g. `qwen3.5:4b` -> 4, `phi4-mini` -> 3.8, `gemma4:e2b` -> 2, `qwen3:1.7b` -> 1.7,
 * `hf.co/unsloth/SmolLM3-3B-GGUF:Q4_K_M` -> 3, `qwen3.6:35b-a3b` -> 35.
 */
export function detectModelParamBillions(modelTag: string): number | null {
  const tag = (modelTag || '').toLowerCase();
  if (!tag) return null;

  // Explicit numeric parameter marker like :4b, -3.8b, :e2b, _7b, 0.8b, 1.5b
  const match = tag.match(/(?:^|[:/_\-.e])(\d+(?:\.\d+)?)b(?=$|[:/_\-.])/);
  if (match) {
    const n = Number(match[1]);
    if (Number.isFinite(n) && n > 0 && n < 1000) return n;
  }

  // Sub-1B models expressed in millions, e.g. :270m, -360m, :600m, granite4:350m
  const millionMatch = tag.match(/(?:^|[:/_\-.])(\d+(?:\.\d+)?)m(?=$|[:/_\-.])/);
  if (millionMatch) {
    const n = Number(millionMatch[1]);
    if (Number.isFinite(n) && n >= 50 && n <= 999) return Number((n / 1000).toFixed(3));
  }

  // Known named compact models without an explicit `:Nb` suffix
  if (/phi4-mini/.test(tag)) return 3.8;
  if (/granite4:micro/.test(tag)) return 3.0;
  if (/mythos-nano/.test(tag)) return 3.0;

  return null;
}

/** True for compact 0.5B–4.5B local models that benefit from trimmed tool descriptions. */
export function isSmallLocalModel(modelTag: string): boolean {
  const params = detectModelParamBillions(modelTag);
  return params !== null && params <= 4.5;
}

function trimSentence(text: string, maxChars: number): string {
  const clean = (text || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;
  // Prefer the first sentence when it carries enough signal
  const firstPeriod = clean.indexOf('. ');
  if (firstPeriod >= 24 && firstPeriod + 1 <= maxChars) {
    return clean.slice(0, firstPeriod + 1);
  }
  return `${clean.slice(0, Math.max(12, maxChars - 1)).trimEnd()}…`;
}

/**
 * Compacts verbose multi-sentence tool and parameter descriptions for ≤4B local models while
 * keeping every tool name, property name, type, `required` list, and `enum` 100% intact.
 * Cuts ~35–50% of tool-schema tokens so 2B–4B models stay fast and accurate.
 */
export function compactToolSchemasForSmallModel(
  schemas: OllamaToolSchema[],
  modelTag: string
): { tools: OllamaToolSchema[]; compacted: boolean; savedChars: number } {
  if (!isSmallLocalModel(modelTag) || schemas.length === 0) {
    return { tools: schemas, compacted: false, savedChars: 0 };
  }

  const beforeLen = JSON.stringify(schemas).length;
  const tools: OllamaToolSchema[] = schemas.map((schema) => {
    const rawParams = schema.function.parameters as {
      type?: string;
      properties?: Record<string, Record<string, unknown>>;
      required?: string[];
    };
    const nextProps: Record<string, Record<string, unknown>> = {};
    if (rawParams?.properties && typeof rawParams.properties === 'object') {
      for (const [k, prop] of Object.entries(rawParams.properties)) {
        const copy: Record<string, unknown> = { ...prop };
        if (typeof copy.description === 'string') {
          copy.description = trimSentence(copy.description, 44);
        }
        nextProps[k] = copy;
      }
    }
    return {
      type: 'function',
      function: {
        name: schema.function.name,
        description: trimSentence(schema.function.description, 72),
        parameters: {
          ...rawParams,
          ...(rawParams?.properties ? { properties: nextProps } : {}),
        },
      },
    };
  });

  const afterLen = JSON.stringify(tools).length;
  const savedChars = Math.max(0, beforeLen - afterLen);
  return {
    tools: savedChars > 0 ? tools : schemas,
    compacted: savedChars > 0,
    savedChars,
  };
}

export function computeStepTelemetry(res: {
  evalCount?: number;
  evalDurationMs?: number;
  promptEvalCount?: number;
  promptEvalDurationMs?: number;
  loadDurationMs?: number;
  tokensPerSec?: number;
}): {
  tokensPerSec?: number;
  prefillTokensPerSec?: number;
  loadDurationMs?: number;
} {
  const tokensPerSec =
    res.tokensPerSec ??
    (res.evalCount && res.evalDurationMs && res.evalDurationMs > 0
      ? Number(((res.evalCount / res.evalDurationMs) * 1000).toFixed(1))
      : undefined);

  const prefillTokensPerSec =
    res.promptEvalCount && res.promptEvalDurationMs && res.promptEvalDurationMs > 0
      ? Number(((res.promptEvalCount / res.promptEvalDurationMs) * 1000).toFixed(0))
      : undefined;

  return {
    tokensPerSec,
    prefillTokensPerSec,
    loadDurationMs: res.loadDurationMs,
  };
}
