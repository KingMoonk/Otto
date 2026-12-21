import type { RsiTaskClass } from './types';

export type ArenaPresetId = 'coding' | 'tools' | 'reasoning' | 'speed' | 'custom';

export interface ArenaToolSpec {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface ArenaPreset {
  id: ArenaPresetId;
  label: string;
  tagline: string;
  taskClass: RsiTaskClass;
  systemPrompt: string;
  prompt: string;
  /** Optional mock tools sent to Ollama to verify structured native function calling. */
  tools?: ArenaToolSpec[];
  /** Human-readable criteria shown on the scorecard. */
  checkHint: string;
}

export interface ArenaModelResult {
  model: string;
  status: 'pending' | 'running' | 'done' | 'error' | 'aborted';
  content: string;
  thinking: string;
  toolCalls: { name: string; arguments: Record<string, unknown> }[];
  ttftMs?: number;
  totalMs?: number;
  loadDurationMs?: number;
  evalCount?: number;
  promptEvalCount?: number;
  tokensPerSec?: number;
  vramGB?: number;
  gpuPercent?: number;
  checkPassed?: boolean;
  checkNote?: string;
  error?: string;
}

export interface ArenaRunRequest {
  models: string[];
  presetId: ArenaPresetId;
  customPrompt?: string;
  enableThinking?: boolean;
  includeToolsInCustom?: boolean;
  numCtx?: number;
}

export interface ArenaProgressEvent {
  runId: string;
  status: 'running' | 'done' | 'aborted';
  activeIndex: number;
  total: number;
  results: ArenaModelResult[];
}

export const ARENA_MOCK_TOOLS: ArenaToolSpec[] = [
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a file from the workspace.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative path to the file' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_files',
      description: 'Search text across project files.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Text or regex query' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_shell',
      description: 'Execute a shell command in the workspace.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'Command string' },
        },
        required: ['command'],
      },
    },
  },
];

export const ARENA_PRESETS: ArenaPreset[] = [
  {
    id: 'coding',
    label: 'Coding',
    tagline: 'Clean algorithm + edge cases',
    taskClass: 'surgical_edit',
    systemPrompt: 'You are a concise, precise software engineer. Reply with clean working code and a brief 2-line complexity note.',
    prompt:
      'Write a self-contained TypeScript class `LRUCache<K, V>` with `constructor(capacity: number)`, `get(key: K): V | undefined`, and `set(key: K, value: V): void` in O(1) time. Handle capacity <= 0 safely.',
    checkHint: 'Has class LRUCache with get/set and O(1) Map usage',
  },
  {
    id: 'tools',
    label: 'Tool Calling',
    tagline: 'Native function call accuracy',
    taskClass: 'debug_error',
    systemPrompt:
      'You are a local coding agent with tools. Always call the appropriate tool(s) rather than guessing file contents.',
    prompt: 'Inspect package.json and search the repo for where port 11434 is configured.',
    tools: ARENA_MOCK_TOOLS,
    checkHint: 'Emits valid read_file / search_files tool call(s)',
  },
  {
    id: 'reasoning',
    label: 'Reasoning',
    tagline: 'Multi-step logic & math trap',
    taskClass: 'planning',
    systemPrompt: 'Solve carefully and end with a clear "Final Answer:" line.',
    prompt:
      'Three developers (Ada, Ben, Cam) each wrote one module (Auth, Cache, Router). Ada did not write Auth or Cache. Ben did not write Cache. Who wrote each module? Show brief steps and give a clear Final Answer.',
    checkHint: 'Ada=Router, Ben=Auth, Cam=Cache',
  },
  {
    id: 'speed',
    label: 'Speed & Format',
    tagline: 'Throughput + strict instructions',
    taskClass: 'general',
    systemPrompt: 'Follow formatting rules strictly.',
    prompt:
      'Explain why KV-cache quantization helps on an 8GB GPU. Reply with EXACTLY 3 bullet points starting with "- ", each 12 words or fewer, and no intro or outro.',
    checkHint: 'Exactly 3 "- " bullets, each ≤ 12 words',
  },
  {
    id: 'custom',
    label: 'Custom Prompt',
    tagline: 'Test your own prompt side-by-side',
    taskClass: 'general',
    systemPrompt: 'You are Otto, a sharp, direct local AI assistant.',
    prompt: '',
    checkHint: 'Manual comparison',
  },
];

export function getArenaPreset(id: ArenaPresetId): ArenaPreset {
  return ARENA_PRESETS.find((p) => p.id === id) || ARENA_PRESETS[0];
}

/**
 * Lightweight automatic check for each built-in Arena preset so the scorecard gives an instant
 * pass/fail signal alongside raw speed and the full side-by-side answers.
 */
export function evaluateArenaResult(
  presetId: ArenaPresetId,
  content: string,
  toolCalls: { name: string; arguments: Record<string, unknown> }[]
): { passed?: boolean; note: string } {
  const text = (content || '').trim();
  if (presetId === 'tools') {
    const validCalls = toolCalls.filter(
      (tc) =>
        (tc.name === 'read_file' && typeof tc.arguments?.path === 'string') ||
        (tc.name === 'search_files' && typeof tc.arguments?.query === 'string')
    );
    const hasRead = validCalls.some((c) => c.name === 'read_file' && /package\.json/i.test(String(c.arguments.path)));
    const hasSearch = validCalls.some((c) => c.name === 'search_files' && /11434/.test(String(c.arguments.query)));
    if (hasRead && hasSearch) return { passed: true, note: 'Both read_file & search_files called cleanly' };
    if (validCalls.length > 0) return { passed: true, note: `Valid tool call: ${validCalls.map((c) => c.name).join(', ')}` };
    return { passed: false, note: 'No valid native tool call emitted' };
  }

  if (presetId === 'coding') {
    const hasClass = /\bclass\s+LRUCache\b/.test(text);
    const hasMap = /\bnew\s+Map\b|Map\s*</.test(text);
    const hasMethods = /\bget\s*\(/.test(text) && /\bset\s*\(/.test(text);
    const passed = hasClass && hasMap && hasMethods;
    return {
      passed,
      note: passed ? 'Valid O(1) Map LRUCache with get/set' : 'Missing LRUCache class, Map, or get/set',
    };
  }

  if (presetId === 'reasoning') {
    const lower = text.toLowerCase();
    const adaRouter = /ada[^.\n]*router/.test(lower);
    const benAuth = /ben[^.\n]*auth/.test(lower);
    const camCache = /cam[^.\n]*cache/.test(lower);
    const passed = adaRouter && benAuth && camCache;
    return {
      passed,
      note: passed ? 'Correct: Ada=Router, Ben=Auth, Cam=Cache' : 'Did not clearly solve all 3 assignments',
    };
  }

  if (presetId === 'speed') {
    const lines = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const bullets = lines.filter((l) => /^[-*•]\s+/.test(l));
    const maxWords = bullets.reduce(
      (mx, b) => Math.max(mx, b.replace(/^[-*•]\s+/, '').split(/\s+/).filter(Boolean).length),
      0
    );
    const passed = lines.length === 3 && bullets.length === 3 && maxWords <= 12;
    return {
      passed,
      note: passed
        ? `3/3 bullets (max ${maxWords} words)`
        : `${bullets.length} bullets / ${lines.length} lines (max ${maxWords} words)`,
    };
  }

  return { note: text ? `${text.split(/\s+/).filter(Boolean).length} words` : 'No output' };
}
