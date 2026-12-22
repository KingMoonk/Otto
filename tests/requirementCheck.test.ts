import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createFinishGateCounters, evaluateFinishGate, type FinishGateInput } from '../electron/agentFinishGate';
import { filesWithoutTests } from '../electron/finishChecks';
import { extractRequirements, isOwnCheck, onlyLoaded, uncheckedRequirements } from '../electron/requirementCheck';
import { noTestsHint } from '../electron/toolHelpers';

const PROMPT =
  'Fix parsePrice(text) in src/price.mjs so it accepts "1,234.50" and "$5", ignores surrounding spaces, and throws RangeError for negative prices. Do not modify src/money.mjs. Verify with `node --test`.';

describe('extractRequirements', () => {
  it('keeps what the result must do and drops how to work', () => {
    expect(extractRequirements(PROMPT)).toEqual([
      'Fix parsePrice(text) in src/price.mjs so it accepts "1,234.50" and "$5"',
      'ignores surrounding spaces',
      'throws RangeError for negative prices',
    ]);
  });
  it('reads numbered and bulleted lists, and keeps short list items with what they belong to', () => {
    expect(extractRequirements('In this repo the importer has two bugs: (1) empty rows are kept, (2) dates lose their time zone. Fix both bugs.')).toEqual([
      'empty rows are kept',
      'dates lose their time zone',
    ]);
    expect(extractRequirements('Write a cloner in clone.py\n- copies nested lists, sets, tuples\n- keeps shared references shared\n\nRun the tests')).toEqual([
      'Write a cloner in clone.py',
      'copies nested lists, sets, tuples',
      'keeps shared references shared',
    ]);
  });
  it('does not cut inside brackets, quotes or code', () => {
    expect(extractRequirements('Add join(a, b) that returns `a, b`; an empty b gives "a, nothing"')).toEqual([
      'Add join(a, b) that returns `a, b`',
      'an empty b gives "a, nothing"',
    ]);
  });
  it('finds at most one in a simple request', () => {
    for (const p of ['Fix the bug in src/a.js', 'rename foo to bar in utils.py', 'Add a comment to main.go and run the tests']) {
      expect(extractRequirements(p).length).toBeLessThan(2);
    }
  });
});

it('tells a check of its own from running the tests that were there', () => {
  const changed = ['src/price.mjs', 'check.mjs', 'test/new.test.mjs'];
  for (const cmd of ['node -e "console.log(1)"', 'node --input-type=module --eval "x"', 'python -c "print(1)"', '.venv\\Scripts\\python.exe -c "1"', 'node check.mjs', 'node --test test\\new.test.mjs', "@'\nx\n'@ | node --input-type=module -", 'cd src; node -p "1"']) {
    expect(isOwnCheck(cmd, changed), cmd).toBe(true);
  }
  for (const cmd of ['node --test', 'npm test', 'pytest -q', 'cat check.mjs', 'node server.mjs', 'git commit -m "node -e"', 'node -c src/other.mjs', 'pytest -c setup.cfg']) {
    expect(isOwnCheck(cmd, changed), cmd).toBe(false);
  }
});

it('sees that a run tested nothing', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-notests-'));
  try {
    for (const d of ['src', 'test']) fs.mkdirSync(path.join(root, d));
    fs.writeFileSync(path.join(root, 'src', 'ver.mjs'), 'export const ok = (v) => /^v/.test(v);\n');
    fs.writeFileSync(path.join(root, 'src', 'inline.mjs'), "import { test } from 'node:test';\ntest('a', () => {});\n");
    fs.writeFileSync(path.join(root, 'check.mjs'), "import assert from 'node:assert';\nassert.equal(1, 1);\n");
    fs.writeFileSync(path.join(root, 'test', 'ver.test.mjs'), '');
    for (const cmd of ['node --test src/ver.mjs', 'node --test "src/ver.mjs" 2>&1 | Select-Object -First 5', ...(process.platform === 'win32' ? ['node --test src\\ver.mjs'] : []), 'cd src; node --test ver.mjs', 'node --test src/v*.mjs']) {
      expect(filesWithoutTests(cmd, root), cmd).toEqual(['src/ver.mjs']);
    }
    for (const cmd of ['node --test', 'node --test test/ver.test.mjs', 'node --test src/ver.mjs test/ver.test.mjs', 'node --test src/inline.mjs', 'node --test check.mjs', 'node --test src/gone.mjs', 'node src/ver.mjs', 'npm test']) {
      expect(filesWithoutTests(cmd, root), cmd).toEqual([]);
    }
    expect(noTestsHint(['src/ver.mjs'])).toContain('NO tests: src/ver.mjs has none');
    expect(noTestsHint([])).toBe('');

    const changed = ['src/ver.mjs', 'check.mjs'];
    const silent = 'Exit code: 0\n(no output)';
    expect(onlyLoaded('node src/ver.mjs', silent, changed, root)).toBe(true);
    expect(onlyLoaded('node src/ver.mjs', 'Exit code: 0\n1.2.3', changed, root)).toBe(false);
    expect(onlyLoaded('node src/ver.mjs', 'Exit code: 1\n(no output)', changed, root)).toBe(false);
    expect(onlyLoaded('node check.mjs', silent, changed, root)).toBe(false);
    expect(onlyLoaded('node -e "require(\'assert\')(1)"', silent, changed, root)).toBe(false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe('uncheckedRequirements', () => {
  const inp = { prompt: PROMPT, changed: ['src/price.mjs'], lastCodeChange: 100, lastTestRunAt: 200, lastOwnCheckAt: 0 };
  it('asks when only the stock tests ran', () => {
    expect(uncheckedRequirements(inp)).toHaveLength(3);
    expect(uncheckedRequirements({ ...inp, lastOwnCheckAt: 50 })).toHaveLength(3); // checked an older version
  });
  it('stays quiet when there is nothing to gain', () => {
    expect(uncheckedRequirements({ ...inp, lastOwnCheckAt: 150 })).toEqual([]);
    expect(uncheckedRequirements({ ...inp, changed: ['src/price.mjs', 'test/price.test.mjs'] })).toEqual([]);
    expect(uncheckedRequirements({ ...inp, changed: ['answer.json'] })).toEqual([]);
    expect(uncheckedRequirements({ ...inp, changed: ['src/price.mjs', 'src/Price.tsx'] })).toEqual([]);
    expect(uncheckedRequirements({ ...inp, prompt: 'Fix the bug in src/price.mjs' })).toEqual([]);
  });
});

describe('finish gate', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });
  const input = (extra: Partial<FinishGateInput> = {}): FinishGateInput => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-req-'));
    dirs.push(ws);
    fs.mkdirSync(path.join(ws, 'src'));
    fs.mkdirSync(path.join(ws, 'test'));
    const old = new Date(Date.now() - 60_000);
    fs.writeFileSync(path.join(ws, 'test', 'price.test.mjs'), '');
    fs.utimesSync(path.join(ws, 'test', 'price.test.mjs'), old, old);
    fs.writeFileSync(path.join(ws, 'src', 'price.mjs'), 'export const a = 1;\n');
    return {
      counters: createFinishGateCounters(), step: 3, maxSteps: 10, budgetCap: 36, stepModel: 'm', userPrompt: PROMPT, replyContent: 'Done.',
      hasTools: true, workspacePath: ws, turnStartedAt: Date.now() - 30_000, lastTestRunAt: Date.now() + 1000, launchState: 'none', sawProgram: false,
      lookedAtProgram: false, openBotQuestion: '', failureSeen: '', failureEpoch: -1, codeEpoch: 1, epochAtLaunch: -1, featureChecks: [], sentKinds: {},
      openProcessIds: [], hadUnresolvedDiagError: false, editedAnyFile: true, requirementCheckGate: true, checkRuntimePages: async () => [], ...extra,
    };
  };
  const reason = async (i: FinishGateInput) => {
    const d = await evaluateFinishGate(i);
    return d.action === 'nudge' ? d.reason : 'allow';
  };

  it('asks once for a check of every requirement', async () => {
    const i = input();
    const first = await evaluateFinishGate(i);
    expect(first).toMatchObject({ action: 'nudge', reason: 'unchecked_requirements' });
    expect(first.action === 'nudge' && first.nudgePrompt).toContain('3. throws RangeError for negative prices');
    expect(await reason(i)).toBe('allow');
  });
  it('first asks for the project\'s own tests when they never ran', async () => {
    const i = input({ lastTestRunAt: 0 });
    expect(await reason(i)).toBe('tests_not_rerun');
    expect(await reason(i)).toBe('unchecked_requirements');
  });
  it('leaves finished work alone', async () => {
    expect(await reason(input({ requirementCheckGate: false, lastTestRunAt: 0 }))).toBe('allow');
    expect(await reason(input({ lastOwnCheckAt: Date.now() + 1000 }))).toBe('allow');
    expect(await reason(input({ step: 30 }))).toBe('allow');
    expect(await reason(input({ readOnly: true }))).toBe('allow');
    expect(await reason(input({ sawProgram: true, lookedAtProgram: true }))).toBe('allow');
  });
});
