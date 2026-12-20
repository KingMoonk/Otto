import type { AgentToolDef, CodeCopilotMode } from '../shared/types';
import type { OllamaToolSchema } from './ollama';
import { estimateTokens } from './codebaseIndex';
import { WINDOWS_CONTROL_TOOL_NAMES } from './windowsControl';

/**
 * Core tools always hydrated in Ollama's active `tools` array (~7-9 tools max).
 * Every other tool in the 38+ built-in / custom / MCP registry stays deferred in an ultra-compact
 * 1-line-per-category catalog until dynamically routed or requested via `tool_search`.
 */
const CORE_TOOL_NAMES_BY_MODE: Record<CodeCopilotMode | 'chat', string[]> = {
  guide: ['read_file', 'symbol_lookup', 'search_files', 'repo_map', 'ask_user_question', 'tool_search'],
  pair: ['read_file', 'write_file', 'symbol_lookup', 'search_files', 'propose_edit', 'ask_user_question', 'tool_search'],
  agent: ['read_file', 'write_file', 'edit_file', 'symbol_lookup', 'search_files', 'run_shell', 'ask_user_question', 'tool_search'],
  chat: ['read_file', 'write_file', 'edit_file', 'search_files', 'run_shell', 'web_search', 'ask_user_question', 'tool_search'],
};

/**
 * Intent rules that pre-load tools for a request. Each pattern must name the thing explicitly:
 * everyday coding words ("model", "web", "sleep", "fire", "map", "pause", "tab") must never pull
 * in app, spider, Windows or power tools on a coding prompt.
 */
const INTENT_BOOSTS: { pattern: RegExp; tools: string[] }[] = [
  // People say subagent, sub-session, helper, worker, "spawn an agent", "delegate": all mean an Ottobot.
  {
    pattern:
      /\b(rabbits?|ottobots?|sub-?agents?|sub-?sessions?|delegat\w*|hand (it|this|that) off|in parallel with a|(spawn|start|create|launch|make|add|open)\s+(up\s+)?(an?|another|a new|new|some|two|three|\d+)\s+(\w+\s+){0,2}(agents?|bots?|helpers?|workers?|sessions?)|(other|another|helper|child|worker|second) agents?)\b/i,
    tools: ['spawn_ottobot', 'message_ottobot', 'wait_for_ottobots', 'list_ottobots', 'stop_ottobot', 'send_agent_message'],
  },
  { pattern: /\b(message ?boards?|boards? (post|channel)|post (it |this )?(to|on) (the )?board)\b/i, tools: ['message_board', 'send_agent_message'] },
  { pattern: /\b(spider|mascot|your avatar|companion)\b/i, tools: ['spider_choreograph'] },
  {
    pattern:
      /\b(code mode|chat mode|switch (to )?(code|chat)|(change|set|switch)( the)? theme|cyberpunk theme|obsidian theme|magma theme|open( the)? \w+ panel|open settings|plan mode|ask mode|sprint mode|instinct mode|stride mode|(switch|change|use|set)( the| my)?( active)? model( to)?|context (size|window) to)\b/i,
    tools: ['app_switch_mode', 'app_set_agent_mode', 'app_set_theme', 'app_set_model', 'app_open_panel', 'app_open_file'],
  },
  { pattern: /\b((set|start) (a |an )?[\w ]{0,16}timer|timer for|alarm|remind me|countdown|send (me )?a notification)\b/i, tools: ['set_timer', 'list_timers', 'cancel_timer', 'send_notification'] },
  { pattern: /\b(chart|plot|diagram|visuali[sz]e|bar graph|line graph|pie)\b/i, tools: ['render_visual_chart'] },
  { pattern: /\b(write (me )?a (document|report)|pdf|create a document)\b/i, tools: ['create_document'] },
  { pattern: /\b(screenshot|screen ?shot|capture (my|the) screen)\b/i, tools: ['take_screenshot'] },
  { pattern: /\b(geocode|coordinates of|directions (to|from)|on a map|show (me )?a map|distance (between|from) \w+ and)\b/i, tools: ['map_geocode', 'web_search'] },
  {
    pattern:
      /\b(launch|run|start|open|test|try|play)\b[^.?!\n]{0,50}\b(it|app|program|game|simulation|sim|script|gui|window|server|electron)\b|\b(venv|virtualenv|pip install|npm start|pygame|tkinter|electron|gui|game|simulation)\b/i,
    tools: ['run_shell', 'start_process', 'check_process', 'interact_process', 'stop_process'],
  },
  { pattern: /\b(git|commit|branch|blame|diff)\b/i, tools: ['git_status', 'git_diff', 'git_log', 'git_blame_lines'] },
  { pattern: /\b(test|tests|vitest|pytest|jest|spec|typecheck|tsc|compile|build fails|diagnostics?)\b/i, tools: ['run_tests', 'run_diagnostics', 'run_shell'] },
  { pattern: /\b(outline|references|callers|usages|where is \w+ (used|defined)|symbol)\b/i, tools: ['file_outline', 'find_references', 'read_symbol', 'replace_symbol'] },
  { pattern: /\b(json|package\.json|tsconfig)\b/i, tools: ['patch_json', 'read_file', 'edit_file'] },
  { pattern: /\b(create|make|build|generate|implement|code|simulation|game|app|script|program|prototype|new file|folder|directory|delete|remove|write|fix|refactor|add)\b/i, tools: ['write_file', 'edit_file', 'create_directory', 'list_directory'] },
  { pattern: /\b(port \d+|localhost|pid|vram|gpu usage|cpu usage|ram usage|env vars?|environment variables?|running process(es)?)\b/i, tools: ['port_inspector', 'process_list', 'env_inspect', 'system_info'] },
  { pattern: /\b(csv|tsv|dataset|regex|hash|sha\d*|base64|uuid|calculate)\b/i, tools: ['csv_inspect', 'regex_test', 'hash_encode', 'calculate'] },
  { pattern: /\b(search the web|web search|look up|google|online|latest|docs for|https?:\/\/|fetch (the )?(url|page))\b/i, tools: ['web_search', 'web_fetch'] },
  { pattern: /\b(http request|call the api|post request|get request|curl)\b/i, tools: ['http_request'] },
  { pattern: /\b(remember|recall|memory|graphify|my notes|clipboard)\b/i, tools: ['memory_recall', 'memory_update_core', 'graph_query', 'note_search', 'clipboard_read'] },
  { pattern: /\b(rsi|self-?improv|journal|playbook|quarantine|lesson|hotspot|scorecard|macro|why.*fail|keep messing)\b/i, tools: ['rsi_inspect', 'rsi_propose_upgrade', 'rsi_run_macro'] },
  { pattern: /\b(checklist|multi-?step|step by step|long task|todo|task list|and then|after that)\b/i, tools: ['horizon_update_plan'] },
  // A numbered or bulleted list, or a long request, is multi-step work: load the task list.
  { pattern: /(^|\n)\s*(\d+[.)]|[-*])\s+\S|[\s\S]{260,}/, tools: ['horizon_update_plan'] },
  { pattern: /\b(open (it |this |that )?in (brave|chrome|edge|firefox|(the|my) browser)|youtube|open (the )?(website|url)|open https?:)\b/i, tools: ['windows_browser_open', 'open_url_or_app'] },
  {
    pattern:
      /\b(put (my |the )?(pc|computer|laptop) to sleep|(shut ?down|restart|reboot|hibernate|power off) (my |the )?(pc|computer|laptop)|lock (my |the )?(pc|computer|screen|windows)|turn off (my |the )?(monitor|screen|display)|cancel (the )?shutdown)\b/i,
    tools: ['windows_power_control'],
  },
  { pattern: /\b(launch|start|open)\s+(spotify|discord|vscode|vs code|notepad|calculator|explorer|task manager|steam|obs|blender|paint|word|excel|outlook|brave|chrome|edge|firefox)\b/i, tools: ['windows_launch_app', 'windows_browser_open'] },
  { pattern: /\b(volume|mute|unmute|louder|quieter|play music|pause (the )?(music|song|video)|next track|skip (the )?song|previous track)\b/i, tools: ['windows_media_volume'] },
  { pattern: /\b(minimize|maximize|focus window|switch window|list windows|close window|show desktop)\b/i, tools: ['windows_window_manage'] },
  { pattern: /\b(windows settings|wifi settings|bluetooth|sound settings|display settings|power settings|battery|microphone settings)\b/i, tools: ['windows_system_settings'] },
  { pattern: /\b(rename you|call you|your name|nickname)\b/i, tools: ['rename_assistant'] },
];

/** App, avatar and OS tools load only through an explicit intent rule (or tool_search), never by word overlap. */
function intentOnly(name: string): boolean {
  return /^(app_|windows_)/.test(name) || ['spider_choreograph', 'map_geocode', 'rename_assistant', 'set_timer', 'send_notification', 'take_screenshot'].includes(name);
}

/**
 * Words too common to say anything about which tool a request needs. "web page" / "site" describe
 * what to build far more often than a wish to search the web (that has its own intent rule).
 */
const STOPWORDS = new Set(
  'the and for with that this from into your you are can how what why when where which then than them they its it is be to of in on at by an or as do does did not but all any some make please just about want need use using get set new add web page site'.split(' ')
);

function tokenizeToolText(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w));
}

/**
 * Minifies an Ollama tool JSON schema so active tools consume ~45% fewer tokens
 * without losing parameter names, types, enums, or required keys.
 */
export function minifyToolSchema(tool: AgentToolDef, aggressive = false): OllamaToolSchema {
  const maxDesc = aggressive ? 64 : 96;
  const maxParamDesc = aggressive ? 38 : 64;
  const compactProps: Record<string, unknown> = {};

  for (const [k, prop] of Object.entries(tool.parameters?.properties || {})) {
    const cleanProp: Record<string, unknown> = { type: prop.type };
    if (prop.enum && prop.enum.length > 0) cleanProp.enum = prop.enum;
    if (prop.description) {
      cleanProp.description =
        prop.description.length > maxParamDesc
          ? `${prop.description.slice(0, maxParamDesc - 1).trim()}…`
          : prop.description;
    }
    compactProps[k] = cleanProp;
  }

  const desc = tool.description.trim();
  return {
    type: 'function',
    function: {
      name: tool.name,
      description: desc.length > maxDesc ? `${desc.slice(0, maxDesc - 1).trim()}…` : desc,
      parameters: {
        type: 'object',
        properties: compactProps,
        required: tool.parameters?.required || [],
      },
    },
  };
}

/**
 * Scores all tools against a natural-language query using lexical BM25-like overlap + intent triggers.
 */
export function rankToolsForQuery(
  allTools: AgentToolDef[],
  query: string,
  topK = 5,
  /** An explicit tool_search: the model asked for tools by name, so word matches count for every tool. */
  opts: { explicit?: boolean } = {}
): AgentToolDef[] {
  const qTerms = tokenizeToolText(query);
  const intentSet = new Set<string>();
  for (const rule of INTENT_BOOSTS) {
    if (rule.pattern.test(query)) {
      for (const name of rule.tools) intentSet.add(name);
    }
  }

  const scored: { tool: AgentToolDef; score: number }[] = [];
  for (const tool of allTools) {
    if (!opts.explicit && intentOnly(tool.name) && !intentSet.has(tool.name)) continue;
    let score = intentSet.has(tool.name) ? 10 : 0;
    const nameLower = tool.name.toLowerCase();
    const hay = `${tool.name} ${tool.category} ${tool.description} ${Object.keys(tool.parameters?.properties || {}).join(' ')}`.toLowerCase();

    for (const term of qTerms) {
      if (nameLower === term) score += 8;
      else if (nameLower.includes(term)) score += 4;
      else if (hay.includes(term)) score += 1.5;
    }

    // A lone description-word hit (1.5) is noise; need a name hit, an intent rule, or several words.
    if (score >= 4) {
      scored.push({ tool, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK).map((x) => x.tool);
}

export interface CompressedToolSelection {
  activeTools: AgentToolDef[];
  deferredTools: AgentToolDef[];
  ollamaSchemas: OllamaToolSchema[];
  deferredCatalogPrompt: string;
  fullUncompressedTokens: number;
  compressedTokens: number;
  tokensSaved: number;
}

/**
 * Frontier Deferred Tool Schema Compressor:
 * Keeps only Core + Prompt-Routed + Mid-Turn Hydrated tools in Ollama's `tools` array (minified),
 * while advertising all remaining 30+ tools in a tiny ~140-token grouped index loadable via `tool_search`.
 */
/** When the first tool is active, the rest come too. */
const TOOL_COMPANIONS: string[][] = [['start_process', 'check_process', 'interact_process', 'stop_process']];

export function buildCompressedToolBundle(params: {
  allTools: AgentToolDef[];
  userPrompt: string;
  copilotMode?: CodeCopilotMode;
  numCtx: number;
  hydratedNames?: Set<string>;
  learnedBoostTools?: string[];
  windowsControlEnabled?: boolean;
}): CompressedToolSelection {
  const {
    allTools: rawTools,
    userPrompt,
    copilotMode,
    numCtx,
    hydratedNames,
    learnedBoostTools,
    windowsControlEnabled = true,
  } = params;
  const allTools = windowsControlEnabled
    ? rawTools
    : rawTools.filter((t) => !WINDOWS_CONTROL_TOOL_NAMES.has(t.name));
  const modeKey = copilotMode || 'chat';
  const aggressive = numCtx <= 8192;
  // Core tools take ~8 slots; leave room for at least a few prompt-matched ones even at 4k.
  const maxActive = numCtx <= 4096 ? 11 : numCtx <= 8192 ? 13 : 16;

  // Compute baseline full-schema token cost for telemetry
  const fullJson = JSON.stringify(
    allTools.map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }))
  );
  const fullUncompressedTokens = estimateTokens(fullJson);

  const byName = new Map(allTools.map((t) => [t.name, t]));
  const selectedNames = new Set<string>();

  // 1. Core tier (always available)
  for (const name of CORE_TOOL_NAMES_BY_MODE[modeKey]) {
    if (byName.has(name)) selectedNames.add(name);
  }

  // 2. Explicitly hydrated mid-turn tools (from `tool_search` or previous tool calls)
  if (hydratedNames) {
    for (const name of hydratedNames) {
      if (byName.has(name)) selectedNames.add(name);
    }
  }

  // 2b. RSI self-learned tool router boosts (pre-hydrate winning tools on step 0!)
  if (learnedBoostTools && learnedBoostTools.length > 0) {
    for (const name of learnedBoostTools) {
      if (selectedNames.size >= maxActive) break;
      if (byName.has(name)) selectedNames.add(name);
    }
  }

  // 3. Prompt-routed tier (auto-hydrate top matching tools for this exact user request)
  const routed = rankToolsForQuery(allTools, userPrompt, 6);
  for (const t of routed) {
    if (selectedNames.size >= maxActive) break;
    selectedNames.add(t.name);
  }

  // 4. Tools that only work as a set come together (launching a program you can't close is a trap).
  for (const group of TOOL_COMPANIONS) {
    if (selectedNames.has(group[0])) for (const n of group) if (byName.has(n)) selectedNames.add(n);
  }

  const activeTools: AgentToolDef[] = [];
  const deferredTools: AgentToolDef[] = [];
  for (const t of allTools) {
    if (selectedNames.has(t.name)) activeTools.push(t);
    else deferredTools.push(t);
  }

  const ollamaSchemas = activeTools.map((t) => minifyToolSchema(t, aggressive));

  // Build ultra-compact grouped deferred index (~3-4 tokens per deferred tool!)
  let deferredCatalogPrompt = '';
  if (deferredTools.length > 0) {
    const grouped = new Map<string, string[]>();
    for (const t of deferredTools) {
      const cat = t.category || 'other';
      const arr = grouped.get(cat) || [];
      arr.push(t.name);
      grouped.set(cat, arr);
    }
    const catLines = Array.from(grouped.entries()).map(
      ([cat, names]) => `• ${cat}: ${names.join(', ')}`
    );
    deferredCatalogPrompt = `[DEFERRED TOOL REGISTRY — ${deferredTools.length} extra tools available on demand via \`tool_search(query)\`]\n${catLines.join('\n')}\nCall \`tool_search\` whenever you need one of these tools to load its full parameters into the next step.`;
  }

  const compressedTokens =
    estimateTokens(JSON.stringify(ollamaSchemas)) + estimateTokens(deferredCatalogPrompt);
  const tokensSaved = Math.max(0, fullUncompressedTokens - compressedTokens);

  return {
    activeTools,
    deferredTools,
    ollamaSchemas,
    deferredCatalogPrompt,
    fullUncompressedTokens,
    compressedTokens,
    tokensSaved,
  };
}
