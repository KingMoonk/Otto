import fs from 'node:fs';
import path from 'node:path';
import { HAS_CHECKS, isCodeFile, isTestFile } from './finishChecks';

/**
 * "Check everything that was asked before saying it is done", enforced. In the benchmark 13 of 16 false
 * "done" claims came from models that only ran the tests already there, while the request named cases
 * those tests do not cover. The request is split into its requirements without asking a model.
 */

const VERBS = 'fix|implement|add|create|write|refactor|update|change|make|build|find|locate|investigate';
/** How to work or where to look, not what the result must do. */
const NOT_A_REQUIREMENT = new RegExp(
  [
    '^(please\\s+)?(run|verify|check|test|confirm|make sure)\\b[^,]*(`|\\btests?\\b|\\bpasses\\b|\\bworks?\\b)',
    '\\bverify (it |this |them )?(with|by|using)\\b',
    '\\b(existing|all) tests\\b',
    '^(do not|don\'t|never) (modify|change|edit|touch)\\b',
    '^(in|for) (this|the|my|our)\\b[^`]*$',
    '^(find|locate|look at|inspect|open|read)\\b[^`]*$',
    '\\b(has|have|contains?) (\\w+ )?(bugs?|problems?|issues?)$',
    // "Fix the bugs in src/lru.mjs" says where; what follows says what.
    `^(${VERBS})\\b( all| both)?( the| these)?( \\w+)? (bugs?|issues?|problems?|errors?|code)\\b[^,]*$`,
  ].join('|'),
  'i'
);

/** Cuts at sentence ends, semicolons, commas and "(2)", but not inside brackets, quotes or code. */
function clausesOf(prompt: string): string[] {
  const text = prompt
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\n\s*(?:[-*\u2022]|\d{1,2}[.)])\s+|\n\s*\n/g, '; ')
    .replace(/\s+/g, ' ')
    .replace(/\((\d{1,2})\)\s/g, '; ');
  const out: string[] = [];
  let cur = '';
  let depth = 0;
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1] ?? ' ';
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '`' || (ch === '"' && text.indexOf('"', i + 1) > 0)) quote = ch;
    else if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) depth = Math.max(0, depth - 1);
    else if (depth === 0 && (ch === ';' || (',.:!?'.includes(ch) && next === ' '))) {
      out.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  out.push(cur);
  return out;
}

const MAX_REQUIREMENTS = 10;
const MAX_LENGTH = 280;

/** What the request says the result must do, in its own words. */
export function extractRequirements(prompt: string): string[] {
  const out: string[] = [];
  let continues = false;
  for (const raw of clausesOf(prompt)) {
    const said = raw.trim();
    if (!said) continue;
    const clause = said.replace(/^(and|then|also|but|plus)\s+/i, '');
    // "clones objects, arrays, Map, Set": the rest of a list belongs to what came before it.
    if (clause.split(' ').length < 3) {
      if (continues) out[out.length - 1] += `, ${said}`;
      continue;
    }
    continues = !NOT_A_REQUIREMENT.test(clause);
    if (continues) out.push(clause);
  }
  return out.slice(0, MAX_REQUIREMENTS).map((r) => (r.length > MAX_LENGTH ? `${r.slice(0, MAX_LENGTH - 3)}...` : r));
}

const RUNS_JS = /^(node|bun|deno|tsx|ts-node)$/;
const RUNS_CODE = /^(node|bun|deno|tsx|ts-node|python3?|py|ruby|php|perl|go|vitest|jest|pytest|mocha|npx|npm)$/;

/** Code given on the command line, or a script the model wrote this turn: a check of its own, not the stock tests. */
export function isOwnCheck(command: string, changed: string[]): boolean {
  const names = changed.filter(isCodeFile).map((f) => (f.split('/').pop() || f).toLowerCase());
  return command.split(/[;&|\n]+/).some((part) => {
    const [first = '', ...args] = part.trim().split(/\s+/);
    const program = (first.replace(/["']/g, '').split(/[\\/]/).pop() || '').toLowerCase().replace(/\.exe$/, '');
    if (!RUNS_CODE.test(program)) return false;
    if (args.length === 0 || args.at(-1) === '-') return RUNS_JS.test(program) || program.startsWith('py'); // code piped in
    const inline = RUNS_JS.test(program) ? /^(-e|-p|-pe|--eval|--print|eval)$/ : /^(python3?|py|ruby|php|perl)$/.test(program) ? /^-[cer]$/ : null;
    if (inline && args.some((a) => inline.test(a))) return true;
    return args.some((a) => names.includes((a.replace(/["']/g, '').split(/[\\/]/).pop() || '').toLowerCase()));
  });
}

/** `node src/x.mjs` that printed nothing and asserts nothing only shows that the file loads. */
export function onlyLoaded(command: string, result: string, changed: string[], root: string): boolean {
  if (!/^Exit code: 0\s+\(no output\)/.test(result) || HAS_CHECKS.test(command)) return false;
  return !changed.some((f) => {
    if (!isCodeFile(f) || !command.toLowerCase().includes((f.split('/').pop() || f).toLowerCase())) return false;
    try {
      return isTestFile(f) || HAS_CHECKS.test(fs.readFileSync(path.join(root, f), 'utf8'));
    } catch {
      return false;
    }
  });
}

/**
 * The requirements to ask about, or none: the request is simple, no plain code was changed, the change is
 * to how something looks (a script cannot check that), or the model already checked cases of its own
 * after its last edit.
 */
export function uncheckedRequirements(inp: {
  prompt: string;
  changed: string[];
  lastCodeChange: number;
  lastTestRunAt: number;
  lastOwnCheckAt: number;
}): string[] {
  const code = inp.changed.filter((f) => isCodeFile(f) && !isTestFile(f));
  if (code.length === 0 || inp.changed.some((f) => /\.(html?|css|scss|less|[jt]sx|vue|svelte)$/i.test(f))) return [];
  if (inp.lastOwnCheckAt >= inp.lastCodeChange) return [];
  // New or extended tests, run since the last edit.
  if (inp.changed.some(isTestFile) && inp.lastTestRunAt >= inp.lastCodeChange) return [];
  const found = extractRequirements(inp.prompt);
  return found.length >= 2 ? found : [];
}

/**
 * Asks for printed results, not for tests: asked for tests, a 4B model worked out expected values wrongly,
 * then broke correct code to match them or dismissed a real failure as one more bad test.
 */
export function buildRequirementNudge(requirements: string[]): string {
  return (
    '[HARNESS] Before you finish: the tests that were already there passing does not show that everything asked for works. You have not checked these yourself:\n' +
    `${requirements.map((r, i) => `${i + 1}. ${r}`).join('\n')}\n` +
    'Write one short script that uses the changed code and prints, for each point, the input and what really comes back (or the error). Include every example and edge case the request names. Print only: do not write expected values or assertions into it. ' +
    'Run it once and compare each printed result with the words of the request. Where a result contradicts the request, fix the code and run the script again. Where it matches, leave the code as it is. ' +
    'Delete the script afterwards. Then give your final answer, and say plainly if a point does not work or could not be checked.'
  );
}
