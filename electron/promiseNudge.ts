/**
 * Some local models (notably small or distilled Qwen variants) announce the next step
 * ("Let me create the program…") and then end the turn without calling a tool.
 * Spot that so the agent loop can tell the model to actually make the call.
 */

const PROMISE_RE =
  /\b(let me|let's|i['’]ll|i will|i['’]m going to|i need to|i still need to|i have to|next step|i am going to|now i['’]ll|next,? i['’]ll|going to (?:create|write|set up|run|launch|install|build))\b/i;
const OFFER_RE = /\b(would you like|do you want|if you(?:['’]d)? like|shall i|should i|let me know)\b/i;

/** True when the answer ends by promising an action the model never took. */
export function endsWithUnkeptPromise(content: string): boolean {
  const text = content.replace(/```[\s\S]*?```/g, ' ').trim();
  if (!text) return false;
  if (text.length > 1500) return false; // a real final answer, not a preamble
  if (/\?\s*$/.test(text)) return false; // asking the user something
  const sentences = text.split(/(?<=[.!:])\s+/).filter(Boolean);
  const tail = sentences.slice(-2).join(' ');
  if (OFFER_RE.test(tail)) return false;
  if (PROMISE_RE.test(tail)) return true;
  // "I'll do this step by step. **Step 1: Create the board**" — a step heading (or a line ending
  // in ':') with nothing under it is a preamble too; the promise may sit a few sentences earlier.
  const lastLine = text.split('\n').pop()!.trim();
  // "Now spawning Pip in the background:" as the last words: an action announced, never taken.
  if (
    /:\s*(\*\*)?$/.test(lastLine) &&
    /^(\*\*)?(now\s+|next,?\s+|then\s+)?(spawning|sending|creating|running|writing|launching|checking|reading|posting|starting|installing|building|testing|opening|messaging|waiting)\b/i.test(lastLine)
  )
    return true;
  const dangling =
    /:\s*(\*\*)?$/.test(lastLine) || /^(#{1,4}\s|\*\*)/.test(lastLine) || /^\**\s*step\s*\d+\b/i.test(lastLine);
  return dangling && !OFFER_RE.test(text.slice(-500)) && PROMISE_RE.test(text.slice(-500));
}

export function buildPromiseNudge(toolNames: string[], example?: string): string {
  const names = toolNames.slice(0, 8).join(', ');
  return (
    '[HARNESS] You said what you would do next but ended your turn without calling a tool, so nothing happened. ' +
    `Do it now: call the right tool${names ? ` (available: ${names})` : ''} in this reply. ` +
    'Do not describe the step again; make the tool call.' +
    (example ? ` For example: ${example}` : '')
  );
}

/**
 * A concrete call to copy when a model keeps announcing a relaunch without making it (one 9B run
 * replied "Let me restart the app" three times to a generic nudge).
 */
export function relaunchExample(promise: string, lastLaunch: string | null): string | undefined {
  if (!lastLaunch || !/\b(re-?start|re-?launch|launch|run|start|open)\b[^.]{0,40}\b(app|program|game|it|again|window)\b/i.test(promise)) {
    return undefined;
  }
  return `start_process {"command": ${JSON.stringify(lastLaunch)}}`;
}

export type LaunchState = 'none' | 'running' | 'crashed' | 'exited' | 'stopped';

/** Track what the last program the agent launched did, from start/check/stop_process results. */
export function nextLaunchState(prev: LaunchState, toolName: string, result: string): LaunchState {
  if (toolName === 'stop_process') {
    // "p1 had already exited (code 1)": it crashed before the agent got to close it.
    const gone = /already exited \(code (-?\d+)\)/.exec(result);
    if (gone) return gone[1] === '0' ? 'exited' : 'crashed';
    return prev === 'crashed' ? prev : 'stopped';
  }
  if (toolName !== 'start_process' && toolName !== 'check_process') return prev;
  const exited = /EXITED with code (-?\d+)/.exec(result);
  if (exited) return exited[1] === '0' ? 'exited' : 'crashed';
  if (/\brunning\b/i.test(result)) return 'running';
  return prev;
}

export function buildRelaunchNudge(): string {
  return (
    '[HARNESS] The last time you launched the program it crashed, and you have not launched it successfully since. ' +
    'The task is not done: start it again with start_process, confirm with check_process (screenshot) that the window is open and looks right, fix any new error, then close it with stop_process.'
  );
}

/** Many tokens generated, yet no text and no tool call: a tool call Ollama could not parse. */
export function looksLikeLostToolCall(res: {
  content: string;
  thinking: string;
  toolCalls: unknown[];
  evalCount?: number;
}): boolean {
  if (res.toolCalls.length > 0) return false;
  const generated = res.evalCount ?? 0;
  // ~3 chars per token; whatever visible thinking and text do not account for went missing.
  // (A short "Let me write the file." followed by a dropped write_file looks exactly like this.)
  return generated * 3 - res.thinking.length - res.content.length > 2000 && res.content.length < 1500;
}

export function buildLostCallNudge(doneReason?: string): string {
  const cut = doneReason === 'length' ? ' It was cut off by the output limit.' : '';
  return (
    `[HARNESS] Your last reply was lost: you generated a long tool call but it could not be read (usually broken JSON inside a large file's content).${cut} ` +
    'Make the call again. If the file is long, write it in parts: write_file with the first half, then edit_file or a second write to add the rest. ' +
    'Escape quotes and backslashes in the content correctly.'
  );
}

/** "Would you like me to proceed?" style endings: asking leave to do what was already asked. */
export function asksPermissionToProceed(content: string): boolean {
  const tail = content.trim().slice(-300);
  return /\b(would you like me to|shall i|should i|do you want me to|want me to|ready for me to)\b[^?]{0,120}\b(proceed|continue|start|go ahead|begin|create|build|implement|set up|write|make|do (that|this|it))\b[^?]{0,80}\?\s*$/i.test(tail);
}

/** A request that plainly tells the agent to make or run something (not a question about options). */
export function isDirectBuildRequest(prompt: string): boolean {
  const p = prompt.trim();
  if (/^(how|what|why|which|should|can you explain|is it)\b/i.test(p)) return false;
  return /\b(build|create|make|write|implement|set up|launch|run|install|fix|add)\b/i.test(p);
}

const words = (t: string) =>
  new Set(
    t
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 2)
  );

/**
 * True when `text` says again what an earlier step of the same turn already said. One 9B run
 * wrote the same "Analysis … Let me try to run it" block eight times in one reply, each with a
 * call the loop guard refused; the user saw all eight copies.
 */
export function repeatsEarlierStep(earlier: string[], text: string): boolean {
  const a = words(text);
  if (a.size < 8) return false;
  return earlier.some((e) => {
    const b = words(e);
    if (b.size < 8) return false;
    let shared = 0;
    for (const w of a) if (b.has(w)) shared += 1;
    return shared / Math.min(a.size, b.size) >= 0.85;
  });
}

/**
 * "I should wait for Tess's results by calling wait_for_ottobots." as the last words, with no call:
 * the reply names one of its own tools as the next step and stops.
 */
export function endsNamingOwnTool(text: string, toolNames: string[]): boolean {
  const tail = text.replace(/```[\s\S]*?```/g, ' ').trim().slice(-300);
  return toolNames.some((n) => new RegExp(`\\b(call|calling|use|using|run|running|invoke)\\s+\`?${n}\\b`, 'i').test(tail));
}

/**
 * "## Posting Rust Fact to #build 🦀" and nothing else: a title with no body. An Ottobot's
 * board reply is posted as-is, so a bare heading lands on the board as the whole answer.
 */
export function isHeadingOnly(content: string): boolean {
  const lines = content
    .replace(/```[\s\S]*?```/g, ' ')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/^[-*_=]{3,}$/.test(l));
  if (lines.length === 0 || lines.length > 3) return false;
  const words = lines.join(' ').split(/\s+/).filter((w) => /[a-z0-9]/i.test(w)).length;
  return words <= 14 && lines.every((l) => /^(#{1,6}\s|\*\*[^*]+\*\*:?\s*$)/.test(l) || /:\s*$/.test(l));
}
