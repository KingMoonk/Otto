import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { testRecordNote } from '../electron/finishChecks';
import { testOutcome } from '../shared/testOutcome';

describe('reading a test run', () => {
  it('goes by the exit code first', () => {
    expect(testOutcome('Exit code: 0\n# tests 3\n# pass 3\n# fail 0')).toBe('passed');
    expect(testOutcome('Exit code: 1\n# tests 3\n# pass 1\n# fail 2')).toBe('failed');
    expect(testOutcome('Test command: npm test (exit 0)\n Tests  12 passed (12)')).toBe('passed');
    expect(testOutcome('Test command: npm test (exit 1)\nboom')).toBe('failed');
  });

  it('sees failures behind a pipe that ends with exit code 0', () => {
    for (const out of ['# fail 2', 'ℹ fail 1', ' Tests  1 failed | 3 passed (4)', 'Tests: 1 failed, 3 passed', '==== 1 failed, 2 passed in 0.10s ====', '  2 failing', 'test result: FAILED. 1 passed; 1 failed', 'not ok 2 - adds'])
      expect(testOutcome(`Exit code: 0\n${out}`), out).toBe('failed');
    expect(testOutcome('Exit code: 0\n✔ locks the account after 3 failed logins (1ms)\nℹ pass 1\nℹ fail 0')).toBe('passed');
  });

  it('does not call it a result when nothing was tested', () => {
    expect(testOutcome('Exit code: 124\n# pass 2')).toBe('unknown');
    expect(testOutcome('Exit code: 0\n# tests 0\n# pass 0\n# fail 0')).toBe('unknown');
    expect(testOutcome('Exit code: 0\nno tests ran in 0.01s')).toBe('unknown');
    expect(testOutcome('run_tests found no test setup here')).toBe('unknown');
  });
});

describe('the note about tests at the end of a turn', () => {
  const dirs: string[] = [];
  const project = (files: Record<string, number>) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-note-'));
    dirs.push(root);
    for (const [rel, at] of Object.entries(files)) {
      const f = path.join(root, rel);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, 'x');
      fs.utimesSync(f, at / 1000, at / 1000);
    }
    return root;
  };
  afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
  const START = 1_700_000_000_000;
  const note = (root: string, lastTestRunAt: number, lastOutcome: 'passed' | 'failed' | 'unknown' = 'passed') =>
    testRecordNote({ root, turnStartedAt: START, lastTestRunAt, lastOutcome });

  it('gives only bad news', () => {
    const root = project({ 'src/a.mjs': START + 5000, 'test/a.test.mjs': START - 9000 });
    expect(note(root, START + 9000)).toBe('');
    expect(note(root, START + 9000, 'failed')).toBe('The last test run failed.');
    expect(note(root, START + 1000)).toBe('The code was changed after the tests last ran.');
    expect(note(root, 0, 'unknown')).toContain('has tests, but they were not run');
  });

  it('says nothing without tests or without changed code', () => {
    expect(note(project({ 'src/a.mjs': START + 5000 }), 0, 'unknown')).toBe('');
    expect(note(project({ 'src/a.mjs': START - 5000, 'test/a.test.mjs': START - 5000, 'notes.md': START + 1 }), 0, 'unknown')).toBe('');
  });
});
