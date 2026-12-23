import type {
  AgentConfig,
  AgentPack,
  AgentToolDef,
  LayoutNode,
  LayoutPresetName,
  MCPServerConfig,
  SafetyConfig,
  SafetyPreset,
} from './types';

export const SYSTEM_PROMPT_PRESETS: { id: string; name: string; prompt: string }[] = [
  {
    id: 'companion',
    name: 'Persistent Companion (Balanced)',
    prompt: `You are Otto, a sharp, reliable local AI companion running on the user's machine via Ollama.
- Be direct, helpful, and grounded in real tool outputs and workspace facts. Never invent file paths or command outputs.
- When you have relevant tools, call them cleanly rather than guessing.
- Keep responses well-structured and concise unless depth is requested.
- Use Graphify memory context when provided to stay consistent across sessions.`,
  },
  {
    id: 'coder',
    name: 'Precision Coding Agent',
    prompt: `You are Otto in Code mode.
- Always inspect files before modifying them using read_file / search_files / list_directory.
- Keep edits minimal, idiomatic, and verified with run_shell when appropriate.
- Explain root causes crisply and never hallucinate symbols or APIs.`,
  },
  {
    id: 'voice',
    name: 'Ultra-Fast Voice Companion',
    prompt: `You are Otto in real-time Voice mode.
- Respond in natural, spoken English in 1 to 3 concise sentences unless asked for details.
- Avoid markdown tables, raw URLs, or long code blocks when speaking aloud.`,
  },
  {
    id: 'architect',
    name: 'Graphify Research & Architect',
    prompt: `You are Otto in Research & Architecture mode.
- Leverage graph_query and graph_add_memory to map systems, dependencies, and key decisions.
- Break complex problems into clear step-by-step plans before acting.`,
  },
];

export const BUILTIN_TOOLS: AgentToolDef[] = [
  {
    id: 'read_file',
    name: 'read_file',
    description: 'Read the contents of a file inside the workspace (supports optional line range).',
    category: 'filesystem',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative or absolute path to the file' },
        startLine: { type: 'number', description: 'Optional 1-based start line' },
        endLine: { type: 'number', description: 'Optional 1-based end line' },
      },
      required: ['path'],
    },
  },
  {
    id: 'write_file',
    name: 'write_file',
    description: 'Create or overwrite a file in the workspace with the provided content.',
    category: 'filesystem',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative or absolute path to write' },
        content: { type: 'string', description: 'Full text content to write' },
      },
      required: ['path', 'content'],
    },
  },
  {
    id: 'edit_file',
    name: 'edit_file',
    description: 'Replace an exact target snippet inside an existing file with replacement text.',
    category: 'filesystem',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path to the file to edit' },
        target: { type: 'string', description: 'Exact existing text to replace' },
        replacement: { type: 'string', description: 'New replacement text' },
      },
      required: ['path', 'target', 'replacement'],
    },
  },
  {
    id: 'list_directory',
    name: 'list_directory',
    description: 'List files and subdirectories in a workspace directory.',
    category: 'filesystem',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Directory path (defaults to workspace root)' },
        depth: { type: 'number', description: 'Max recursion depth (default 2, max 4)' },
      },
      required: [],
    },
  },
  {
    id: 'search_files',
    name: 'search_files',
    description: 'Search the text of all files in the workspace. When no text matches, file names are searched too.',
    category: 'filesystem',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Text or regex, e.g. "loadConfig" or "save|store", or part of a file name' },
        glob: { type: 'string', description: 'Optional file filter like .ts, *.test.js or src/**/*.py' },
      },
      required: ['query'],
    },
  },
  {
    id: 'run_shell',
    name: 'run_shell',
    description: 'Execute a shell command in the workspace directory (safety-checked and logged to Shell tab).',
    category: 'shell',
    builtin: true,
    enabled: true,
    defaultPolicy: 'ask',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Command string to run in PowerShell/shell' },
        cwd: { type: 'string', description: 'Optional working directory override' },
        timeoutSec: { type: 'number', description: 'Seconds to wait before stopping it (default 120, max 900; use more for big installs)' },
      },
      required: ['command'],
    },
  },
  {
    id: 'start_process',
    name: 'start_process',
    description:
      'Start a program that keeps running (a GUI, game, simulation, dev server or Electron app) in the background and report whether it is still running, its open windows and its first output. Use this instead of run_shell to launch apps.',
    category: 'shell',
    builtin: true,
    enabled: true,
    defaultPolicy: 'ask',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Command that launches the program, e.g. .venv\\Scripts\\python.exe game.py or npm start' },
        cwd: { type: 'string', description: 'Folder to run it in (default: the workspace)' },
        waitSeconds: { type: 'number', description: 'Seconds to wait before reporting (default 6)' },
      },
      required: ['command'],
    },
  },
  {
    id: 'check_process',
    name: 'check_process',
    description:
      'Check a program started with start_process: running or exited, its open window titles, its latest output (errors, tracebacks), and the numbered buttons and fields of its window when it has any. screenshot=true also captures its window as an image. No id lists all started programs.',
    category: 'shell',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Process id from start_process, e.g. p1' },
        screenshot: { type: 'boolean', description: 'Capture the program window as an image' },
        window: { type: 'string', description: 'Title of the window to capture when several are open (default: the main one)' },
      },
      required: [],
    },
  },
  {
    id: 'interact_process',
    name: 'interact_process',
    description:
      'Use a program started with start_process like a person would, to test it: click, drag, scroll, press keys, type text in its window, then get a fresh screenshot back. If check_process lists numbered controls, click them by number ("click #3"): that never misses. Otherwise use coordinates: pixels in the check_process screenshot (title bar included). Test each requested feature in a way that triggers it (e.g. make objects collide), and look at whether the program is still running afterwards. The program keeps running between your calls, and each of your steps takes a while, so a fast game can be over before your next call: put a whole test in ONE actions list (e.g. ["key r", "key left*20", "wait 200"] restarts, then moves) and the screenshot shows the moment right after the last action.',
    category: 'shell',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Process id from start_process, e.g. p1' },
        actions: {
          type: 'array',
          description:
            'Steps in order, as strings: "click #3" (control 3 of the list), "click X Y", "rightclick X Y", "doubleclick X Y", "drag X1 Y1 X2 Y2", "rightdrag X1 Y1 X2 Y2", "scroll X Y down 3" (or up, left, right), "key NAME" (a-z, 0-9, space, enter, esc, tab, backspace, left, right, up, down, f1-f12; "key ctrl+s" for a combination; "key left*20" presses it 20 times), "type TEXT", "fill #3 TEXT" (replaces what is in text box 3), "wait MS"',
        },
        window: { type: 'string', description: 'Title of the window to use when several are open, e.g. a dialog (default: the main one)' },
      },
      required: ['id', 'actions'],
    },
  },
  {
    id: 'stop_process',
    name: 'stop_process',
    description: 'Close a program started with start_process (and everything it started). id "all" stops every one.',
    category: 'shell',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Process id from start_process, or "all"' },
      },
      required: ['id'],
    },
  },
  {
    id: 'web_search',
    name: 'web_search',
    description: 'Search the web via DuckDuckGo and return top results with titles, URLs, and snippets.',
    category: 'web',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query' },
        maxResults: { type: 'number', description: 'Number of results (default 5)' },
      },
      required: ['query'],
    },
  },
  {
    id: 'web_fetch',
    name: 'web_fetch',
    description: 'Fetch a webpage or JSON endpoint and extract clean readable text.',
    category: 'web',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'HTTP/HTTPS URL to fetch' },
        maxChars: { type: 'number', description: 'Max characters to return (default 4000)' },
      },
      required: ['url'],
    },
  },
  {
    id: 'graph_query',
    name: 'graph_query',
    description: 'Query the Graphify knowledge graph for related files, symbols, concepts, and memories.',
    category: 'graph',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Topic, filename, symbol, or question to look up' },
        topK: { type: 'number', description: 'Number of seed nodes to retrieve (default 6)' },
      },
      required: ['query'],
    },
  },
  {
    id: 'graph_add_memory',
    name: 'graph_add_memory',
    description: 'Store a persistent fact, preference, decision, or concept in the Graphify knowledge graph.',
    category: 'graph',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        label: { type: 'string', description: 'Short title for the memory node' },
        summary: { type: 'string', description: 'Concise details to remember' },
        tags: { type: 'array', description: 'Optional list of keyword tags' },
        relatedTo: { type: 'string', description: 'Optional existing node label or file path to link to' },
      },
      required: ['label', 'summary'],
    },
  },
  {
    id: 'clipboard_read',
    name: 'clipboard_read',
    description: 'Read current text from the system clipboard.',
    category: 'system',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
  {
    id: 'clipboard_write',
    name: 'clipboard_write',
    description: 'Copy text to the system clipboard.',
    category: 'system',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Text to copy to clipboard' },
      },
      required: ['text'],
    },
  },
  {
    id: 'system_info',
    name: 'system_info',
    description: 'Get live GPU VRAM, RAM, CPU, and active Ollama model status.',
    category: 'system',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
  {
    id: 'note_save',
    name: 'note_save',
    description: 'Save a persistent named note into Otto scratchpad memory.',
    category: 'memory',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Note title' },
        content: { type: 'string', description: 'Markdown note content' },
      },
      required: ['title', 'content'],
    },
  },
  {
    id: 'note_search',
    name: 'note_search',
    description: 'Search saved persistent notes by keyword.',
    category: 'memory',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Keyword to search in notes (empty lists all)' },
      },
      required: [],
    },
  },
  {
    id: 'calculate',
    name: 'calculate',
    description: 'Evaluate a mathematical expression accurately (arithmetic, powers, trig, percentages).',
    category: 'system',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        expression: { type: 'string', description: 'Math expression like "(4096 * 0.14) / 1024 + 4.7"' },
      },
      required: ['expression'],
    },
  },
  {
    id: 'http_request',
    name: 'http_request',
    description: 'Send an HTTP request (GET/POST/PUT/DELETE) to a local or remote API endpoint.',
    category: 'web',
    builtin: true,
    enabled: true,
    defaultPolicy: 'ask',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Target URL' },
        method: { type: 'string', description: 'HTTP method', enum: ['GET', 'POST', 'PUT', 'DELETE'] },
        headers: { type: 'object', description: 'Optional request headers' },
        body: { type: 'string', description: 'Optional JSON or text body' },
      },
      required: ['url'],
    },
  },
  {
    id: 'repo_map',
    name: 'repo_map',
    description:
      'Generate a PageRank-compressed architectural skeleton of the codebase (files + exported function/class signatures) focused on a query or file.',
    category: 'filesystem',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        focus: { type: 'string', description: 'Optional topic, symbol, or file path to focus ranking on' },
        tokenBudget: { type: 'number', description: 'Max token budget for the compressed skeleton (default 900)' },
      },
      required: [],
    },
  },
  {
    id: 'symbol_lookup',
    name: 'symbol_lookup',
    description:
      'Locate exact definitions and ranked code chunks for a function, class, type, or concept across the codebase using hybrid BM25 + semantic search.',
    category: 'filesystem',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Symbol name or code concept to look up' },
        topK: { type: 'number', description: 'Number of top ranked matches (default 6)' },
      },
      required: ['query'],
    },
  },
  {
    id: 'git_status',
    name: 'git_status',
    description: 'Check current git branch and uncommitted modified/untracked files in the project.',
    category: 'filesystem',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
  {
    id: 'git_diff',
    name: 'git_diff',
    description: 'Read the current git diff (whole repo or a specific file) to review or explain changes.',
    category: 'filesystem',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Optional file path to diff' },
        staged: { type: 'boolean', description: 'If true, inspect staged changes' },
      },
      required: [],
    },
  },
  {
    id: 'memory_update_core',
    name: 'memory_update_core',
    description:
      'Update one of the 4 persistent pinned Core Memory blocks (project_identity, user_preferences, active_goal, architecture_rules) that survive across sessions.',
    category: 'memory',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        key: {
          type: 'string',
          description: 'Core memory block key',
          enum: ['project_identity', 'user_preferences', 'active_goal', 'architecture_rules'],
        },
        content: { type: 'string', description: 'Concise updated content (keep under 350 chars)' },
      },
      required: ['key', 'content'],
    },
  },
  {
    id: 'memory_recall',
    name: 'memory_recall',
    description:
      'Search hierarchical episodic long-term memories (past sessions, bug fixes, design decisions) scored by relevance, recency, and importance.',
    category: 'memory',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Topic, file, bug, or past decision to recall' },
        topK: { type: 'number', description: 'Number of memories to return (default 5)' },
      },
      required: ['query'],
    },
  },
  {
    id: 'propose_edit',
    name: 'propose_edit',
    description:
      'Propose a small, surgical code diff in the Code Canvas for the user to review and Accept/Reject (preferred over rewriting whole files).',
    category: 'filesystem',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative or absolute path of the file to patch' },
        target: { type: 'string', description: 'Exact existing lines to replace' },
        replacement: { type: 'string', description: 'Exact surgical replacement lines' },
        explanation: { type: 'string', description: 'Brief explanation of why this edit helps' },
      },
      required: ['path', 'target', 'replacement', 'explanation'],
    },
  },
  {
    id: 'rename_assistant',
    name: 'rename_assistant',
    description:
      'Rename the assistant (e.g. when the user asks to change your name or nickname from Otto to something else).',
    category: 'system',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'New display name (e.g. "Otto" or "Atlas")' },
        nickname: { type: 'string', description: 'Optional short nickname (e.g. "Otto")' },
      },
      required: ['name'],
    },
  },
  {
    id: 'spawn_ottobot',
    name: 'spawn_ottobot',
    description:
      'Spawn a focused Ollama subagent ("Ottobot") under Otto. ONLY use when explicitly asked by the user OR when handling an extra mid-task steer / parallel side request that benefits from an isolated specialist thread. Before spawning two or more, tell the user in a line or two who does what and which files each one owns (give each its own files).',
    category: 'system',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Short friendly Ottobot name (e.g. "Cotton", "Clover", "Scout")' },
        role: { type: 'string', description: 'Focused specialist role (e.g. "Code Researcher", "Test Runner", "UI Reviewer")' },
        agent: { type: 'string', description: 'Optional name of a defined agent (.otto/agents/<name>.md) to use its prompt, tools and model' },
        isolate: { type: 'boolean', description: 'Give the Ottobot its own git worktree and branch so its edits cannot clash with yours. Use for edit tasks run in parallel.' },
        task: { type: 'string', description: 'Clear scoped instructions and what to report back' },
        model: { type: 'string', description: 'Optional Ollama model tag (defaults to active/fast installed model)' },
        copilotMode: { type: 'string', description: 'Optional mode: guide (read-only), pair (diffs), or agent (live edits)', enum: ['guide', 'pair', 'agent'] },
        includeRecentMedia: { type: 'boolean', description: 'Forward images/screenshots from the current turn to this Ottobot' },
        waitForResult: { type: 'boolean', description: 'Wait for Ottobot to finish and return its full reply (default true; set false for background parallel work)' },
      },
      required: ['role', 'task'],
    },
  },
  {
    id: 'message_ottobot',
    name: 'message_ottobot',
    description:
      'Send a follow-up text (and optional media) message to an existing Ottobot subagent to steer it, ask clarifying questions, or request another pass.',
    category: 'system',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        rabbitId: { type: 'string', description: 'Ottobot ID or name (from spawn_ottobot or list_ottobots)' },
        message: { type: 'string', description: 'Message or follow-up instruction to send to the Ottobot' },
        includeRecentMedia: { type: 'boolean', description: 'Attach images/screenshots from the current turn' },
        waitForResult: { type: 'boolean', description: 'Wait for the Ottobot reply (default true)' },
      },
      required: ['rabbitId', 'message'],
    },
  },
  {
    id: 'list_ottobots',
    name: 'list_ottobots',
    description:
      'List all Ottobot subagents created under Otto, including their IDs, names, roles, status, model, and latest reports.',
    category: 'system',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
  {
    id: 'wait_for_ottobots',
    name: 'wait_for_ottobots',
    description:
      'Wait for your background Ottobots: returns as soon as one sends you a message or question (answer it with send_agent_message), or when the one named (else all of them) has finished, or after timeoutSec. Use it instead of ending your turn while an Ottobot still works for you.',
    category: 'system',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        rabbitId: { type: 'string', description: 'Optional Ottobot ID or name to wait for (default: all of them)' },
        timeoutSec: { type: 'number', description: 'Longest wait in seconds (default 120, at most 600)' },
      },
      required: [],
    },
  },
  {
    id: 'stop_ottobot',
    name: 'stop_ottobot',
    description: 'Stop/cancel an actively working Ottobot subagent.',
    category: 'system',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        rabbitId: { type: 'string', description: 'Ottobot ID or name to stop' },
      },
      required: ['rabbitId'],
    },
  },
  {
    id: 'report_to_lead',
    name: 'report_to_lead',
    description:
      'Used by an Ottobot subagent to send a structured text/media report back to the lead agent (Otto).',
    category: 'system',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        summary: { type: 'string', description: 'Concise report of findings, edits, or answers for Otto' },
      },
      required: ['summary'],
    },
  },
  {
    id: 'send_agent_message',
    name: 'send_agent_message',
    description:
      'Send a direct message (text plus optional images or files) to another agent by ID or name: "otto" is the lead, Ottobots use their id or name. An idle Ottobot wakes up to answer; Otto reads it on its next turn.',
    category: 'system',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        to: { type: 'string', description: 'Recipient agent ID or name ("otto" for the lead, or an Ottobot id/name)' },
        message: { type: 'string', description: 'What to say' },
        attachPaths: {
          type: 'array',
          description: 'Optional workspace file paths to attach (png/jpg/gif/webp are sent as images, other files as file attachments)',
        },
        includeRecentMedia: { type: 'boolean', description: 'Also attach the images from your current conversation' },
      },
      required: ['to', 'message'],
    },
  },
  {
    id: 'message_board',
    name: 'message_board',
    description:
      'Shared message boards for agents and the user. action: list (all boards), create (new board, you join it), join, leave (retire from a board), post (text plus optional images/files; @name wakes that Ottobot), read (newest posts).',
    category: 'system',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'create', 'join', 'leave', 'post', 'read'], description: 'What to do' },
        board: { type: 'string', description: 'Board name (e.g. "frontend") or id; not needed for list' },
        topic: { type: 'string', description: 'For create: what the board is for' },
        text: { type: 'string', description: 'For post: the message. Use @name to wake an Ottobot or @otto for the lead' },
        attachPaths: { type: 'array', description: 'For post: workspace files to attach (images are shown as images)' },
        includeRecentMedia: { type: 'boolean', description: 'For post: attach the images from your current conversation' },
        agent: { type: 'string', description: 'Lead only, for join/leave: add or remove this Ottobot instead of yourself' },
        limit: { type: 'number', description: 'For read: how many posts (default 15)' },
      },
      required: ['action'],
    },
  },
  {
    id: 'tool_search',
    name: 'tool_search',
    description:
      'Search and load full schemas for deferred tools (git, diagnostics, tests, CSV, regex, ports, processes, JSON patch, Ottobots, MCP, custom tools).',
    category: 'system',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Keywords or tool names to hydrate (e.g. "git blame", "run_tests", "csv")' },
      },
      required: ['query'],
    },
  },
  {
    id: 'file_outline',
    name: 'file_outline',
    description: 'Return a compact structural outline (functions, classes, types, exports, line numbers) of a file without reading every line.',
    category: 'filesystem',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative or absolute file path' },
      },
      required: ['path'],
    },
  },
  {
    id: 'read_symbol',
    name: 'read_symbol',
    description:
      'Return the exact current source of one function, class, method (Class.method), type or const by name, with line numbers. Use before replace_symbol.',
    category: 'filesystem',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path' },
        symbol: { type: 'string', description: 'Name, or Class.method' },
      },
      required: ['path', 'symbol'],
    },
  },
  {
    id: 'replace_symbol',
    name: 'replace_symbol',
    description:
      'Replace a whole function, class, method (Class.method), type or const by name with new code. No need to copy the old code exactly. The replacement is the complete new definition starting at its def/function/class line.',
    category: 'filesystem',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path' },
        symbol: { type: 'string', description: 'Name, or Class.method' },
        replacement: { type: 'string', description: 'The complete new definition' },
        line: { type: 'number', description: 'Optional line number to pick one when the name appears more than once' },
      },
      required: ['path', 'symbol', 'replacement'],
    },
  },
  {
    id: 'find_references',
    name: 'find_references',
    description: 'Find all call sites and occurrences of a symbol name across workspace files with file:line snippets.',
    category: 'filesystem',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        symbol: { type: 'string', description: 'Symbol or identifier to locate references for' },
        maxHits: { type: 'number', description: 'Max references to return (default 25)' },
      },
      required: ['symbol'],
    },
  },
  {
    id: 'multi_read_files',
    name: 'multi_read_files',
    description: 'Batch-read line slices from up to 5 files in one tool call to save turns and context tokens.',
    category: 'filesystem',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        files: {
          type: 'array',
          description: 'Array of { path, startLine?, endLine? } objects (max 5)',
        },
      },
      required: ['files'],
    },
  },
  {
    id: 'file_stat_tree',
    name: 'file_stat_tree',
    description: 'Report largest files, line counts, and extension breakdown in a workspace directory.',
    category: 'filesystem',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Directory path (defaults to workspace root)' },
        topN: { type: 'number', description: 'Number of largest files to list (default 15)' },
      },
      required: [],
    },
  },
  {
    id: 'patch_json',
    name: 'patch_json',
    description: 'Safely read or set a dot-separated key inside a JSON file (e.g. package.json scripts) with automatic checkpoint.',
    category: 'filesystem',
    builtin: true,
    enabled: true,
    defaultPolicy: 'ask',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path to JSON file' },
        dotPath: { type: 'string', description: 'Dot-separated key path (e.g. "scripts.lint")' },
        value: { type: 'string', description: 'JSON-encoded value to set (omit to only read key)' },
      },
      required: ['path', 'dotPath'],
    },
  },
  {
    id: 'create_directory',
    name: 'create_directory',
    description: 'Create a directory (and any nested parent folders) inside the workspace.',
    category: 'filesystem',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Directory path to create' },
      },
      required: ['path'],
    },
  },
  {
    id: 'delete_file',
    name: 'delete_file',
    description: 'Delete a file in the workspace (captures a 1-click Undo checkpoint first).',
    category: 'filesystem',
    builtin: true,
    enabled: true,
    defaultPolicy: 'ask',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path to delete' },
      },
      required: ['path'],
    },
  },
  {
    id: 'git_log',
    name: 'git_log',
    description: 'Show recent git commits (hash, author, relative date, subject, optional file filter).',
    category: 'filesystem',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        count: { type: 'number', description: 'Number of commits (default 12, max 30)' },
        path: { type: 'string', description: 'Optional file path filter' },
      },
      required: [],
    },
  },
  {
    id: 'git_blame_lines',
    name: 'git_blame_lines',
    description: 'Show git blame (commit, author, date) for a specific line range in a file.',
    category: 'filesystem',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path' },
        startLine: { type: 'number', description: 'Start line (1-based)' },
        endLine: { type: 'number', description: 'End line (1-based)' },
      },
      required: ['path', 'startLine', 'endLine'],
    },
  },
  {
    id: 'run_diagnostics',
    name: 'run_diagnostics',
    description: 'Run TypeScript (`tsc --noEmit`), Python syntax, or Cargo check and return exact file:line compiler errors.',
    category: 'shell',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Optional active file path (for Python checks)' },
      },
      required: [],
    },
  },
  {
    id: 'run_tests',
    name: 'run_tests',
    description: 'Run project test suite (`npm test`, `pytest`, or `cargo test`) and return concise pass/fail output.',
    category: 'shell',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        filter: { type: 'string', description: 'Optional test file or pattern filter' },
      },
      required: [],
    },
  },
  {
    id: 'port_inspector',
    name: 'port_inspector',
    description: 'List local listening TCP ports and owning PIDs/processes to debug dev servers and Ollama.',
    category: 'system',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        port: { type: 'number', description: 'Optional specific port number to check (e.g. 11434 or 5173)' },
      },
      required: [],
    },
  },
  {
    id: 'process_list',
    name: 'process_list',
    description: 'Inspect top local processes by memory/CPU (or filter by name like node, ollama, python).',
    category: 'system',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        filter: { type: 'string', description: 'Optional process name substring' },
      },
      required: [],
    },
  },
  {
    id: 'env_inspect',
    name: 'env_inspect',
    description: 'Check installed CLI runtimes (node, npm, python, git, ollama, cargo) and non-secret env variable names.',
    category: 'system',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        checkCommands: { type: 'array', description: 'Optional list of CLI binaries to verify on PATH' },
      },
      required: [],
    },
  },
  {
    id: 'csv_inspect',
    name: 'csv_inspect',
    description: 'Inspect headers, row count, and sample rows of a local CSV/TSV file.',
    category: 'filesystem',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path to CSV or TSV file' },
        rows: { type: 'number', description: 'Sample rows to return (default 10, max 30)' },
      },
      required: ['path'],
    },
  },
  {
    id: 'regex_test',
    name: 'regex_test',
    description: 'Test a JavaScript regular expression against sample text or a workspace file and list matches.',
    category: 'system',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Regex pattern' },
        flags: { type: 'string', description: 'Regex flags (default "gm")' },
        text: { type: 'string', description: 'Inline text to test against' },
        path: { type: 'string', description: 'Optional workspace file path to test against instead of text' },
      },
      required: ['pattern'],
    },
  },
  {
    id: 'hash_encode',
    name: 'hash_encode',
    description: 'Compute sha256/md5 hashes, base64 encode/decode, generate UUIDs, or pretty-print JSON.',
    category: 'system',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        op: { type: 'string', description: 'Operation', enum: ['sha256', 'md5', 'base64_encode', 'base64_decode', 'uuid', 'json_format'] },
        input: { type: 'string', description: 'Input text (optional for uuid)' },
      },
      required: ['op'],
    },
  },
  // ---- Native Ask-User-Question + Agent-Native App Control Tools ----
  {
    id: 'ask_user_question',
    name: 'ask_user_question',
    description:
      'Ask the user 1-3 structured multiple-choice (or custom text) clarifying questions inline in Chat or Code Mode and wait for their answers before proceeding.',
    category: 'system',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short card header (e.g. "Choose architecture approach")' },
        questions: {
          type: 'array',
          description: 'Array of { id, question, options: [{ label, description? }], multiSelect?, allowCustom? }',
        },
      },
      required: ['questions'],
    },
  },
  {
    id: 'app_switch_mode',
    name: 'app_switch_mode',
    description:
      'Switch Otto between Chat Mode and Code IDE Mode (and optionally open a specific file/line or carry context into Code Mode).',
    category: 'system',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        mode: { type: 'string', description: 'Target view mode', enum: ['chat', 'code'] },
        filePath: { type: 'string', description: 'Optional file path to open in Code Canvas' },
        line: { type: 'number', description: 'Optional line number to jump to' },
        handoffSummary: { type: 'string', description: 'Optional context note to carry into the Code bubble' },
      },
      required: ['mode'],
    },
  },
  {
    id: 'app_set_agent_mode',
    name: 'app_set_agent_mode',
    description:
      'Dynamically swap Otto Stride mode between Instinct (adaptive), Plan (blueprint), Ask (read-only), and Sprint (full autonomous execution).',
    category: 'system',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        mode: { type: 'string', description: 'Stride mode', enum: ['instinct', 'plan', 'ask', 'sprint'] },
      },
      required: ['mode'],
    },
  },
  {
    id: 'app_set_theme',
    name: 'app_set_theme',
    description: 'Change Otto UI theme live (cyberpunk, obsidian, magma, matrix, nordic, synthwave).',
    category: 'system',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        theme: { type: 'string', description: 'Theme ID', enum: ['cyberpunk', 'obsidian', 'magma', 'matrix', 'nordic', 'synthwave'] },
      },
      required: ['theme'],
    },
  },
  {
    id: 'app_set_model',
    name: 'app_set_model',
    description: 'Change the active Ollama model, context window size (numCtx), or Thinking toggle live in Otto.',
    category: 'system',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        model: { type: 'string', description: 'Installed Ollama model tag (e.g. qwen3.5:4b, qwen2.5-coder:7b)' },
        numCtx: { type: 'number', description: 'Context size (2048..131072)' },
        enableThinking: { type: 'boolean', description: 'Enable or disable deep thinking mode' },
      },
      required: [],
    },
  },
  {
    id: 'app_open_panel',
    name: 'app_open_panel',
    description: 'Open or focus an Otto workspace panel or Settings section (models, tools, graphify, files, shell, voice, permissions, settings).',
    category: 'system',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        panel: {
          type: 'string',
          description: 'Panel or settings view to open',
          enum: ['chat', 'models', 'training', 'tools', 'files', 'graphify', 'shell', 'voice', 'permissions', 'sessions', 'boards', 'settings'],
        },
        settingsSection: { type: 'string', description: 'Optional Settings category if panel is settings' },
      },
      required: ['panel'],
    },
  },
  {
    id: 'app_open_file',
    name: 'app_open_file',
    description: 'Open any workspace file directly inside Otto Code Canvas at an optional line number.',
    category: 'filesystem',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative or absolute file path' },
        line: { type: 'number', description: 'Optional 1-based line number' },
      },
      required: ['path'],
    },
  },
  {
    id: 'spider_choreograph',
    name: 'spider_choreograph',
    description:
      'Command Otto’s live brushed-metal spider companion on screen to perform a single action or a chained multi-step sequence (move/inspect text, fire laser, breach divider, probe outer wall, web swing, web yank, web pull, deploy drones that strafe text and sometimes dive-bomb it, climb wall, ceiling prowl, spawn desk, backflip, tuck roll, hop, groom, express emotion, sleep/wake). All damage is visual and heals.',
    category: 'system',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'move_to',
            'inspect_text',
            'fire_laser',
            'tazer_laser',
            'breach_divider',
            'tunnel',
            'probe_outer_wall',
            'web_swing',
            'web_yank',
            'web_pull',
            'deploy_drones',
            'climb_wall',
            'ceiling_prowl',
            'spawn_desk',
            'backflip',
            'tuck_roll',
            'hop',
            'groom',
            'express',
            'sleep',
            'wake',
          ],
          description: 'Single action to perform (use sequence for multi-step chains)',
        },
        target: {
          type: 'string',
          description: 'UI area (chat|code|shell|files|input|divider|left|right|center|top|bottom) or code/text phrase to locate',
        },
        direction: {
          type: 'string',
          enum: ['left', 'right', 'up', 'down'],
          description: 'Optional direction for swing/flip/wall/laser',
        },
        emotion: {
          type: 'string',
          enum: ['normal', 'focused', 'startled', 'curious', 'happy', 'sleepy', 'smug'],
          description: 'Optional eye expression to display',
        },
        caption: {
          type: 'string',
          description: 'Optional short visor HUD caption (<= 48 chars)',
        },
        durationMs: {
          type: 'number',
          description: 'Optional duration in ms (e.g. 2200 for laser or 5000 for desk)',
        },
        sequence: {
          type: 'array',
          description:
            'Optional ordered array of up to 8 steps ({action, target?, direction?, emotion?, caption?, durationMs?, pauseAfterMs?}) chained back-to-back',
        },
      },
      required: [],
    },
  },
  // ---- Native Windows-Level OS Control Tools (gated by top-bar Windows Control toggle) ----
  {
    id: 'windows_browser_open',
    name: 'windows_browser_open',
    description:
      'Open a URL, web search, or specific/latest YouTube video in a new tab of Brave, Chrome, Edge, Firefox, or default browser.',
    category: 'system',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Direct URL to open (https://...)' },
        youtubeQuery: {
          type: 'string',
          description:
            'YouTube video or channel lookup (e.g. "Fireship latest video" — resolves and opens the actual video URL directly!)',
        },
        searchQuery: { type: 'string', description: 'Web search query to open in a new tab' },
        browser: {
          type: 'string',
          description: 'Browser to open tab in',
          enum: ['default', 'brave', 'chrome', 'edge', 'firefox'],
        },
        incognito: { type: 'boolean', description: 'Open in private/incognito window (default false)' },
      },
      required: [],
    },
  },
  {
    id: 'windows_power_control',
    name: 'windows_power_control',
    description:
      'Control Windows PC power state: put computer to sleep, lock screen, turn off display, hibernate, restart, shut down, or cancel pending shutdown.',
    category: 'system',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          description: 'Power action to execute',
          enum: ['sleep', 'lock', 'display_off', 'hibernate', 'restart', 'shutdown', 'cancel_shutdown'],
        },
      },
      required: ['action'],
    },
  },
  {
    id: 'windows_launch_app',
    name: 'windows_launch_app',
    description:
      'Launch a Windows application by friendly name or executable (e.g. brave, chrome, spotify, discord, vscode, notepad, calculator, explorer, terminal, taskmgr, steam, obs, blender).',
    category: 'system',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        app: { type: 'string', description: 'Application name or executable path' },
        args: { type: 'string', description: 'Optional command-line arguments' },
      },
      required: ['app'],
    },
  },
  {
    id: 'windows_media_volume',
    name: 'windows_media_volume',
    description:
      'Control Windows master audio volume and media playback (set volume %, volume up/down, mute toggle, play/pause, next/previous track).',
    category: 'system',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          description: 'Audio or media control action',
          enum: ['set_volume', 'volume_up', 'volume_down', 'mute_toggle', 'play_pause', 'next_track', 'prev_track'],
        },
        level: { type: 'number', description: 'Target volume percentage 0-100 (for set_volume) or step count (default 5)' },
      },
      required: ['action'],
    },
  },
  {
    id: 'windows_window_manage',
    name: 'windows_window_manage',
    description:
      'List open Windows desktop windows, bring/focus a window by title, minimize/maximize/close a window, or minimize all windows.',
    category: 'system',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          description: 'Window management action',
          enum: ['list', 'focus', 'minimize', 'maximize', 'close', 'minimize_all'],
        },
        titleQuery: { type: 'string', description: 'Substring of the target window title (e.g. "Brave", "Spotify", "Code")' },
      },
      required: ['action'],
    },
  },
  {
    id: 'windows_system_settings',
    name: 'windows_system_settings',
    description:
      'Open a Windows Settings page (wifi, bluetooth, sound, display, powersleep, microphone, apps, windowsupdate, personalization, defaultapps) or check battery/power status.',
    category: 'system',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        page: {
          type: 'string',
          description: 'Windows Settings page or "battery_status"',
          enum: [
            'home',
            'wifi',
            'bluetooth',
            'sound',
            'display',
            'powersleep',
            'microphone',
            'apps',
            'windowsupdate',
            'personalization',
            'defaultapps',
            'battery_status',
          ],
        },
      },
      required: ['page'],
    },
  },
  // ---- Homemade Zero-Setup Deferred Superpower Tools (Timers, Docs, Charts, Maps, OS, Media) ----
  {
    id: 'set_timer',
    name: 'set_timer',
    description: 'Start a live countdown timer or reminder with a native Windows desktop notification when it finishes.',
    category: 'system',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        label: { type: 'string', description: 'Reminder label (e.g. "Check build" or "Stretch break")' },
        seconds: { type: 'number', description: 'Duration in seconds (e.g. 300 for 5 minutes)' },
      },
      required: ['label', 'seconds'],
    },
  },
  {
    id: 'list_timers',
    name: 'list_timers',
    description: 'List active countdown timers and remaining time.',
    category: 'system',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    id: 'cancel_timer',
    name: 'cancel_timer',
    description: 'Cancel an active timer by ID or label.',
    category: 'system',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: { timerId: { type: 'string', description: 'Timer ID or label substring' } },
      required: ['timerId'],
    },
  },
  {
    id: 'create_document',
    name: 'create_document',
    description: 'Create a formatted Markdown report, styled HTML document, CSV spreadsheet, or SVG file cleanly inside the workspace.',
    category: 'filesystem',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Output file path (e.g. docs/report.md or reports/summary.html)' },
        format: { type: 'string', description: 'Document format', enum: ['markdown', 'html', 'csv', 'svg'] },
        title: { type: 'string', description: 'Document title' },
        content: { type: 'string', description: 'Body content (Markdown, HTML body, CSV rows, or SVG markup)' },
      },
      required: ['path', 'format', 'content'],
    },
  },
  {
    id: 'render_visual_chart',
    name: 'render_visual_chart',
    description: 'Render a crisp dark-mode SVG bar/line chart and return a Markdown image data URI that renders inline right in Chat!',
    category: 'system',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Chart title' },
        type: { type: 'string', description: 'Chart type', enum: ['bar', 'line'] },
        labels: { type: 'array', description: 'Array of x-axis labels' },
        values: { type: 'array', description: 'Array of numeric values matching labels' },
      },
      required: ['title', 'labels', 'values'],
    },
  },
  {
    id: 'map_geocode',
    name: 'map_geocode',
    description: 'Look up geographic coordinates, address details, and an OpenStreetMap link for any place via OpenStreetMap Nominatim (zero API key).',
    category: 'web',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Place, city, address, or landmark to geocode' },
      },
      required: ['query'],
    },
  },
  {
    id: 'send_notification',
    name: 'send_notification',
    description: 'Send a native Windows desktop notification toast with a title and message.',
    category: 'system',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Notification title' },
        body: { type: 'string', description: 'Notification message' },
      },
      required: ['title', 'body'],
    },
  },
  {
    id: 'open_url_or_app',
    name: 'open_url_or_app',
    description: 'Open an https:// URL in the default browser or reveal a local workspace file in Windows Explorer.',
    category: 'system',
    builtin: true,
    enabled: true,
    defaultPolicy: 'ask',
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'https:// URL or local workspace file path' },
      },
      required: ['target'],
    },
  },
  {
    id: 'take_screenshot',
    name: 'take_screenshot',
    description: 'Capture a screenshot of the current desktop screen and attach it as an inline image.',
    category: 'system',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: { screen: { type: 'number', description: 'Which screen when there are several: 1, 2, ... (default: the main one)' } },
      required: [],
    },
  },
  // ---- Native Adaptive RSI & Long-Horizon Reliability Tools ----
  {
    id: 'rsi_inspect',
    name: 'rsi_inspect',
    description:
      'Inspect Otto’s own Adaptive RSI Journal: recent turn scores, recurring error hotspots, live/quarantine lessons, model capability matrix, co-edit graph, and workflow macros.',
    category: 'memory',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        section: {
          type: 'string',
          enum: ['summary', 'hotspots', 'rules', 'models', 'router', 'macros', 'shadow'],
          description: 'Which RSI section to inspect (default: summary)',
        },
        limit: { type: 'number', description: 'Max entries to return (default 8)' },
      },
      required: [],
    },
  },
  {
    id: 'rsi_propose_upgrade',
    name: 'rsi_propose_upgrade',
    description:
      'Propose a safe, quarantined harness upgrade (playbook lesson, tool router trigger, co-edit link, output compressor pattern, or workflow macro). Cannot touch safety or system prompt.',
    category: 'memory',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: ['lesson', 'router_boost', 'co_edit', 'compressor_pattern', 'macro'],
          description: 'Type of quarantined harness improvement to propose',
        },
        title: { type: 'string', description: 'Short label or error template' },
        detail: { type: 'string', description: 'Evidence, regex pattern, or second file path' },
        toolName: { type: 'string', description: 'Target tool name (for router_boost or lesson)' },
        terms: { type: 'array', description: 'Trigger keywords (for router_boost)' },
        steps: { type: 'array', description: 'Ordered macro steps [{tool, argTemplate}] (for macro)' },
      },
      required: ['kind', 'title'],
    },
  },
  {
    id: 'rsi_run_macro',
    name: 'rsi_run_macro',
    description:
      'Execute a promoted (live) verified multi-step workflow macro in one deterministic call (still enforces all safety & approval checks per step).',
    category: 'system',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        macroId: { type: 'string', description: 'Macro ID or exact name from rsi_inspect' },
        vars: { type: 'object', description: 'Optional template variable overrides (e.g. { path: "src/app.ts" })' },
      },
      required: ['macroId'],
    },
  },
  {
    id: 'horizon_update_plan',
    name: 'horizon_update_plan',
    description:
      'Your task list, shown live to the user. For work with 3+ steps, call it first with every step, then again as you go: mark one step in_progress before starting it and done when finished.',
    category: 'memory',
    builtin: true,
    enabled: true,
    defaultPolicy: 'allow',
    parameters: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          description: 'All steps, in order: [{ label: string, status: "pending" | "in_progress" | "done" }]',
        },
        note: { type: 'string', description: 'Optional brief working-memory note (<= 140 chars)' },
      },
      required: ['items'],
    },
  },
];

export const MCP_TEMPLATES: Omit<MCPServerConfig, 'id'>[] = [
  {
    name: 'Context7 Live Docs MCP',
    description: 'Upstash Context7 — pulls up-to-date library docs & exact API snippets (github.com/upstash/context7)',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@upstash/context7-mcp@latest'],
    enabled: false,
  },
  {
    name: 'Playwright Browser MCP',
    description: 'Microsoft Playwright — fast accessibility-tree web browsing, scraping & UI testing (github.com/microsoft/playwright-mcp)',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@playwright/mcp@latest'],
    enabled: false,
  },
  {
    name: 'Blender 3D MCP',
    description: 'Create, inspect, and render 3D scenes directly inside Blender via natural language (github.com/ahujasid/mcp-for-blender)',
    transport: 'stdio',
    command: 'uvx',
    args: ['mcp-for-blender'],
    enabled: false,
  },
  {
    name: 'Windows OS Control MCP',
    description: 'Native Windows UI Automation desktop control — click, type, inspect windows & apps (github.com/CursorTouch/Windows-MCP)',
    transport: 'stdio',
    command: 'uvx',
    args: ['windows-mcp'],
    enabled: false,
  },
  {
    name: 'OpenStreetMap Geospatial MCP',
    description: 'Full OpenStreetMap geocoding, Overpass POI search, and routing (github.com/jagan-shanmugam/open-streetmap-mcp)',
    transport: 'stdio',
    command: 'uvx',
    args: ['osm-mcp-server'],
    enabled: false,
  },
  {
    name: 'Serena Semantic Code MCP',
    description: 'LSP/Tree-sitter semantic symbol navigation & cross-file refactoring (github.com/oraios/serena)',
    transport: 'stdio',
    command: 'uvx',
    args: ['--from', 'git+https://github.com/oraios/serena', 'serena', 'start-mcp-server'],
    enabled: false,
  },
  {
    name: 'Office Word (.docx) MCP',
    description: 'Create & format rich Microsoft Word .docx documents with tables & styles (github.com/GongRzhe/Office-Word-MCP-Server)',
    transport: 'stdio',
    command: 'uvx',
    args: ['--from', 'office-word-mcp-server', 'word_mcp_server'],
    enabled: false,
  },
  {
    name: 'Mermaid Diagrams MCP',
    description: 'Generate & render flowcharts, sequence, architecture & ER diagrams (github.com/hustcc/mcp-mermaid)',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', 'mcp-mermaid'],
    enabled: false,
  },
  {
    name: 'Desktop Commander MCP',
    description: 'Advanced OS terminal control, background process management & diff editing (github.com/wonderwhy-er/DesktopCommanderMCP)',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@wonderwhy-er/desktop-commander@latest'],
    enabled: false,
  },
  {
    name: 'MarkItDown Docs MCP',
    description: 'Microsoft MarkItDown — convert PDFs, DOCX, Excel, PPTX & audio metadata to clean Markdown (github.com/microsoft/markitdown)',
    transport: 'stdio',
    command: 'uvx',
    args: ['markitdown-mcp'],
    enabled: false,
  },
  {
    name: 'Repomix Codebase Packer MCP',
    description: 'Pack entire repositories or subdirectories into compressed AI-ready context (github.com/yamadashy/repomix)',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', 'repomix', '--mcp'],
    enabled: false,
  },
  {
    name: 'Filesystem MCP',
    description: 'Official MCP server for structured multi-directory file access',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-filesystem', '.'],
    enabled: false,
  },
  {
    name: 'Memory Graph MCP',
    description: 'Persistent entity/relation knowledge graph server over stdio',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-memory'],
    enabled: false,
  },
  {
    name: 'Sequential Thinking MCP',
    description: 'Structured step-by-step reasoning boost for smaller local models',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-sequential-thinking'],
    enabled: false,
  },
  {
    name: 'Fetch Web MCP',
    description: 'Web content fetching & clean Markdown extraction server',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-fetch'],
    enabled: false,
  },
  {
    name: 'GitHub API MCP',
    description: 'Search GitHub repos, issues, PRs & code (set GITHUB_PERSONAL_ACCESS_TOKEN in env)',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-github'],
    enabled: false,
  },
  {
    name: 'Local HTTP MCP',
    description: 'Connect to any local or remote MCP JSON-RPC HTTP endpoint',
    transport: 'http',
    url: 'http://127.0.0.1:8080/mcp',
    enabled: false,
  },
];

export function buildSafetyPreset(preset: SafetyPreset, workspacePath: string): SafetyConfig {
  const baseToolPolicies: Record<string, 'allow' | 'ask' | 'deny'> = {};
  const strictAutoAllow = new Set([
    'read_file',
    'list_directory',
    'search_files',
    'repo_map',
    'symbol_lookup',
    'git_status',
    'git_diff',
    'graph_query',
    'memory_recall',
    'calculate',
    'system_info',
    'rename_assistant',
    'spawn_ottobot',
    'message_ottobot',
    'list_ottobots',
    'stop_ottobot',
    'report_to_lead',
    'send_agent_message',
    'message_board',
    'tool_search',
    'file_outline',
    'find_references',
    'multi_read_files',
    'file_stat_tree',
    'git_log',
    'git_blame_lines',
    'run_diagnostics',
    'port_inspector',
    'process_list',
    'env_inspect',
    'csv_inspect',
    'regex_test',
    'hash_encode',
    'ask_user_question',
    'app_switch_mode',
    'app_set_agent_mode',
    'app_set_theme',
    'app_set_model',
    'app_open_panel',
    'app_open_file',
    'spider_choreograph',
    'set_timer',
    'list_timers',
    'cancel_timer',
    'create_document',
    'render_visual_chart',
    'map_geocode',
    'send_notification',
    'take_screenshot',
  ]);
  for (const t of BUILTIN_TOOLS) {
    if (preset === 'strict') {
      baseToolPolicies[t.name] = strictAutoAllow.has(t.name) ? 'allow' : 'ask';
    } else if (preset === 'balanced') {
      baseToolPolicies[t.name] = t.defaultPolicy;
    } else {
      baseToolPolicies[t.name] = 'allow';
    }
  }

  return {
    preset,
    sandboxToWorkspace: preset === 'strict',
    allowedPaths: workspacePath ? [workspacePath] : [],
    blockedPathPatterns: [
      '\\.env($|\\.)',
      'id_rsa',
      '\\.ssh',
      'Windows\\\\System32',
      'AppData\\\\Local\\\\Google\\\\Chrome',
      'credentials',
    ],
    allowedShellPrefixes: [
      'ollama ',
      'git status',
      'git log',
      'git diff',
      'git branch',
      'git show',
      'ls',
      'dir',
      'pwd',
      'echo ',
      'cat ',
      'type ',
      'Get-Content',
      'Get-ChildItem',
      'Select-String',
      'node ',
      'npm test',
      'npm run ',
      'npx tsc',
      'python ',
      'py ',
      'pytest',
      'cargo check',
      'cargo test',
      'go test',
      'nvidia-smi',
    ],
    blockedShellPatterns: [
      'rm\\s+-rf\\s+/',
      'Remove-Item\\s+.*-Recurse.*([A-Za-z]:\\\\$|\\\\Windows)',
      'format\\s+[A-Za-z]:',
      'del\\s+/f\\s+/s\\s+/q\\s+[A-Za-z]:\\\\',
      'shutdown\\s+/[sr]',
      'Stop-Computer',
      'diskpart',
      'reg\\s+delete\\s+HKLM',
      'curl.*\\|.*(sh|bash|iex)',
      'Invoke-Expression.*DownloadString',
    ],
    toolPolicies: baseToolPolicies,
    requireApprovalForWrite: preset === 'strict',
    requireApprovalForShell: preset !== 'autonomous',
    requireApprovalForNetwork: preset === 'strict',
    allowInlineCode: true,
    commandSecrets: [],
    lockCommands: false,
    maxToolStepsPerTurn: preset === 'strict' ? 4 : preset === 'balanced' ? 10 : 14,
    writesAllowedByDefault: true,
    powerConfirmDefaulted: true,
  };
}

export function createDefaultConfig(workspacePath: string): AgentConfig {
  return {
    assistantName: 'Otto',
    assistantNickname: 'Otto',
    enableThinking: true,
    onboardingCompleted: false,
    theme: 'cyberpunk',
    strideMode: 'instinct',
    uiDensity: 'comfortable',
    uiFontFamily: 'inter',
    codeFontFamily: 'jetbrains',
    uiFontSize: 14,
    animationsEnabled: true,
    stopMotion: true,
    spiderEnabled: true,
    mascot: 'otto',
    previewFeatures: {},
    spiderHealSeconds: 2.5,
    spiderModel: '',
    windowsControlEnabled: true,
    windowsControlConfirmPower: true,
    windowsPreferredBrowser: 'default',
    ollamaBaseUrl: 'http://127.0.0.1:11434',
    activeModel: 'qwen3.5:9b',
    workspacePath,
    systemPrompt: SYSTEM_PROMPT_PRESETS[0].prompt,
    temperature: 0.3,
    topP: 0.9,
    numCtx: 16384,
    numGpu: 99,
    repeatPenalty: 1.08,
    safety: buildSafetyPreset('balanced', workspacePath),
    intelligence: {
      graphRagEnabled: true,
      graphTopK: 6,
      planActVerify: true,
      jsonToolRepair: true,
      autoContextCompress: true,
      contextCompressThresholdTokens: 5200,
      injectWorkspaceTree: true,
      dualModelRouting: false,
      fastModel: 'qwen3.5:4b',
      smartModel: 'qwen3.5:9b',
      embedModel: 'qwen3-embedding:0.6b',
      extractEpisodicMemory: true,
      fimEnabled: true,
      fimModel: '',
      pinEmbeddingsToCpu: true,
      reflexionEnabled: true,
      astPrefetchEnabled: true,
      windowControlList: true,
      requirementCheckGate: false,
      replyGuard: true,
      kvCacheStablePrefix: true,
      compressToolOutputs: true,
      stuckStepEscalation: true,
      escalationModel: '',
      criticVerifyEnabled: false,
      recordTrainingTraces: true,
      rsiJournalEnabled: true,
      rsiJudgeOnFailure: false,
      rsiSelfTuningEnabled: true,
      rsiHorizonLedgerEnabled: true,
      rsiIdleConsolidationEnabled: true,
      idleUnloadMinutes: 2,
      unloadOnBackground: true,
      prewarmOnType: true,
    },
    voice: {
      hotkey: 'CommandOrControl+Shift+Space',
      sttEngine: 'auto',
      whisperModel: 'base.en',
      whisperDevice: 'auto',
      ttsEngine: 'auto',
      ttsVoice: '',
      ttsRate: 1.05,
      ttsPitch: 1.0,
      autoSpeakResponses: true,
      vadSilenceMs: 1350,
      vadThreshold: 0.018,
      conciseVoicePrompt: true,
      floatingHudOnHotkey: true,
      wakeWordEnabled: false,
      wakeWordPhrase: 'hey otto',
    },
    cloud: {
      enabled: false,
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      hasApiKey: false,
      autoEscalateOnFailure: false,
    },
    updates: {
      autoCheck: true,
      autoUpdate: false,
      branch: '',
      sourceRepoPath: '',
    },
    mcpServers: MCP_TEMPLATES.slice(0, 2).map((tpl, idx) => ({
      ...tpl,
      id: `mcp-tpl-${idx + 1}`,
      status: 'disconnected',
    })),
    connectors: [
      {
        id: 'conn-local-notes',
        name: 'Workspace Notes Vault',
        type: 'obsidian_vault',
        enabled: true,
        localPath: workspacePath,
        description: 'Indexes markdown notes into Graphify for persistent long-term recall',
      },
      {
        id: 'conn-langserve',
        name: 'Local LangServe Bridge',
        type: 'langchain_serve',
        enabled: false,
        endpoint: 'http://127.0.0.1:8000',
        description: 'Connect a local LangChain / LangGraph FastAPI LangServe runnable',
      },
    ],
    langchain: {
      enabled: false,
      langServeUrl: 'http://127.0.0.1:8000/agent/invoke',
      chainMode: 'react_agent',
      enableLangSmithTracing: false,
      langSmithProject: 'simpleagent-local',
      langSmithApiKey: '',
      memoryStrategy: 'summary_graph',
    },
  };
}

export const BUILTIN_AGENT_PACKS: AgentPack[] = [
  {
    formatVersion: 1,
    id: 'pack-code-guide',
    name: 'Otto Code Guide',
    description: 'Precision local codebase navigator with RepoMap, surgical diffs, and live compiler diagnostics.',
    author: 'Otto',
    assistantName: 'Otto',
    assistantNickname: 'Otto',
    recommendedModel: 'ministral-3:8b',
    safetyPreset: 'balanced',
    systemPrompt: SYSTEM_PROMPT_PRESETS[1].prompt,
    customTools: [],
    mcpServers: [],
  },
  {
    formatVersion: 1,
    id: 'pack-python-data',
    name: 'Python & Data Science Studio',
    description: 'Tuned for Python scripts, pandas/PyTorch debugging, and quick CSV/JSON inspection tools.',
    author: 'Otto',
    assistantName: 'Otto Py',
    assistantNickname: 'Py',
    recommendedModel: 'qwen3.5:9b',
    safetyPreset: 'balanced',
    systemPrompt: `You are Otto Py, a sharp local Python & Data Science companion.
- Inspect datasets, virtual environments, and tracebacks before proposing surgical fixes.
- Prefer vectorized numpy/pandas and clean type hints. Always cite exact file:line numbers.`,
    customTools: [
      {
        id: 'pack-tool-csv-peek',
        name: 'csv_peek',
        description: 'Inspect the headers and first N rows of a local CSV file inside the workspace.',
        category: 'custom',
        builtin: false,
        enabled: true,
        defaultPolicy: 'allow',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Path to CSV file' },
            rows: { type: 'number', description: 'Number of rows to preview (default 10)' },
          },
          required: ['path'],
        },
        code: `const text = ctx.readFile(String(args.path || ''));
const lines = text.split(/\\r?\\n/).filter(Boolean);
const count = Math.min(30, Number(args.rows || 10));
return { totalLines: lines.length, header: lines[0] || '', preview: lines.slice(1, count + 1) };`,
      },
    ],
    mcpServers: [],
  },
  {
    formatVersion: 1,
    id: 'pack-security-auditor',
    name: 'Local Security & Code Auditor',
    description: 'Read-only strict audit preset focused on secrets, injection risks, and auth checks.',
    author: 'Otto',
    assistantName: 'Sentinel',
    assistantNickname: 'Sentinel',
    recommendedModel: 'qwen3.5:9b',
    safetyPreset: 'strict',
    systemPrompt: `You are Sentinel, a defensive local code security auditor.
- Scan repositories using symbol_lookup, search_files, and read_file for hardcoded secrets, XSS, command injection, path traversal, and broken auth.
- Report findings with severity (Critical/High/Medium/Low), exact file:line, and minimal safe patches via propose_edit.`,
    customTools: [],
    mcpServers: [],
  },
];

function layoutHasPanel(node: LayoutNode, id: string): boolean {
  return node.type === 'pane' ? node.tabs.includes(id as never) : node.children.some((c) => layoutHasPanel(c, id));
}

/**
 * Drops tabs this build doesn't know (a layout saved by a newer build), so the tab strip never
 * looks up a missing panel. A pane left empty shows Chat.
 */
export function dropUnknownPanels(layout: LayoutNode, known: readonly string[]): LayoutNode {
  if (layout.type === 'pane') {
    const tabs = layout.tabs.filter((t) => known.includes(t));
    if (tabs.length === layout.tabs.length) return layout;
    const safeTabs = tabs.length ? tabs : (['chat'] as typeof layout.tabs);
    return { ...layout, tabs: safeTabs, activeTab: safeTabs.includes(layout.activeTab) ? layout.activeTab : safeTabs[0] };
  }
  const children = layout.children.map((c) => dropUnknownPanels(c, known));
  return children.every((c, i) => c === layout.children[i]) ? layout : { ...layout, children };
}

/** Closes these panels' tabs. A pane left empty goes away; the last one shows Chat instead. */
export function withoutPanels(layout: LayoutNode, closed: readonly string[]): LayoutNode {
  const strip = (node: LayoutNode): LayoutNode | null => {
    if (node.type === 'pane') {
      const tabs = node.tabs.filter((t) => !closed.includes(t));
      if (tabs.length === node.tabs.length) return node;
      return tabs.length ? { ...node, tabs, activeTab: tabs.includes(node.activeTab) ? node.activeTab : tabs[0] } : null;
    }
    const kept = node.children.map((c, i) => ({ child: strip(c), size: node.sizes[i] ?? 100 / node.children.length }));
    if (kept.every((k, i) => k.child === node.children[i])) return node;
    const left = kept.filter((k): k is { child: LayoutNode; size: number } => k.child !== null);
    if (left.length < 2) return left[0]?.child ?? null;
    const total = left.reduce((n, k) => n + k.size, 0) || 100;
    return { ...node, children: left.map((k) => k.child), sizes: left.map((k) => Number(((k.size / total) * 100).toFixed(2))) };
  };
  return strip(layout) ?? { type: 'pane', id: 'pane-main', tabs: ['chat'], activeTab: 'chat' };
}

/** Put a narrow Sessions pane at the far left, unless the layout already shows Sessions. */
export function withSessionsPane(layout: LayoutNode): LayoutNode {
  if (layoutHasPanel(layout, 'sessions')) return layout;
  return {
    type: 'split',
    id: 'root-sessions',
    direction: 'horizontal',
    sizes: [16, 84],
    children: [{ type: 'pane', id: 'pane-sessions', tabs: ['sessions'], activeTab: 'sessions' }, layout],
  };
}

export function getLayoutPreset(preset: LayoutPresetName): LayoutNode {
  return withSessionsPane(getBaseLayoutPreset(preset));
}

function getBaseLayoutPreset(preset: LayoutPresetName): LayoutNode {
  switch (preset) {
    case 'workbench':
      return {
        type: 'split',
        id: 'root',
        direction: 'horizontal',
        sizes: [22, 48, 30],
        children: [
          {
            type: 'pane',
            id: 'pane-left',
            tabs: ['files', 'graphify'],
            activeTab: 'files',
          },
          {
            type: 'split',
            id: 'split-center',
            direction: 'vertical',
            sizes: [68, 32],
            children: [
              {
                type: 'pane',
                id: 'pane-chat',
                tabs: ['chat', 'models', 'permissions'],
                activeTab: 'chat',
              },
              {
                type: 'pane',
                id: 'pane-shell',
                tabs: ['shell', 'voice'],
                activeTab: 'shell',
              },
            ],
          },
          {
            type: 'pane',
            id: 'pane-right',
            tabs: ['tools', 'graphify'],
            activeTab: 'tools',
          },
        ],
      };

    case 'tool-studio':
      return {
        type: 'split',
        id: 'root',
        direction: 'horizontal',
        sizes: [62, 38],
        children: [
          {
            type: 'pane',
            id: 'pane-tools',
            tabs: ['tools', 'files'],
            activeTab: 'tools',
          },
          {
            type: 'split',
            id: 'split-right',
            direction: 'vertical',
            sizes: [60, 40],
            children: [
              {
                type: 'pane',
                id: 'pane-chat',
                tabs: ['chat', 'permissions'],
                activeTab: 'chat',
              },
              {
                type: 'pane',
                id: 'pane-shell',
                tabs: ['shell', 'models'],
                activeTab: 'shell',
              },
            ],
          },
        ],
      };

    case 'graph-explorer':
      return {
        type: 'split',
        id: 'root',
        direction: 'horizontal',
        sizes: [24, 46, 30],
        children: [
          {
            type: 'pane',
            id: 'pane-files',
            tabs: ['files', 'models'],
            activeTab: 'files',
          },
          {
            type: 'pane',
            id: 'pane-graph',
            tabs: ['graphify', 'tools'],
            activeTab: 'graphify',
          },
          {
            type: 'split',
            id: 'split-right',
            direction: 'vertical',
            sizes: [65, 35],
            children: [
              {
                type: 'pane',
                id: 'pane-chat',
                tabs: ['chat', 'voice'],
                activeTab: 'chat',
              },
              {
                type: 'pane',
                id: 'pane-shell',
                tabs: ['shell', 'permissions'],
                activeTab: 'shell',
              },
            ],
          },
        ],
      };

    case 'companion':
    default:
      return {
        type: 'split',
        id: 'root',
        direction: 'horizontal',
        sizes: [70, 30],
        children: [
          {
            type: 'pane',
            id: 'pane-main',
            tabs: ['chat', 'models', 'tools', 'permissions'],
            activeTab: 'chat',
          },
          {
            type: 'pane',
            id: 'pane-side',
            tabs: ['files', 'shell', 'graphify', 'voice'],
            activeTab: 'shell',
          },
        ],
      };
  }
}

/** Tools renamed when Rabbits became Ottobots: old saved settings and old-habit model calls still work. */
export const LEGACY_TOOL_NAMES: Record<string, string> = {
  spawn_rabbit: 'spawn_ottobot',
  message_rabbit: 'message_ottobot',
  stop_rabbit: 'stop_ottobot',
  list_rabbits: 'list_ottobots',
};

export function canonicalToolName(name: string): string {
  return LEGACY_TOOL_NAMES[name] ?? name;
}
