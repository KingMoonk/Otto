import { describe, expect, it } from 'vitest';
import {
  chainAddAnswer,
  chainAddThinking,
  chainAddTool,
  chainCloseThinking,
  parseSearchResults,
  resolveChain,
  summarizeChain,
  toolSubject,
  type AgentChainStep,
} from '../shared/agentChain';
import type { ToolCallRecord } from '../shared/types';

const tool = (id: string, name: string, args: Record<string, unknown> = {}): ToolCallRecord => ({
  id,
  name,
  arguments: args,
  status: 'completed',
});

describe('agent work chain', () => {
  it('keeps thinking and tool calls in the order they happened', () => {
    let c: AgentChainStep[] = [];
    c = chainAddThinking(c, 'Let me ', 1);
    c = chainAddThinking(c, 'look.', 2);
    c = chainAddTool(c, 't1', 3);
    c = chainAddTool(c, 't1', 4); // status update keeps its place
    c = chainAddThinking(c, 'Now edit.', 5);
    c = chainAddTool(c, 't2', 6);
    c = chainCloseThinking(c, 7);
    expect(c.map((s) => (s.kind === 'tool' ? s.id : s.text))).toEqual(['Let me look.', 't1', 'Now edit.', 't2']);
    expect(c[0]).toMatchObject({ startedAt: 1, endedAt: 3 });
    expect(c[2]).toMatchObject({ startedAt: 5, endedAt: 6 });
  });

  it('ends the thinking when the answer begins, not when it is written', () => {
    let c = chainAddThinking([], 'Hm.', 1);
    c = chainAddAnswer(c, '\n\n', 2);
    expect(c[0]).not.toHaveProperty('endedAt');
    c = chainAddAnswer(c, 'The file', 3);
    c = chainAddAnswer(c, ' is fine.', 90);
    expect(chainCloseThinking(c, 99)).toEqual([{ kind: 'thinking', text: 'Hm.', startedAt: 1, endedAt: 3 }]);
    expect(chainAddThinking(c, 'Wait.', 100)).toHaveLength(2);
  });

  it('builds a chain for older messages and adds calls missing from a recorded chain', () => {
    const calls = [tool('a', 'read_file'), tool('b', 'edit_file')];
    expect(resolveChain(undefined, 'hmm', calls).map((s) => s.kind)).toEqual(['thinking', 'tool', 'tool']);
    expect(resolveChain([{ kind: 'tool', id: 'a' }], undefined, calls)).toEqual([
      { kind: 'tool', id: 'a' },
      { kind: 'tool', id: 'b' },
    ]);
    expect(resolveChain(undefined, '  ', [])).toEqual([]);
  });

  it('summarizes the work in plain words', () => {
    const calls = [tool('a', 'read_file'), tool('b', 'read_file'), tool('c', 'web_search'), tool('d', 'edit_file')];
    const steps: AgentChainStep[] = [{ kind: 'thinking', text: 'x' }, ...calls.map((t) => ({ kind: 'tool' as const, id: t.id }))];
    expect(summarizeChain(steps, calls)).toEqual(['Thought', '2 reads', '1 web lookup', '1 edit']);
  });

  it('names what a call worked on', () => {
    expect(toolSubject(tool('a', 'read_file', { path: 'src/app.tsx' }))).toBe('src/app.tsx');
    expect(toolSubject(tool('a', 'run_shell', { command: 'npm   test' }))).toBe('npm test');
    expect(toolSubject(tool('a', 'multi_read_files', { paths: ['a', 'b'] }))).toBe('a, b');
  });

  it('parses web search results', () => {
    const text = '1. First result\n   URL: https://a.example/x\n   Snippet one\n\n2. Second\n   URL: https://b.example\n   ';
    expect(parseSearchResults(text)).toEqual([
      { title: 'First result', url: 'https://a.example/x', snippet: 'Snippet one' },
      { title: 'Second', url: 'https://b.example', snippet: '' },
    ]);
  });
});

describe('parseTaskItems', () => {
  it('reads strings, done flags and status names', async () => {
    const { parseTaskItems } = await import('../shared/agentChain');
    expect(
      parseTaskItems(['Read app.ts', { label: 'Edit', done: true }, { content: 'Test', status: 'in-progress' }, { step: 'Ship', status: 'completed' }, {}])
    ).toEqual([
      { label: 'Read app.ts', status: 'pending' },
      { label: 'Edit', status: 'done' },
      { label: 'Test', status: 'in_progress' },
      { label: 'Ship', status: 'done' },
    ]);
    expect(parseTaskItems('nope')).toEqual([]);
  });
});
