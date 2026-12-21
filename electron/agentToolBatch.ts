import type { AgentConfig, AgentToolDef } from '../shared/types';
import { repairToolCallArguments } from './toolCallRepair';

/**
 * Pure read-only tool batching for multi-tool steps in `AgentRunner`.
 * Extracted from `agentRunner.ts` so batching safety rules can be verified independently.
 */
export const PARALLEL_SAFE_READ_TOOLS = new Set([
  'read_file',
  'multi_read_files',
  'list_directory',
  'search_files',
  'repo_map',
  'symbol_lookup',
  'file_outline',
  'find_references',
  'file_stat_tree',
  'git_status',
  'git_diff',
  'git_log',
  'git_blame_lines',
  'graph_query',
  'memory_recall',
  'web_search',
  'web_fetch',
]);

export type ToolExecPromise = Promise<{
  status: 'completed' | 'error' | 'pending_approval' | 'running' | 'denied';
  result: string;
  durationMs: number;
}>;

/**
 * Pre-launches pure read-only tool calls in parallel when every call in `calls` is safe to run
 * concurrently without user approval prompts or hook ordering dependencies.
 * Returns a map keyed by call index so the caller still appends records & messages in exact order.
 */
export function preExecuteParallelReadBatch(params: {
  calls: { name: string; arguments: Record<string, unknown> }[];
  hooksOn: boolean;
  config: AgentConfig;
  fullToolMap: Map<string, AgentToolDef>;
  mutationEpoch: number;
  seenToolSignatures: Map<string, number>;
  stableStringify: (v: unknown) => string;
  execute: (def: AgentToolDef, args: Record<string, unknown>) => ToolExecPromise;
  onParallelStart?: (count: number) => void;
}): Map<number, ToolExecPromise> {
  const preExecuted = new Map<number, ToolExecPromise>();
  const { calls, hooksOn, config, fullToolMap, mutationEpoch, seenToolSignatures, stableStringify } = params;
  if (calls.length <= 1 || hooksOn || config.safety.preset === 'strict') return preExecuted;

  const canBatchAll = calls.every((c) => {
    if (!PARALLEL_SAFE_READ_TOOLS.has(c.name)) return false;
    if (!fullToolMap.has(c.name)) return false;
    const pol = config.safety.toolPolicies?.[c.name];
    return pol !== 'ask' && pol !== 'deny';
  });
  if (!canBatchAll) return preExecuted;

  const seenInBatch = new Set<string>();
  for (let ci = 0; ci < calls.length; ci++) {
    const c = calls[ci];
    const d = fullToolMap.get(c.name)!;
    const repaired =
      config.intelligence.jsonToolRepair !== false
        ? repairToolCallArguments(d, c.arguments)
        : { ok: true, args: c.arguments };
    if (!repaired.ok) continue;
    const bSig = `${c.name}@${mutationEpoch}:${stableStringify(repaired.args)}`;
    if ((seenToolSignatures.get(bSig) || 0) >= 1 || seenInBatch.has(bSig)) continue;
    seenInBatch.add(bSig);
    preExecuted.set(
      ci,
      params.execute(d, repaired.args).catch((e) => ({
        status: 'error' as const,
        result: e instanceof Error ? e.message : String(e),
        durationMs: 0,
      }))
    );
  }
  if (preExecuted.size > 1) params.onParallelStart?.(preExecuted.size);
  return preExecuted;
}
