import fs from 'node:fs';
import path from 'node:path';
import type { AgentConfig, AgentBoard, ChatImageAttachment } from '../shared/types';
import { BoardStore, extractMentions, formatPostLine, LEAD_AGENT_ID, USER_AGENT_ID, type MentionCandidate } from './agentBoards';
import type { RabbitManager } from './rabbitManager';

/** A reply chain (agent -> agent -> agent ...) stops waking agents after this many hops. */
export const MAX_PEER_HOPS = 3;
/** At most this many agent wake-ups from messages per minute, across all agents. */
const MAX_WAKES_PER_MINUTE = 10;

const IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

export interface LoadedAttachments {
  images: ChatImageAttachment[];
  files: { path: string; name: string }[];
  errors: string[];
}

/**
 * Turns attach paths into images (png/jpg/gif/webp) and file references.
 * Only files inside `roots` (the workspace or an Ottobot's worktree) can be attached.
 */
export function loadAttachments(rawPaths: unknown, roots: string[]): LoadedAttachments {
  const out: LoadedAttachments = { images: [], files: [], errors: [] };
  const list = Array.isArray(rawPaths) ? rawPaths : typeof rawPaths === 'string' && rawPaths ? [rawPaths] : [];
  const cleanRoots = roots.filter(Boolean).map((r) => path.resolve(r));
  for (const raw of list.slice(0, 6)) {
    const p = String(raw || '').trim();
    if (!p) continue;
    const full = path.isAbsolute(p) ? path.normalize(p) : path.resolve(cleanRoots[0] || '.', p);
    const inside = cleanRoots.some((r) => {
      const rel = path.relative(r, full);
      return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
    });
    if (!inside) {
      out.errors.push(`${p}: only files inside the workspace can be attached`);
      continue;
    }
    let stat: fs.Stats;
    try {
      stat = fs.statSync(full);
    } catch {
      out.errors.push(`${p}: not found`);
      continue;
    }
    if (!stat.isFile()) {
      out.errors.push(`${p}: not a file`);
      continue;
    }
    const ext = path.extname(full).toLowerCase();
    const mime = IMAGE_MIME[ext];
    if (mime) {
      if (stat.size > MAX_IMAGE_BYTES) {
        out.errors.push(`${p}: image over 4 MB`);
        continue;
      }
      if (out.images.length >= 4) {
        out.errors.push(`${p}: at most 4 images`);
        continue;
      }
      out.images.push({
        id: `img-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        name: path.basename(full),
        base64: fs.readFileSync(full).toString('base64'),
        mimeType: mime,
      });
    } else {
      out.files.push({ path: full, name: path.basename(full) });
    }
  }
  return out;
}

export interface CommsCaller {
  id: string;
  name: string;
  /** The hop count of the turn that is sending (0 for a turn started by the user or lead). */
  hop: number;
  /** Folders attachments may come from. */
  roots: string[];
  /** Images in the caller's current conversation (for includeRecentMedia). */
  recentMedia: ChatImageAttachment[];
  isLead: boolean;
}

/**
 * Agent-to-agent messaging and message boards. Every agent has an ID: "otto" is the lead,
 * Ottobots keep their rabbit-… id (or name), "user" is the person.
 */
export class AgentComms {
  readonly boards: BoardStore;
  private wakeTimes: number[] = [];
  /** The board each agent created, joined or posted on last: the default when a call leaves `board` out. */
  private lastBoard = new Map<string, string>();

  constructor(dataDir: string, private rabbits: RabbitManager, onBoardsChanged?: (boards: AgentBoard[]) => void) {
    this.boards = new BoardStore(dataDir, onBoardsChanged);
  }

  leadName(config: AgentConfig): string {
    return config.assistantNickname || config.assistantName || 'Otto';
  }

  /** Everyone an agent can message or @mention. */
  directory(config: AgentConfig): MentionCandidate[] {
    return [
      { id: LEAD_AGENT_ID, name: this.leadName(config) },
      ...this.rabbits.list().map((r) => ({ id: r.id, name: r.name })),
    ];
  }

  /** A short "who's who" for an agent's prompt. */
  directoryText(config: AgentConfig, selfId: string): string {
    const others = this.directory(config).filter((a) => a.id !== selfId);
    const lines = others.map((a) => {
      const r = a.id === LEAD_AGENT_ID ? undefined : this.rabbits.get(a.id);
      return `- ${a.name} [${a.id}]${a.id === LEAD_AGENT_ID ? ' (lead)' : r ? ` (${r.role}, ${r.status})` : ''}`;
    });
    const boards = this.boards.list();
    const mine = this.boards.membershipOf(selfId);
    return [
      `[AGENT DIRECTORY — message anyone with send_agent_message(to=<id or name>)]`,
      lines.length ? lines.join('\n') : '- (no other agents yet)',
      boards.length
        ? `Message boards: ${boards.map((b) => `#${b.name} (${b.members.length} members)`).join(', ')}. You are on: ${mine || 'none'}. Use message_board to join, post, read or leave.`
        : 'No message boards yet. message_board(action="create") makes one.',
    ].join('\n');
  }

  private resolve(config: AgentConfig, ref: string): MentionCandidate | undefined {
    const q = String(ref || '').trim().replace(/^@/, '').toLowerCase();
    if (!q) return undefined;
    if (q === LEAD_AGENT_ID || q === 'lead' || q === this.leadName(config).toLowerCase() || q === (config.assistantName || '').toLowerCase()) {
      return { id: LEAD_AGENT_ID, name: this.leadName(config) };
    }
    const r = this.rabbits.get(q);
    return r ? { id: r.id, name: r.name } : undefined;
  }

  /** Rate limit on wake-ups so agents can't ping-pong forever. */
  private mayWake(hop: number): boolean {
    if (hop > MAX_PEER_HOPS) return false;
    const now = Date.now();
    this.wakeTimes = this.wakeTimes.filter((t) => now - t < 60_000);
    if (this.wakeTimes.length >= MAX_WAKES_PER_MINUTE) return false;
    this.wakeTimes.push(now);
    return true;
  }

  /** Delivers a direct message. Returns a sentence for the sender. */
  sendDirect(
    config: AgentConfig,
    from: { id: string; name: string },
    toRef: string,
    text: string,
    media: { images?: ChatImageAttachment[]; files?: { path: string; name: string }[] },
    hop: number,
    boardName?: string
  ): string {
    const target = this.resolve(config, toRef);
    if (!target) {
      const known = this.directory(config).map((a) => `${a.name} [${a.id}]`).join(', ');
      return `No agent "${toRef}". Known agents: ${known}.`;
    }
    if (target.id === from.id) return 'That is you; pick another agent.';
    if (target.id === LEAD_AGENT_ID) {
      this.rabbits.deliverToLead(from, text, media.images, media.files, boardName);
      return `Delivered to ${target.name} [${LEAD_AGENT_ID}]; it reads messages on its next turn.`;
    }
    const wake = this.mayWake(hop);
    const res = this.rabbits.deliverPeerMessage(config, target.id, {
      from,
      text,
      images: media.images,
      files: media.files,
      boardName,
      wake,
      hop,
    });
    return res;
  }

  /** Runs send_agent_message / message_board for any agent. Returns the tool result text. */
  handleTool(config: AgentConfig, caller: CommsCaller, toolName: string, args: Record<string, unknown>): string {
    const att = loadAttachments(args.attachPaths, caller.roots);
    const images = [...(args.includeRecentMedia ? caller.recentMedia.slice(0, 4) : []), ...att.images].slice(0, 4);
    const warn = att.errors.length ? `\n(Not attached: ${att.errors.join('; ')})` : '';
    const sendHop = caller.hop + 1;

    if (toolName === 'send_agent_message') {
      const to = String(args.to || '').trim();
      const message = String(args.message || '').trim();
      if (!to || !message) return 'send_agent_message needs `to` and `message`.';
      return this.sendDirect(config, caller, to, message, { images, files: att.files }, sendHop) + warn;
    }

    const action = String(args.action || '').trim().toLowerCase();
    // Models leave the board out ("join", agent: "Ada") or call it name/channel: use the board this agent
    // used last, else the only board it is on, else the only board there is.
    let boardRef = String(args.board || args.name || args.channel || '').trim();
    if (!boardRef && action !== 'create' && action !== 'list') {
      const all = this.boards.list();
      const mine = all.filter((b) => b.members.some((m) => m.agentId === caller.id));
      const last = this.lastBoard.get(caller.id);
      boardRef = (last && all.some((b) => b.id === last) ? last : '') || (mine.length === 1 ? mine[0].id : all.length === 1 ? all[0].id : '');
    }
    if (boardRef && action !== 'list') {
      const hit = this.boards.list().find((b) => b.id === boardRef || b.name.toLowerCase() === boardRef.replace(/^#/, '').toLowerCase());
      if (hit) this.lastBoard.set(caller.id, hit.id);
    }
    switch (action) {
      case 'list': {
        const list = this.boards.list();
        if (list.length === 0) return 'No message boards yet. Use action="create" with board and topic.';
        return list
          .map((b) => {
            const unread = b.members.find((m) => m.agentId === caller.id);
            const n = unread ? b.posts.filter((p) => p.timestamp > unread.lastReadAt && p.authorId !== caller.id).length : 0;
            return `#${b.name} [${b.id}]${b.topic ? ` — ${b.topic}` : ''} | members: ${b.members.map((m) => m.name).join(', ') || 'none'} | ${b.posts.length} posts${unread ? ` | you are on it${n ? `, ${n} unread` : ''}` : ''}`;
          })
          .join('\n');
      }
      case 'create': {
        if (!boardRef) return 'create needs `board`: its short name, e.g. {"action":"create","board":"build","topic":"..."}.';
        const res = this.boards.create({ name: boardRef, topic: String(args.topic || ''), createdBy: caller.id });
        if (!res.board) return res.error || 'Could not create the board.';
        this.boards.join(res.board.id, caller.id, caller.name);
        this.lastBoard.set(caller.id, res.board.id);
        return `Board #${res.board.name} [${res.board.id}] is ready and you are on it.`;
      }
      case 'join':
      case 'leave': {
        if (!boardRef) return `${action} needs \`board\` (there are several boards: ${this.boards.list().map((b) => b.name).join(', ') || 'none'}).`;
        let who = { id: caller.id, name: caller.name };
        if (args.agent) {
          if (!caller.isLead) return 'Only the lead can add or remove other agents.';
          const t = this.resolve(config, String(args.agent));
          if (!t) return `No agent "${String(args.agent)}".`;
          who = t;
        }
        if (action === 'join') {
          const res = this.boards.join(boardRef, who.id, who.name);
          if (!res.board) return res.error || 'Could not join.';
          return res.already ? `${who.name} is already on #${res.board.name}.` : `${who.name} joined #${res.board.name}.`;
        }
        const res = this.boards.leave(boardRef, who.id);
        if (!res.board) return res.error || 'Could not leave.';
        return `${who.name} left #${res.board.name}.`;
      }
      case 'post': {
        if (!boardRef) return `post needs \`board\` (boards: ${this.boards.list().map((b) => b.name).join(', ') || 'none yet, create one'}).`;
        const text = String(args.text || args.message || args.content || '').trim();
        const out = this.postAndNotify(config, { id: caller.id, name: caller.name }, boardRef, text, images, att.files, sendHop);
        return out + warn;
      }
      case 'read': {
        if (!boardRef) return `read needs \`board\` (boards: ${this.boards.list().map((b) => b.name).join(', ') || 'none'}).`;
        const limit = typeof args.limit === 'number' ? args.limit : 15;
        const res = this.boards.read(boardRef, caller.id, limit);
        if (!res.board) return res.error || 'No such board.';
        if (res.posts.length === 0) return `#${res.board.name} has no posts yet.`;
        return `#${res.board.name}${res.board.topic ? ` — ${res.board.topic}` : ''}\n${res.posts.map((p) => `• ${formatPostLine(p)}`).join('\n')}`;
      }
      default:
        return 'message_board action must be one of: list, create, join, leave, post, read.';
    }
  }

  /**
   * Posts to a board, then wakes anyone it @mentions (Ottobots run a turn; Otto gets it in its
   * inbox). Posting to a board you're not on joins you to it.
   */
  postAndNotify(
    config: AgentConfig,
    author: { id: string; name: string },
    boardRef: string,
    text: string,
    images: ChatImageAttachment[],
    files: { path: string; name: string }[],
    hop: number
  ): string {
    const board = this.boards.get(boardRef);
    if (!board) return `No board "${boardRef}". Create it first (action="create").`;
    if (author.id !== USER_AGENT_ID && !this.boards.isMember(board, author.id)) {
      this.boards.join(board.id, author.id, author.name);
    }
    const res = this.boards.post({ board: board.id, authorId: author.id, authorName: author.name, text, images, files });
    if (!res.post) return res.error || 'Could not post.';
    const mentioned = extractMentions(text, this.directory(config)).filter((id) => id !== author.id);
    const notes: string[] = [];
    for (const id of mentioned) {
      const body = `[#${board.name}] ${text}`;
      const r = this.sendDirect(config, author, id, body, { images, files }, hop, board.name);
      notes.push(r);
    }
    return `Posted to #${board.name}.${notes.length ? ` Mentions: ${notes.join(' ')}` : ''}`;
  }

  /** Unread board posts for an agent's next turn. */
  takeDigest(agentId: string) {
    return this.boards.takeUnreadDigest(agentId);
  }
}
