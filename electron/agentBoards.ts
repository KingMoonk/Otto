import fs from 'node:fs';
import path from 'node:path';
import type { AgentBoard, AgentBoardPost, ChatImageAttachment } from '../shared/types';

/** The lead agent's fixed id on boards and in direct messages. */
export const LEAD_AGENT_ID = 'otto';
/** The person using the app, when they post or join. */
export const USER_AGENT_ID = 'user';

const MAX_BOARDS = 40;
const MAX_POSTS_PER_BOARD = 200;
/** Images are heavy: only the newest posts on a board keep them on disk. */
const POSTS_KEEPING_IMAGES = 30;

/** "#Front End!" -> "front-end". Empty when nothing usable is left. */
export function normalizeBoardName(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/^#+/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
}

export interface MentionCandidate {
  id: string;
  name: string;
}

/**
 * Ids of the candidates a post @mentions, by id or by name (case-insensitive).
 * "@all" / "@everyone" mentions every candidate.
 */
export function extractMentions(text: string, candidates: MentionCandidate[]): string[] {
  const tokens = new Set(
    [...String(text || '').matchAll(/@([A-Za-z0-9][\w.-]*)/g)].map((m) => m[1].toLowerCase().replace(/[.-]+$/, ''))
  );
  if (tokens.size === 0) return [];
  if (tokens.has('all') || tokens.has('everyone')) return candidates.map((c) => c.id);
  const out: string[] = [];
  for (const c of candidates) {
    if (tokens.has(c.id.toLowerCase()) || tokens.has(c.name.toLowerCase())) out.push(c.id);
  }
  return out;
}

export interface BoardDigest {
  text: string;
  images: ChatImageAttachment[];
  count: number;
}

/** One post as a single line an agent reads in its context. */
export function formatPostLine(post: AgentBoardPost): string {
  const extras = [
    post.images?.length ? `+${post.images.length} image(s)` : '',
    post.files?.length ? `files: ${post.files.map((f) => f.path).join(', ')}` : '',
  ]
    .filter(Boolean)
    .join('; ');
  return `${post.authorName} [${post.authorId}]: ${post.text}${extras ? ` (${extras})` : ''}`;
}

/** Shared message boards that agents (Otto, Ottobots) and the user join, post to and leave. */
export class BoardStore {
  private boards: AgentBoard[] = [];
  private filePath: string;
  private lastTs = 0;

  constructor(dataDir: string, private onChange?: (boards: AgentBoard[]) => void) {
    this.filePath = path.join(dataDir, 'boards.json');
    this.load();
  }

  /** Strictly monotonic timestamp so rapid same-ms join/post events never tie and drop unread posts. */
  private nextTimestamp(): number {
    const now = Date.now();
    this.lastTs = now > this.lastTs ? now : this.lastTs + 1;
    return this.lastTs;
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as { boards?: AgentBoard[] };
      this.boards = Array.isArray(parsed.boards) ? parsed.boards : [];
      for (const b of this.boards) {
        for (const p of b.posts) if (p.timestamp > this.lastTs) this.lastTs = p.timestamp;
        for (const m of b.members) if (m.lastReadAt > this.lastTs) this.lastTs = m.lastReadAt;
      }
    } catch {
      this.boards = [];
    }
  }

  private save(): void {
    for (const b of this.boards) {
      if (b.posts.length > MAX_POSTS_PER_BOARD) b.posts = b.posts.slice(-MAX_POSTS_PER_BOARD);
      const cut = b.posts.length - POSTS_KEEPING_IMAGES;
      for (let i = 0; i < cut; i++) if (b.posts[i].images) delete b.posts[i].images;
    }
    try {
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ boards: this.boards }, null, 2), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch {
      // ignore disk errors
    }
    this.onChange?.(this.list());
  }

  list(): AgentBoard[] {
    return this.boards.map((b) => ({ ...b, members: b.members.map((m) => ({ ...m })), posts: [...b.posts] }));
  }

  get(idOrName: string): AgentBoard | undefined {
    const q = String(idOrName || '').trim();
    if (!q) return undefined;
    const norm = normalizeBoardName(q);
    return this.boards.find((b) => b.id === q || b.name === norm);
  }

  create(params: { name: string; topic?: string; createdBy: string }): { board?: AgentBoard; error?: string } {
    const name = normalizeBoardName(params.name);
    if (!name) return { error: 'A board needs a name (letters or numbers).' };
    const existing = this.get(name);
    if (existing) return { board: existing };
    if (this.boards.length >= MAX_BOARDS) return { error: `There are already ${MAX_BOARDS} boards; delete one first.` };
    const board: AgentBoard = {
      id: `board-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      name,
      topic: String(params.topic || '').trim().slice(0, 200),
      createdBy: params.createdBy,
      createdAt: Date.now(),
      members: [],
      posts: [],
    };
    this.boards.push(board);
    this.save();
    return { board };
  }

  delete(idOrName: string): boolean {
    const b = this.get(idOrName);
    if (!b) return false;
    this.boards = this.boards.filter((x) => x.id !== b.id);
    this.save();
    return true;
  }

  isMember(board: AgentBoard, agentId: string): boolean {
    return board.members.some((m) => m.agentId === agentId);
  }

  /** Joins (idempotent). A new member starts with the board's history marked read. */
  join(idOrName: string, agentId: string, name: string): { board?: AgentBoard; error?: string; already?: boolean } {
    const b = this.get(idOrName);
    if (!b) return { error: `No board "${idOrName}".` };
    if (this.isMember(b, agentId)) return { board: b, already: true };
    const now = this.nextTimestamp();
    b.members.push({ agentId, name, joinedAt: now, lastReadAt: now });
    this.save();
    return { board: b };
  }

  /** Leaves (retires from) a board. */
  leave(idOrName: string, agentId: string): { board?: AgentBoard; error?: string } {
    const b = this.get(idOrName);
    if (!b) return { error: `No board "${idOrName}".` };
    if (!this.isMember(b, agentId)) return { error: `${agentId} is not on #${b.name}.` };
    b.members = b.members.filter((m) => m.agentId !== agentId);
    this.save();
    return { board: b };
  }

  /** Removes an agent from every board (when it is deleted). */
  leaveAll(agentId: string): void {
    let changed = false;
    for (const b of this.boards) {
      const before = b.members.length;
      b.members = b.members.filter((m) => m.agentId !== agentId);
      if (b.members.length !== before) changed = true;
    }
    if (changed) this.save();
  }

  post(params: {
    board: string;
    authorId: string;
    authorName: string;
    text: string;
    images?: ChatImageAttachment[];
    files?: { path: string; name: string }[];
  }): { post?: AgentBoardPost; board?: AgentBoard; error?: string } {
    const b = this.get(params.board);
    if (!b) return { error: `No board "${params.board}".` };
    const text = String(params.text || '').trim().slice(0, 4000);
    if (!text && !params.images?.length && !params.files?.length) return { error: 'Nothing to post.' };
    const now = this.nextTimestamp();
    const post: AgentBoardPost = {
      id: `post-${now.toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      boardId: b.id,
      authorId: params.authorId,
      authorName: params.authorName,
      text,
      ...(params.images?.length ? { images: params.images.slice(0, 4) } : {}),
      ...(params.files?.length ? { files: params.files.slice(0, 6) } : {}),
      timestamp: now,
    };
    b.posts.push(post);
    // Authors have read everything up to their own post.
    const me = b.members.find((m) => m.agentId === params.authorId);
    if (me) me.lastReadAt = now;
    this.save();
    return { post, board: b };
  }

  /** The newest posts on a board (oldest first). Marks them read for `agentId` when it is a member. */
  read(idOrName: string, agentId: string, limit = 15): { board?: AgentBoard; posts: AgentBoardPost[]; error?: string } {
    const b = this.get(idOrName);
    if (!b) return { posts: [], error: `No board "${idOrName}".` };
    const posts = b.posts.slice(-Math.max(1, Math.min(50, limit)));
    const me = b.members.find((m) => m.agentId === agentId);
    if (me && posts.length) {
      me.lastReadAt = Math.max(me.lastReadAt, posts[posts.length - 1].timestamp);
      this.save();
    }
    return { board: b, posts };
  }

  /** Unread posts (by others) on every board `agentId` is on, as one context block. Marks them read. */
  takeUnreadDigest(agentId: string, maxPosts = 12): BoardDigest {
    const lines: string[] = [];
    const images: ChatImageAttachment[] = [];
    let count = 0;
    let changed = false;
    for (const b of this.boards) {
      const me = b.members.find((m) => m.agentId === agentId);
      if (!me) continue;
      const unread = b.posts.filter((p) => p.timestamp > me.lastReadAt && p.authorId !== agentId);
      if (unread.length === 0) continue;
      const shown = unread.slice(-Math.max(1, maxPosts - count));
      lines.push(`#${b.name}${b.topic ? ` (${b.topic})` : ''}${unread.length > shown.length ? ` — ${unread.length - shown.length} older unread skipped` : ''}:`);
      for (const p of shown) {
        lines.push(`  • ${formatPostLine(p)}`);
        for (const img of p.images || []) if (images.length < 3) images.push(img);
      }
      count += shown.length;
      me.lastReadAt = b.posts[b.posts.length - 1].timestamp;
      changed = true;
      if (count >= maxPosts) break;
    }
    if (changed) this.save();
    if (count === 0) return { text: '', images: [], count: 0 };
    return {
      text: `[MESSAGE BOARDS — ${count} new post(s) on boards you are on. Reply with message_board(action="post") only if you have something useful to add.]\n${lines.join('\n')}`,
      images,
      count,
    };
  }

  /** Boards an agent is on, as "#a, #b" (or ''). */
  membershipOf(agentId: string): string {
    return this.boards
      .filter((b) => this.isMember(b, agentId))
      .map((b) => `#${b.name}`)
      .join(', ');
  }
}
