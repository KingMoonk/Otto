import { describe, expect, it } from 'vitest';
import {
  compactToolSchemasForSmallModel,
  computeStepTelemetry,
  detectModelParamBillions,
  isSmallLocalModel,
} from '../electron/smallModelTuning';
import type { OllamaToolSchema } from '../electron/ollama';

describe('2B-4B small local model tuning & telemetry', () => {
  it('detects parameter sizes across Ollama library, community, and Hugging Face tags', () => {
    expect(detectModelParamBillions('qwen3.5:4b')).toBe(4);
    expect(detectModelParamBillions('qwen3.5:2b')).toBe(2);
    expect(detectModelParamBillions('huihui_ai/qwen2.5-coder-abliterate:3b')).toBe(3);
    expect(detectModelParamBillions('phi4-mini')).toBe(3.8);
    expect(detectModelParamBillions('gemma4:e2b')).toBe(2);
    expect(detectModelParamBillions('gemma3:270m')).toBe(0.27);
    expect(detectModelParamBillions('smollm2:360m')).toBe(0.36);
    expect(detectModelParamBillions('qwen3-embedding:600m')).toBe(0.6);
    expect(detectModelParamBillions('hf.co/unsloth/SmolLM3-3B-GGUF:Q4_K_M')).toBe(3);
    expect(detectModelParamBillions('qwen3.5:9b')).toBe(9);
    expect(detectModelParamBillions('qwen3.6:35b-a3b')).toBe(35);

    expect(isSmallLocalModel('qwen3.5:4b')).toBe(true);
    expect(isSmallLocalModel('phi4-mini')).toBe(true);
    expect(isSmallLocalModel('qwen3.5:9b')).toBe(false);
    expect(isSmallLocalModel('ministral-3:8b')).toBe(false);
  });

  it('compacts verbose tool schemas for <=4B models while preserving required and enum fields', () => {
    const sample: OllamaToolSchema[] = [
      {
        type: 'function',
        function: {
          name: 'interact_process',
          description:
            'Use a program started with start_process like a person would, to test it: click, drag, press keys, type text in its window, then get a fresh screenshot back. Coordinates are pixels in the check_process screenshot.',
          parameters: {
            type: 'object',
            properties: {
              id: {
                type: 'string',
                description:
                  'Process id returned from start_process earlier in this conversation, for example p1 or p2.',
              },
              mode: {
                type: 'string',
                enum: ['fast', 'full'],
                description: 'Execution verbosity mode for the interactive test step.',
              },
            },
            required: ['id'],
          },
        },
      },
    ];

    const untouched = compactToolSchemasForSmallModel(sample, 'qwen3.5:9b');
    expect(untouched.compacted).toBe(false);
    expect(untouched.savedChars).toBe(0);

    const compact = compactToolSchemasForSmallModel(sample, 'qwen3.5:4b');
    expect(compact.compacted).toBe(true);
    expect(compact.savedChars).toBeGreaterThan(80);
    expect(compact.tools[0].function.description.length).toBeLessThanOrEqual(72);
    const params = compact.tools[0].function.parameters as {
      required: string[];
      properties: Record<string, { enum?: string[]; description?: string }>;
    };
    expect(params.required).toEqual(['id']);
    expect(params.properties.mode.enum).toEqual(['fast', 'full']);
    expect((params.properties.id.description || '').length).toBeLessThanOrEqual(44);
  });

  it('computes accurate generation and prompt prefill speeds from Ollama timing metrics', () => {
    const t = computeStepTelemetry({
      evalCount: 100,
      evalDurationMs: 2000,
      promptEvalCount: 1200,
      promptEvalDurationMs: 600,
      loadDurationMs: 1450,
    });
    expect(t).toEqual({
      tokensPerSec: 50,
      prefillTokensPerSec: 2000,
      loadDurationMs: 1450,
    });
  });
});
