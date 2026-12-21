export type IsolationNoticeKind = 'lock-refused' | 'lock-blocked' | 'hidden-secret';

export interface IsolationNotice {
  kind: IsolationNoticeKind;
  summary: string;
  secrets?: string[];
}

const HIDDEN_SECRET_NAMED_RE =
  /([A-Z0-9_]+(?:,\s*[A-Z0-9_]+)*)\s+(?:is|are) set on this PC, but Otto hides secrets/gi;

/**
 * Detects user-actionable command-isolation and hidden-secret signals emitted by backend tool results
 * so the UI can show one concise hint line linking to Permissions (never turning the lock off directly).
 */
export function detectIsolationNotices(
  toolCalls?: { result?: string }[]
): IsolationNotice[] {
  if (!toolCalls || toolCalls.length === 0) return [];

  let lockRefused = false;
  let lockBlocked = false;
  let hiddenSecretFallback = false;
  const hiddenSecrets = new Set<string>();

  for (const tc of toolCalls) {
    const text = tc.result || '';
    if (!text) continue;

    if (text.includes('Otto did not run this:')) {
      lockRefused = true;
    }
    if (text.includes('[HINT] Commands are locked to the project folder')) {
      lockBlocked = true;
    }
    if (/set on this PC, but Otto hides secrets/i.test(text)) {
      let matchedName = false;
      HIDDEN_SECRET_NAMED_RE.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = HIDDEN_SECRET_NAMED_RE.exec(text)) !== null) {
        matchedName = true;
        for (const raw of m[1].split(',')) {
          const name = raw.trim();
          if (name) hiddenSecrets.add(name);
        }
      }
      if (!matchedName) hiddenSecretFallback = true;
    }
  }

  const out: IsolationNotice[] = [];
  if (lockRefused) {
    out.push({
      kind: 'lock-refused',
      summary: 'A command did not run because the project folder lock could not be applied.',
    });
  }
  if (lockBlocked) {
    out.push({
      kind: 'lock-blocked',
      summary: 'A command may have been blocked by the project folder lock.',
    });
  }
  if (hiddenSecrets.size > 0 || hiddenSecretFallback) {
    const list = Array.from(hiddenSecrets);
    out.push({
      kind: 'hidden-secret',
      secrets: list.length > 0 ? list : undefined,
      summary:
        list.length > 0
          ? `Otto hid ${list.join(', ')} from commands.`
          : 'Otto hid an environment secret from commands.',
    });
  }
  return out;
}
