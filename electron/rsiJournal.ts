import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AgentStrideMode,
  RsiDepth,
  RsiEvent,
  RsiTaskClass,
  RsiTraceTag,
  RsiTurnCard,
} from '../shared/types';
import { estimateTokens } from './codebaseIndex';
import { scrubSecretsForTraining } from './traceRecorder';
import type { OllamaClient } from './ollama';

export interface TurnScoreInput {
  editedAnyFile: boolean;
  hadUnresolvedDiagError: boolean;
  diagErrorCount: number;
  recoveredCount: number;
  codeDumpRejections: number;
  repeatedToolBlocks: number;
  stuckEscalated: boolean;
  userAccepted?: boolean;
  checkpointRestored?: boolean;
}

/**
 * Strips paths, line/col numbers, standalone digits, and quoted identifiers so
 * `TS2304: Cannot find name 'foo' at src/a.ts:12:4` and `TS2304: Cannot find name 'bar' at src/b.ts:88:1`
 * collapse to the exact same normalized template. File basename is a tiebreak, never the identity.
 */
export function normalizeErrorTemplate(
  toolName: string,
  diagCode?: string,
  rawError?: string
): string {
  const cleanTool = (toolName || 'tool').trim().toLowerCase();
  let body = scrubSecretsForTraining(rawError || '')
    .replace(/\r?\n/g, ' ')
    // Strip Windows & POSIX file paths with optional :line:col
    .replace(/[A-Za-z]:\\[^\s:'",)]+(?::\d+(?::\d+)?)?/g, '<path>')
    .replace(/(?:\.{0,2}\/)?(?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+(?::\d+(?::\d+)?)?/g, '<path>')
    // Strip quoted identifiers / string literals
    .replace(/'[^']{1,80}'/g, "'<id>'")
    .replace(/"[^"]{1,80}"/g, '"<id>"')
    .replace(/`[^`]{1,80}`/g, '`<id>`')
    // Strip line/col markers and standalone numbers (preserve error codes like TS2304 and identifier suffixes)
    .replace(/\bline\s+\d+\b/gi, 'line <n>')
    .replace(/:\d+:\d+/g, ':<n>:<n>')
    .replace(/(?<![A-Za-z0-9_])\d+(?:\.\d+)?(?![A-Za-z0-9_])/g, '<n>')
    .replace(/\s+/g, ' ')
    .trim();

  // Extract TSxxxx / ENOENT / EADDRINUSE / SyntaxError code if not supplied
  let code = (diagCode || '').trim().toUpperCase();
  if (!code) {
    const codeMatch = body.match(/\b(TS\d{4}|E[A-Z]{3,12}|E\d{4}|SyntaxError|TypeError|ReferenceError)\b/i);
    if (codeMatch) {
      code = codeMatch[1].toUpperCase();
    }
  }
  if (code) {
    // Avoid duplicating the code at the start of body (escape any regex metacharacters in `code`)
    const safeCode = code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    body = body.replace(new RegExp(`^\\[?${safeCode}\\]?\\s*[:\\-]?\\s*`, 'i'), '').trim();
  }

  const snippet = body.slice(0, 140);
  return code ? `${cleanTool}|${code}|${snippet}` : `${cleanTool}|${snippet}`;
}

function tokenizeTemplate(tpl: string): Set<string> {
  return new Set(
    tpl
      .toLowerCase()
      .replace(/<path>|<id>|<n>/g, ' ')
      .replace(/[^a-z0-9_]+/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 2)
  );
}

/**
 * Computes template overlap in [0..1] between two normalized error templates.
 * Exact tool + diagnostic code match gives a strong structural boost.
 */
export function templateOverlapScore(tplA: string, tplB: string): number {
  if (!tplA || !tplB) return 0;
  const normA = tplA.trim().toLowerCase();
  const normB = tplB.trim().toLowerCase();
  if (normA === normB) return 1;

  const partsA = normA.split('|');
  const partsB = normB.split('|');
  const sameTool = partsA[0] && partsA[0] === partsB[0];
  const hasCodeA = partsA.length >= 3 && partsA[1].length >= 3;
  const hasCodeB = partsB.length >= 3 && partsB[1].length >= 3;
  if (hasCodeA && hasCodeB && partsA[1] !== partsB[1]) {
    return 0; // Distinct compiler/diagnostic codes must never collapse into one template
  }
  const sameCode = hasCodeA && hasCodeB && partsA[1] === partsB[1];

  const tokA = tokenizeTemplate(partsA.slice(1).join(' '));
  const tokB = tokenizeTemplate(partsB.slice(1).join(' '));
  if (tokA.size === 0 || tokB.size === 0) {
    return sameTool && sameCode ? 0.85 : 0;
  }

  let inter = 0;
  for (const t of tokA) {
    if (tokB.has(t)) inter++;
  }
  const union = tokA.size + tokB.size - inter;
  let jaccard = union > 0 ? inter / union : 0;

  if (sameTool && sameCode) {
    jaccard = Math.min(1, jaccard * 0.6 + 0.45);
  } else if (sameTool) {
    jaccard = Math.min(1, jaccard * 0.85 + 0.1);
  } else if (!sameCode) {
    jaccard *= 0.65;
  }

  return Number(jaccard.toFixed(3));
}

/**
 * Pure, deterministic turn score function (0..1) used ONLY for adaptive log depth
 * and trace tagging — never to create or promote lessons directly.
 */
export function computeTurnScore(input: TurnScoreInput): number {
  let score = 0.55; // Reply with no edits stays near neutral

  if (input.editedAnyFile) {
    if (!input.hadUnresolvedDiagError) {
      score += 0.28;
    } else {
      score -= 0.30;
      const extraErr = Math.max(0, input.diagErrorCount - 1);
      score -= Math.min(0.12, extraErr * 0.06);
    }
  } else if (input.hadUnresolvedDiagError) {
    score -= 0.18;
  }

  if (input.recoveredCount > 0 && !input.hadUnresolvedDiagError) {
    score += Math.min(0.12, input.recoveredCount * 0.06);
  }

  if (input.stuckEscalated) score -= 0.16;
  if (input.codeDumpRejections > 0) score -= Math.min(0.24, input.codeDumpRejections * 0.14);
  if (input.repeatedToolBlocks > 0) score -= Math.min(0.20, input.repeatedToolBlocks * 0.10);

  if (input.userAccepted) score += 0.22;
  if (input.checkpointRestored) score -= 0.28;

  // Guard against NaN from legacy cards / undefined counters so averages never poison depth selection
  if (!Number.isFinite(score)) score = 0.55;
  return Number(Math.max(0, Math.min(1, score)).toFixed(3));
}

/**
 * Adaptive log depth:
 * - forensic: this turn hit a diagnostic error, repeated tool block, code-dump reject, or stuck escalation.
 * - compact: last 5 cards average > 0.8 AND this turn is clean.
 * - standard: otherwise.
 */
export function selectLogDepth(
  input: Pick<
    TurnScoreInput,
    'hadUnresolvedDiagError' | 'diagErrorCount' | 'codeDumpRejections' | 'repeatedToolBlocks' | 'stuckEscalated'
  >,
  recentCards: Pick<RsiTurnCard, 'score'>[]
): RsiDepth {
  const hasTrouble =
    input.hadUnresolvedDiagError ||
    input.diagErrorCount > 0 ||
    input.codeDumpRejections > 0 ||
    input.repeatedToolBlocks > 0 ||
    input.stuckEscalated;

  if (hasTrouble) return 'forensic';

  const lastFive = recentCards.slice(0, 5);
  if (lastFive.length >= 5) {
    const avg = lastFive.reduce((sum, c) => sum + (Number.isFinite(c.score) ? c.score : 0.55), 0) / lastFive.length;
    if (avg > 0.8) return 'compact';
  }
  return 'standard';
}

export function selectTraceTag(input: {
  score: number;
  hadUnresolvedDiagError: boolean;
  userAccepted?: boolean;
  checkpointRestored?: boolean;
}): RsiTraceTag {
  if (input.userAccepted && !input.checkpointRestored) return 'user_accepted';
  if (input.hadUnresolvedDiagError || input.checkpointRestored || input.score < 0.45) {
    return 'failed_turn';
  }
  return 'compile_clean';
}

export function hashAndPreviewArgs(args: Record<string, unknown> | undefined): {
  argsHash: string;
  argsPreview: string;
} {
  const raw = scrubSecretsForTraining(JSON.stringify(args || {}));
  const argsHash = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 10);
  return {
    argsHash,
    argsPreview: raw.slice(0, 240),
  };
}

export const SHARED_LEARNED_BUDGET_TOKENS = 260;

/** Rotate the append-only RSI events log past this size (per workspace). */
const MAX_EVENTS_BYTES = 8 * 1024 * 1024;

/**
 * Adaptive RSI Journal:
 * Stores two workspace-scoped files under `~/.simpleagent/journal/`:
 * - `events-<hash>.jsonl`: append-only scrubbed event stream (late labels never rewrite lines)
 * - `turns-<hash>.json`: last 200 turn cards (supports late labels from thumbs-up / restore)
 */
export class RsiJournal {
  private journalDir: string;

  constructor(dataDir: string) {
    this.journalDir = path.join(dataDir, 'journal');
    fs.mkdirSync(this.journalDir, { recursive: true });
  }

  private workspaceHash(workspacePath: string): string {
    return crypto
      .createHash('sha1')
      .update((workspacePath || 'default').toLowerCase())
      .digest('hex')
      .slice(0, 12);
  }

  getEventsPath(workspacePath: string): string {
    return path.join(this.journalDir, `events-${this.workspaceHash(workspacePath)}.jsonl`);
  }

  getTurnsPath(workspacePath: string): string {
    return path.join(this.journalDir, `turns-${this.workspaceHash(workspacePath)}.json`);
  }

  /**
   * Append-only scrubbed event write. Never modifies or rewrites earlier lines.
   */
  appendEvent(
    workspacePath: string,
    event: Omit<RsiEvent, 'id' | 'timestamp'> & { id?: string; timestamp?: number },
    depth: RsiDepth = 'standard'
  ): RsiEvent {
    const cleanArgsPreview = event.argsPreview
      ? scrubSecretsForTraining(event.argsPreview).slice(0, depth === 'compact' ? 80 : 240)
      : undefined;
    const cleanErrorBody =
      depth === 'compact'
        ? undefined
        : event.errorBody
          ? scrubSecretsForTraining(event.errorBody).slice(0, depth === 'forensic' ? 800 : 240)
          : undefined;
    const cleanDetail = event.detail
      ? scrubSecretsForTraining(event.detail).slice(0, 240)
      : undefined;

    const record: RsiEvent = {
      ...event,
      id: event.id || `ev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      timestamp: event.timestamp ?? Date.now(),
      argsPreview: cleanArgsPreview,
      errorBody: cleanErrorBody,
      detail: cleanDetail,
    };

    try {
      const eventsPath = this.getEventsPath(workspacePath);
      const line = `${JSON.stringify(record)}\n`;
      this.rotateEventsIfNeeded(eventsPath, Buffer.byteLength(line, 'utf8'));
      fs.appendFileSync(eventsPath, line, 'utf8');
    } catch {
      // ignore disk errors
    }
    return record;
  }

  /** Approximate on-disk size per events file, so rotation doesn't stat on every append. */
  private eventsSizes = new Map<string, number>();

  /**
   * The events log is append-only and was previously unbounded (one line per tool call, forever).
   * Once it passes MAX_EVENTS_BYTES it is rotated to `events-<hash>.1.jsonl` (replacing the previous
   * rotation), capping disk use at ~2x the limit per workspace while never rewriting lines in place.
   */
  private rotateEventsIfNeeded(eventsPath: string, incomingBytes: number): void {
    let size = this.eventsSizes.get(eventsPath);
    if (size === undefined) {
      try {
        size = fs.statSync(eventsPath).size;
      } catch {
        size = 0;
      }
    }
    if (size + incomingBytes > MAX_EVENTS_BYTES && size > 0) {
      const rotated = eventsPath.replace(/\.jsonl$/, '.1.jsonl');
      try {
        fs.rmSync(rotated, { force: true });
        fs.renameSync(eventsPath, rotated);
        size = 0;
      } catch {
        // rotation failed (file locked) — keep appending, retry next time
      }
    }
    this.eventsSizes.set(eventsPath, size + incomingBytes);
  }

  getTurnCards(workspacePath: string, limit = 200): RsiTurnCard[] {
    const file = this.getTurnsPath(workspacePath);
    if (!fs.existsSync(file)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as RsiTurnCard[];
      return Array.isArray(parsed) ? parsed.slice(0, limit) : [];
    } catch {
      return [];
    }
  }

  private saveTurnCards(workspacePath: string, cards: RsiTurnCard[]): RsiTurnCard[] {
    const trimmed = cards.slice(0, 200);
    const file = this.getTurnsPath(workspacePath);
    const tmp = `${file}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(trimmed, null, 2), 'utf8');
      fs.renameSync(tmp, file);
    } catch {
      // ignore disk errors
    }
    return trimmed;
  }

  predictNextTurnDepth(workspacePath: string): { depth: RsiDepth; recentAvgScore: number } {
    const recent = this.getTurnCards(workspacePath, 5);
    if (recent.length === 0) return { depth: 'standard', recentAvgScore: 0.55 };
    const avg = Number(
      (recent.reduce((s, c) => s + (Number.isFinite(c.score) ? c.score : 0.55), 0) / recent.length).toFixed(3)
    );
    if (recent.length >= 5 && avg > 0.8) {
      return { depth: 'compact', recentAvgScore: avg };
    }
    if (recent[0]?.depth === 'forensic') {
      return { depth: 'standard', recentAvgScore: avg };
    }
    return { depth: 'standard', recentAvgScore: avg };
  }

  recordTurnCard(
    workspacePath: string,
    params: {
      turnId: string;
      model: string;
      strideMode: AgentStrideMode | 'chat';
      taskClass: RsiTaskClass;
      promptPreview: string;
      filesTouched: string[];
      filesRead?: string[];
      toolsUsed: string[];
      toolSteps: number;
      editedAnyFile: boolean;
      hadUnresolvedDiagError: boolean;
      diagErrorCount: number;
      recoveredCount: number;
      codeDumpRejections: number;
      repeatedToolBlocks: number;
      stuckEscalated: boolean;
      toolRepairs: number;
      errorTemplates: string[];
      injectedRuleIds: string[];
      evidenceSummary?: string;
    }
  ): RsiTurnCard {
    const existing = this.getTurnCards(workspacePath, 200);
    const score = computeTurnScore({
      editedAnyFile: params.editedAnyFile,
      hadUnresolvedDiagError: params.hadUnresolvedDiagError,
      diagErrorCount: params.diagErrorCount,
      recoveredCount: params.recoveredCount,
      codeDumpRejections: params.codeDumpRejections,
      repeatedToolBlocks: params.repeatedToolBlocks,
      stuckEscalated: params.stuckEscalated,
    });
    const depth = selectLogDepth(
      {
        hadUnresolvedDiagError: params.hadUnresolvedDiagError,
        diagErrorCount: params.diagErrorCount,
        codeDumpRejections: params.codeDumpRejections,
        repeatedToolBlocks: params.repeatedToolBlocks,
        stuckEscalated: params.stuckEscalated,
      },
      existing
    );
    const traceTag = selectTraceTag({
      score,
      hadUnresolvedDiagError: params.hadUnresolvedDiagError,
    });

    const card: RsiTurnCard = {
      turnId: params.turnId,
      timestamp: Date.now(),
      model: params.model,
      strideMode: params.strideMode,
      taskClass: params.taskClass,
      score,
      depth,
      traceTag,
      promptPreview: scrubSecretsForTraining(params.promptPreview).slice(0, depth === 'compact' ? 80 : 180),
      filesTouched: Array.from(new Set(params.filesTouched)).slice(0, 12),
      filesRead: depth === 'compact' ? undefined : Array.from(new Set(params.filesRead || [])).slice(0, 12),
      toolsUsed: depth === 'compact' ? [] : params.toolsUsed.slice(0, 20),
      toolSteps: params.toolSteps,
      editedAnyFile: params.editedAnyFile,
      hadUnresolvedDiagError: params.hadUnresolvedDiagError,
      diagErrorCount: params.diagErrorCount,
      recoveredCount: params.recoveredCount,
      codeDumpRejections: params.codeDumpRejections,
      repeatedToolBlocks: params.repeatedToolBlocks,
      stuckEscalated: params.stuckEscalated,
      toolRepairs: params.toolRepairs,
      errorTemplates: Array.from(new Set(params.errorTemplates)).slice(0, 6),
      injectedRuleIds: Array.from(new Set(params.injectedRuleIds)).slice(0, 8),
      evidenceSummary:
        depth === 'compact' || !params.evidenceSummary
          ? undefined
          : scrubSecretsForTraining(params.evidenceSummary).slice(0, 260),
    };

    this.saveTurnCards(workspacePath, [card, ...existing.filter((c) => c.turnId !== card.turnId)]);
    return card;
  }

  /**
   * Updates a turn card in `turns-<hash>.json` after the turn ended (thumbs-up, pair-mode accept,
   * or checkpoint restore) without touching the append-only events JSONL log.
   */
  applyLateLabel(
    workspacePath: string,
    target: { turnId?: string; restoredFilePaths?: string[] },
    label: 'user_accepted' | 'checkpoint_restored'
  ): RsiTurnCard | null {
    const cards = this.getTurnCards(workspacePath, 200);
    if (cards.length === 0) return null;

    let idx = -1;
    if (target.turnId) {
      idx = cards.findIndex((c) => c.turnId === target.turnId);
    }
    if (idx < 0 && target.restoredFilePaths && target.restoredFilePaths.length > 0) {
      const bases = new Set(target.restoredFilePaths.map((p) => path.basename(p).toLowerCase()));
      idx = cards.findIndex((c) =>
        (c.filesTouched || []).some((ft) => bases.has(path.basename(ft).toLowerCase()))
      );
    }
    if (idx < 0 && label === 'user_accepted') {
      idx = 0; // fallback to most recent turn card if message predated turnId
    }
    if (idx < 0) return null;

    const prev = cards[idx];
    const nextUserAccepted = label === 'user_accepted' ? true : prev.userAccepted;
    const nextRestored = label === 'checkpoint_restored' ? true : prev.checkpointRestored;
    const nextScore = computeTurnScore({
      editedAnyFile: prev.editedAnyFile,
      hadUnresolvedDiagError: prev.hadUnresolvedDiagError,
      diagErrorCount: prev.diagErrorCount,
      recoveredCount: prev.recoveredCount,
      codeDumpRejections: prev.codeDumpRejections,
      repeatedToolBlocks: prev.repeatedToolBlocks,
      stuckEscalated: prev.stuckEscalated,
      userAccepted: nextUserAccepted,
      checkpointRestored: nextRestored,
    });
    const nextTag = selectTraceTag({
      score: nextScore,
      hadUnresolvedDiagError: prev.hadUnresolvedDiagError,
      userAccepted: nextUserAccepted,
      checkpointRestored: nextRestored,
    });

    const updated: RsiTurnCard = {
      ...prev,
      userAccepted: nextUserAccepted,
      checkpointRestored: nextRestored,
      score: nextScore,
      traceTag: nextTag,
    };
    cards[idx] = updated;
    this.saveTurnCards(workspacePath, cards);
    return updated;
  }

  /**
   * Retrieves up to `maxCards` (default 2) past turn cards whose normalized error template
   * overlaps `errorTemplate`, breaking ties by file basename and recovery evidence.
   * Respects the shared learned-text token budget (~260 tokens).
   */
  retrieveMatchingCards(
    workspacePath: string,
    errorTemplate: string,
    opts?: { fileBasename?: string; maxCards?: number; maxTokens?: number }
  ): { cards: RsiTurnCard[]; text: string; tokens: number } {
    if (!errorTemplate || errorTemplate.trim().length < 4) {
      return { cards: [], text: '', tokens: 0 };
    }
    const maxCards = Math.min(2, opts?.maxCards ?? 2);
    const maxTokens = opts?.maxTokens ?? SHARED_LEARNED_BUDGET_TOKENS;
    const baseLower = opts?.fileBasename ? path.basename(opts.fileBasename).toLowerCase() : '';

    const cards = this.getTurnCards(workspacePath, 200);
    const scored: { card: RsiTurnCard; overlap: number; tiebreak: number }[] = [];

    for (const card of cards) {
      if (!card.errorTemplates || card.errorTemplates.length === 0) continue;
      let bestOverlap = 0;
      for (const tpl of card.errorTemplates) {
        const ov = templateOverlapScore(errorTemplate, tpl);
        if (ov > bestOverlap) bestOverlap = ov;
      }
      if (bestOverlap < 0.35) continue;

      const sameBasename =
        baseLower &&
        (card.filesTouched || []).some((f) => path.basename(f).toLowerCase() === baseLower)
          ? 0.08
          : 0;
      const recoveredBonus = card.recoveredCount > 0 && !card.hadUnresolvedDiagError ? 0.12 : 0;
      const hasEvidenceBonus = card.evidenceSummary ? 0.06 : 0;
      scored.push({
        card,
        overlap: bestOverlap,
        tiebreak: bestOverlap + sameBasename + recoveredBonus + hasEvidenceBonus,
      });
    }

    scored.sort((a, b) => b.tiebreak - a.tiebreak || b.card.timestamp - a.card.timestamp);
    const picked: RsiTurnCard[] = [];
    const lines: string[] = ['[RSI JOURNAL MATCHES — PRIOR SIMILAR ERROR]'];
    let usedTokens = estimateTokens(lines[0]);

    for (const entry of scored) {
      if (picked.length >= maxCards) break;
      const c = entry.card;
      const outcome = c.hadUnresolvedDiagError ? 'unresolved' : 'recovered';
      const files = (c.filesTouched || []).slice(0, 2).map((f) => path.basename(f)).join(', ');
      const evidencePart = c.evidenceSummary ? ` Fix: ${c.evidenceSummary.slice(0, 150)}` : '';
      const line = `- (${outcome}${files ? ` in ${files}` : ''}) ${c.errorTemplates[0]}.${evidencePart}`;
      const tok = estimateTokens(line);
      if (usedTokens + tok > maxTokens) continue;
      lines.push(line);
      usedTokens += tok;
      picked.push(c);
    }

    if (picked.length === 0) return { cards: [], text: '', tokens: 0 };
    const text = lines.join('\n');
    return { cards: picked, text, tokens: estimateTokens(text) };
  }

  /**
   * Optional post-turn lesson polish using `fastModel` (default OFF).
   * May shorten the lesson into `{ situation, doInstead }`, and NEVER replaces the stored evidence hunk.
   * Immediately unloads `fastModel` (`keepAlive: 0`) when done so 8GB VRAM stays free.
   */
  async polishLessonWithFastModel(params: {
    ollama: OllamaClient;
    baseUrl: string;
    fastModel: string;
    template: string;
    evidence: string;
    numGpu?: number;
  }): Promise<{ situation: string; doInstead: string } | null> {
    if (!params.fastModel || !params.template || !params.evidence) return null;
    try {
      const res = await params.ollama.structuredGenerate<{
        situation: string;
        doInstead: string;
      }>({
        baseUrl: params.baseUrl,
        model: params.fastModel,
        keepAlive: 0,
        numCtx: 2048,
        numGpu: params.numGpu,
        system:
          'You compress a verified compiler/tool recovery into one crisp engineering rule. Rephrase ONLY the provided evidence—never invent facts. Output JSON only.',
        prompt: `Error template: ${params.template}\nVerified fix evidence: ${params.evidence.slice(0, 260)}`,
        schema: {
          type: 'object',
          properties: {
            situation: { type: 'string' },
            doInstead: { type: 'string' },
          },
          required: ['situation', 'doInstead'],
        },
      });
      if (res && typeof res.situation === 'string' && typeof res.doInstead === 'string') {
        const sit = scrubSecretsForTraining(res.situation).trim().slice(0, 100);
        const act = scrubSecretsForTraining(res.doInstead).trim().slice(0, 120);
        if (sit.length >= 8 && act.length >= 8) {
          return { situation: sit, doInstead: act };
        }
      }
      return null;
    } catch {
      return null;
    }
  }
}
