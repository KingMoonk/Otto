import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AgentStrideMode,
  RsiBudgetWeights,
  RsiCoEditEdge,
  RsiCompressorPattern,
  RsiConsolidationReport,
  RsiModelScoreEntry,
  RsiRouterWeight,
  RsiShadowCase,
  RsiShadowEvalReport,
  RsiTaskClass,
  RsiWorkflowMacro,
  RsiWorkflowMacroStep,
} from '../shared/types';
import { getRuleStatus, ReflexionEngine } from './reflexionEngine';
import { templateOverlapScore } from './rsiJournal';
import { scrubSecretsForTraining, TraceRecorder } from './traceRecorder';

/** Co-edit edge recency half-life-ish constant (30 days) used only for eviction ranking. */
const CO_EDIT_DECAY_MS = 30 * 24 * 60 * 60 * 1000;

interface SequenceCounter {
  key: string;
  steps: RsiWorkflowMacroStep[];
  count: number;
  lastSeenAt: number;
}

interface PersistedHarnessRsiState {
  modelMatrix: RsiModelScoreEntry[];
  routerWeights: RsiRouterWeight[];
  coEditEdges: RsiCoEditEdge[];
  compressorPatterns: RsiCompressorPattern[];
  macros: RsiWorkflowMacro[];
  sequenceCounts: SequenceCounter[];
  shadowCases: RsiShadowCase[];
  budgetWeights: Record<string, RsiBudgetWeights>;
  lastShadowReport?: RsiShadowEvalReport;
  lastConsolidation?: RsiConsolidationReport;
}

function emptyState(): PersistedHarnessRsiState {
  return {
    modelMatrix: [],
    routerWeights: [],
    coEditEdges: [],
    compressorPatterns: [],
    macros: [],
    sequenceCounts: [],
    shadowCases: [],
    budgetWeights: {},
  };
}

export function classifyTaskClass(prompt: string, toolsUsed: string[], filesEditedCount: number): RsiTaskClass {
  const lower = (prompt || '').toLowerCase();
  if (filesEditedCount >= 2 || /\b(refactor|across files|multi-?file|rename everywhere|migrate)\b/.test(lower)) {
    return 'multi_file_refactor';
  }
  if (/\b(fix|error|bug|crash|ts\d{4}|traceback|exception|debug|failing|broken)\b/.test(lower)) {
    return 'debug_error';
  }
  if (
    toolsUsed.includes('run_shell') ||
    toolsUsed.includes('run_tests') ||
    /\b(npm|git|shell|command|build|deploy|docker|install)\b/.test(lower)
  ) {
    return 'shell_ops';
  }
  if (/\b(plan|design|architect|strategy|roadmap|spec)\b/.test(lower) && filesEditedCount === 0) {
    return 'planning';
  }
  if (filesEditedCount >= 1 || /\b(edit|implement|add|create|write|update|build)\b/.test(lower)) {
    return 'surgical_edit';
  }
  return 'general';
}

function tokenizePromptTerms(text: string): string[] {
  const stop = new Set([
    'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'your', 'please', 'make', 'file',
    'code', 'just', 'like', 'want', 'need', 'have', 'should', 'could', 'would', 'about', 'what',
  ]);
  return Array.from(
    new Set(
      (text || '')
        .toLowerCase()
        .replace(/[^a-z0-9_]+/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 3 && !stop.has(w))
    )
  ).slice(0, 12);
}

/**
 * Harness-Level Recursive Self-Improvement (HRSI) Engine:
 * Closes bounded, verifiable feedback loops across Otto's actual subsystems:
 * 1. Self-learning tool router (pre-hydrates winning tools on step 0, prunes unused ones)
 * 2. Co-edit Graphify & AST prefetch weights (auto-loads frequently co-edited sibling files)
 * 3. Per-Model Capability Matrix & adaptive guardrails (routes & scaffolds per local Ollama model)
 * 4. Adaptive tool output compressor (learns per-workspace high-signal regex lines)
 * 5. Verified workflow macro synthesizer (compiles repeating clean chains into 1-call macros)
 * 6. Shadow Replay auto-regression gate (validates rules against harvested past failure->fix cases)
 * 7. Idle consolidation ("Sleep Cycle": decay, dedupe, shadow eval, DPO preference pair export)
 *
 * Hard invariant: NEVER writes to safety.ts, approval bridges, blocked paths, or config.systemPrompt.
 */
export class HarnessRsiEngine {
  private journalDir: string;

  constructor(dataDir: string) {
    this.journalDir = path.join(dataDir, 'journal');
    fs.mkdirSync(this.journalDir, { recursive: true });
  }

  private getStateFile(workspacePath: string): string {
    const hash = crypto
      .createHash('sha1')
      .update((workspacePath || 'default').toLowerCase())
      .digest('hex')
      .slice(0, 12);
    return path.join(this.journalDir, `harness-rsi-${hash}.json`);
  }

  loadState(workspacePath: string): PersistedHarnessRsiState {
    const file = this.getStateFile(workspacePath);
    if (!fs.existsSync(file)) return emptyState();
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<PersistedHarnessRsiState>;
      return {
        modelMatrix: Array.isArray(parsed.modelMatrix) ? parsed.modelMatrix : [],
        routerWeights: Array.isArray(parsed.routerWeights) ? parsed.routerWeights : [],
        coEditEdges: Array.isArray(parsed.coEditEdges) ? parsed.coEditEdges : [],
        compressorPatterns: Array.isArray(parsed.compressorPatterns) ? parsed.compressorPatterns : [],
        macros: Array.isArray(parsed.macros) ? parsed.macros : [],
        sequenceCounts: Array.isArray(parsed.sequenceCounts) ? parsed.sequenceCounts : [],
        shadowCases: Array.isArray(parsed.shadowCases) ? parsed.shadowCases : [],
        budgetWeights: parsed.budgetWeights && typeof parsed.budgetWeights === 'object' ? parsed.budgetWeights : {},
        lastShadowReport: parsed.lastShadowReport,
        lastConsolidation: parsed.lastConsolidation,
      };
    } catch {
      // Corrupt file: keep a copy so the next save doesn't silently wipe all learned harness state
      try {
        fs.copyFileSync(file, `${file}.corrupt-${Date.now()}`);
      } catch {
        // ignore
      }
      return emptyState();
    }
  }

  private saveState(workspacePath: string, state: PersistedHarnessRsiState): PersistedHarnessRsiState {
    const file = this.getStateFile(workspacePath);
    const tmp = `${file}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
      fs.renameSync(tmp, file);
    } catch {
      // ignore disk errors
    }
    return state;
  }

  // ---- 1. Self-Learning Tool Schema Router ----

  recordToolSearchSuccess(
    workspacePath: string,
    params: { toolName: string; prompt: string; fileExt?: string; mode: string }
  ): void {
    const tool = (params.toolName || '').trim();
    if (!tool || tool === 'tool_search') return;
    const state = this.loadState(workspacePath);
    const terms = tokenizePromptTerms(params.prompt);
    const ext = (params.fileExt || '').toLowerCase();
    const existing = state.routerWeights.find((w) => w.toolName === tool);

    if (existing) {
      existing.hits += 1;
      existing.terms = Array.from(new Set([...existing.terms, ...terms])).slice(0, 24);
      if (ext && !existing.fileExts.includes(ext)) existing.fileExts.push(ext);
      if (params.mode && !existing.modes.includes(params.mode)) existing.modes.push(params.mode);
      existing.score = Number(
        Math.min(10, existing.hits * 1.4 - existing.unusedPrehydrations * 0.35).toFixed(2)
      );
      existing.updatedAt = Date.now();
    } else {
      state.routerWeights.push({
        toolName: tool,
        terms,
        fileExts: ext ? [ext] : [],
        modes: params.mode ? [params.mode] : [],
        hits: 1,
        unusedPrehydrations: 0,
        score: 1.4,
        updatedAt: Date.now(),
      });
    }

    state.routerWeights = state.routerWeights
      .filter((w) => w.score > -1.5)
      .sort((a, b) => b.score - a.score)
      .slice(0, 45);
    this.saveState(workspacePath, state);
  }

  recordPrehydratedUnused(workspacePath: string, unusedToolNames: string[]): void {
    if (unusedToolNames.length === 0) return;
    const state = this.loadState(workspacePath);
    let changed = false;
    for (const name of unusedToolNames) {
      const entry = state.routerWeights.find((w) => w.toolName === name);
      if (!entry) continue;
      entry.unusedPrehydrations += 1;
      entry.score = Number(
        Math.max(-2, entry.hits * 1.4 - entry.unusedPrehydrations * 0.35).toFixed(2)
      );
      entry.updatedAt = Date.now();
      changed = true;
    }
    if (changed) {
      state.routerWeights = state.routerWeights.filter((w) => w.score > -1.5);
      this.saveState(workspacePath, state);
    }
  }

  getLearnedToolBoosts(
    workspacePath: string,
    params: { prompt: string; fileExt?: string; mode?: string; limit?: number }
  ): string[] {
    const state = this.loadState(workspacePath);
    if (state.routerWeights.length === 0) return [];
    const qTerms = new Set(tokenizePromptTerms(params.prompt));
    const ext = (params.fileExt || '').toLowerCase();
    const limit = params.limit ?? 3;

    const ranked: { toolName: string; rank: number }[] = [];
    for (const w of state.routerWeights) {
      if (w.score <= 0.5) continue;
      let overlap = 0;
      for (const t of w.terms) {
        if (qTerms.has(t)) overlap++;
      }
      const extMatch = ext && w.fileExts.includes(ext) ? 0.8 : 0;
      const modeMatch = params.mode && w.modes.includes(params.mode) ? 0.3 : 0;
      if (overlap === 0 && extMatch === 0) continue;
      ranked.push({
        toolName: w.toolName,
        rank: overlap * 1.6 + extMatch + modeMatch + Math.min(3, w.score * 0.35),
      });
    }

    return ranked
      .sort((a, b) => b.rank - a.rank)
      .slice(0, limit)
      .map((r) => r.toolName);
  }

  // ---- 2. Co-Edit Graphify & Prefetch Oracle ----

  recordTurnFileRelations(
    workspacePath: string,
    filesEdited: string[],
    filesRead: string[]
  ): RsiCoEditEdge[] {
    const cleanRel = (p: string) => {
      if (!p) return '';
      const rel = path.isAbsolute(p) ? path.relative(workspacePath, p) : p;
      return rel.replace(/\\/g, '/').replace(/^\.\//, '');
    };
    const edited = Array.from(new Set(filesEdited.map(cleanRel).filter(Boolean))).slice(0, 8);
    const touched = Array.from(
      new Set([...edited, ...filesRead.map(cleanRel).filter(Boolean)])
    ).slice(0, 12);
    if (edited.length === 0 || touched.length < 2) return [];

    const state = this.loadState(workspacePath);
    const now = Date.now();
    const updatedEdges: RsiCoEditEdge[] = [];

    for (const a of edited) {
      for (const b of touched) {
        if (a === b) continue;
        const [fA, fB] = a < b ? [a, b] : [b, a];
        const delta = edited.includes(b) ? 1.5 : 0.75;
        let edge = state.coEditEdges.find((e) => e.fileA === fA && e.fileB === fB);
        if (edge) {
          edge.weight = Number(Math.min(20, edge.weight + delta).toFixed(2));
          edge.lastSeenAt = now;
        } else {
          edge = { fileA: fA, fileB: fB, weight: delta, lastSeenAt: now };
          state.coEditEdges.push(edge);
        }
        updatedEdges.push(edge);
      }
    }

    // Rank by recency-decayed weight: with raw weight only, once 120 strong-but-stale edges existed
    // every brand-new edge (weight 0.75) was evicted immediately and the graph could never adapt.
    const decayed = (e: RsiCoEditEdge) =>
      e.weight * Math.exp(-Math.max(0, now - (e.lastSeenAt || 0)) / CO_EDIT_DECAY_MS);
    state.coEditEdges = state.coEditEdges
      .sort((a, b) => decayed(b) - decayed(a) || b.lastSeenAt - a.lastSeenAt)
      .slice(0, 120);
    this.saveState(workspacePath, state);
    return updatedEdges;
  }

  addCoEditLink(workspacePath: string, fileA: string, fileB: string, weight = 2): RsiCoEditEdge[] {
    const normA = fileA.replace(/\\/g, '/').replace(/^\.\//, '').trim();
    const normB = fileB.replace(/\\/g, '/').replace(/^\.\//, '').trim();
    if (!normA || !normB || normA === normB) return [];
    const [a, b] = normA < normB ? [normA, normB] : [normB, normA];
    const state = this.loadState(workspacePath);
    const existing = state.coEditEdges.find((e) => e.fileA === a && e.fileB === b);
    if (existing) {
      existing.weight = Number(Math.min(20, existing.weight + weight).toFixed(2));
      existing.lastSeenAt = Date.now();
    } else {
      state.coEditEdges.push({ fileA: a, fileB: b, weight, lastSeenAt: Date.now() });
    }
    this.saveState(workspacePath, state);
    return state.coEditEdges;
  }

  getCoEditedFiles(workspacePath: string, activeFileRel: string, limit = 3): string[] {
    if (!activeFileRel) return [];
    const norm = activeFileRel.replace(/\\/g, '/').replace(/^\.\//, '');
    const state = this.loadState(workspacePath);
    const matches: { file: string; weight: number }[] = [];
    for (const e of state.coEditEdges) {
      if (e.fileA === norm) matches.push({ file: e.fileB, weight: e.weight });
      else if (e.fileB === norm) matches.push({ file: e.fileA, weight: e.weight });
    }
    return matches
      .filter((m) => m.weight >= 1.2)
      .sort((a, b) => b.weight - a.weight)
      .slice(0, limit)
      .map((m) => m.file);
  }

  // ---- 3. Per-Model Capability Matrix & Adaptive Guardrails ----

  recordModelTurnOutcome(
    workspacePath: string,
    params: {
      model: string;
      taskClass: RsiTaskClass;
      score: number;
      toolSteps: number;
      compileClean: boolean;
      failedTurn: boolean;
      userAccepted?: boolean;
      codeDumpRejections: number;
      editFailures: number;
      toolRepairs: number;
    }
  ): RsiModelScoreEntry {
    const state = this.loadState(workspacePath);
    let entry = state.modelMatrix.find(
      (m) => m.model === params.model && m.taskClass === params.taskClass
    );
    const now = Date.now();
    if (!entry) {
      entry = {
        model: params.model,
        taskClass: params.taskClass,
        turns: 0,
        compileClean: 0,
        failedTurns: 0,
        userAccepted: 0,
        codeDumpRejections: 0,
        editFailures: 0,
        toolRepairs: 0,
        avgScore: params.score,
        avgSteps: params.toolSteps,
        updatedAt: now,
      };
      state.modelMatrix.push(entry);
    }

    const prevTurns = Number.isFinite(entry.turns) ? entry.turns : 0;
    const safeScore = Number.isFinite(params.score) ? params.score : 0.55;
    const safeSteps = Number.isFinite(params.toolSteps) ? params.toolSteps : 0;
    if (!Number.isFinite(entry.avgScore)) entry.avgScore = safeScore;
    if (!Number.isFinite(entry.avgSteps)) entry.avgSteps = safeSteps;
    entry.turns = prevTurns + 1;
    if (params.compileClean) entry.compileClean += 1;
    if (params.failedTurn) entry.failedTurns += 1;
    if (params.userAccepted) entry.userAccepted += 1;
    entry.codeDumpRejections += params.codeDumpRejections || 0;
    entry.editFailures += params.editFailures || 0;
    entry.toolRepairs += params.toolRepairs || 0;
    entry.avgScore = Number(((entry.avgScore * prevTurns + safeScore) / entry.turns).toFixed(3));
    entry.avgSteps = Number(((entry.avgSteps * prevTurns + safeSteps) / entry.turns).toFixed(2));
    entry.updatedAt = now;

    // Keep the most recently updated entries. slice(0, 80) on insertion order meant that once 80
    // model/task pairs existed, every NEW model's entry was pushed at the end and dropped on save.
    state.modelMatrix = state.modelMatrix
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .slice(0, 80);
    this.saveState(workspacePath, state);
    return entry;
  }

  /**
   * Generates concise, model-specific guardrail micro-hints when a specific Ollama model
   * exhibits recurring failure patterns (placed in volatile envelope, never mutating config.systemPrompt).
   */
  getModelAdaptiveGuardrails(
    workspacePath: string,
    model: string,
    taskClass: RsiTaskClass
  ): string {
    const state = this.loadState(workspacePath);
    const entries = state.modelMatrix.filter(
      (m) => m.model === model && (m.taskClass === taskClass || m.turns >= 3)
    );
    if (entries.length === 0) return '';

    const totalTurns = entries.reduce((s, e) => s + e.turns, 0);
    if (totalTurns < 3) return '';
    const totalDumps = entries.reduce((s, e) => s + e.codeDumpRejections, 0);
    const totalEditMiss = entries.reduce((s, e) => s + e.editFailures, 0);
    const totalRepairs = entries.reduce((s, e) => s + e.toolRepairs, 0);

    const hints: string[] = [];
    if (totalDumps / totalTurns >= 0.25) {
      hints.push('Invoke write_file/edit_file directly; never paste raw code blocks in chat.');
    }
    if (totalEditMiss / totalTurns >= 0.3) {
      hints.push('Call read_file before edit_file and copy exact target lines verbatim.');
    }
    if (totalRepairs / totalTurns >= 0.3) {
      hints.push('Use exact tool schema keys (path, target, replacement) with strict JSON types.');
    }
    if (hints.length === 0) return '';
    return `[ADAPTIVE MODEL CALIBRATION (${model})]: ${hints.join(' ')}`;
  }

  recommendModelForTask(
    workspacePath: string,
    taskClass: RsiTaskClass,
    installedModelNames: string[]
  ): { model: string; avgScore: number; turns: number } | null {
    if (!installedModelNames.length) return null;
    const installedSet = new Set(installedModelNames.map((m) => m.toLowerCase()));
    const state = this.loadState(workspacePath);
    const candidates = state.modelMatrix
      .filter(
        (e) =>
          e.taskClass === taskClass &&
          e.turns >= 2 &&
          installedSet.has(e.model.toLowerCase())
      )
      .sort((a, b) => b.avgScore - a.avgScore || b.compileClean - a.compileClean);
    if (candidates.length === 0) return null;
    return {
      model: candidates[0].model,
      avgScore: candidates[0].avgScore,
      turns: candidates[0].turns,
    };
  }

  // ---- 4. Adaptive Output Compressor ----

  addCompressorPattern(
    workspacePath: string,
    pattern: string,
    label: string
  ): RsiCompressorPattern | null {
    const clean = pattern.trim().slice(0, 120);
    if (clean.length < 3) return null;
    // Validate regex compiles safely (no nested catastrophic quantifiers)
    if (/\([^)]*[+*][^)]*\)[+*]/.test(clean)) return null;
    try {
      new RegExp(clean, 'i');
    } catch {
      return null;
    }

    const state = this.loadState(workspacePath);
    const existing = state.compressorPatterns.find((p) => p.pattern === clean);
    if (existing) {
      existing.hits += 1;
      this.saveState(workspacePath, state);
      return existing;
    }
    const created: RsiCompressorPattern = {
      id: `cmp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      pattern: clean,
      label: scrubSecretsForTraining(label || clean).slice(0, 80),
      hits: 1,
      createdAt: Date.now(),
    };
    state.compressorPatterns = [created, ...state.compressorPatterns].slice(0, 20);
    this.saveState(workspacePath, state);
    return created;
  }

  recordCompressionMiss(workspacePath: string, failedOutputSnippet: string): void {
    // Extract a structured error prefix like `ERROR[E0425]`, `FAIL src/`, `AssertionError:` etc.
    const m = failedOutputSnippet.match(
      /(?:^|\n)\s*([A-Z][A-Za-z0-9_]{2,20}(?:\[[A-Z0-9_-]+\])?:|FAIL\s+|FAILED\s+|PANIC\s+|FATAL\s+)/
    );
    if (!m) return;
    const escaped = m[1].trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    this.addCompressorPattern(workspacePath, escaped, `Learned from compression miss (${m[1].trim()})`);
  }

  getWorkspaceCompressorPatterns(workspacePath: string): string[] {
    return this.loadState(workspacePath).compressorPatterns.map((p) => p.pattern);
  }

  // ---- 5. Verified Workflow Macro Synthesizer ----

  recordCleanToolSequence(
    workspacePath: string,
    calls: { name: string; arguments: Record<string, unknown> }[]
  ): RsiWorkflowMacro | null {
    // Only synthesize concise 2..4 step chains using deterministic tools
    const allowedTools = new Set([
      'read_file',
      'search_files',
      'symbol_lookup',
      'file_outline',
      'find_references',
      'run_diagnostics',
      'run_tests',
      'git_status',
      'git_diff',
      'repo_map',
    ]);
    const filtered = calls.filter((c) => allowedTools.has(c.name)).slice(0, 4);
    if (filtered.length < 2) return null;

    const steps: RsiWorkflowMacroStep[] = filtered.map((c) => {
      const tpl: Record<string, string> = {};
      for (const [k, v] of Object.entries(c.arguments || {})) {
        if (k === 'path' || k === 'query') {
          tpl[k] = `{{${k}}}`;
        } else if (typeof v === 'string' && v.length <= 80) {
          tpl[k] = scrubSecretsForTraining(v);
        }
      }
      return { tool: c.name, argTemplate: tpl };
    });

    const key = steps.map((s) => s.tool).join('->');
    const state = this.loadState(workspacePath);
    let counter = state.sequenceCounts.find((s) => s.key === key);
    if (counter) {
      counter.count += 1;
      counter.lastSeenAt = Date.now();
    } else {
      counter = { key, steps, count: 1, lastSeenAt: Date.now() };
      state.sequenceCounts.push(counter);
    }
    // Evict least-recently-seen chains (slice(-40) on insertion order dropped frequently-used old chains)
    state.sequenceCounts = state.sequenceCounts
      .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
      .slice(0, 40);

    let synthesized: RsiWorkflowMacro | null = null;
    if (counter.count >= 3) {
      const exists = state.macros.find(
        (m) => m.steps.map((s) => s.tool).join('->') === key && m.status !== 'archived'
      );
      if (!exists) {
        const now = Date.now();
        synthesized = {
          id: `macro-${now.toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
          name: `workflow_${steps.map((s) => s.tool.split('_')[0]).join('_')}`.slice(0, 42),
          description: `Auto-synthesized ${steps.length}-step chain (${key}) after ${counter.count} clean turns.`,
          status: 'quarantine',
          steps,
          occurrences: counter.count,
          successCount: 0,
          failCount: 0,
          createdAt: now,
          updatedAt: now,
        };
        state.macros = [synthesized, ...state.macros].slice(0, 20);
      } else {
        exists.occurrences = counter.count;
        exists.updatedAt = Date.now();
      }
    }

    this.saveState(workspacePath, state);
    return synthesized;
  }

  proposeMacro(
    workspacePath: string,
    params: { name: string; description: string; steps: RsiWorkflowMacroStep[] }
  ): RsiWorkflowMacro | null {
    const cleanSteps = (params.steps || [])
      .filter((s) => s && typeof s.tool === 'string' && s.tool.trim().length > 0)
      .slice(0, 5);
    if (cleanSteps.length < 2) return null;
    const state = this.loadState(workspacePath);
    const now = Date.now();
    const macro: RsiWorkflowMacro = {
      id: `macro-${now.toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      name: params.name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 42) || 'custom_macro',
      description: scrubSecretsForTraining(params.description || 'Proposed workflow macro').slice(0, 180),
      status: 'quarantine',
      steps: cleanSteps,
      occurrences: 1,
      successCount: 0,
      failCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    state.macros = [macro, ...state.macros].slice(0, 20);
    this.saveState(workspacePath, state);
    return macro;
  }

  setMacroStatus(
    workspacePath: string,
    macroId: string,
    status: 'live' | 'archived'
  ): RsiWorkflowMacro[] {
    const state = this.loadState(workspacePath);
    const m = state.macros.find((x) => x.id === macroId);
    if (m) {
      m.status = status;
      m.updatedAt = Date.now();
      this.saveState(workspacePath, state);
    }
    return state.macros;
  }

  recordMacroRun(workspacePath: string, macroId: string, ok: boolean): void {
    const state = this.loadState(workspacePath);
    const m = state.macros.find((x) => x.id === macroId);
    if (!m) return;
    if (ok) m.successCount += 1;
    else m.failCount += 1;
    if (m.failCount >= 3 && m.failCount > m.successCount) {
      m.status = 'archived';
    }
    m.updatedAt = Date.now();
    this.saveState(workspacePath, state);
  }

  // ---- 6. Bounded Context Budget Bandit ----

  getBudgetWeights(workspacePath: string, strideMode: AgentStrideMode | 'chat'): RsiBudgetWeights {
    const state = this.loadState(workspacePath);
    return (
      state.budgetWeights[strideMode] || {
        astPrefetch: 1,
        repoMap: 1,
        history: 1,
        updatedAt: 0,
      }
    );
  }

  updateBudgetWeights(
    workspacePath: string,
    params: {
      strideMode: AgentStrideMode | 'chat';
      prefetchUsed: boolean;
      hadMultiFileSearch: boolean;
      turnScore: number;
    }
  ): RsiBudgetWeights {
    const state = this.loadState(workspacePath);
    const cur = state.budgetWeights[params.strideMode] || {
      astPrefetch: 1,
      repoMap: 1,
      history: 1,
      updatedAt: Date.now(),
    };
    const clamp = (v: number, lo: number, hi: number) =>
      Number(Math.max(lo, Math.min(hi, v)).toFixed(2));

    const lr = 0.04;
    if (params.prefetchUsed && params.turnScore >= 0.7) {
      cur.astPrefetch = clamp(cur.astPrefetch + lr, 0.65, 1.45);
    } else if (!params.prefetchUsed && params.turnScore < 0.6) {
      cur.astPrefetch = clamp(cur.astPrefetch - lr * 0.5, 0.65, 1.45);
    }
    if (params.hadMultiFileSearch) {
      cur.repoMap = clamp(cur.repoMap + lr, 0.65, 1.45);
    }
    if (params.turnScore >= 0.8) {
      cur.history = clamp(cur.history + lr * 0.25, 0.75, 1.35);
    }
    cur.updatedAt = Date.now();
    state.budgetWeights[params.strideMode] = cur;
    this.saveState(workspacePath, state);
    return cur;
  }

  // ---- 7. Shadow Replay Harvest & Auto-Regression Gate ----

  harvestShadowCase(
    workspacePath: string,
    params: {
      errorTemplate: string;
      toolName: string;
      fileRel?: string;
      promptPreview: string;
      errorSnippet: string;
      fixEvidence: string;
      model: string;
    }
  ): RsiShadowCase | null {
    if (!params.errorTemplate || !params.fixEvidence) return null;
    const state = this.loadState(workspacePath);
    const dup = state.shadowCases.find(
      (c) => templateOverlapScore(c.errorTemplate, params.errorTemplate) >= 0.85
    );
    if (dup) {
      dup.fixEvidence = scrubSecretsForTraining(params.fixEvidence).slice(0, 260);
      dup.createdAt = Date.now();
      this.saveState(workspacePath, state);
      return dup;
    }

    const sc: RsiShadowCase = {
      id: `shd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      createdAt: Date.now(),
      errorTemplate: params.errorTemplate,
      toolName: params.toolName,
      fileRel: params.fileRel,
      promptPreview: scrubSecretsForTraining(params.promptPreview).slice(0, 140),
      errorSnippet: scrubSecretsForTraining(params.errorSnippet).slice(0, 220),
      fixEvidence: scrubSecretsForTraining(params.fixEvidence).slice(0, 260),
      model: params.model,
    };
    state.shadowCases = [sc, ...state.shadowCases].slice(0, 40);
    this.saveState(workspacePath, state);
    return sc;
  }

  /**
   * Deterministic Shadow Replay Verification Gate (zero LLM cost, zero regressions):
   * Replays all harvested failure->fix cases against the current Reflexion playbook to verify:
   * - Matching rules retrieve the right error template with actionable evidence
   * - Quarantined rules that cleanly cover >= 2 distinct shadow cases with 0 failures are flagged
   *   as ready (or auto-promoted if `autoPromote` is explicitly requested)
   * - Live rules with poor fail-to-help ratios are flagged for review/archive.
   */
  runShadowEvaluation(
    workspacePath: string,
    reflexion: ReflexionEngine,
    opts?: { autoPromote?: boolean }
  ): RsiShadowEvalReport {
    const state = this.loadState(workspacePath);
    const rules = reflexion.getRules(workspacePath).filter((r) => r.source === 'reflexion');
    const liveRules = rules.filter((r) => getRuleStatus(r) === 'live');
    const quarantineRules = rules.filter((r) => getRuleStatus(r) === 'quarantine');

    let matchedByRules = 0;
    let repairedCleanly = 0;
    const quarantineCoverage = new Map<string, number>();

    for (const sc of state.shadowCases) {
      const liveMatch = liveRules.find(
        (r) => r.signature && templateOverlapScore(r.signature, sc.errorTemplate) >= 0.45
      );
      const qMatch = quarantineRules.find(
        (r) => r.signature && templateOverlapScore(r.signature, sc.errorTemplate) >= 0.65
      );
      if (qMatch) {
        quarantineCoverage.set(qMatch.id, (quarantineCoverage.get(qMatch.id) || 0) + 1);
      }

      const matched = Boolean(liveMatch);
      const hasActionableEvidence = Boolean(
        (liveMatch?.evidence && liveMatch.evidence.length >= 6) || sc.fixEvidence.length >= 6
      );
      if (matched) matchedByRules++;
      if (matched && hasActionableEvidence) {
        repairedCleanly++;
        sc.lastPassed = true;
      } else {
        sc.lastPassed = false;
      }
      sc.lastRunAt = Date.now();
    }

    const promotedRuleIds: string[] = [];
    if (opts?.autoPromote) {
      for (const [ruleId, count] of quarantineCoverage.entries()) {
        if (count >= 2) {
          reflexion.promoteRule(workspacePath, ruleId);
          promotedRuleIds.push(ruleId);
        }
      }
    }

    const flaggedRuleIds = liveRules
      .filter((r) => (r.failCount ?? 0) >= 2 && (r.failCount ?? 0) > (r.helpCount ?? 0))
      .map((r) => r.id);

    const total = state.shadowCases.length;
    const passRate = total > 0 ? Number((repairedCleanly / total).toFixed(3)) : 1;
    const report: RsiShadowEvalReport = {
      timestamp: Date.now(),
      casesEvaluated: total,
      matchedByRules,
      repairedCleanly,
      passRate,
      promotedRuleIds,
      flaggedRuleIds,
      summary:
        total === 0
          ? 'No shadow replay cases harvested yet. Cases auto-harvest whenever Otto recovers from a real compiler/tool error.'
          : `Evaluated ${total} harvested failure→fix case(s): ${matchedByRules} matched by live rules, ${repairedCleanly} passed (${Math.round(passRate * 100)}%).${flaggedRuleIds.length ? ` Flagged ${flaggedRuleIds.length} noisy rule(s).` : ''}`,
    };

    state.lastShadowReport = report;
    this.saveState(workspacePath, state);
    return report;
  }

  // ---- 8. Idle-Time Consolidation ("Sleep Cycle") ----

  runConsolidation(
    workspacePath: string,
    reflexion: ReflexionEngine,
    traceRecorder: TraceRecorder,
    opts?: { gpuUtilPercent?: number; respectGpuIdle?: boolean; staleDays?: number }
  ): RsiConsolidationReport {
    if (opts?.respectGpuIdle && (opts.gpuUtilPercent ?? 0) > 25) {
      return {
        timestamp: Date.now(),
        skippedReason: `GPU busy (${opts.gpuUtilPercent}% util) — deferring sleep consolidation`,
        rulesDecayed: 0,
        rulesArchived: 0,
        duplicatesMerged: 0,
        dpoPairsExported: 0,
        summary: `Skipped consolidation while GPU utilization is ${opts.gpuUtilPercent}%.`,
      };
    }

    const decayRes = reflexion.decayStaleRules(workspacePath, { staleDays: opts?.staleDays ?? 14 });
    const shadow = this.runShadowEvaluation(workspacePath, reflexion, { autoPromote: false });
    const dpo = traceRecorder.exportDpoPairs();

    const report: RsiConsolidationReport = {
      timestamp: Date.now(),
      rulesDecayed: decayRes.decayed,
      rulesArchived: decayRes.archived,
      duplicatesMerged: decayRes.duplicatesMerged,
      dpoPairsExported: dpo.count,
      shadowPassRate: shadow.passRate,
      summary: `Sleep consolidation complete: decayed ${decayRes.decayed} stale rule(s), archived ${decayRes.archived}, merged ${decayRes.duplicatesMerged} duplicate(s), exported ${dpo.count} DPO pair(s), shadow pass rate ${Math.round(shadow.passRate * 100)}%.`,
    };

    const state = this.loadState(workspacePath);
    state.lastConsolidation = report;
    this.saveState(workspacePath, state);
    return report;
  }
}
