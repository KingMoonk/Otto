import type { ChatMessage } from './types';

/** How many times in a row the app continues an unfinished turn on its own. */
export const AUTO_CONTINUE_LIMIT = 2;
/** What Continue (by hand or automatic) sends. */
export const CONTINUE_PROMPT = 'continue';

/**
 * Whether to continue a reply that stopped at the step limit without asking: only when that turn
 * was still making progress (changing files, running Ottobots), not more than the limit in a row,
 * and never while a /goal drives the turns itself.
 */
export function shouldAutoContinue(msg: ChatMessage, autoContinuesSoFar: number, goalActive: boolean): boolean {
  return Boolean(msg.unfinished?.progressed) && !goalActive && autoContinuesSoFar < AUTO_CONTINUE_LIMIT;
}
