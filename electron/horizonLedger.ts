import path from 'node:path';
import type { OllamaChatMessage } from './ollama';

export interface HorizonChecklistItem {
  label: string;
  done: boolean;
}

/**
 * Long-Horizon Working-Memory Ledger & Anti-Drift Controller for 4B-14B Ollama Models.
 *
 * Solves two root causes of medium/long-horizon coding failures on local models:
 * 1. Goal Amnesia (steps 4-14): pins a razor-compact (~110 tok) recency-anchored checklist
 *    of goal, touched files, and open errors right where small models' attention is sharpest.
 * 2. Premature Stop: catches when the model tries to conclude with unresolved compiler errors
 *    or incomplete edit/verify steps and issues one targeted continuation nudge.
 */
export class HorizonLedger {
  goal: string;
  /** Re-stated every step so small models don't drift out of a read-only mode. */
  modeNote = '';
  steers: string[] = [];
  checklist: HorizonChecklistItem[];
  filesRead = new Set<string>();
  filesEdited = new Set<string>();
  completedTools: string[] = [];
  activeErrors: string[] = [];
  notes: string[] = [];
  nudgesUsed = 0;

  addSteer(text: string): void {
    this.steers = [...this.steers, text.replace(/\s+/g, ' ').trim().slice(0, 140)].slice(-3);
  }

  constructor(userPrompt: string) {
    this.goal = userPrompt.replace(/\s+/g, ' ').trim().slice(0, 160);
    this.checklist = HorizonLedger.seedChecklist(userPrompt);
  }

  static seedChecklist(userPrompt: string): HorizonChecklistItem[] {
    const items: HorizonChecklistItem[] = [];
    // Extract explicit numbered or bulleted sub-tasks from user prompt
    const lines = userPrompt.split(/\r?\n/);
    for (const ln of lines) {
      const m = ln.match(/^\s*(?:\d+[.)]|[-*])\s+(.{6,100})$/);
      if (m) {
        items.push({ label: m[1].trim(), done: false });
        if (items.length >= 5) break;
      }
    }
    if (items.length > 0) return items;

    // Otherwise infer a lightweight 3-phase coding checklist if the prompt looks like a code/build task
    if (
      /\b(implement|build|create|refactor|fix|add|update|migrate|rewrite|debug|edit|make)\b/i.test(
        userPrompt
      ) &&
      userPrompt.length >= 24
    ) {
      return [
        { label: 'Inspect target files & symbols', done: false },
        { label: 'Apply real file edits (write_file / edit_file)', done: false },
        { label: 'Verify diagnostics / tests are clean', done: false },
      ];
    }
    return [];
  }

  updateChecklist(items: HorizonChecklistItem[], note?: string): void {
    this.checklist = items
      .filter((it) => it && typeof it.label === 'string' && it.label.trim().length > 0)
      .slice(0, 7)
      .map((it) => ({ label: it.label.trim().slice(0, 96), done: Boolean(it.done) }));
    if (note && note.trim()) {
      this.notes = [...this.notes.slice(-2), note.trim().slice(0, 140)];
    }
  }

  recordToolOutcome(params: {
    toolName: string;
    args: Record<string, unknown>;
    ok: boolean;
    activeDiagErrors?: string[];
  }): void {
    const rawPath = typeof params.args.path === 'string' ? params.args.path : '';
    const shortPath = rawPath ? path.basename(rawPath) : '';

    if (params.ok) {
      const label = shortPath ? `${params.toolName}(${shortPath})` : params.toolName;
      if (this.completedTools[this.completedTools.length - 1] !== label) {
        this.completedTools = [...this.completedTools.slice(-5), label];
      }
    }

    if (
      (params.toolName === 'read_file' ||
        params.toolName === 'multi_read_files' ||
        params.toolName === 'symbol_lookup' ||
        params.toolName === 'search_files') &&
      params.ok
    ) {
      if (shortPath) this.filesRead.add(shortPath);
      if (this.checklist[0] && /inspect/i.test(this.checklist[0].label)) {
        this.checklist[0].done = true;
      }
    }

    if ((params.toolName === 'edit_file' || params.toolName === 'write_file') && params.ok) {
      if (shortPath) this.filesEdited.add(shortPath);
      if (this.checklist[1] && /edit|apply/i.test(this.checklist[1].label)) {
        this.checklist[1].done = true;
      }
    }

    if (params.activeDiagErrors !== undefined) {
      this.activeErrors = params.activeDiagErrors.slice(0, 3);
      if (this.activeErrors.length === 0 && this.filesEdited.size > 0) {
        const verifyItem = this.checklist.find((c) => /verify|diagnostic|test/i.test(c.label));
        if (verifyItem) verifyItem.done = true;
      }
    }

    if (params.toolName === 'run_tests' && params.ok && this.activeErrors.length === 0) {
      const verifyItem = this.checklist.find((c) => /verify|diagnostic|test/i.test(c.label));
      if (verifyItem) verifyItem.done = true;
    }
  }

  /**
   * Formats a compact working-memory reminder for multi-step turns.
   * Returns `''` on simple 1–3 step turns with no checklist, open errors, user steers,
   * or read-only mode constraint — avoiding confusing small local Ollama models into
   * thinking a simple completed request ("Save that as a memory") is part of a larger goal.
   */
  formatPinnedReminder(step: number, maxSteps: number): string {
    const hasActionableState =
      this.checklist.length > 0 ||
      this.activeErrors.length > 0 ||
      this.steers.length > 0 ||
      Boolean(this.modeNote) ||
      this.notes.length > 0 ||
      step >= 3;
    if (!hasActionableState) return '';

    const remaining = maxSteps - step;
    const header =
      remaining <= 2
        ? `[HORIZON LEDGER — wrapping up, ${Math.max(1, remaining)} step(s) left]`
        : `[HORIZON LEDGER]`;
    const lines: string[] = [header, `Request: ${this.goal}`];
    if (this.steers.length > 0) lines.push(`User steers (newest last): ${this.steers.join(' | ')}`);
    if (this.modeNote) lines.push(this.modeNote);
    if (this.completedTools.length > 0) {
      lines.push(`Done so far: ${this.completedTools.join(', ')}`);
    }
    if (this.checklist.length > 0) {
      lines.push(
        'Checklist: ' +
          this.checklist.map((c) => `${c.done ? '[x]' : '[ ]'} ${c.label}`).join(' | ')
      );
    }
    const readList = Array.from(this.filesRead).slice(-5);
    const editList = Array.from(this.filesEdited).slice(-5);
    if (readList.length > 0 || editList.length > 0) {
      lines.push(
        `Files: read=[${readList.join(', ') || 'none'}] edited=[${editList.join(', ') || 'none'}]`
      );
    }
    if (this.activeErrors.length > 0) {
      lines.push(`Open errors (${this.activeErrors.length}): ${this.activeErrors.join(' ; ')}`);
    }
    if (this.notes.length > 0) {
      lines.push(`Notes: ${this.notes.join(' | ')}`);
    }
    if (this.activeErrors.length === 0) {
      lines.push('When the request is already satisfied, reply directly to the user — do not make extra tool calls.');
    }
    return lines.join('\n');
  }

  /**
   * Completion Verification Gate (Anti-Premature-Stop):
   * Returns a targeted continuation prompt if the model tries to stop with unresolved
   * compiler errors while step budget remains. Capped at 1 nudge per turn so it never loops.
   */
  getContinuationNudgeIfIncomplete(params: {
    step: number;
    maxSteps: number;
    hadUnresolvedDiagError: boolean;
    editedAnyFile: boolean;
  }): string | null {
    if (this.nudgesUsed >= 1 || params.step >= params.maxSteps - 1) return null;
    if (params.hadUnresolvedDiagError && this.activeErrors.length > 0) {
      this.nudgesUsed += 1;
      return (
        `[HARNESS COMPLETION GATE]: Do not stop yet — there are still unresolved compiler/diagnostic error(s):\n` +
        this.activeErrors.map((e) => `- ${e}`).join('\n') +
        `\nFix them with edit_file now and verify diagnostics pass.`
      );
    }
    return null;
  }
}

/**
 * Mid-Turn Context Sliding / Tool-Result Aging:
 * On multi-step coding turns (steps 3..14), older verbose tool outputs (like file reads from 4 steps ago)
 * saturate an 8GB GPU's context window and drown out recent diagnostics.
 * Returns a shallow-cloned message array where stale tool outputs older than `keepRecentTail` messages
 * are folded into crisp 1-line tombstones while keeping the system prefix & recent steps 100% intact.
 */
/**
 * Second fold, for when folding tool results is not enough: the model's own earlier tool calls carry
 * whole files (write_file content, edit_file text), and every screenshot stays attached. One run
 * rewrote a program four times and filled 30K of a 32K context, so each later reply was cut off
 * before its write_file finished. Replaces long string arguments of all but the latest assistant
 * message with a short stub and drops images from all but the newest image message.
 */
export function foldOldToolCallArgs(messages: OllamaChatMessage[]): { messages: OllamaChatMessage[]; folded: number } {
  let lastAssistant = -1;
  let lastImages = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (lastAssistant < 0 && messages[i].role === 'assistant') lastAssistant = i;
    if (lastImages < 0 && messages[i].images && messages[i].images!.length > 0) lastImages = i;
  }
  let folded = 0;
  const out = messages.map((msg, idx) => {
    let next = msg;
    if (idx > 0 && idx !== lastImages && msg.images && msg.images.length > 0) {
      next = { ...next, images: undefined, content: `${next.content || ''}\n[older screenshot removed to save room]` };
      folded++;
    }
    if (msg.role === 'assistant' && idx !== lastAssistant && msg.tool_calls && msg.tool_calls.length > 0) {
      const calls = msg.tool_calls.map((c) => {
        const args = c.function.arguments;
        if (!args || typeof args !== 'object') return c;
        let changed = false;
        const slim: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(args)) {
          if (typeof v === 'string' && v.length > 400) {
            slim[k] = `[${v.length} chars, sent earlier; read_file shows the file as it is now]`;
            changed = true;
          } else slim[k] = v;
        }
        if (!changed) return c;
        folded++;
        return { ...c, function: { ...c.function, arguments: slim } };
      });
      next = { ...next, tool_calls: calls };
    }
    return next;
  });
  return { messages: out, folded };
}

export function ageOldToolResultsInMessages(
  messages: OllamaChatMessage[],
  opts?: { keepRecentTail?: number; minCharsToFold?: number }
): { messages: OllamaChatMessage[]; foldedCount: number; charsSaved: number } {
  const keepRecentTail = opts?.keepRecentTail ?? 6;
  const minCharsToFold = opts?.minCharsToFold ?? 460;
  // Tool results after the last assistant message haven't been read by the model yet: never fold those.
  let lastAssistant = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'assistant') {
      lastAssistant = i;
      break;
    }
  }
  const cutoff = Math.min(messages.length - keepRecentTail, lastAssistant >= 0 ? lastAssistant : messages.length);

  if (cutoff <= 2) {
    return { messages, foldedCount: 0, charsSaved: 0 };
  }

  let foldedCount = 0;
  let charsSaved = 0;
  const aged = messages.map((msg, idx) => {
    if (idx === 0 || idx >= cutoff) return msg;
    if (msg.role !== 'tool') return msg;
    if (!msg.content || msg.content.length < minCharsToFold) return msg;
    // Never fold an unresolved error diagnostic or harness guard message
    if (
      msg.content.includes('[AUTO-DIAGNOSTICS') ||
      msg.content.includes('[HARNESS') ||
      msg.content.includes('[RSI MATCH')
    ) {
      return msg;
    }

    const firstLine = msg.content.split(/\r?\n/).find((l) => l.trim().length > 0) || '';
    const preview = firstLine.trim().slice(0, 96);
    const tombstone = `[Aged ${msg.tool_name || 'tool'} output (${msg.content.length} chars): "${preview}" — already inspected; re-call tool if exact text is needed]`;
    foldedCount += 1;
    charsSaved += Math.max(0, msg.content.length - tombstone.length);
    return { ...msg, content: tombstone };
  });

  return { messages: aged, foldedCount, charsSaved };
}

/**
 * KV-Cache–Friendly Chunked Context Compaction:
 * Keeps `messages` strictly append-only (preserving Ollama's KV prefix cache across steps) until
 * estimated token usage crosses `highWaterRatio * numCtx`. When triggered, compacts in one chunky
 * pass and returns the replacement array for the caller to persist so subsequent steps stay
 * append-only again.
 */
export function compactTurnMessagesIfNeeded(
  messages: OllamaChatMessage[],
  opts: {
    numCtx: number;
    estimateTokensFn: (msgs: OllamaChatMessage[]) => number;
    highWaterRatio?: number;
  }
): { messages: OllamaChatMessage[]; compacted: boolean; foldedCount: number; charsSaved: number } {
  const highWater = opts.numCtx * (opts.highWaterRatio ?? 0.72);
  if (opts.estimateTokensFn(messages) <= highWater) {
    return { messages, compacted: false, foldedCount: 0, charsSaved: 0 };
  }

  let cur = messages;
  let totalFolded = 0;
  let totalSaved = 0;

  // Pass 1: fold older verbose tool outputs while keeping the last 4 messages intact
  const pass1 = ageOldToolResultsInMessages(cur, { keepRecentTail: 4, minCharsToFold: 320 });
  cur = pass1.messages;
  totalFolded += pass1.foldedCount;
  totalSaved += pass1.charsSaved;

  // Pass 2: if still above 62%, tighten tail to 2 messages and lower char threshold
  if (opts.estimateTokensFn(cur) > opts.numCtx * 0.62) {
    const pass2 = ageOldToolResultsInMessages(cur, { keepRecentTail: 2, minCharsToFold: 200 });
    cur = pass2.messages;
    totalFolded += pass2.foldedCount;
    totalSaved += pass2.charsSaved;
  }

  // Pass 3: if still above 60%, fold old write_file/edit_file call args & older screenshots
  if (opts.estimateTokensFn(cur) > opts.numCtx * 0.6) {
    const pass3 = foldOldToolCallArgs(cur);
    cur = pass3.messages;
    totalFolded += pass3.folded;
  }

  return {
    messages: cur,
    compacted: totalFolded > 0,
    foldedCount: totalFolded,
    charsSaved: totalSaved,
  };
}
