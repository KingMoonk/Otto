import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { PlaybookRule } from '../shared/types';
import { estimateTokens } from './codebaseIndex';
import {
  normalizeErrorTemplate,
  SHARED_LEARNED_BUDGET_TOKENS,
  templateOverlapScore,
} from './rsiJournal';
import { scrubSecretsForTraining } from './traceRecorder';

const MAX_LIVE_LEARNED_RULES = 30;
const MAX_QUARANTINE_LEARNED_RULES = 20;
const MAX_ARCHIVED_LEARNED_RULES = 25;
/** Auto-captured user preferences (from prompts) are capped; explicit `manual` rules are never evicted. */
const MAX_USER_PREFERENCE_RULES = 60;

export function getRuleStatus(rule: PlaybookRule): 'live' | 'quarantine' | 'archived' {
  return rule.status ?? 'live';
}

export function isUserOrWorkspaceRule(rule: PlaybookRule): boolean {
  return (
    rule.source === 'user_preference' ||
    rule.source === 'manual' ||
    rule.source === 'workspace_file'
  );
}

/**
 * Reflexion Self-Learning Playbook Engine (Adaptive RSI Edition):
 * - Separates stable user/AGENTS.md rules (KV-cache byte-stable system prefix) from
 *   learned reflexion lessons (injected ONLY on template match inside the volatile envelope).
 * - Learned lessons are born only from a verified error -> recovery, start in `quarantine`
 *   at confidence 6 with scrubbed capped evidence, and promote to `live` only on a second
 *   matching recovery or manual user promotion.
 * - Separate quotas guarantee learned rules NEVER evict user or workspace rules.
 */
export class ReflexionEngine {
  private playbooksDir: string;

  constructor(dataDir: string) {
    this.playbooksDir = path.join(dataDir, 'playbooks');
    fs.mkdirSync(this.playbooksDir, { recursive: true });
  }

  private getStoreFile(workspacePath: string): string {
    const hash = crypto
      .createHash('sha1')
      .update((workspacePath || 'default').toLowerCase())
      .digest('hex')
      .slice(0, 12);
    return path.join(this.playbooksDir, `playbook-${hash}.json`);
  }

  private getMarkdownRulesPath(workspacePath: string): string | null {
    if (!workspacePath || !fs.existsSync(workspacePath)) return null;
    return path.join(workspacePath, '.simpleagent', 'rules.md');
  }

  private loadStoredRules(workspacePath: string): PlaybookRule[] {
    const file = this.getStoreFile(workspacePath);
    if (!fs.existsSync(file)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as PlaybookRule[];
      return Array.isArray(parsed)
        ? parsed.filter((r) => r && typeof r === 'object' && typeof r.rule === 'string' && r.id)
        : [];
    } catch {
      // Corrupt file: preserve it before the next save overwrites every learned/user rule with []
      try {
        fs.copyFileSync(file, `${file}.corrupt-${Date.now()}`);
      } catch {
        // ignore
      }
      return [];
    }
  }

  getRules(workspacePath: string): PlaybookRule[] {
    const stored = this.loadStoredRules(workspacePath);

    // Also merge any manual bullets from workspace `.simpleagent/rules.md` or `AGENTS.md`
    // AGENTS.md itself is injected whole by projectGuide.ts; only the rules file is merged here.
    const mdPaths = [
      this.getMarkdownRulesPath(workspacePath),
    ].filter((p): p is string => Boolean(p && fs.existsSync(p)));

    const seen = new Set(stored.map((r) => r.rule.trim().toLowerCase()));
    const merged = [...stored];
    for (const mdPath of mdPaths) {
      try {
        const lines = fs.readFileSync(mdPath, 'utf8').split(/\r?\n/);
        for (const ln of lines) {
          const m = ln.match(/^\s*[-*]\s+(.{12,260})$/);
          if (!m) continue;
          const text = m[1].trim();
          const key = text.toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          merged.push({
            id: `md-${crypto.createHash('sha1').update(key).digest('hex').slice(0, 8)}`,
            rule: text,
            source: 'workspace_file',
            confidence: 9,
            hitCount: 1,
            status: 'live',
            createdAt: 0,
          });
        }
      } catch {
        // ignore unreadable markdown
      }
    }

    return merged;
  }

  /**
   * Enforces separate quotas so learned reflexion rules NEVER evict user_preference or manual rules.
   * Learned rules cap at 30 live, 20 quarantine, 25 archived — dropping lowest helpCount first.
   */
  private enforceQuotas(rules: PlaybookRule[]): PlaybookRule[] {
    const manualRules = rules.filter((r) => r.source === 'manual');
    // Newest-first storage order: keep the most recent / most reinforced auto-captured preferences
    const prefRules = rules
      .filter((r) => r.source === 'user_preference')
      .map((r, i) => ({ r, i }))
      .sort(
        (a, b) =>
          (b.r.updatedAt ?? b.r.createdAt ?? 0) - (a.r.updatedAt ?? a.r.createdAt ?? 0) || a.i - b.i
      )
      .slice(0, MAX_USER_PREFERENCE_RULES);
    const keptPrefIds = new Set(prefRules.map((x) => x.r.id));
    // Preserve original relative order of user rules (stable prompt prefix)
    const userRules = rules.filter(
      (r) => manualRules.includes(r) || (r.source === 'user_preference' && keptPrefIds.has(r.id))
    );
    const learned = rules.filter((r) => r.source === 'reflexion');

    const sortByValueDesc = (a: PlaybookRule, b: PlaybookRule) =>
      (b.helpCount ?? 0) - (a.helpCount ?? 0) ||
      b.confidence - a.confidence ||
      b.hitCount - a.hitCount ||
      (b.lastMatchedAt ?? b.createdAt) - (a.lastMatchedAt ?? a.createdAt);

    const live = learned.filter((r) => getRuleStatus(r) === 'live').sort(sortByValueDesc);
    const quarantine = learned
      .filter((r) => getRuleStatus(r) === 'quarantine')
      .sort(sortByValueDesc);
    const archived = learned
      .filter((r) => getRuleStatus(r) === 'archived')
      .sort((a, b) => (b.updatedAt ?? b.createdAt) - (a.updatedAt ?? a.createdAt));

    return [
      ...userRules,
      ...live.slice(0, MAX_LIVE_LEARNED_RULES),
      ...quarantine.slice(0, MAX_QUARANTINE_LEARNED_RULES),
      ...archived.slice(0, MAX_ARCHIVED_LEARNED_RULES),
    ];
  }

  private saveRules(workspacePath: string, rules: PlaybookRule[]): PlaybookRule[] {
    const persistent = this.enforceQuotas(rules.filter((r) => r.source !== 'workspace_file'));
    const file = this.getStoreFile(workspacePath);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(persistent, null, 2), 'utf8');
    fs.renameSync(tmp, file);
    return this.getRules(workspacePath);
  }

  addRule(
    workspacePath: string,
    ruleText: string,
    source: PlaybookRule['source'] = 'manual',
    confidence = 7,
    extra?: Partial<PlaybookRule>
  ): PlaybookRule[] {
    const clean = scrubSecretsForTraining(ruleText).replace(/\s+/g, ' ').trim().slice(0, 280);
    if (clean.length < 10) return this.getRules(workspacePath);

    const existing = this.loadStoredRules(workspacePath);
    const lower = clean.toLowerCase();
    // Fuzzy prefix merging is only allowed within the same source: previously a user preference
    // could merge into (and via `extra.status`, silently promote) an unverified quarantined lesson.
    const dupIdx = existing.findIndex(
      (r) =>
        (extra?.signature && r.signature && r.signature === extra.signature) ||
        r.rule.toLowerCase() === lower ||
        (r.source === source && r.rule.toLowerCase().includes(lower.slice(0, 48)))
    );
    if (dupIdx >= 0) {
      const prev = existing[dupIdx];
      existing[dupIdx] = {
        ...prev,
        ...extra,
        rule: clean,
        hitCount: prev.hitCount + 1,
        confidence: Math.min(10, Math.max(prev.confidence, confidence)),
        updatedAt: Date.now(),
      };
      return this.saveRules(workspacePath, existing);
    }

    const now = Date.now();
    const next: PlaybookRule = {
      id: `rule-${now.toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      rule: clean,
      source,
      confidence: Math.max(1, Math.min(10, confidence)),
      hitCount: 1,
      status: extra?.status ?? (source === 'reflexion' ? 'quarantine' : 'live'),
      signature: extra?.signature,
      evidence: extra?.evidence ? scrubSecretsForTraining(extra.evidence).slice(0, 260) : undefined,
      trials: extra?.trials ?? 0,
      helpCount: extra?.helpCount ?? 0,
      failCount: extra?.failCount ?? 0,
      lastMatchedAt: now,
      createdAt: now,
      updatedAt: now,
    };
    return this.saveRules(workspacePath, [next, ...existing]);
  }

  deleteRule(workspacePath: string, ruleId: string): PlaybookRule[] {
    const existing = this.loadStoredRules(workspacePath).filter((r) => r.id !== ruleId);
    return this.saveRules(workspacePath, existing);
  }

  promoteRule(workspacePath: string, ruleId: string): PlaybookRule[] {
    const existing = this.loadStoredRules(workspacePath);
    const idx = existing.findIndex((r) => r.id === ruleId);
    if (idx < 0) return this.getRules(workspacePath);
    existing[idx] = {
      ...existing[idx],
      status: 'live',
      confidence: Math.max(7, existing[idx].confidence),
      updatedAt: Date.now(),
    };
    return this.saveRules(workspacePath, existing);
  }

  rejectRule(workspacePath: string, ruleId: string, archiveOnly = true): PlaybookRule[] {
    const existing = this.loadStoredRules(workspacePath);
    const idx = existing.findIndex((r) => r.id === ruleId);
    if (idx < 0) return this.getRules(workspacePath);
    if (!archiveOnly) {
      return this.saveRules(
        workspacePath,
        existing.filter((r) => r.id !== ruleId)
      );
    }
    existing[idx] = {
      ...existing[idx],
      status: 'archived',
      confidence: Math.min(2, existing[idx].confidence),
      updatedAt: Date.now(),
    };
    return this.saveRules(workspacePath, existing);
  }

  /**
   * Adaptive RSI Lesson Extraction (from a verified error -> recovery ONLY):
   * - Normalizes error template (tool + diag code + stripped message).
   * - Stores scrubbed capped fix evidence.
   * - Starts in `quarantine` at confidence 6.
   * - Promotes to `live` automatically ONLY when a second matching recovery happens.
   */
  recordErrorRecovery(
    workspacePath: string,
    toolName: string,
    errorSnippet: string,
    fileHint?: string,
    evidenceSnippet?: string,
    diagCode?: string
  ): { rules: PlaybookRule[]; rule: PlaybookRule | null; promoted: boolean } {
    const cleanErr = scrubSecretsForTraining(errorSnippet || '')
      .replace(/\r?\n/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleanErr || cleanErr.length < 10) {
      return { rules: this.getRules(workspacePath), rule: null, promoted: false };
    }

    const signature = normalizeErrorTemplate(toolName, diagCode, cleanErr);
    const cleanEvidence = scrubSecretsForTraining(evidenceSnippet || '')
      .replace(/\r?\n/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 220);

    const scopeNote = fileHint ? ` [${path.basename(fileHint)}]` : '';
    const lessonText = cleanEvidence
      ? `When ${signature}, the fix that compiled was: ${cleanEvidence}`
      : `When ${signature}${scopeNote}, verify exact target context & types before retrying ${toolName}`;

    const existing = this.loadStoredRules(workspacePath);
    const matchIdx = existing.findIndex(
      (r) =>
        r.source === 'reflexion' &&
        getRuleStatus(r) !== 'archived' &&
        ((r.signature && templateOverlapScore(r.signature, signature) >= 0.72) ||
          (!r.signature && r.rule.toLowerCase().includes(cleanErr.toLowerCase().slice(0, 42))))
    );

    const now = Date.now();
    if (matchIdx >= 0) {
      const prev = existing[matchIdx];
      const wasQuarantine = getRuleStatus(prev) === 'quarantine';
      const nextStatus: PlaybookRule['status'] = wasQuarantine ? 'live' : getRuleStatus(prev);
      const updated: PlaybookRule = {
        ...prev,
        signature: prev.signature || signature,
        evidence: cleanEvidence || prev.evidence,
        rule: cleanEvidence ? lessonText.slice(0, 280) : prev.rule,
        status: nextStatus,
        hitCount: prev.hitCount + 1,
        confidence: wasQuarantine
          ? Math.max(7, prev.confidence + 1)
          : Math.min(10, prev.confidence + 1),
        lastMatchedAt: now,
        updatedAt: now,
      };
      existing[matchIdx] = updated;
      const saved = this.saveRules(workspacePath, existing);
      return { rules: saved, rule: updated, promoted: wasQuarantine };
    }

    const created: PlaybookRule = {
      id: `rule-${now.toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      rule: lessonText.slice(0, 280),
      source: 'reflexion',
      status: 'quarantine',
      signature,
      evidence: cleanEvidence || undefined,
      confidence: 6,
      hitCount: 1,
      trials: 0,
      helpCount: 0,
      failCount: 0,
      lastMatchedAt: now,
      createdAt: now,
      updatedAt: now,
    };
    const saved = this.saveRules(workspacePath, [created, ...existing]);
    return { rules: saved, rule: created, promoted: false };
  }

  /**
   * Optional polished text update (never replaces `evidence`).
   */
  updateLessonSummary(
    workspacePath: string,
    ruleId: string,
    polished: { situation: string; doInstead: string }
  ): PlaybookRule[] {
    const existing = this.loadStoredRules(workspacePath);
    const idx = existing.findIndex((r) => r.id === ruleId);
    if (idx < 0) return this.getRules(workspacePath);
    const nextRule = scrubSecretsForTraining(
      `When ${polished.situation}, do instead: ${polished.doInstead}`
    ).slice(0, 260);
    existing[idx] = {
      ...existing[idx],
      rule: nextRule,
      updatedAt: Date.now(),
    };
    return this.saveRules(workspacePath, existing);
  }

  /**
   * Targeted episode-level feedback:
   * Only rules whose signature matches `errorSignature` are credited or penalized.
   * Co-injected unrelated rules are left strictly untouched.
   * Archives any matching rule whose confidence drops to <= 2.
   */
  recordRuleOutcome(
    workspacePath: string,
    injectedRuleIds: string[],
    errorSignature: string,
    recovered: boolean
  ): { rules: PlaybookRule[]; affectedIds: string[]; archivedIds: string[] } {
    if (!injectedRuleIds.length || !errorSignature) {
      return { rules: this.getRules(workspacePath), affectedIds: [], archivedIds: [] };
    }
    const idSet = new Set(injectedRuleIds);
    const existing = this.loadStoredRules(workspacePath);
    const affectedIds: string[] = [];
    const archivedIds: string[] = [];
    const now = Date.now();
    let changed = false;

    for (let i = 0; i < existing.length; i++) {
      const r = existing[i];
      if (!idSet.has(r.id) || r.source !== 'reflexion') continue;
      if (getRuleStatus(r) === 'archived') continue;
      const sig = r.signature || '';
      if (!sig || templateOverlapScore(sig, errorSignature) < 0.45) continue;

      changed = true;
      affectedIds.push(r.id);
      const trials = (r.trials ?? 0) + 1;
      if (recovered) {
        existing[i] = {
          ...r,
          trials,
          helpCount: (r.helpCount ?? 0) + 1,
          confidence: Math.min(10, r.confidence + 1),
          lastMatchedAt: now,
          updatedAt: now,
        };
      } else {
        const nextConf = Math.max(0, r.confidence - 1);
        const shouldArchive = nextConf <= 2;
        if (shouldArchive) archivedIds.push(r.id);
        existing[i] = {
          ...r,
          trials,
          failCount: (r.failCount ?? 0) + 1,
          confidence: nextConf,
          status: shouldArchive ? 'archived' : getRuleStatus(r),
          lastMatchedAt: now,
          updatedAt: now,
        };
      }
    }

    const saved = changed ? this.saveRules(workspacePath, existing) : this.getRules(workspacePath);
    return { rules: saved, affectedIds, archivedIds };
  }

  /**
   * Decays learned rules that have not matched for `staleDays` (default 14d), even if they never failed.
   * Archives at confidence <= 2. Also merges near-duplicate reflexion rules.
   */
  decayStaleRules(
    workspacePath: string,
    opts?: { staleDays?: number; now?: number }
  ): { decayed: number; archived: number; duplicatesMerged: number } {
    const staleMs = (opts?.staleDays ?? 14) * 24 * 60 * 60 * 1000;
    const now = opts?.now ?? Date.now();
    const existing = this.loadStoredRules(workspacePath);
    let decayed = 0;
    let archived = 0;
    let duplicatesMerged = 0;

    // 1. Staleness decay
    for (let i = 0; i < existing.length; i++) {
      const r = existing[i];
      if (r.source !== 'reflexion' || getRuleStatus(r) === 'archived') continue;
      const last = r.lastMatchedAt ?? r.updatedAt ?? r.createdAt;
      if (now - last >= staleMs) {
        const nextConf = Math.max(0, r.confidence - 1);
        const shouldArchive = nextConf <= 2;
        existing[i] = {
          ...r,
          confidence: nextConf,
          status: shouldArchive ? 'archived' : getRuleStatus(r),
          lastMatchedAt: now, // reset decay clock after step
          updatedAt: now,
        };
        decayed++;
        if (shouldArchive) archived++;
      }
    }

    // 2. Deduplicate near-identical learned rules
    const kept: PlaybookRule[] = [];
    for (const r of existing) {
      if (r.source !== 'reflexion' || getRuleStatus(r) === 'archived') {
        kept.push(r);
        continue;
      }
      const dup = kept.find(
        (k) =>
          k.source === 'reflexion' &&
          getRuleStatus(k) === getRuleStatus(r) &&
          k.signature &&
          r.signature &&
          templateOverlapScore(k.signature, r.signature) >= 0.88
      );
      if (dup) {
        dup.hitCount += r.hitCount;
        dup.helpCount = (dup.helpCount ?? 0) + (r.helpCount ?? 0);
        dup.failCount = (dup.failCount ?? 0) + (r.failCount ?? 0);
        dup.trials = (dup.trials ?? 0) + (r.trials ?? 0);
        dup.confidence = Math.min(10, Math.max(dup.confidence, r.confidence));
        if (!dup.evidence && r.evidence) dup.evidence = r.evidence;
        duplicatesMerged++;
      } else {
        kept.push(r);
      }
    }

    if (decayed > 0 || duplicatesMerged > 0) {
      this.saveRules(workspacePath, kept);
    }
    return { decayed, archived, duplicatesMerged };
  }

  /**
   * Captures explicit user preferences / environment rules from natural prompts.
   */
  extractUserRuleIfAny(workspacePath: string, userPrompt: string): PlaybookRule | null {
    const trimmed = userPrompt.trim();
    if (trimmed.length < 18 || trimmed.length > 260) return null;
    // Only standing preferences ("always/never/prefer ..."). A task like "fix the login bug in this
    // project" must not become a permanent rule injected into every later prompt.
    const explicitRe =
      /\b(always (use|run|write|keep|put|add|prefer|answer|reply)|never (use|run|write|commit|touch|edit|add|push)|don'?t (ever )?use|do not (ever )?use|remember (to always|to never|that we)|make sure you always|prefer (using|to)|we (always|never) )/i;
    if (!explicitRe.test(trimmed) || /\?\s*$/.test(trimmed)) return null;
    const list = this.addRule(workspacePath, trimmed, 'user_preference', 9, { status: 'live' });
    // list[0] is only the new rule when it was freshly prepended; on a merge it's whichever rule sorts first
    const clean = scrubSecretsForTraining(trimmed).replace(/\s+/g, ' ').trim().slice(0, 280).toLowerCase();
    return (
      list.find((r) => r.source === 'user_preference' && r.rule.toLowerCase() === clean) ||
      list.find((r) => r.rule.toLowerCase() === clean) ||
      null
    );
  }

  /**
   * KV-Cache Byte-Stable Prefix Block:
   * Includes ONLY user-preference, manual, and workspace AGENTS.md / .simpleagent/rules.md rules.
   * Learned reflexion rules are deliberately excluded here so they never bust Ollama's KV cache.
   */
  formatStablePrefixForPrompt(
    workspacePath: string,
    maxTokens = 220
  ): { text: string; tokens: number; count: number } {
    const rules = this.getRules(workspacePath).filter(
      (r) => isUserOrWorkspaceRule(r) && getRuleStatus(r) === 'live'
    );
    if (rules.length === 0) return { text: '', tokens: 0, count: 0 };

    const sorted = [...rules].sort(
      (a, b) =>
        b.confidence * 2 + b.hitCount - (a.confidence * 2 + a.hitCount) ||
        a.rule.localeCompare(b.rule)
    );
    const lines = ['[WORKSPACE RULES & USER PREFERENCES]'];
    let used = estimateTokens(lines[0]);
    let included = 0;

    for (const r of sorted) {
      const line = `- ${r.rule}`;
      const tok = estimateTokens(line);
      if (used + tok > maxTokens && included >= 2) break;
      lines.push(line);
      used += tok;
      included++;
    }

    const text = lines.join('\n');
    return { text, tokens: estimateTokens(text), count: included };
  }

  /**
   * Volatile Match-Only Learned Playbook Block:
   * Injects ONLY `live` reflexion rules whose normalized template overlaps one of `errorTemplates`,
   * strictly honoring the remaining tokens of the shared ~260-token learned-text budget.
   */
  formatVolatileMatchesForPrompt(
    workspacePath: string,
    errorTemplates: string[],
    maxTokens = SHARED_LEARNED_BUDGET_TOKENS
  ): { text: string; tokens: number; count: number; matchedRuleIds: string[] } {
    if (!errorTemplates.length || maxTokens < 24) {
      return { text: '', tokens: 0, count: 0, matchedRuleIds: [] };
    }

    const liveLearned = this.getRules(workspacePath).filter(
      (r) => r.source === 'reflexion' && getRuleStatus(r) === 'live'
    );
    if (liveLearned.length === 0) {
      return { text: '', tokens: 0, count: 0, matchedRuleIds: [] };
    }

    const scored: { rule: PlaybookRule; overlap: number }[] = [];
    for (const r of liveLearned) {
      let best = 0;
      for (const tpl of errorTemplates) {
        const ov = r.signature
          ? templateOverlapScore(r.signature, tpl)
          : templateOverlapScore(r.rule, tpl);
        if (ov > best) best = ov;
      }
      if (best >= 0.42) {
        scored.push({ rule: r, overlap: best });
      }
    }

    if (scored.length === 0) {
      return { text: '', tokens: 0, count: 0, matchedRuleIds: [] };
    }

    scored.sort(
      (a, b) =>
        b.overlap - a.overlap ||
        (b.rule.helpCount ?? 0) - (a.rule.helpCount ?? 0) ||
        b.rule.confidence - a.rule.confidence
    );

    const lines = ['[RSI MATCHED PLAYBOOK LESSONS]'];
    let used = estimateTokens(lines[0]);
    const matchedRuleIds: string[] = [];

    for (const { rule } of scored.slice(0, 4)) {
      const evidenceNote =
        rule.evidence && !rule.rule.includes(rule.evidence.slice(0, 32))
          ? ` (verified fix: ${rule.evidence.slice(0, 120)})`
          : '';
      const line = `- ${rule.rule}${evidenceNote}`;
      const tok = estimateTokens(line);
      if (used + tok > maxTokens) continue;
      lines.push(line);
      used += tok;
      matchedRuleIds.push(rule.id);
    }

    if (matchedRuleIds.length === 0) {
      return { text: '', tokens: 0, count: 0, matchedRuleIds: [] };
    }
    const text = lines.join('\n');
    return { text, tokens: estimateTokens(text), count: matchedRuleIds.length, matchedRuleIds };
  }

  /**
   * Legacy-compatible formatter (formats live rules up to maxTokens).
   */
  formatForPrompt(workspacePath: string, maxTokens = 260): { text: string; tokens: number; count: number } {
    const rules = this.getRules(workspacePath).filter((r) => getRuleStatus(r) === 'live');
    if (rules.length === 0) return { text: '', tokens: 0, count: 0 };

    const sorted = [...rules].sort(
      (a, b) => b.confidence * 2 + b.hitCount - (a.confidence * 2 + a.hitCount)
    );
    const lines = ['[WORKSPACE PLAYBOOK & LEARNED REFLEXION RULES]'];
    let used = estimateTokens(lines[0]);
    let included = 0;

    for (const r of sorted) {
      const line = `- ${r.rule}`;
      const tok = estimateTokens(line);
      if (used + tok > maxTokens && included >= 3) break;
      lines.push(line);
      used += tok;
      included++;
    }

    const text = lines.join('\n');
    return { text, tokens: estimateTokens(text), count: included };
  }
}
