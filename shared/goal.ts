/**
 * `/goal <text>`: Otto keeps working toward a goal turn after turn, without the user typing
 * "continue", until it has checked the goal is met, says it is blocked, stalls, or hits a limit.
 * The app and the CLI both drive it with these functions, so they behave the same.
 */

/** Code mode's assistant keeps its own chat under this id. */
export const CODE_BUBBLE_SESSION = 'code-bubble-session';

export type GoalStatus = 'active' | 'done' | 'blocked' | 'stopped' | 'limit' | 'stalled';

export interface GoalState {
  text: string;
  sessionId: string;
  status: GoalStatus;
  startedAt: number;
  /** Turns Otto has finished while working on this goal. */
  turns: number;
  maxTurns: number;
  maxMs: number;
  /** Turns in a row that called no tool (talk without work). */
  idleTurns: number;
  /** The last assistant reply already judged, so one reply is never counted twice. */
  lastHandledId?: string;
  /** Where it runs: the Chat panel (default) or Code mode's assistant. */
  surface?: 'chat' | 'code';
  /** Why it stopped, or the latest progress line. */
  note?: string;
}

export const GOAL_DEFAULTS = { maxTurns: 20, maxMs: 2 * 60 * 60 * 1000 };

const DONE_RE = /^\s*(?:\*\*)?\s*GOAL\s*(?:STATUS)?\s*[:\-–—]\s*(?:\*\*)?\s*(DONE|MET|COMPLETE[D]?|ACHIEVED)\b(.*)$/im;
const BLOCKED_RE = /^\s*(?:\*\*)?\s*GOAL\s*(?:STATUS)?\s*[:\-–—]\s*(?:\*\*)?\s*(BLOCKED|STUCK|NEEDS? (?:INPUT|YOU|USER))\b(.*)$/im;
/** The note the runner adds when code changed after its last test run. */
/** The text after the marker, without the dash in front or Markdown bold around it. */
const markerNote = (raw: string | undefined) => (raw || '').replace(/^[\s—–:*-]+/, '').replace(/[\s*_]+$/, '').trim();

const UNTESTED_RE = /final version has not been run or tested|has not been run or tested/i;

export function newGoal(text: string, sessionId: string, now = Date.now(), surface: 'chat' | 'code' = 'chat'): GoalState {
  return { text: text.trim(), sessionId, surface, status: 'active', startedAt: now, turns: 0, idleTurns: 0, ...GOAL_DEFAULTS };
}

const MARKER_RULES =
  'When you have checked that the goal is fully met (run it, test it, read the result), end your reply with a line `GOAL: DONE — <the evidence>`. ' +
  'If you cannot go on without the user (a decision, a password, something only they can do), end with `GOAL: BLOCKED — <what you need>`. ' +
  'Otherwise just keep working; you will get another turn automatically.';

export function goalKickoffPrompt(goal: GoalState): string {
  return (
    `[GOAL] Work on this goal until it is done, across as many turns as it takes: ${goal.text}\n\n` +
    'Start now: plan briefly, then do the work with tools. ' +
    MARKER_RULES
  );
}

export function goalContinuePrompt(goal: GoalState, extra = ''): string {
  return (
    `[GOAL ${goal.turns + 1}/${goal.maxTurns}] Keep working toward the goal: ${goal.text}\n` +
    `${extra ? `${extra}\n` : ''}` +
    'Pick the next concrete step and do it with tools; do not repeat a summary of earlier work. ' +
    MARKER_RULES
  );
}

export interface GoalReply {
  id: string;
  content: string;
  /** How many tool calls the reply's turn made. */
  toolCalls: number;
  /** The turn failed or was stopped by the user. */
  aborted?: boolean;
}

export type GoalStep =
  | { action: 'continue'; goal: GoalState; prompt: string }
  | { action: 'finish'; goal: GoalState; message: string }
  | { action: 'none' };

/** What to do after a turn in the goal's chat finishes. */
export function nextGoalStep(goal: GoalState | null, reply: GoalReply | null, now = Date.now()): GoalStep {
  if (!goal || goal.status !== 'active' || !reply || reply.id === goal.lastHandledId) return { action: 'none' };
  const g: GoalState = { ...goal, lastHandledId: reply.id, turns: goal.turns + 1 };
  const finish = (status: GoalStatus, note: string): GoalStep => ({
    action: 'finish',
    goal: { ...g, status, note },
    message: `Goal ${status === 'done' ? 'met' : status}: ${note}`,
  });

  if (reply.aborted) return finish('stopped', 'the turn was stopped, so the goal is paused. Send /goal resume to go on.');
  const blocked = BLOCKED_RE.exec(reply.content);
  if (blocked) return finish('blocked', markerNote(blocked[2]) || 'Otto needs your input.');
  const done = DONE_RE.exec(reply.content);
  let extra = '';
  if (done) {
    if (!UNTESTED_RE.test(reply.content)) return finish('done', markerNote(done[2]) || 'Otto checked it.');
    extra = 'You wrote GOAL: DONE, but the code changed after its last test run. Run and test the final version first.';
  }
  g.idleTurns = reply.toolCalls === 0 ? g.idleTurns + 1 : 0;
  if (g.idleTurns >= 3) return finish('stalled', 'three turns in a row without doing any work, so it stopped. Give it a hint, then /goal resume.');
  if (g.turns >= g.maxTurns) return finish('limit', `reached the ${g.maxTurns}-turn limit. Send /goal resume to give it more turns.`);
  if (now - g.startedAt >= g.maxMs) return finish('limit', `reached the ${Math.round(g.maxMs / 60000)}-minute limit. Send /goal resume to go on.`);
  if (!extra && g.idleTurns > 0) extra = 'Your last turn did no work. Use a tool now.';
  return { action: 'continue', goal: { ...g, note: `turn ${g.turns}/${g.maxTurns}` }, prompt: goalContinuePrompt(g, extra) };
}

/** A paused or finished goal picks up again with a fresh turn and time budget. */
export function resumeGoal(goal: GoalState, now = Date.now()): GoalState {
  return { ...goal, status: 'active', startedAt: now, turns: 0, idleTurns: 0, note: undefined };
}

export function goalStatusLine(goal: GoalState | null, now = Date.now()): string {
  if (!goal) return 'No goal set. Use /goal <what you want done> to start one.';
  const mins = Math.round((now - goal.startedAt) / 60000);
  const state =
    goal.status === 'active' ? `working (turn ${goal.turns}/${goal.maxTurns}, ${mins} min)` : goal.status === 'done' ? 'met' : goal.status;
  return `Goal: ${goal.text}\nStatus: ${state}${goal.note && goal.status !== 'active' ? ` — ${goal.note}` : ''}\n/goal stop to stop · /goal resume to go on · /goal <new goal> to replace it`;
}

export type GoalCommand = { kind: 'status' } | { kind: 'stop' } | { kind: 'resume' } | { kind: 'set'; text: string };

export function parseGoalArgs(args: string): GoalCommand {
  const a = args.trim();
  if (!a || /^(status|show)$/i.test(a)) return { kind: 'status' };
  if (/^(stop|clear|cancel|off|pause)$/i.test(a)) return { kind: 'stop' };
  if (/^(resume|continue|go|on)$/i.test(a)) return { kind: 'resume' };
  return { kind: 'set', text: a };
}
