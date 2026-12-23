/**
 * The one list of slash commands. Chat, Code mode, the shell panel and `/help` all read it,
 * so a command is listed exactly where it works.
 */
export type SlashScope = 'chat' | 'code' | 'shell' | 'cli';

export interface SlashCommandDef {
  name: string;
  aliases?: string[];
  /** Argument hint shown in autocomplete, e.g. `[on|off]`. */
  args?: string;
  description: string;
  scopes: SlashScope[];
  /** Handled in the main process (safety/config/model commands); the rest run in the app window. */
  main?: boolean;
  group: 'Chat' | 'Context' | 'Agent' | 'Model' | 'Safety' | 'App';
}

const ALL: SlashScope[] = ['chat', 'code', 'shell'];
const CONVO: SlashScope[] = ['chat', 'code'];

export const SLASH_COMMANDS: SlashCommandDef[] = [
  // Chat
  { name: 'new', aliases: ['newchat'], description: 'Start a new chat', scopes: CONVO, group: 'Chat' },
  { name: 'clear', aliases: ['cls'], description: 'Clear this chat (or the shell output)', scopes: ALL, group: 'Chat' },
  { name: 'stop', description: 'Stop the running turn', scopes: CONVO, group: 'Chat' },
  { name: 'btw', args: '[question]', description: 'Side chat that stays out of this thread', scopes: CONVO, group: 'Chat' },
  { name: 'tasks', aliases: ['todo', 'todos'], description: "Show the agent's latest task list", scopes: CONVO, group: 'Chat' },
  { name: 'undo', aliases: ['rewind'], description: 'Restore the files from before the last agent edit', scopes: CONVO, group: 'Chat' },
  { name: 'export', description: 'Copy this chat to the clipboard as Markdown', scopes: CONVO, group: 'Chat' },

  // Context
  { name: 'context', description: 'Show what fills the context window', scopes: CONVO, group: 'Context' },
  { name: 'compact', args: '[what to keep]', description: 'Summarize older messages now (optionally say what to keep)', scopes: CONVO, group: 'Context' },
  { name: 'autocompact', args: '[on|off|10-70%]', description: 'Turn auto-compaction on/off or set how much context history may use', scopes: CONVO, group: 'Context' },
  { name: 'thinking', aliases: ['think'], args: '[on|off]', description: 'Turn model thinking on or off', scopes: CONVO, group: 'Context' },
  { name: 'memory', description: 'Show core memory and how many memories are saved', scopes: CONVO, group: 'Context' },

  // Agent
  { name: 'plan', args: '[request]', description: 'Plan mode: read-only, ends with a plan to approve', scopes: CONVO, group: 'Agent' },
  { name: 'ask', args: '[question]', description: 'Ask mode: read-only answers', scopes: CONVO, group: 'Agent' },
  { name: 'sprint', args: '[request]', description: 'Sprint mode: edits files and runs tools', scopes: CONVO, group: 'Agent' },
  { name: 'instinct', args: '[request]', description: 'Instinct mode: picks Plan, Ask or Sprint per message', scopes: CONVO, group: 'Agent' },
  { name: 'agents', description: 'List defined Ottobot agents (.otto/agents/*.md)', scopes: ALL, main: true, group: 'Agent' },
  { name: 'goal', args: '[goal|stop|resume]', description: 'Keep working on a goal across turns until it is checked and met', scopes: CONVO, group: 'Agent' },
  { name: 'init', description: 'Have the agent write an AGENTS.md guide for this project', scopes: CONVO, group: 'Agent' },
  { name: 'spider', args: '<moves>', description: 'Choreograph the spider (jetpack, tazer, laser, breach, backflip, roll, groom, show)', scopes: CONVO, group: 'Agent' },
  { name: 'companion', aliases: ['mascot', 'pet'], args: '[name|on|off]', description: 'Pick who keeps you company: Otto, or an animal such as fox, owl or dragon', scopes: CONVO, group: 'App' },

  // Model
  { name: 'model', args: '[name]', description: 'Show or switch the active Ollama model', scopes: ALL, main: true, group: 'Model' },
  { name: 'ctx', args: '<4k|8k|16k|32k>', description: 'Set the context window size', scopes: ALL, main: true, group: 'Model' },
  { name: 'pull', args: '<model>', description: 'Download an Ollama model', scopes: ALL, main: true, group: 'Model' },
  { name: 'status', description: 'Model, context, mode, safety and workspace at a glance', scopes: ALL, group: 'Model' },

  // Safety
  { name: 'safety', args: '[strict|balanced|autonomous|status]', description: 'Show or switch the safety preset', scopes: ALL, main: true, group: 'Safety' },
  { name: 'allow', args: '<tool|command|path>', description: 'Always allow a tool, shell command prefix or path', scopes: ALL, main: true, group: 'Safety' },
  { name: 'deny', args: '<tool|command|path>', description: 'Always block a tool, shell command pattern or path', scopes: ALL, main: true, group: 'Safety' },
  { name: 'hooks', args: '[list|trust|untrust|init]', description: 'Show, trust or create hooks that run around tool calls', scopes: ALL, main: true, group: 'Safety' },
  { name: 'sandbox', args: '[on|off]', description: 'Keep file writes inside the workspace', scopes: ALL, main: true, group: 'Safety' },

  // App
  { name: 'mode', args: '<chat|code>', description: 'Switch between Chat and Code', scopes: CONVO, group: 'App' },
  { name: 'graph', args: '<rebuild|stats|search q>', description: 'Rebuild or query the project knowledge graph', scopes: ALL, main: true, group: 'App' },
  { name: 'mcp', description: 'List MCP servers', scopes: ALL, main: true, group: 'App' },
  { name: 'voice', args: '[hud]', description: 'Voice status, or toggle the voice HUD', scopes: ALL, main: true, group: 'App' },
  { name: 'settings', description: 'Open Settings', scopes: CONVO, group: 'App' },
  { name: 'help', aliases: ['?'], description: 'List slash commands', scopes: ALL, group: 'App' },
];

/** Commands that need the app window; everything else also works in the terminal CLI. */
const APP_ONLY = new Set(['spider', 'companion', 'mode', 'settings', 'voice']);
// The scope arrays are shared between commands, so give each command its own copy.
for (const c of SLASH_COMMANDS) if (!APP_ONLY.has(c.name) && (c.scopes.includes('chat') || c.scopes.includes('shell'))) c.scopes = [...c.scopes, 'cli'];

const BY_NAME = new Map<string, SlashCommandDef>();
for (const c of SLASH_COMMANDS) {
  BY_NAME.set(c.name, c);
  for (const a of c.aliases || []) BY_NAME.set(a, c);
}

/** `/compact keep the API notes` → { name: 'compact', args: 'keep the API notes' }; null if not a command. */
export function parseSlash(input: string): { name: string; args: string; def?: SlashCommandDef } | null {
  const m = input.trim().match(/^\/([a-z?][\w-]*)(?:\s+([\s\S]*))?$/i);
  if (!m) return null;
  const name = m[1].toLowerCase();
  return { name, args: (m[2] || '').trim(), def: BY_NAME.get(name) };
}

/** A known command for this surface (anything else, like a pasted `/usr/bin` path, goes to the agent). */
export function findSlash(input: string, scope: SlashScope): { def: SlashCommandDef; args: string } | null {
  const p = parseSlash(input);
  if (!p?.def || !p.def.scopes.includes(scope)) return null;
  return { def: p.def, args: p.args };
}

/** Autocomplete matches for what's typed so far (`/co` → compact, context). */
export function slashSuggestions(typed: string, scope: SlashScope, limit = 8): SlashCommandDef[] {
  const t = typed.trim().toLowerCase();
  if (!t.startsWith('/') || /\s/.test(t)) return [];
  const q = t.slice(1);
  const list = SLASH_COMMANDS.filter((c) => c.scopes.includes(scope));
  const starts = list.filter((c) => c.name.startsWith(q) || (c.aliases || []).some((a) => a.startsWith(q)));
  const contains = q ? list.filter((c) => !starts.includes(c) && c.name.includes(q)) : [];
  return [...starts, ...contains].slice(0, limit);
}

/** `/help` text for one surface, grouped. */
export function slashHelpText(scope: SlashScope): string {
  const groups = new Map<string, SlashCommandDef[]>();
  for (const c of SLASH_COMMANDS) {
    if (!c.scopes.includes(scope)) continue;
    groups.set(c.group, [...(groups.get(c.group) || []), c]);
  }
  const lines: string[] = [];
  for (const [g, cmds] of groups) {
    lines.push(`${g}`);
    for (const c of cmds) {
      const usage = `/${c.name}${c.args ? ` ${c.args}` : ''}`;
      const alias = c.aliases?.length ? `  (also /${c.aliases.join(', /')})` : '';
      lines.push(`  ${usage.padEnd(34)} ${c.description}${alias}`);
    }
    lines.push('');
  }
  return lines.join('\n').trimEnd();
}

/** Parses `/autocompact` arguments. */
export function parseAutoCompactArg(args: string): { enabled?: boolean; percent?: number; error?: string } {
  const a = args.trim().toLowerCase();
  if (!a) return {};
  if (a === 'on' || a === 'true') return { enabled: true };
  if (a === 'off' || a === 'false') return { enabled: false };
  const n = Number(a.replace('%', ''));
  if (Number.isFinite(n) && n >= 10 && n <= 70) return { enabled: true, percent: Math.round(n) };
  return { error: 'Use /autocompact on, off, or a share of the context for history between 10% and 70% (default 28%).' };
}
