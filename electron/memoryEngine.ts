import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { SessionCompaction,
  AgentConfig,
  ChatMessage,
  CoreMemoryBlock,
  EpisodicMemoryRecord,
  MemoryState,
} from '../shared/types';
import { OllamaClient } from './ollama';
import { estimateTokens } from './codebaseIndex';
import { scrubSecretsForTraining } from './traceRecorder';

/** Embedding calls must never hang a turn when Ollama is stalled/loading. */
const EMBED_TIMEOUT_MS = 15_000;
/** Upper bound for the history-compaction summarization call (runs inline before a turn's model call). */
const COMPACT_TIMEOUT_MS = 90_000;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      }
    );
  });
}

const RECALL_STOPWORDS = new Set(
  'the and for with that this from into your you are can how what why when where which then than them they its it is be to of in on at by an or as do does did not but all any some make please just about want need use using get set new add file code fix it\'s let lets'.split(' ')
);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9_./-]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !RECALL_STOPWORDS.has(t));
}

function cosineSimilarity(a: number[], b: number[]): number {
  if (!a || !b || a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 0 ? dot / denom : 0;
}

/**
 * State-of-the-Art 4-Tier Hierarchical Memory System for Limited-Context Local Ollama Models
 * (Inspired by MemGPT/Letta + Generative Agents Recency×Importance×Relevance):
 *
 * - Tier 1: Core Pinned Memory (always in prompt, ~250 tokens, agent & user editable)
 * - Tier 2: Rolling Context Compactor (distills overflowing conversation turns into dense summaries)
 * - Tier 3: Episodic Long-Term Archive (BM25 + optional Ollama embeddings + recency decay + importance)
 * - Tier 4: Syncs with Graphify Structural Knowledge Graph
 */
export class HierarchicalMemoryEngine {
  private memoryDir: string;

  constructor(dataDir: string, private ollama: OllamaClient) {
    this.memoryDir = path.join(dataDir, 'memory');
    fs.mkdirSync(this.memoryDir, { recursive: true });
  }

  private getMemoryFile(workspacePath: string): string {
    const hash = crypto
      .createHash('sha1')
      .update((workspacePath || 'default').toLowerCase())
      .digest('hex')
      .slice(0, 12);
    return path.join(this.memoryDir, `workspace-${hash}.json`);
  }

  private detectProjectIdentity(workspacePath: string): string {
    if (!workspacePath || !fs.existsSync(workspacePath)) {
      return 'Local project workspace.';
    }
    const name = path.basename(workspacePath);
    const hints: string[] = [`Project "${name}" at ${workspacePath}.`];
    const pkgPath = path.join(workspacePath, 'package.json');
    if (fs.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
          description?: string;
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
        };
        const deps = Object.keys({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) });
        if (pkg.description) hints.push(pkg.description);
        if (deps.length > 0) hints.push(`Stack: ${deps.slice(0, 10).join(', ')}.`);
      } catch {
        // ignore
      }
    } else if (fs.existsSync(path.join(workspacePath, 'pyproject.toml')) || fs.existsSync(path.join(workspacePath, 'requirements.txt'))) {
      hints.push('Python project.');
    } else if (fs.existsSync(path.join(workspacePath, 'Cargo.toml'))) {
      hints.push('Rust Cargo project.');
    }
    return hints.join(' ').slice(0, 340);
  }

  /**
   * Parsed-state cache keyed by file, validated against size+mtime. The memory file holds up to 200
   * episodes with embedding vectors (MBs of JSON) and getState runs several times per agent turn,
   * so re-reading + re-parsing synchronously on the main process each time was a real stall.
   */
  private stateCache = new Map<string, { size: number; mtimeMs: number; state: MemoryState }>();

  private static normalizeState(raw: Partial<MemoryState>, workspacePath: string): MemoryState {
    const episodes = Array.isArray(raw.episodes) ? raw.episodes : [];
    return {
      workspacePath: typeof raw.workspacePath === 'string' ? raw.workspacePath : workspacePath,
      coreBlocks: Array.isArray(raw.coreBlocks) ? raw.coreBlocks : [],
      episodes: episodes
        .filter((e): e is EpisodicMemoryRecord => Boolean(e && typeof e === 'object' && e.id))
        .map((e) => ({
          ...e,
          title: String(e.title ?? ''),
          summary: String(e.summary ?? ''),
          facts: Array.isArray(e.facts) ? e.facts : [],
          filesTouched: Array.isArray(e.filesTouched) ? e.filesTouched : [],
          tags: Array.isArray(e.tags) ? e.tags : [],
          importance: Number.isFinite(e.importance) ? e.importance : 5,
          accessCount: Number.isFinite(e.accessCount) ? e.accessCount : 0,
          createdAt: Number.isFinite(e.createdAt) ? e.createdAt : 0,
          lastAccessedAt: Number.isFinite(e.lastAccessedAt)
            ? e.lastAccessedAt
            : Number.isFinite(e.createdAt)
              ? e.createdAt
              : 0,
        })),
      rollingSummary: typeof raw.rollingSummary === 'string' ? raw.rollingSummary : '',
      compactedCount: Number.isFinite(raw.compactedCount) ? (raw.compactedCount as number) : 0,
      sessions:
        raw.sessions && typeof raw.sessions === 'object' ? (raw.sessions as MemoryState['sessions']) : {},
    };
  }

  getState(workspacePath: string): MemoryState {
    const file = this.getMemoryFile(workspacePath);
    let st: fs.Stats | null = null;
    try {
      st = fs.statSync(file);
    } catch {
      st = null;
    }
    if (st) {
      const cached = this.stateCache.get(file);
      if (cached && cached.size === st.size && cached.mtimeMs === st.mtimeMs) {
        return structuredClone(cached.state);
      }
      try {
        const parsed = HierarchicalMemoryEngine.normalizeState(
          JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<MemoryState>,
          workspacePath
        );
        this.stateCache.set(file, { size: st.size, mtimeMs: st.mtimeMs, state: structuredClone(parsed) });
        return parsed;
      } catch {
        // Corrupt/truncated file: keep a copy instead of silently overwriting every memory with defaults
        try {
          fs.copyFileSync(file, `${file}.corrupt-${Date.now()}`);
        } catch {
          // ignore
        }
      }
    }

    const now = Date.now();
    const initial: MemoryState = {
      workspacePath,
      coreBlocks: [
        {
          key: 'project_identity',
          label: 'Project Identity & Stack',
          content: this.detectProjectIdentity(workspacePath),
          updatedAt: now,
        },
        {
          key: 'user_preferences',
          label: 'User Preferences & Copilot Style',
          content:
            'Prefer clear code explanations, surgical diffs, and verified file:line references rather than rewriting entire files.',
          updatedAt: now,
        },
        {
          key: 'active_goal',
          label: 'Current Goal & Focus',
          content: 'Explore, understand, and iteratively improve the active project.',
          updatedAt: now,
        },
        {
          key: 'architecture_rules',
          label: 'Architecture & Constraints',
          content: 'Running locally on 8GB VRAM (RTX 4060) + 32GB RAM. Keep context focused and verify changes.',
          updatedAt: now,
        },
      ],
      episodes: [],
      rollingSummary: '',
      compactedCount: 0,
    };

    this.saveState(initial);
    return initial;
  }

  saveState(state: MemoryState): MemoryState {
    const file = this.getMemoryFile(state.workspacePath);
    const tmp = `${file}.tmp`;
    // Compact JSON: pretty-printing put every embedding float on its own line (~3x file size)
    const body = JSON.stringify(state);
    fs.writeFileSync(tmp, body, 'utf8');
    try {
      fs.renameSync(tmp, file);
    } catch {
      // Windows can refuse the rename while AV/indexers hold the target; fall back to a direct write
      fs.writeFileSync(file, body, 'utf8');
      try {
        fs.rmSync(tmp, { force: true });
      } catch {
        // ignore
      }
    }
    try {
      const st = fs.statSync(file);
      this.stateCache.set(file, { size: st.size, mtimeMs: st.mtimeMs, state: structuredClone(state) });
    } catch {
      this.stateCache.delete(file);
    }
    return state;
  }

  updateCoreBlock(
    workspacePath: string,
    key: CoreMemoryBlock['key'],
    content: string
  ): MemoryState {
    const state = this.getState(workspacePath);
    const idx = state.coreBlocks.findIndex((b) => b.key === key);
    if (idx >= 0) {
      state.coreBlocks[idx] = {
        ...state.coreBlocks[idx],
        content: content.trim().slice(0, 420),
        updatedAt: Date.now(),
      };
    }
    return this.saveState(state);
  }

  async addEpisode(
    config: AgentConfig,
    params: {
      title: string;
      summary: string;
      facts?: string[];
      filesTouched?: string[];
      tags?: string[];
      importance?: number;
    }
  ): Promise<{ episode: EpisodicMemoryRecord; state: MemoryState }> {
    // Episodes are persisted and re-injected into future prompts (possibly sent to cloud fallback),
    // so redact API keys / tokens a user may have pasted ("remember my key is sk-...").
    const title = scrubSecretsForTraining(params.title || '').trim().slice(0, 90);
    const summary = scrubSecretsForTraining(params.summary || '').trim().slice(0, 600);
    const facts = (params.facts || []).slice(0, 8).map((f) => scrubSecretsForTraining(String(f)));

    let embedding: number[] | undefined;
    if (config.intelligence.embedModel) {
      const vec = await withTimeout(
        this.ollama.embed(config.ollamaBaseUrl, config.intelligence.embedModel, `${title}\n${summary}`, {
          forceCpu: config.intelligence.pinEmbeddingsToCpu !== false,
        }),
        EMBED_TIMEOUT_MS
      );
      if (vec && vec.length > 0) embedding = vec;
    }

    // Load state only AFTER the async embed so concurrent writers (recall bumps, compaction) aren't lost
    const state = this.getState(config.workspacePath);
    const now = Date.now();
    const importanceRaw = Number(params.importance ?? 6);

    const ep: EpisodicMemoryRecord = {
      id: `ep-${now}-${Math.random().toString(36).slice(2, 6)}`,
      title,
      summary,
      facts,
      filesTouched: Array.from(new Set(params.filesTouched || [])).slice(0, 12),
      tags: Array.from(new Set([...(params.tags || []), ...tokenize(title).slice(0, 6)])),
      importance: Math.max(1, Math.min(10, Number.isFinite(importanceRaw) ? importanceRaw : 6)),
      accessCount: 0,
      createdAt: now,
      lastAccessedAt: now,
      embedding,
    };

    state.episodes = [ep, ...state.episodes].slice(0, 200);
    const saved = this.saveState(state);
    return { episode: ep, state: saved };
  }

  deleteEpisode(workspacePath: string, episodeId: string): MemoryState {
    const state = this.getState(workspacePath);
    state.episodes = state.episodes.filter((e) => e.id !== episodeId);
    return this.saveState(state);
  }

  clearRollingSummary(workspacePath: string): MemoryState {
    const state = this.getState(workspacePath);
    state.rollingSummary = '';
    state.compactedCount = 0;
    return this.saveState(state);
  }

  /** This chat's compaction summary, if it has one. */
  getSessionCompaction(workspacePath: string, sessionId: string): SessionCompaction | undefined {
    return this.getState(workspacePath).sessions?.[sessionId];
  }

  formatCoreMemoryBlock(workspacePath: string, sessionId?: string): { text: string; tokens: number } {
    const state = this.getState(workspacePath);
    // A chat only sees its own summary; the old workspace-wide one leaked between chats.
    const rolling = sessionId ? state.sessions?.[sessionId]?.summary || '' : state.rollingSummary;
    const rollingCount = sessionId ? state.sessions?.[sessionId]?.count || 0 : state.compactedCount;
    const lines = ['[TIER-1 CORE MEMORY — Persistent Across Sessions]'];
    for (const b of state.coreBlocks) {
      if (b.content.trim()) {
        lines.push(`• ${b.label}: ${b.content.trim()}`);
      }
    }
    if (rolling.trim()) {
      lines.push(`[TIER-2 EARLIER IN THIS CHAT (${rollingCount} messages summarized)]`);
      lines.push(rolling.trim());
    }
    const text = lines.join('\n');
    return { text, tokens: estimateTokens(text) };
  }

  /**
   * Retrieves top-K episodic memories using Generative-Agents-style combined scoring:
   *   Score = 0.55 * Relevance (Lexical + Cosine Embedding) + 0.25 * Importance + 0.20 * RecencyDecay
   */
  async recallEpisodes(
    config: AgentConfig,
    query: string,
    topK = 5,
    opts: { bumpAccess?: boolean } = {}
  ): Promise<{ episodes: EpisodicMemoryRecord[]; text: string; tokens: number }> {
    const state = this.getState(config.workspacePath);
    if (state.episodes.length === 0) return { episodes: [], text: '', tokens: 0 };

    const qTokens = tokenize(query);
    let qVec: number[] | null = null;
    const anyEmbedded = state.episodes.some((e) => e.embedding && e.embedding.length > 0);
    if (anyEmbedded && config.intelligence.embedModel) {
      qVec = await withTimeout(
        this.ollama.embed(config.ollamaBaseUrl, config.intelligence.embedModel, query, {
          forceCpu: config.intelligence.pinEmbeddingsToCpu !== false,
        }),
        EMBED_TIMEOUT_MS
      );
    }

    const now = Date.now();
    const scored = state.episodes.map((ep) => {
      // Whole-word matches only: "in" must not hit "index", "log" must not hit "dialog".
      const titleWords = new Set(tokenize(ep.title));
      const hayWords = new Set(tokenize(`${ep.summary} ${ep.facts.join(' ')} ${ep.filesTouched.join(' ')} ${ep.tags.join(' ')}`));
      let lexical = 0;
      for (const tok of new Set(qTokens)) {
        if (titleWords.has(tok)) lexical += 0.35;
        else if (hayWords.has(tok)) lexical += 0.18;
      }
      lexical = Math.min(1, lexical);

      const semantic = qVec && ep.embedding ? Math.max(0, cosineSimilarity(qVec, ep.embedding)) : 0;
      const relevance = semantic > 0 ? lexical * 0.45 + semantic * 0.55 : lexical;

      const ageHours = Math.max(0, (now - ep.lastAccessedAt) / 3_600_000);
      const recency = Math.exp(-ageHours / 96);
      const importance = Math.max(0, Math.min(10, Number(ep.importance) || 0)) / 10;

      const rawScore = 0.58 * relevance + 0.24 * importance + 0.18 * recency;
      const score = Number.isFinite(rawScore) ? rawScore : 0;
      return { ep, score, relevance };
    });

    const selected = scored
      // Relevance gates recall: importance and recency only rank what is already on topic.
      .filter((x) => x.relevance >= 0.3)
      .sort((a, b) => b.score - a.score)
      .slice(0, topK)
      .map((x) => x.ep);

    if (selected.length === 0) return { episodes: [], text: '', tokens: 0 };

    // Only an explicit recall counts as use: bumping on every automatic recall kept the same
    // memories "recent" forever and re-injected them into unrelated turns.
    if (opts.bumpAccess) {
      // Re-read state: the embed await above may have raced with another writer.
      const selIds = new Set(selected.map((s) => s.id));
      const fresh = this.getState(config.workspacePath);
      fresh.episodes = fresh.episodes.map((e) =>
        selIds.has(e.id) ? { ...e, accessCount: e.accessCount + 1, lastAccessedAt: now } : e
      );
      this.saveState(fresh);
    }

    const lines = ['[TIER-3 RECALLED EPISODIC MEMORIES]'];
    for (const ep of selected) {
      lines.push(
        `- ${ep.title} (${new Date(ep.createdAt).toLocaleDateString()}): ${ep.summary}${ep.filesTouched.length ? ` [files: ${ep.filesTouched.slice(0, 4).join(', ')}]` : ''}`
      );
    }
    const text = lines.join('\n');
    return { episodes: selected, text, tokens: estimateTokens(text) };
  }

  /**
   * Smart Rolling Context Compactor:
   * Keeps the freshest turns verbatim inside `historyTokenBudget` and distills older turns
   * into Tier-2 Rolling Summary + Tier-3 Episodic Archive so long coding sessions never suffer context rot!
   */
  async compactHistoryIfNeeded(params: {
    config: AgentConfig;
    history: ChatMessage[];
    historyTokenBudget: number;
    force?: boolean;
    sessionId?: string;
    /** Extra instruction for what the summary should keep (from `/compact <focus>`). */
    focus?: string;
  }): Promise<{ keptMessages: ChatMessage[]; compactedNow: number; state: MemoryState }> {
    const { config, history, historyTokenBudget, force, sessionId, focus } = params;
    const conv = history.filter((m) => m.role === 'user' || m.role === 'assistant');

    let tokens = 0;
    let splitIndex = conv.length;
    for (let i = conv.length - 1; i >= 0; i--) {
      const t = estimateTokens(conv[i].content.slice(0, 2600));
      if (tokens + t > historyTokenBudget && conv.length - i >= 3) {
        break;
      }
      tokens += t;
      splitIndex = i;
    }

    // Skip what this chat already summarized, so a long chat isn't re-summarized every turn.
    const prior = sessionId ? this.getState(config.workspacePath).sessions?.[sessionId] : undefined;
    const doneIdx = prior ? conv.findIndex((m) => m.id === prior.upToId) : -1;
    // A manual compact folds in everything but the last exchange.
    if (force) splitIndex = Math.max(splitIndex, conv.length - 2);
    const overflow = conv.slice(doneIdx + 1, Math.max(doneIdx + 1, splitIndex));
    const keptMessages = conv.slice(Math.max(doneIdx + 1, splitIndex));

    if (overflow.length < (force ? 1 : 4)) {
      return { keptMessages: conv.slice(doneIdx + 1), compactedNow: 0, state: this.getState(config.workspacePath) };
    }

    // Extract files mentioned and concise bullet digest
    const transcript = overflow
      .map((m) => `${m.role === 'user' ? 'USER' : 'ASSISTANT'}: ${m.content.slice(0, 450)}`)
      .join('\n')
      .slice(0, 4500);

    const fileRegex = /\b[\w./-]+\.(?:ts|tsx|js|jsx|py|rs|go|json|md|css|html|sql)\b/g;
    const filesTouched = Array.from(new Set(transcript.match(fileRegex) || [])).slice(0, 10);

    let distilled = '';
    const abort = new AbortController();
    const abortTimer = setTimeout(() => abort.abort(), COMPACT_TIMEOUT_MS);
    try {
      const modelToUse = config.intelligence.dualModelRouting
        ? config.intelligence.fastModel || config.activeModel
        : config.activeModel;
      const res = await this.ollama.streamChat({
        baseUrl: config.ollamaBaseUrl,
        model: modelToUse,
        messages: [
          {
            role: 'system',
            content:
              'Compress the following developer conversation excerpt into 3-5 ultra-dense factual bullet points preserving exact file paths, symbol names, decisions made, bugs found, and open tasks. Max 140 words.' +
              (focus ? ` Above all, keep: ${focus.slice(0, 300)}` : ''),
          },
          { role: 'user', content: transcript },
        ],
        options: {
          temperature: 0.15,
          num_ctx: Math.min(4096, config.numCtx),
          num_gpu: config.numGpu,
        },
        signal: abort.signal,
      });
      distilled = (res.content || '').trim();
    } catch {
      distilled = '';
    } finally {
      clearTimeout(abortTimer);
    }
    if (!distilled) {
      // Deterministic extractive fallback if Ollama is offline, timed out, or returned nothing
      distilled = overflow
        .slice(-4)
        .map((m) => `• ${m.role}: ${m.content.replace(/\s+/g, ' ').slice(0, 120)}`)
        .join('\n');
    }
    distilled = scrubSecretsForTraining(distilled);

    const state = this.getState(config.workspacePath);
    if (sessionId) {
      const sessions = { ...(state.sessions || {}) };
      const cur = sessions[sessionId];
      sessions[sessionId] = {
        summary: [cur?.summary, distilled].filter(Boolean).join('\n').slice(-1400),
        upToId: overflow[overflow.length - 1].id,
        count: (cur?.count || 0) + overflow.length,
        updatedAt: Date.now(),
      };
      // Keep the 60 most recent chats' summaries.
      const keep = Object.entries(sessions).sort((a, b) => b[1].updatedAt - a[1].updatedAt).slice(0, 60);
      state.sessions = Object.fromEntries(keep);
    } else {
      state.rollingSummary = [state.rollingSummary, distilled].filter(Boolean).join('\n').slice(-1100);
    }
    state.compactedCount += overflow.length;
    this.saveState(state);

    // Also archive into Tier-3 episodic long-term memory
    await this.addEpisode(config, {
      title: `Session Digest (${filesTouched[0] || new Date().toLocaleTimeString()})`,
      summary: distilled.slice(0, 520),
      filesTouched,
      tags: ['compacted', 'session'],
      importance: 7,
    });

    return {
      keptMessages,
      compactedNow: overflow.length,
      state: this.getState(config.workspacePath),
    };
  }
}
