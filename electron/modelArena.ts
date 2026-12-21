import type { AgentConfig, OllamaStatus } from '../shared/types';
import {
  ARENA_MOCK_TOOLS,
  evaluateArenaResult,
  getArenaPreset,
  type ArenaModelResult,
  type ArenaPresetId,
  type ArenaProgressEvent,
  type ArenaRunRequest,
} from '../shared/modelArena';
import { resolveSampling } from '../shared/modelProfiles';
import { modelsMatch, type OllamaChatMessage, type OllamaToolSchema } from './ollama';
import type { HarnessRsiEngine } from './harnessRsi';

export interface ArenaRunnerDeps {
  getConfig: () => AgentConfig;
  getOllamaStatus: (baseUrl: string) => Promise<OllamaStatus>;
  unloadModel: (baseUrl: string, model: string) => Promise<{ ok: boolean; error?: string }>;
  streamChat: (params: {
    baseUrl: string;
    model: string;
    messages: OllamaChatMessage[];
    tools?: OllamaToolSchema[];
    think?: boolean;
    keepAlive?: string | number;
    options?: Record<string, unknown>;
    signal?: AbortSignal;
    onToken?: (token: string) => void;
    onThinking?: (chunk: string) => void;
  }) => Promise<{
    content: string;
    thinking: string;
    toolCalls: { name: string; arguments: Record<string, unknown> }[];
    evalCount?: number;
    promptEvalCount?: number;
    evalDurationMs?: number;
    loadDurationMs?: number;
    tokensPerSec?: number;
  }>;
  harnessRsi?: HarnessRsiEngine;
  onProgress?: (ev: ArenaProgressEvent) => void;
  markActivity?: () => void;
}

/**
 * Runs 1–4 installed Ollama models sequentially against the same prompt/suite, unloading VRAM
 * cleanly between models so an 8GB GPU gives fair, apples-to-apples speed and quality results.
 */
export class ModelArenaRunner {
  private abortController: AbortController | null = null;
  private running = false;

  constructor(private readonly deps: ArenaRunnerDeps) {}

  isBusy(): boolean {
    return this.running;
  }

  abort(): void {
    this.abortController?.abort();
  }

  private async unloadAllRunning(baseUrl: string): Promise<void> {
    try {
      const st = await this.deps.getOllamaStatus(baseUrl);
      if (!st.online || st.runningModels.length === 0) return;
      for (const rm of st.runningModels) {
        await this.deps.unloadModel(baseUrl, rm.name).catch(() => {});
      }
    } catch {
      // best-effort VRAM clean slate
    }
  }

  async run(req: ArenaRunRequest): Promise<ArenaProgressEvent> {
    if (this.running) {
      throw new Error('An Arena benchmark is already running. Stop it first.');
    }
    const uniqueModels = Array.from(new Set(req.models.map((m) => m.trim()).filter(Boolean))).slice(0, 4);
    if (uniqueModels.length === 0) {
      throw new Error('Select at least one installed model to benchmark.');
    }

    const preset = getArenaPreset(req.presetId);
    const promptText = (req.presetId === 'custom' ? req.customPrompt || '' : preset.prompt).trim();
    if (!promptText) {
      throw new Error('Enter a prompt for the custom Arena benchmark.');
    }

    const tools: OllamaToolSchema[] | undefined =
      req.presetId === 'custom'
        ? req.includeToolsInCustom
          ? ARENA_MOCK_TOOLS
          : undefined
        : preset.tools;

    const runId = `arena-${Date.now().toString(36)}`;
    const results: ArenaModelResult[] = uniqueModels.map((model) => ({
      model,
      status: 'pending',
      content: '',
      thinking: '',
      toolCalls: [],
    }));

    const controller = new AbortController();
    this.abortController = controller;
    this.running = true;
    const cfg = this.deps.getConfig();
    const baseUrl = cfg.ollamaBaseUrl;
    const numCtx = req.numCtx || Math.min(cfg.numCtx || 8192, 8192);
    const enableThinking = req.enableThinking ?? false;

    const emit = (status: ArenaProgressEvent['status'], activeIndex: number): ArenaProgressEvent => {
      const snap: ArenaProgressEvent = {
        runId,
        status,
        activeIndex,
        total: uniqueModels.length,
        results: results.map((r) => ({ ...r, toolCalls: [...r.toolCalls] })),
      };
      this.deps.onProgress?.(snap);
      return snap;
    };

    try {
      emit('running', 0);

      for (let i = 0; i < uniqueModels.length; i++) {
        const model = uniqueModels[i];
        if (controller.signal.aborted) {
          results[i].status = 'aborted';
          continue;
        }

        this.deps.markActivity?.();
        // Clear VRAM between models so each model gets a clean, fair GPU slot.
        await this.unloadAllRunning(baseUrl);
        if (controller.signal.aborted) {
          results[i].status = 'aborted';
          continue;
        }

        results[i].status = 'running';
        emit('running', i);

        const startedAt = Date.now();
        let firstTokenAt: number | null = null;
        let lastEmitAt = 0;
        const maybeEmit = () => {
          const now = Date.now();
          if (now - lastEmitAt >= 90) {
            lastEmitAt = now;
            emit('running', i);
          }
        };

        try {
          const res = await this.deps.streamChat({
            baseUrl,
            model,
            messages: [
              { role: 'system', content: preset.systemPrompt },
              { role: 'user', content: promptText },
            ],
            tools,
            think: enableThinking,
            // Keep briefly for /api/ps VRAM readout, then immediately unload before next model.
            keepAlive: '1m',
            options: {
              ...resolveSampling(cfg, model, enableThinking),
              num_ctx: numCtx,
              num_gpu: cfg.numGpu,
            },
            signal: controller.signal,
            onToken: (tok) => {
              if (firstTokenAt === null) firstTokenAt = Date.now();
              results[i].content += tok;
              maybeEmit();
            },
            onThinking: (th) => {
              if (firstTokenAt === null) firstTokenAt = Date.now();
              results[i].thinking += th;
              maybeEmit();
            },
          });

          const totalMs = Math.max(1, Date.now() - startedAt);
          const ttftMs = firstTokenAt !== null ? Math.max(1, firstTokenAt - startedAt) : totalMs;

          // Read real GPU VRAM + RAM split while the model is still resident.
          let vramGB: number | undefined;
          let gpuPercent: number | undefined;
          try {
            const st = await this.deps.getOllamaStatus(baseUrl);
            const rm = st.runningModels.find((m) => modelsMatch(m.name, model));
            if (rm) {
              vramGB = Number(((rm.size_vram || rm.size || 0) / 1024 ** 3).toFixed(2));
              if (rm.size > 0) {
                gpuPercent = Math.min(100, Math.round(((rm.size_vram || 0) / rm.size) * 100));
              }
            }
          } catch {
            // ignore ps error
          }

          const check = evaluateArenaResult(req.presetId, res.content, res.toolCalls);
          const fallbackTokPerSec =
            res.evalCount && totalMs > 0
              ? Number(((res.evalCount / Math.max(1, totalMs - (res.loadDurationMs || 0))) * 1000).toFixed(1))
              : undefined;

          results[i] = {
            ...results[i],
            status: 'done',
            content: res.content,
            thinking: res.thinking,
            toolCalls: res.toolCalls,
            ttftMs,
            totalMs,
            loadDurationMs: res.loadDurationMs,
            evalCount: res.evalCount,
            promptEvalCount: res.promptEvalCount,
            tokensPerSec: res.tokensPerSec ?? fallbackTokPerSec,
            vramGB,
            gpuPercent,
            checkPassed: check.passed,
            checkNote: check.note,
          };

          // Feed automatic benchmark check into Harness RSI model matrix!
          if (this.deps.harnessRsi && check.passed !== undefined) {
            this.deps.harnessRsi.recordModelTurnOutcome(cfg.workspacePath, {
              model,
              taskClass: preset.taskClass,
              score: check.passed ? 0.85 : 0.35,
              toolSteps: res.toolCalls.length,
              compileClean: check.passed,
              failedTurn: !check.passed,
              codeDumpRejections: 0,
              editFailures: 0,
              toolRepairs: 0,
            });
          }
        } catch (err) {
          if (controller.signal.aborted) {
            results[i].status = 'aborted';
          } else {
            results[i].status = 'error';
            results[i].error = err instanceof Error ? err.message : String(err);
          }
        }

        // Unload cleanly after testing if another model is up next (keeps 8GB VRAM fresh)
        if (i < uniqueModels.length - 1) {
          await this.deps.unloadModel(baseUrl, model).catch(() => {});
        }
        emit('running', i);
      }

      this.deps.markActivity?.();
      return emit(controller.signal.aborted ? 'aborted' : 'done', uniqueModels.length - 1);
    } finally {
      this.running = false;
      if (this.abortController === controller) this.abortController = null;
    }
  }

  /** Records the user's manual Arena winner into Harness RSI so routing favors it. */
  recordWinner(model: string, presetId: ArenaPresetId): void {
    if (!this.deps.harnessRsi) return;
    const cfg = this.deps.getConfig();
    const preset = getArenaPreset(presetId);
    this.deps.harnessRsi.recordModelTurnOutcome(cfg.workspacePath, {
      model,
      taskClass: preset.taskClass,
      score: 0.98,
      toolSteps: presetId === 'tools' ? 1 : 0,
      compileClean: true,
      failedTurn: false,
      userAccepted: true,
      codeDumpRejections: 0,
      editFailures: 0,
      toolRepairs: 0,
    });
  }
}
