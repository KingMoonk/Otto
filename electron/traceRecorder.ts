import fs from 'node:fs';
import path from 'node:path';
import type {
  RsiTraceTag,
  TraceDatasetStats,
  TrainingExampleQuery,
  TrainingExampleSummary,
} from '../shared/types';

/** Failed turns are kept only as DPO negatives, never as supervised examples. */
export function isTrainable(source: string): boolean {
  return source !== 'failed_turn';
}

/**
 * What the user did with a turn after it was recorded: accepted or rejected its suggested
 * edits (review mode), or asked again for a different answer (regenerate).
 */
export type TraceFeedbackKind = 'accepted' | 'rejected' | 'redone';

/** Whether a recorded turn should be learned from, given the user's later feedback on it. */
export function isTrainableWith(source: string, feedback?: TraceFeedbackKind): boolean {
  if (feedback === 'rejected' || feedback === 'redone') return false;
  if (feedback === 'accepted') return true;
  return isTrainable(source);
}

/** Normalised request text, used to match two answers to the same request. */
export function promptKey(rec: { messages?: TraceMessage[] }): string {
  return userPromptOf(rec).trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 400);
}

export type TrainingTraceSource =
  | 'verified_turn'
  | 'accepted_diff'
  | 'user_thumbs_up'
  | RsiTraceTag;

export interface TrainingTraceRecord {
  id: string;
  turnId?: string;
  timestamp: number;
  source: TrainingTraceSource;
  model: string;
  score?: number;
  /**
   * Chat-format conversation. Agent turns include the tool steps (assistant `tool_calls` and
   * `tool` results) so a fine-tune learns *when and how* to call tools, not just final prose.
   */
  messages: TraceMessage[];
  /** JSON schemas of the tools used in the turn (chat templates render these for training). */
  tools?: unknown[];
  tags?: string[];
}

export interface TraceMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: { type?: 'function'; function: { name: string; arguments: Record<string, unknown> } }[];
}

/** The assistant's final answer in a trace (the last assistant message with text). */
export function finalReplyOf(rec: { messages?: TraceMessage[] }): string {
  const msgs = rec.messages || [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i].role === 'assistant' && msgs[i].content) return msgs[i].content;
  }
  return '';
}

/** The user's request in a trace. */
export function userPromptOf(rec: { messages?: TraceMessage[] }): string {
  return (rec.messages || []).find((m) => m.role === 'user')?.content || '';
}

/** Secret-scrubs tool arguments; if scrubbing breaks the JSON, keep only the key names. */
function scrubArgs(args: Record<string, unknown> | undefined): Record<string, unknown> {
  try {
    return JSON.parse(scrubSecretsForTraining(JSON.stringify(args || {}))) as Record<string, unknown>;
  } catch {
    return Object.fromEntries(Object.keys(args || {}).map((k) => [k, '[REDACTED]']));
  }
}

const MAX_TOOL_RESULT_CHARS = 2000;
/** Enough to keep Otto's real instructions (the model should learn under the prompt it runs with). */
const MAX_SYSTEM_PROMPT_CHARS = 4000;
const MAX_TRAJECTORY_STEPS = 24;

export interface DpoPreferenceRecord {
  id: string;
  timestamp: number;
  model: string;
  prompt: string;
  chosen: string;
  rejected: string;
  tags?: string[];
}

const SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  /\b(sk-[A-Za-z0-9_-]{16,})\b/g,
  /\b(ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|ghu_[A-Za-z0-9]{20,}|ghs_[A-Za-z0-9]{20,}|ghr_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
  /\b(glpat-[A-Za-z0-9_-]{20,})\b/g,
  /\b((?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,})\b/g,
  /\b(hf_[A-Za-z0-9]{30,}|npm_[A-Za-z0-9]{30,})\b/g,
  /\b(AIza[0-9A-Za-z\-_]{25,})\b/g,
  /\b(xox[baprs]-[A-Za-z0-9-]{10,})\b/g,
  /\b(AKIA[0-9A-Z]{16})\b/g,
  // JSON Web Tokens (header.payload.signature)
  /\b(eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g,
  /\b(Bearer\s+[A-Za-z0-9._~+/-]{20,}=*)/gi,
  /(api[_-]?key|secret|password|passwd|token|private[_-]?key)\s*[:=]\s*['"][^'"]{6,}['"]/gi,
  // JSON / YAML style quoted keys: "apiKey": "value", 'client_secret': 'value'
  /(["'])(?:[A-Za-z0-9_-]*(?:api[_-]?key|apikey|secret|password|passwd|token|private[_-]?key|credentials?))\1\s*:\s*(["'])[^"'\s]{6,}\2/gi,
  /\b([A-Z0-9_]*(?:KEY|SECRET|TOKEN|PASSWORD|PASSWD)[A-Z0-9_]*)\s*=\s*([^\s#'"&;,]{8,})/g,
];

/** Credentials embedded in URLs: scheme://user:password@host -> scheme://user:[REDACTED_SECRET]@host */
const URL_CREDENTIAL_RE = /\b([a-z][a-z0-9+.-]{1,15}:\/\/[^\s:@/]{1,64}):([^\s@/]{3,256})@/gi;

export function scrubSecretsForTraining(text: string): string {
  let clean = text || '';
  for (const re of SECRET_PATTERNS) {
    clean = clean.replace(re, (match, g1) => {
      // Preserve env key name while redacting secret value for readability
      if (match.includes('=') && g1 && /^[A-Z0-9_]+$/.test(g1)) {
        return `${g1}=[REDACTED_SECRET]`;
      }
      return '[REDACTED_SECRET]';
    });
  }
  clean = clean.replace(URL_CREDENTIAL_RE, (_m, prefix: string) => `${prefix}:[REDACTED_SECRET]@`);
  return clean;
}

/** Dataset files are trimmed (oldest records dropped) once they grow past this size. */
const MAX_DATASET_BYTES = 48 * 1024 * 1024;

type TraceCounts = Required<Omit<TraceDatasetStats, 'dpoPairCount' | 'filePath' | 'dpoFilePath'>>;

interface CachedTraceStats {
  size: number;
  mtimeMs: number;
  stats: TraceDatasetStats;
}

function emptyCounts(): TraceCounts {
  return {
    totalTraces: 0,
    verifiedTurns: 0,
    acceptedDiffs: 0,
    likedReplies: 0,
    compileCleanTurns: 0,
    failedTurns: 0,
    userAcceptedTurns: 0,
  };
}

function tallySource(
  counts: TraceCounts,
  source: string | undefined
): void {
  if (source === 'verified_turn') counts.verifiedTurns++;
  else if (source === 'compile_clean') {
    counts.compileCleanTurns++;
    counts.verifiedTurns++;
  } else if (source === 'failed_turn') {
    counts.failedTurns++;
  } else if (source === 'accepted_diff') {
    counts.acceptedDiffs++;
    counts.userAcceptedTurns++;
  } else if (source === 'user_thumbs_up') {
    counts.likedReplies++;
    counts.userAcceptedTurns++;
  } else if (source === 'user_accepted') {
    counts.userAcceptedTurns++;
  }
}

/**
 * Lightweight High-Signal Training Trace Recorder (ChatML JSONL + DPO preference pairs):
 * Captures compile_clean, failed_turn, and user_accepted (thumbs-up & accepted_diff) traces
 * with hardened automatic secret scrubbing so optional QLoRA / DPO fine-tuning on an RTX 4060
 * sees both verified positives and genuine negatives without ever treating compile_clean as approval.
 */
export class TraceRecorder {
  private tracesDir: string;
  private jsonlPath: string;
  private dpoPath: string;

  constructor(dataDir: string) {
    this.tracesDir = path.join(dataDir, 'training-traces');
    fs.mkdirSync(this.tracesDir, { recursive: true });
    this.jsonlPath = path.join(this.tracesDir, 'dataset.jsonl');
    this.dpoPath = path.join(this.tracesDir, 'dpo-pairs.jsonl');
  }

  getDatasetPath(): string {
    return this.jsonlPath;
  }

  getDpoPath(): string {
    return this.dpoPath;
  }

  recordTrace(params: {
    source: TrainingTraceSource;
    model: string;
    systemPrompt: string;
    userPrompt: string;
    assistantReply: string;
    turnId?: string;
    score?: number;
    tags?: string[];
    /** The turn's tool steps between the user's request and the final answer. */
    trajectory?: TraceMessage[];
    tools?: unknown[];
  }): TraceDatasetStats {
    const cleanReply = scrubSecretsForTraining(params.assistantReply).trim();
    const cleanUser = scrubSecretsForTraining(params.userPrompt).trim();
    if (cleanUser.length < 4 || cleanReply.length < 12) {
      return this.getStats();
    }

    const rec: TrainingTraceRecord = {
      id: `tr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      turnId: params.turnId,
      timestamp: Date.now(),
      source: params.source,
      model: params.model,
      score: params.score,
      messages: [
        { role: 'system', content: scrubSecretsForTraining(params.systemPrompt).slice(0, MAX_SYSTEM_PROMPT_CHARS) },
        { role: 'user', content: cleanUser.slice(0, 4000) },
        ...(params.trajectory || []).slice(0, MAX_TRAJECTORY_STEPS).map(
          (m): TraceMessage => ({
            role: m.role,
            content: scrubSecretsForTraining(m.content || '').slice(0, m.role === 'tool' ? MAX_TOOL_RESULT_CHARS : 4000),
            ...(m.tool_calls && m.tool_calls.length
              ? {
                  tool_calls: m.tool_calls.map((c) => ({
                    type: 'function' as const,
                    function: {
                      name: c.function.name,
                      arguments: scrubArgs(c.function.arguments),
                    },
                  })),
                }
              : {}),
          })
        ),
        { role: 'assistant', content: cleanReply.slice(0, 6000) },
      ],
      ...(params.tools && params.tools.length ? { tools: params.tools } : {}),
      tags: params.tags,
    };

    // Warm the cache from the pre-append file so the append can be tallied incrementally.
    const before = this.getStats();
    const cacheBefore = this.statsCache;
    try {
      fs.appendFileSync(this.jsonlPath, `${JSON.stringify(rec)}\n`, 'utf8');
    } catch {
      return before;
    }
    try {
      const st = fs.statSync(this.jsonlPath);
      if (st.size > MAX_DATASET_BYTES) {
        this.trimDatasetIfNeeded(st.size);
        return this.getStats();
      }
      const counts: TraceDatasetStats & TraceCounts = { ...emptyCounts(), ...before } as TraceDatasetStats &
        TraceCounts;
      counts.totalTraces += 1;
      tallySource(counts, rec.source);
      if (cacheBefore) {
        this.statsCache = { size: st.size, mtimeMs: st.mtimeMs, stats: counts };
      }
      return { ...counts };
    } catch {
      return this.getStats();
    }
  }

  /**
   * Pairs positive (user_accepted / compile_clean) traces with failed_turn negatives
   * sharing topic/tag overlap to synthesize clean DPO preference pairs for optional QLoRA+DPO.
   */
  exportDpoPairs(destPath?: string): { ok: boolean; count: number; filePath: string; error?: string } {
    const target = destPath || this.dpoPath;
    if (!fs.existsSync(this.jsonlPath)) {
      return { ok: false, count: 0, filePath: target, error: 'No training traces recorded yet.' };
    }
    try {
      const lines = fs
        .readFileSync(this.jsonlPath, 'utf8')
        .split(/\r?\n/)
        .filter((l) => l.trim().length > 0);
      const records: TrainingTraceRecord[] = [];
      for (const ln of lines) {
        try {
          records.push(JSON.parse(ln) as TrainingTraceRecord);
        } catch {
          // ignore malformed line
        }
      }

      const positives = records.filter(
        (r) =>
          r.source === 'user_accepted' ||
          r.source === 'user_thumbs_up' ||
          r.source === 'accepted_diff' ||
          r.source === 'compile_clean' ||
          r.source === 'verified_turn'
      );
      const negatives = records.filter((r) => r.source === 'failed_turn');

      if (positives.length === 0 || negatives.length === 0) {
        return {
          ok: true,
          count: 0,
          filePath: target,
        };
      }

      const tokenize = (s: string) =>
        new Set(
          s
            .toLowerCase()
            .replace(/[^a-z0-9_]+/g, ' ')
            .split(/\s+/)
            .filter((w) => w.length >= 3)
        );

      const pairs: DpoPreferenceRecord[] = [];
      const usedNeg = new Set<string>();
      // Tokenize each negative prompt once (was re-tokenized for every positive: O(P*N) regex work)
      const negTermsById = new Map<string, Set<string>>();
      for (const neg of negatives) negTermsById.set(neg.id, tokenize(userPromptOf(neg)));
      for (const pos of positives.slice(-120)) {
        const posPrompt = userPromptOf(pos);
        const posReply = finalReplyOf(pos);
        const posTerms = tokenize(posPrompt);
        let bestNeg: TrainingTraceRecord | null = null;
        let bestSim = -1;
        for (const neg of negatives) {
          if (usedNeg.has(neg.id)) continue;
          const negTerms = negTermsById.get(neg.id) || new Set<string>();
          let overlap = 0;
          for (const t of posTerms) {
            if (negTerms.has(t)) overlap++;
          }
          const tagOverlap =
            pos.tags && neg.tags ? pos.tags.filter((t) => neg.tags?.includes(t)).length : 0;
          const sim = overlap + tagOverlap * 1.5;
          if (sim > bestSim) {
            bestSim = sim;
            bestNeg = neg;
          }
        }
        if (bestNeg && bestSim > 0) {
          usedNeg.add(bestNeg.id);
          pairs.push({
            id: `dpo-${pos.id}-${bestNeg.id}`,
            timestamp: Date.now(),
            model: pos.model,
            prompt: posPrompt.slice(0, 3000),
            chosen: posReply.slice(0, 5000),
            rejected: (finalReplyOf(bestNeg)).slice(0, 5000),
            tags: Array.from(new Set([...(pos.tags || []), ...(bestNeg.tags || [])])),
          });
        }
      }

      const out = pairs.map((p) => JSON.stringify(p)).join('\n') + (pairs.length ? '\n' : '');
      fs.writeFileSync(target, out, 'utf8');
      return { ok: true, count: pairs.length, filePath: target };
    } catch (err) {
      return {
        ok: false,
        count: 0,
        filePath: target,
        error: err instanceof Error ? err.message : 'DPO export failed',
      };
    }
  }

  private statsCache: CachedTraceStats | null = null;
  private dpoCountCache: { size: number; mtimeMs: number; count: number } | null = null;

  private countDpoPairs(): number {
    try {
      const st = fs.statSync(this.dpoPath);
      if (this.dpoCountCache && this.dpoCountCache.size === st.size && this.dpoCountCache.mtimeMs === st.mtimeMs) {
        return this.dpoCountCache.count;
      }
      const count = fs
        .readFileSync(this.dpoPath, 'utf8')
        .split(/\r?\n/)
        .filter((l) => l.trim().length > 0).length;
      this.dpoCountCache = { size: st.size, mtimeMs: st.mtimeMs, count };
      return count;
    } catch {
      this.dpoCountCache = null;
      return 0;
    }
  }

  private withPaths(
    counts: TraceCounts,
    dpoPairCount: number
  ): TraceDatasetStats {
    return { ...counts, dpoPairCount, filePath: this.jsonlPath, dpoFilePath: this.dpoPath };
  }

  /**
   * Dataset stats. The dataset JSONL grows with every turn, so the parsed tallies are cached
   * against the file's size+mtime (and updated incrementally on append) instead of re-reading
   * and re-parsing the whole file synchronously on the main process after every turn.
   */
  getStats(): TraceDatasetStats {
    const dpoPairCount = this.countDpoPairs();
    let st: fs.Stats;
    try {
      st = fs.statSync(this.jsonlPath);
    } catch {
      this.statsCache = null;
      return this.withPaths(emptyCounts(), dpoPairCount);
    }
    if (this.statsCache && this.statsCache.size === st.size && this.statsCache.mtimeMs === st.mtimeMs) {
      return { ...this.statsCache.stats, dpoPairCount };
    }
    try {
      const lines = fs
        .readFileSync(this.jsonlPath, 'utf8')
        .split(/\r?\n/)
        .filter((l) => l.trim().length > 0);
      const counts = emptyCounts();
      counts.totalTraces = lines.length;
      for (const ln of lines) {
        try {
          tallySource(counts, (JSON.parse(ln) as { source?: string }).source);
        } catch {
          // ignore malformed line
        }
      }
      const stats = this.withPaths(counts, dpoPairCount);
      this.statsCache = { size: st.size, mtimeMs: st.mtimeMs, stats };
      return { ...stats };
    } catch {
      this.statsCache = null;
      return this.withPaths(emptyCounts(), dpoPairCount);
    }
  }

  /**
   * Keeps the dataset bounded: once it exceeds MAX_DATASET_BYTES the oldest records are dropped
   * (newest ~75% kept) via an atomic temp-file rename.
   */
  private trimDatasetIfNeeded(sizeBytes: number): void {
    if (sizeBytes <= MAX_DATASET_BYTES) return;
    try {
      const lines = fs
        .readFileSync(this.jsonlPath, 'utf8')
        .split(/\r?\n/)
        .filter((l) => l.trim().length > 0);
      const keepBytes = Math.floor(MAX_DATASET_BYTES * 0.75);
      let used = 0;
      let startIdx = lines.length;
      for (let i = lines.length - 1; i >= 0; i--) {
        used += Buffer.byteLength(lines[i], 'utf8') + 1;
        if (used > keepBytes) break;
        startIdx = i;
      }
      const kept = lines.slice(startIdx);
      const tmp = `${this.jsonlPath}.tmp`;
      fs.writeFileSync(tmp, kept.length ? `${kept.join('\n')}\n` : '', 'utf8');
      fs.renameSync(tmp, this.jsonlPath);
    } catch {
      // ignore disk errors; next append retries
    }
    this.statsCache = null;
  }

  exportToFile(destPath: string): { ok: boolean; count: number; error?: string } {
    try {
      if (!fs.existsSync(this.jsonlPath)) {
        return { ok: false, count: 0, error: 'No training traces recorded yet.' };
      }
      fs.copyFileSync(this.jsonlPath, destPath);
      const st = this.getStats();
      return { ok: true, count: st.totalTraces };
    } catch (err) {
      return { ok: false, count: 0, error: err instanceof Error ? err.message : 'Export failed' };
    }
  }

  // ---- Training examples database (for the Training tab) ----

  private feedbackPath(): string {
    return path.join(this.tracesDir, 'feedback.jsonl');
  }

  private feedbackCache: { size: number; mtimeMs: number; map: Map<string, TraceFeedbackKind> } | null = null;

  /** Remember what the user did with a turn (the latest word on a turn wins). */
  recordFeedback(turnId: string, kind: TraceFeedbackKind): void {
    if (!turnId) return;
    try {
      fs.appendFileSync(this.feedbackPath(), `${JSON.stringify({ turnId, kind, ts: Date.now() })}\n`, 'utf8');
    } catch {
      // ignore
    }
  }

  /** turnId -> latest feedback. */
  readFeedback(): Map<string, TraceFeedbackKind> {
    let st: fs.Stats;
    try {
      st = fs.statSync(this.feedbackPath());
    } catch {
      return new Map();
    }
    if (this.feedbackCache && this.feedbackCache.size === st.size && this.feedbackCache.mtimeMs === st.mtimeMs) {
      return this.feedbackCache.map;
    }
    const map = new Map<string, TraceFeedbackKind>();
    for (const ln of fs.readFileSync(this.feedbackPath(), 'utf8').split(/\r?\n/)) {
      if (!ln.trim()) continue;
      try {
        const f = JSON.parse(ln) as { turnId?: string; kind?: TraceFeedbackKind };
        if (f.turnId && (f.kind === 'accepted' || f.kind === 'rejected' || f.kind === 'redone')) map.set(f.turnId, f.kind);
      } catch {
        // skip
      }
    }
    this.feedbackCache = { size: st.size, mtimeMs: st.mtimeMs, map };
    return map;
  }

  private feedbackOf(r: TrainingTraceRecord, fb: Map<string, TraceFeedbackKind>): TraceFeedbackKind | undefined {
    return r.turnId ? fb.get(r.turnId) : undefined;
  }

  /**
   * Preference pairs for the optional DPO pass: a weak answer (failed, rejected in review, or
   * regenerated) paired with a good answer to the *same* request that came later. Only exact
   * request matches, so the pair really says "this answer, not that one". Returns the count.
   */
  buildPreferenceSet(destPath: string): number {
    const excluded = this.readExcluded();
    const fb = this.readFeedback();
    const all = this.readAll();
    // Two quick answers can share a millisecond, so recording order breaks the tie.
    const order = new Map(all.map((r, i) => [r, i]));
    const isLater = (a: TrainingTraceRecord, b: TrainingTraceRecord) =>
      a.timestamp > b.timestamp || (a.timestamp === b.timestamp && order.get(a)! > order.get(b)!);
    const goodByKey = new Map<string, TrainingTraceRecord[]>();
    for (const r of all) {
      if (excluded.has(r.id) || !isTrainableWith(r.source, this.feedbackOf(r, fb))) continue;
      const key = promptKey(r);
      if (!key || !finalReplyOf(r)) continue;
      const list = goodByKey.get(key) || [];
      list.push(r);
      goodByKey.set(key, list);
    }
    const rows: string[] = [];
    for (const neg of all) {
      if (excluded.has(neg.id) || isTrainableWith(neg.source, this.feedbackOf(neg, fb))) continue;
      const key = promptKey(neg);
      if (!key) continue;
      const good = (goodByKey.get(key) || []).find((g) => isLater(g, neg));
      if (!good) continue;
      if (finalReplyOf(good).trim() === finalReplyOf(neg).trim()) continue;
      rows.push(
        JSON.stringify({
          chosen: good.messages,
          rejected: neg.messages,
          ...(good.tools && good.tools.length ? { tools: good.tools } : {}),
        })
      );
    }
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    fs.writeFileSync(destPath, rows.length ? `${rows.join('\n')}\n` : '', 'utf8');
    return rows.length;
  }

  private excludedPath(): string {
    return path.join(this.tracesDir, 'excluded.json');
  }

  private readExcluded(): Set<string> {
    try {
      const arr = JSON.parse(fs.readFileSync(this.excludedPath(), 'utf8')) as unknown;
      return new Set(Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : []);
    } catch {
      return new Set();
    }
  }

  private recordsCache: { size: number; mtimeMs: number; records: TrainingTraceRecord[] } | null = null;

  /** All records, oldest first (cached against the file's size + mtime). */
  readAll(): TrainingTraceRecord[] {
    let st: fs.Stats;
    try {
      st = fs.statSync(this.jsonlPath);
    } catch {
      this.recordsCache = null;
      return [];
    }
    if (this.recordsCache && this.recordsCache.size === st.size && this.recordsCache.mtimeMs === st.mtimeMs) {
      return this.recordsCache.records;
    }
    const records: TrainingTraceRecord[] = [];
    for (const ln of fs.readFileSync(this.jsonlPath, 'utf8').split(/\r?\n/)) {
      if (!ln.trim()) continue;
      try {
        const r = JSON.parse(ln) as TrainingTraceRecord;
        if (r && typeof r.id === 'string' && Array.isArray(r.messages)) records.push(r);
      } catch {
        // skip malformed line
      }
    }
    this.recordsCache = { size: st.size, mtimeMs: st.mtimeMs, records };
    return records;
  }

  listExamples(q: TrainingExampleQuery = {}): { total: number; good: number; items: TrainingExampleSummary[] } {
    const excluded = this.readExcluded();
    const fb = this.readFeedback();
    const search = (q.search || '').trim().toLowerCase();
    const all = this.readAll();
    const rows: TrainingExampleSummary[] = [];
    let good = 0;
    for (let i = all.length - 1; i >= 0; i--) {
      const r = all[i];
      const isExcluded = excluded.has(r.id);
      const feedback = this.feedbackOf(r, fb);
      const trainable = isTrainableWith(r.source, feedback);
      const usable = trainable && !isExcluded;
      if (usable) good++;
      if (q.filter === 'trainable' && !usable) continue;
      if (q.filter === 'excluded' && !isExcluded) continue;
      if (q.filter === 'failed' && trainable) continue;
      if (q.filter === 'tools' && !r.messages.some((m) => m.tool_calls && m.tool_calls.length > 0)) continue;
      const prompt = userPromptOf(r);
      const reply = finalReplyOf(r);
      if (search && !`${prompt}\n${reply}\n${r.model}`.toLowerCase().includes(search)) continue;
      rows.push({
        id: r.id,
        timestamp: r.timestamp,
        source: r.source,
        model: r.model,
        prompt: prompt.slice(0, 240),
        reply: reply.slice(0, 240),
        toolCalls: r.messages.reduce((n, m) => n + (m.tool_calls?.length || 0), 0),
        tags: r.tags || [],
        excluded: isExcluded,
        trainable,
        ...(feedback ? { feedback } : {}),
      });
    }
    const offset = Math.max(0, q.offset || 0);
    const limit = Math.min(200, Math.max(1, q.limit || 50));
    return { total: rows.length, good, items: rows.slice(offset, offset + limit) };
  }

  getExample(id: string): TrainingTraceRecord | null {
    return this.readAll().find((r) => r.id === id) || null;
  }

  setExcluded(ids: string[], excluded: boolean): void {
    const set = this.readExcluded();
    for (const id of ids) {
      if (excluded) set.add(id);
      else set.delete(id);
    }
    fs.writeFileSync(this.excludedPath(), JSON.stringify([...set]), 'utf8');
  }

  deleteExamples(ids: string[]): TraceDatasetStats {
    const drop = new Set(ids);
    const kept = this.readAll().filter((r) => !drop.has(r.id));
    const tmp = `${this.jsonlPath}.tmp`;
    fs.writeFileSync(tmp, kept.length ? `${kept.map((r) => JSON.stringify(r)).join('\n')}\n` : '', 'utf8');
    fs.renameSync(tmp, this.jsonlPath);
    this.statsCache = null;
    this.recordsCache = null;
    this.setExcluded(ids, false);
    return this.getStats();
  }

  /** Trainable examples newer than `sinceTs` (not failed, not excluded). */
  countTrainable(sinceTs = 0): number {
    const excluded = this.readExcluded();
    const fb = this.readFeedback();
    return this.readAll().filter(
      (r) => r.timestamp > sinceTs && isTrainableWith(r.source, this.feedbackOf(r, fb)) && !excluded.has(r.id)
    ).length;
  }

  /**
   * Writes the curated training file: trainable, not excluded, de-duplicated by request
   * (the newest answer to the same request wins). Returns how many examples it wrote.
   */
  buildTrainingSet(destPath: string): number {
    const excluded = this.readExcluded();
    const fb = this.readFeedback();
    const byPrompt = new Map<string, TrainingTraceRecord>();
    for (const r of this.readAll()) {
      if (!isTrainableWith(r.source, this.feedbackOf(r, fb)) || excluded.has(r.id)) continue;
      const key = promptKey(r);
      if (!key || !finalReplyOf(r)) continue;
      byPrompt.delete(key);
      byPrompt.set(key, r);
    }
    const rows = [...byPrompt.values()].map((r) =>
      JSON.stringify({ messages: r.messages, ...(r.tools && r.tools.length ? { tools: r.tools } : {}) })
    );
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    fs.writeFileSync(destPath, rows.length ? `${rows.join('\n')}\n` : '', 'utf8');
    return rows.length;
  }

  clear(): TraceDatasetStats {
    this.statsCache = null;
    this.recordsCache = null;
    this.dpoCountCache = null;
    try {
      if (fs.existsSync(this.jsonlPath)) fs.unlinkSync(this.jsonlPath);
      if (fs.existsSync(this.dpoPath)) fs.unlinkSync(this.dpoPath);
    } catch {
      // ignore
    }
    return this.getStats();
  }
}
