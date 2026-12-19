import { describe, it, expect } from 'vitest';
import type { ChatSession } from '../shared/types';
import { buildSessionTree, flattenSessionTree, removeSessionKeepChildren, sessionContextFor, buildReportForParent } from '../shared/sessionTree';
import { withSessionsPane, getLayoutPreset } from '../shared/defaults';

const mk = (id: string, extra: Partial<ChatSession> = {}, msgs: [string, string][] = []): ChatSession => ({
  id,
  title: id.toUpperCase(),
  createdAt: Number(id.replace(/\D/g, '')) || 1,
  updatedAt: 1,
  model: 'm',
  messages: msgs.map(([role, content], i) => ({ id: `${id}-${i}`, role: role as 'user', content, timestamp: i })),
  ...extra,
});

describe('nested sessions', () => {
  const sessions = [
    mk('a1', {}, [['user', 'build it'], ['assistant', 'Plan: three parts']]),
    mk('b2', { parentId: 'a1', brief: 'write the parser' }, [['assistant', 'Parser done in src/p.ts']]),
    mk('c3', { parentId: 'b2' }),
    mk('d4', { parentId: 'missing' }),
  ];

  it('builds a tree, orphans become roots, collapse hides children', () => {
    const tree = buildSessionTree(sessions);
    expect(tree.map((n) => n.session.id)).toEqual(['a1', 'd4']);
    expect(flattenSessionTree(tree).map((n) => [n.session.id, n.depth])).toEqual([['a1', 0], ['b2', 1], ['c3', 2], ['d4', 0]]);
    expect(flattenSessionTree(tree, new Set(['a1'])).map((n) => n.session.id)).toEqual(['a1', 'd4']);
  });

  it('survives a parent loop', () => {
    const loop = [mk('x1', { parentId: 'y2' }), mk('y2', { parentId: 'x1' })];
    expect(flattenSessionTree(buildSessionTree(loop)).length).toBeLessThanOrEqual(2);
  });

  it('deleting keeps sub-sessions by moving them up', () => {
    const left = removeSessionKeepChildren(sessions, 'b2');
    expect(left.find((s) => s.id === 'c3')?.parentId).toBe('a1');
  });

  it('gives each side of the tree a note about the other', () => {
    const child = sessionContextFor(sessions, 'b2');
    expect(child).toContain('sub-session of "A1"');
    expect(child).toContain('write the parser');
    expect(child).toContain('Plan: three parts');
    expect(child).toContain('[SUB-SESSIONS]'); // b2 also has c3
    const parent = sessionContextFor(sessions, 'a1');
    expect(parent).toContain('"B2" (in progress): Parser done');
    expect(sessionContextFor(sessions, 'd4')).toBe('');
    expect(buildReportForParent(sessions[1])).toContain('Parser done in src/p.ts');
  });

  it('adds the Sessions pane once', () => {
    const preset = getLayoutPreset('companion');
    expect(withSessionsPane(preset)).toBe(preset);
    expect(JSON.stringify(preset)).toContain('"sessions"');
  });
});
