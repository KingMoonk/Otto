import { describe, it, expect } from 'vitest';
import { describeWork, reactToToolResult, latestRunningTool } from '../src/lib/spiderWorkAwareness';

describe('work-aware spider', () => {
  it('prefers the exact file and line from awareness', () => {
    const f = describeWork(
      { active: true, action: 'editing', relativePath: 'src/app/main.ts', startLine: 42, label: '', timestamp: 0 },
      { name: 'read_file', arguments: { path: 'other.ts' }, status: 'running' },
    )!;
    expect(f).toMatchObject({ kind: 'edit', file: 'src/app/main.ts', line: 42, caption: 'editing main.ts:42' });
  });

  it('falls back to the running tool', () => {
    expect(describeWork(null, { name: 'run_tests', arguments: {}, status: 'running' })).toMatchObject({ kind: 'shell', caption: 'running tests…' });
    expect(describeWork(null, { name: 'search_files', arguments: { query: 'foo' }, status: 'running' })?.caption).toBe('searching "foo"');
    expect(describeWork(null, { name: 'read_file', arguments: { path: 'a.ts' }, status: 'completed' })).toBeNull();
  });

  it('reacts to results', () => {
    expect(reactToToolResult({ name: 'run_tests', status: 'completed', result: 'Test command: npm test (exit 0)\nTests 12 passed (12)', arguments: {} })).toMatchObject({ emotion: 'happy', hop: true });
    expect(reactToToolResult({ name: 'run_tests', status: 'completed', result: 'Test command: npm test (exit 1)\nTests 2 failed | 10 passed', arguments: {} })).toMatchObject({ emotion: 'startled' });
    expect(reactToToolResult({ name: 'run_shell', status: 'completed', result: 'Exit code: 1\nFAIL src/x.test.ts', arguments: { command: 'npx vitest run' } })?.caption).toBe('tests failing');
    // Node's own summary has no word like "failed": this used to be cheered as a pass.
    expect(reactToToolResult({ name: 'run_shell', status: 'completed', result: 'Exit code: 1\n# tests 3\n# pass 1\n# fail 2', arguments: { command: 'node --test' } })?.caption).toBe('tests failing');
    expect(reactToToolResult({ name: 'run_shell', status: 'completed', result: 'Exit code: 0\n# pass 1\n\n[HINT] This ran NO tests: src/a.mjs has none', arguments: { command: 'node --test src/a.mjs' } })).toBeNull();
    expect(reactToToolResult({ name: 'edit_file', status: 'completed', result: 'ok', arguments: { path: 'src/a.ts' } })).toMatchObject({ emotion: 'smug', caption: 'saved a.ts' });
    expect(reactToToolResult({ name: 'read_file', status: 'completed', result: 'x', arguments: {} })).toBeNull();
    expect(reactToToolResult({ name: 'web_fetch', status: 'error', result: 'x', arguments: {} })?.emotion).toBe('startled');
  });

  it('finds the newest running call', () => {
    expect(latestRunningTool([{ status: 'running', n: 1 }, { status: 'completed', n: 2 }, { status: 'running', n: 3 }] as never[])).toMatchObject({ n: 3 });
    expect(latestRunningTool([])).toBeNull();
  });
});
