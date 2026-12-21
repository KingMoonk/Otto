/**
 * Environment for commands the model runs. API keys and tokens in the user's environment are left out,
 * so a wrong or tricked command cannot print them or send them away. The user can allow single names.
 *
 * This only covers the environment. A command can still read files the user can read, so it narrows the
 * risk and does not replace OS-level isolation.
 */
const SECRET_NAME = /(^|_)(SECRETS?|CREDENTIALS?|KEYS?|PASS|PAT)(_|$)|TOKENS?(_|$)|API_?KEY|SECRET(_|$)|PASSWORD|PASSWD|PASSPHRASE|PWD_|_PWD$/i;
/** `scheme://user:password@host`, as in DATABASE_URL. */
const URL_WITH_PASSWORD = /^[a-z][a-z0-9+.-]*:\/\/[^\s/@:]*:[^\s/@]+@/i;
const KNOWN_KEY_VALUE = /^(gh[pousr]_|github_pat_|glpat-|sk-|xox[abeprs]-|AKIA|hf_|npm_)[\w-]{12,}/;

export function isSecretVar(name: string, value: string): boolean {
  // Without its proxy, a PC on a company network has no internet at all.
  if (/_proxy$/i.test(name)) return false;
  return SECRET_NAME.test(name) || URL_WITH_PASSWORD.test(value) || KNOWN_KEY_VALUE.test(value);
}

/** Names hidden from the model's commands, given the names the user allows. Case is ignored, as Windows does. */
export function hiddenVars(allowed: string[] = [], source: NodeJS.ProcessEnv = process.env): string[] {
  const ok = new Set(allowed.map((n) => n.trim().toUpperCase()));
  return Object.entries(source)
    .filter(([name, value]) => value && !ok.has(name.toUpperCase()) && isSecretVar(name, value))
    .map(([name]) => name);
}

export function withoutSecrets(env: NodeJS.ProcessEnv, allowed: string[] = []): NodeJS.ProcessEnv {
  const out = { ...env };
  for (const name of hiddenVars(allowed, env)) delete out[name];
  return out;
}

/** Tells the model (and through it the user) why a key that is set on this PC looks missing. */
export function hiddenVarHint(text: string, allowed: string[] = [], source: NodeJS.ProcessEnv = process.env): string {
  const upper = text.toUpperCase();
  const hit = hiddenVars(allowed, source).filter((n) => new RegExp(`(^|[^A-Z0-9_])${n.toUpperCase().replace(/[^A-Z0-9_]/g, '\\$&')}([^A-Z0-9_]|$)`).test(upper));
  if (hit.length === 0) return '';
  return `${hit.join(', ')} ${hit.length > 1 ? 'are' : 'is'} set on this PC, but Otto hides secrets from commands. If this command needs ${hit.length > 1 ? 'them' : 'it'}, ask the user to add the name under Permissions > "Secrets commands may use". Do not ask for the value.`;
}
