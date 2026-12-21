import { describe, expect, it } from 'vitest';
import { runsInlineCode } from '../electron/inlineCode';
import { SafetyEngine } from '../electron/safety';
import type { AppStore } from '../electron/store';
import { buildSafetyPreset, createDefaultConfig } from '../shared/defaults';
import { keepUserSafetyChoices } from '../shared/safetyPresets';

describe('runsInlineCode', () => {
  it.each([
    'python -c "print(1)"', 'python3 -Ic "print(1)"', 'py -3 -c "print(1)"', 'python -W ignore -c "x"',
    '& "C:\\Program Files\\Python\\python.exe" -c "x"', '.venv\\Scripts\\python.exe -c x', 'node -e "1"', 'node --eval="1"',
    'node -pe 1', 'node -r ./a.js -e 1', 'deno eval "1"', 'perl -ne "print"', 'ruby -e "1"', 'php -r "1;"',
    'cd app && python -c "x"', 'echo "print(1)" | python', 'cat a.py | python -', 'cmd /c "python -c x"',
    'powershell -NoProfile -enc AAAA', 'iex $code', 'if ($?) { python -c "x" }',
  ])('spots %s', (c) => expect(runsInlineCode(c)).toBe(true));

  it.each([
    'python app.py', 'python app.py -c config.toml', 'python -m pytest -c setup.cfg', 'py -3.13 -m venv .venv', 'python --version',
    'node server.js -e prod', 'node --test tests/a.test.mjs', 'npm run build', 'git commit -m "fix python -c handling"', 'echo hi | python app.py',
    'powershell -ExecutionPolicy Bypass -File a.ps1', 'npx eslint -c x.json', 'php -c php.ini a.php', 'grep -e node file.txt',
  ])('leaves %s alone', (c) => expect(runsInlineCode(c)).toBe(false));
});

describe('the one-line code setting', () => {
  const engine = new SafetyEngine({ appendAudit: () => {} } as unknown as AppStore);
  const evaluate = (command: string, safety: object) => {
    const cfg = createDefaultConfig('C:/w');
    return engine.evaluateTool({ ...cfg, safety: { ...cfg.safety, ...safety } }, 'run_shell', { command });
  };

  it('is on by default', () => {
    expect(evaluate('python -c "print(1)"', {}).decision).toBe('allow');
  });

  it('asks when off, even if python commands are always allowed', () => {
    const res = evaluate('python -c "print(1)"', { allowInlineCode: false, alwaysAllowed: ['shell:python'], toolPolicies: { run_shell: 'allow' } });
    expect(res).toMatchObject({ decision: 'ask', forceAsk: true });
    expect(evaluate('python app.py', { allowInlineCode: false }).decision).toBe('allow');
  });

  it('stays off when the preset changes', () => {
    const off = { ...buildSafetyPreset('balanced', 'C:/w'), allowInlineCode: false };
    expect({ ...buildSafetyPreset('autonomous', 'C:/w'), ...keepUserSafetyChoices(off) }.allowInlineCode).toBe(false);
  });
});
