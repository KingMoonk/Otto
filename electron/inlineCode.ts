/**
 * Spots code passed straight to an interpreter (`python -c`, `node -e`, `... | python -`, an encoded
 * PowerShell command), so the user can choose to be asked first. This is a confirmation aid, not a security
 * boundary: a program can still be written to a file and run from there.
 */
interface Interpreter {
  name: RegExp;
  /** Options that carry code, e.g. `-c`. */
  code: RegExp;
  /** Options followed by a separate value, which must not be mistaken for the script name. */
  takesValue?: RegExp;
  /** Options after which the rest belongs to a module or script. */
  stops?: RegExp;
  /** Subcommands that carry code (`deno eval`). */
  subcommand?: RegExp;
  /** Runs code from stdin when it gets no script name. */
  stdin?: boolean;
}

const INTERPRETERS: Interpreter[] = [
  { name: /^(python[\d.]*w?|pythonw|pypy[\d.]*|py)$/i, code: /^-[a-bd-ln-z]*c/i, takesValue: /^-[WX]$/, stops: /^-[a-z]*m/i, stdin: true },
  { name: /^(node|nodejs|bun)$/i, code: /^(-[ep]|-pe|--eval|--print)(=|$)/, takesValue: /^(-r|--require|--import|--loader|-C)$/, stdin: true },
  { name: /^deno$/i, code: /^$/, subcommand: /^eval$/i },
  { name: /^(perl|ruby)$/i, code: /^-[a-z0-9]*e/i, takesValue: /^-[Ir]$/, stdin: true },
  { name: /^php$/i, code: /^(-r|--run)$/, takesValue: /^-[dc]$/, stdin: true },
  { name: /^(powershell|pwsh)$/i, code: /^[-/](e|ec|en[a-z]*)$/i, takesValue: /^[-/](ex[a-z]*|ep|version|windowstyle|w)$/i, stops: /^[-/](c|command|f|file)$/i },
];

function tokenize(segment: string): string[] {
  return [...segment.matchAll(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g)].map((m) => m[0].replace(/["']/g, ''));
}

/** Splits on `|`, `||`, `&&`, `;`, `&` and new lines outside quotes; `piped` marks the target of a pipe. */
function splitCommands(command: string): { text: string; piped: boolean }[] {
  const out: { text: string; piped: boolean }[] = [];
  let quote = '';
  let cur = '';
  let piped = false;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote) {
      if (ch === quote) quote = '';
      cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if ('|&;\n(){}'.includes(ch)) {
      const doubled = command[i + 1] === ch;
      out.push({ text: cur, piped });
      piped = ch === '|' && !doubled;
      if (doubled) i++;
      cur = '';
      continue;
    }
    cur += ch;
  }
  out.push({ text: cur, piped });
  return out;
}

function segmentRunsInlineCode(text: string, piped: boolean): boolean {
  const tokens = tokenize(text);
  for (let i = 0; i < tokens.length; i++) {
    const base = tokens[i].split(/[\\/]/).pop()!.replace(/\.exe$/i, '');
    const it = INTERPRETERS.find((x) => x.name.test(base));
    if (!it) continue;
    let sawScript = false;
    for (let j = i + 1; j < tokens.length; j++) {
      const t = tokens[j];
      if (t === '-' || t.startsWith('<')) return Boolean(it.stdin);
      if (it.stops?.test(t)) {
        sawScript = true;
        break;
      }
      if (it.code.test(t)) return true;
      if (it.takesValue?.test(t)) {
        j++;
        continue;
      }
      if (/^[-/]/.test(t) && !/^\/.*\//.test(t)) continue;
      if (it.subcommand?.test(t)) return true;
      sawScript = true;
      break;
    }
    if (piped && it.stdin && !sawScript) return true;
  }
  return false;
}

export function runsInlineCode(command: string): boolean {
  if (/\b(iex|Invoke-Expression)\b/i.test(command)) return true;
  // Code handed to a nested shell (`cmd /c "python -c ..."`) sits inside quotes, so look there too.
  const nested = /\b(cmd|powershell|pwsh|bash|sh|zsh)(\.exe)?\b/i.test(command)
    ? [...command.matchAll(/"([^"]+)"|'([^']+)'/g)].map((m) => m[1] ?? m[2])
    : [];
  return [command, ...nested].some((c) => splitCommands(c).some((s) => segmentRunsInlineCode(s.text, s.piped)));
}
