import type { ChatMessage, ChatSession } from './types';

/**
 * Nested chat sessions: any chat can have sub-sessions (an orchestrator hands a sub-task to a
 * child chat). Parent and child each get a short note about the other in the agent's context.
 */
export interface SessionTreeNode {
  session: ChatSession;
  depth: number;
  children: SessionTreeNode[];
}

/** Roots in stored order; children oldest first. Orphans (missing parent) become roots. */
export function buildSessionTree(sessions: ChatSession[]): SessionTreeNode[] {
  const ids = new Set(sessions.map((s) => s.id));
  const kids = new Map<string, ChatSession[]>();
  const roots: ChatSession[] = [];
  for (const s of sessions) {
    if (s.parentId && s.parentId !== s.id && ids.has(s.parentId)) {
      const arr = kids.get(s.parentId) ?? [];
      arr.push(s);
      kids.set(s.parentId, arr);
    } else {
      roots.push(s);
    }
  }
  const seen = new Set<string>();
  const build = (s: ChatSession, depth: number): SessionTreeNode => {
    seen.add(s.id);
    const children = (kids.get(s.id) ?? [])
      .filter((c) => !seen.has(c.id))
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((c) => build(c, depth + 1));
    return { session: s, depth, children };
  };
  return roots.map((r) => build(r, 0));
}

/** Depth-first list, skipping the children of collapsed nodes. */
export function flattenSessionTree(nodes: SessionTreeNode[], collapsed: Set<string> = new Set()): SessionTreeNode[] {
  const out: SessionTreeNode[] = [];
  const walk = (n: SessionTreeNode) => {
    out.push(n);
    if (!collapsed.has(n.session.id)) n.children.forEach(walk);
  };
  nodes.forEach(walk);
  return out;
}

export function childSessions(sessions: ChatSession[], id: string): ChatSession[] {
  return sessions.filter((s) => s.parentId === id).sort((a, b) => a.createdAt - b.createdAt);
}

/** Deleting a chat keeps its sub-sessions: they move up to the deleted chat's parent. */
export function removeSessionKeepChildren(sessions: ChatSession[], id: string): ChatSession[] {
  const gone = sessions.find((s) => s.id === id);
  return sessions
    .filter((s) => s.id !== id)
    .map((s) => (s.parentId === id ? { ...s, parentId: gone?.parentId } : s));
}

function lastAssistant(messages: ChatMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === 'assistant' && m.content.trim() && m.model !== 'Slash command') return m.content.trim();
  }
  return '';
}

function oneLine(s: string, max: number): string {
  const t = s.replace(/```[\s\S]*?```/g, '[code]').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** The agent's note about this chat's place in the tree (empty for a plain chat). */
export function sessionContextFor(sessions: ChatSession[], id: string): string {
  const me = sessions.find((s) => s.id === id);
  if (!me) return '';
  const parts: string[] = [];
  const parent = me.parentId ? sessions.find((s) => s.id === me.parentId) : undefined;
  if (parent) {
    const latest = lastAssistant(parent.messages);
    parts.push(
      [
        `[SUB-SESSION] This chat is a sub-session of "${parent.title}".`,
        me.brief ? `Your task from the parent chat: ${oneLine(me.brief, 400)}` : '',
        latest ? `Parent chat's latest answer: ${oneLine(latest, 300)}` : '',
        'Stay on that task. When done, give a clear final result the user can report back to the parent.',
      ]
        .filter(Boolean)
        .join('\n')
    );
  }
  const kids = childSessions(sessions, id).slice(-5);
  if (kids.length > 0) {
    parts.push(
      [
        '[SUB-SESSIONS] Sub-tasks this chat handed off (the user runs them in separate chats):',
        ...kids.map((k) => {
          const latest = lastAssistant(k.messages);
          const state = k.reportedAt ? 'reported back' : latest ? 'in progress' : 'not started';
          return `- "${k.title}" (${state})${latest ? `: ${oneLine(latest, 160)}` : ''}`;
        }),
      ].join('\n')
    );
  }
  return parts.join('\n\n');
}

/** The note a sub-session posts into its parent when the user reports back. */
export function buildReportForParent(child: ChatSession): string {
  const latest = lastAssistant(child.messages);
  return [
    `**Report from sub-session "${child.title}"**`,
    child.brief ? `Task: ${oneLine(child.brief, 300)}` : '',
    '',
    latest ? latest.slice(0, 4000) : '_No answer yet._',
  ]
    .filter((x, i) => x !== '' || i === 2)
    .join('\n');
}
