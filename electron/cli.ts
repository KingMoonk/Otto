/**
 * Otto CLI: the same agent as the desktop app (tools, memory, Ottobots, boards, safety, slash
 * commands) in a terminal. Runs on Electron's Node (ELECTRON_RUN_AS_NODE=1) via bin/otto.cjs,
 * or `otto.cmd` next to the installed app. Chats are saved with the app's, so they show up in
 * its Sessions tab.
 */
import { explainError } from '../shared/errorHelp';
import { AUTO_CONTINUE_LIMIT, CONTINUE_PROMPT, shouldAutoContinue } from '../shared/autoContinue';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import type {
  ActiveFileContext,
  AgentConfig,
  AgentStrideMode,
  ChatImageAttachment,
  ChatMessage,
  ChatSession,
  ContextBudgetBreakdown,
  PendingApproval,
  PendingUserQuestion,
  ToolCallRecord,
} from '../shared/types';
import { diffChats } from '../shared/chatChanges';
import { AppStore } from './store';
import { DiagnosticLogger } from './logger';
import { OllamaClient } from './ollama';
import { SafetyEngine } from './safety';
import { GraphifyEngine } from './graphify';
import { ShellManager } from './shellManager';
import { MCPManager } from './mcpClient';
import { CodebaseIndexEngine } from './codebaseIndex';
import { HierarchicalMemoryEngine } from './memoryEngine';
import { ProjectRunner } from './projectRunner';
import { CheckpointEngine } from './checkpointEngine';
import { DiagnosticsEngine } from './diagnosticsEngine';
import { CloudFallbackClient } from './cloudClient';
import { ToolEngine } from './toolEngine';
import { AgentRunner } from './agentRunner';
import { RabbitManager } from './rabbitManager';
import { AgentComms } from './agentComms';
import { HooksEngine } from './hooksEngine';
import { ReflexionEngine } from './reflexionEngine';
import { TraceRecorder } from './traceRecorder';
import { RsiJournal } from './rsiJournal';
import { HarnessRsiEngine } from './harnessRsi';
import { createMainSlash } from './mainSlash';
import { sessionContextFor } from '../shared/sessionTree';
import { parseSlash, slashHelpText } from '../shared/slashCommands';
import { goalKickoffPrompt, goalStatusLine, newGoal, nextGoalStep, parseGoalArgs, resumeGoal, goalContinuePrompt, type GoalCommand, type GoalState } from '../shared/goal';
import { runSlash, type SlashApi, type SlashHost } from '../shared/slashRunner';

// ---------- arguments ----------

export interface CliArgs {
  prompt?: string;
  print: boolean;
  cwd?: string;
  model?: string;
  stride?: AgentStrideMode;
  resume?: string | true;
  yes: boolean;
  noThinking: boolean;
  help: boolean;
  version: boolean;
  /** A file to treat as the one open in the editor (path relative to the work folder). */
  activeFile?: string;
  /** Hidden: run the interactive chat even without a terminal (scripted tests). */
  repl: boolean;
  error?: string;
}

const STRIDES: AgentStrideMode[] = ['instinct', 'plan', 'ask', 'sprint'];

export function parseCliArgs(argv: string[]): CliArgs {
  const out: CliArgs = { print: false, yes: false, noThinking: false, help: false, version: false, repl: false };
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    switch (a) {
      case '-h':
      case '--help':
        out.help = true;
        break;
      case '-v':
      case '--version':
        out.version = true;
        break;
      case '-p':
      case '--print':
        out.print = true;
        break;
      case '-C':
      case '--cwd':
        out.cwd = next();
        break;
      case '-m':
      case '--model':
        out.model = next();
        break;
      case '-s':
      case '--stride': {
        const s = String(next() || '').toLowerCase() as AgentStrideMode;
        if (!STRIDES.includes(s)) out.error = `--stride must be one of ${STRIDES.join(', ')}`;
        else out.stride = s;
        break;
      }
      case '-c':
      case '--continue':
        out.resume = true;
        break;
      case '-r':
      case '--resume': {
        const v = argv[i + 1];
        if (v && !v.startsWith('-')) {
          out.resume = v;
          i++;
        } else out.resume = true;
        break;
      }
      case '-y':
      case '--yes':
        out.yes = true;
        break;
      case '--active-file':
        out.activeFile = next();
        break;
      case '--repl':
        out.repl = true;
        break;
      case '--no-thinking':
        out.noThinking = true;
        break;
      default:
        if (a.startsWith('-') && a.length > 1 && !rest.length) out.error = `Unknown option ${a} (see otto --help)`;
        else rest.push(a);
    }
  }
  if (rest.length) out.prompt = rest.join(' ');
  return out;
}

export const CLI_HELP = `Otto CLI — your local Ollama agent in the terminal

Usage
  otto                      start an interactive chat in this folder
  otto "fix the failing test"   start a chat with a first message
  otto -p "summarize README.md"  answer once and exit (pipe-friendly)
  echo "question" | otto -p      read the prompt from stdin

Options
  -C, --cwd <dir>       work in another folder (default: the current folder)
  -m, --model <name>    use this Ollama model for this run
  -s, --stride <mode>   instinct | plan | ask | sprint
  -c, --continue        continue the most recent chat in this folder
  -r, --resume [id]     resume a chat by id (or pick from a list)
  -y, --yes             allow tool calls that would ask for approval
      --active-file <path>  treat this file as open in the editor
      --no-thinking     turn model thinking off for this run
  -v, --version         print the version
  -h, --help            this help

In the chat
  Type a message and press Enter. While Otto works, typing a line steers the running turn.
  @path attaches a file (images are sent as images). Ctrl+C stops the turn; twice exits.
  /help lists slash commands (/clear /new /thinking /context /compact /model /plan …).`;

// ---------- terminal styling ----------

const useColor = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
const sgr = (code: string) => (s: string) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);
const dim = sgr('2');
const bold = sgr('1');
const cyan = sgr('36');
const green = sgr('32');
const red = sgr('31');
const yellow = sgr('33');
const magenta = sgr('35');

// ---------- helpers ----------

const IMAGE_MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };

/** `@src/app.ts` and `@shot.png` → attachments and images; the text keeps the mention. */
export function parseMentions(text: string, ws: string): {
  attachments: { path: string; name: string; content?: string }[];
  images: ChatImageAttachment[];
  missing: string[];
} {
  const attachments: { path: string; name: string; content?: string }[] = [];
  const images: ChatImageAttachment[] = [];
  const missing: string[] = [];
  for (const m of text.matchAll(/(?:^|\s)@("([^"]+)"|[^\s]+)/g)) {
    const raw = (m[2] || m[1]).replace(/[,.;:!?)]+$/, '');
    const full = path.resolve(ws, raw);
    let st: fs.Stats | null = null;
    try {
      st = fs.statSync(full);
    } catch {
      st = null;
    }
    if (!st || !st.isFile()) {
      if (/[/\\.]/.test(raw)) missing.push(raw);
      continue;
    }
    const mime = IMAGE_MIME[path.extname(full).toLowerCase()];
    if (mime) {
      if (st.size <= 8 * 1024 * 1024) {
        images.push({ id: `img-${Date.now()}-${images.length}`, name: path.basename(full), base64: fs.readFileSync(full).toString('base64'), mimeType: mime });
      }
    } else if (st.size <= 600_000) {
      attachments.push({ path: full, name: path.basename(full), content: fs.readFileSync(full, 'utf8') });
    }
  }
  return { attachments, images, missing };
}

function argsSummary(args: Record<string, unknown>): string {
  const pick = args.path ?? args.command ?? args.query ?? args.pattern ?? args.url ?? args.task ?? args.to ?? args.board ?? args.action;
  const s = pick !== undefined ? String(pick) : JSON.stringify(args);
  return s.replace(/\s+/g, ' ').slice(0, 110);
}

function firstLine(s: string, max = 150): string {
  const line = (s || '').split(/\r?\n/).find((l) => l.trim()) || '';
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

/** How many terminal rows `text` (printed from column 0) spans, ignoring color codes. */
export function terminalRows(text: string, columns: number): number {
  const plain = text.replace(/\x1b\[[0-9;]*m/g, '');
  const lines = plain.split('\n');
  let rows = 0;
  lines.forEach((l, i) => {
    // The last piece after a final newline is the (empty) line the cursor sits on.
    if (i === lines.length - 1 && l === '') {
      rows += 1;
      return;
    }
    rows += Math.max(1, Math.ceil(l.length / Math.max(1, columns)));
  });
  return rows;
}

function ago(ts: number): string {
  const m = Math.round((Date.now() - ts) / 60000);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
}

// ---------- main ----------

export async function main(argv: string[]): Promise<number> {
  // This process runs Electron as Node (ELECTRON_RUN_AS_NODE=1, read only at startup). Drop it now so
  // nothing we launch inherits it: an Electron app started with it set can't open a window.
  delete process.env.ELECTRON_RUN_AS_NODE;
  const args = parseCliArgs(argv);
  if (args.help) {
    console.log(CLI_HELP);
    return 0;
  }
  if (args.version) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8')) as { version?: string };
      console.log(`otto ${pkg.version || ''}`.trim());
    } catch {
      console.log('otto');
    }
    return 0;
  }
  if (args.error) {
    console.error(args.error);
    return 2;
  }

  const ws = path.resolve(args.cwd || process.cwd());
  if (!fs.existsSync(ws) || !fs.statSync(ws).isDirectory()) {
    console.error(`Not a folder: ${ws}`);
    return 2;
  }

  let activeFile: ActiveFileContext | undefined;
  if (args.activeFile) {
    const full = path.resolve(ws, args.activeFile);
    try {
      activeFile = {
        path: full,
        relativePath: path.relative(ws, full).replace(/\\/g, '/'),
        language: path.extname(full).slice(1) || 'text',
        content: fs.readFileSync(full, 'utf8'),
      };
    } catch {
      console.error(`Can't read --active-file: ${full}`);
      return 2;
    }
  }

  // Piped stdin with -p (or no TTY) supplies the prompt.
  let prompt = args.prompt;
  const interactive = !args.print && (Boolean(process.stdin.isTTY) || args.repl);
  if (!process.stdin.isTTY && !args.repl && (args.print || !prompt)) {
    const piped = await new Promise<string>((resolve) => {
      let data = '';
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', (c) => (data += c));
      process.stdin.on('end', () => resolve(data));
      // With a prompt already given, don't wait forever on a stdin nobody writes to.
      if (prompt) setTimeout(() => (data ? undefined : (process.stdin.pause(), resolve(''))), 400);
    });
    prompt = [prompt, piped.trim()].filter(Boolean).join('\n\n');
  }
  if (!interactive && !prompt) {
    console.error('Nothing to do: pass a prompt (otto -p "…") or run otto in a terminal.');
    return 2;
  }

  // ---- the same engines the app uses ----
  const store = new AppStore();
  const logger = new DiagnosticLogger(store.dataDir);
  const ollama = new OllamaClient();
  ollama.setLogger(logger);
  const safety = new SafetyEngine(store);
  const graphify = new GraphifyEngine(store);
  const shellManager = new ShellManager();
  const mcpManager = new MCPManager();
  const codeIndex = new CodebaseIndexEngine();
  const memoryEngine = new HierarchicalMemoryEngine(store.dataDir, ollama);
  const projectRunner = new ProjectRunner(store.dataDir);
  const checkpointEngine = new CheckpointEngine(store.dataDir);
  const diagnosticsEngine = new DiagnosticsEngine();
  const cloudClient = new CloudFallbackClient();

  // Input routing: a pending approval/question takes the next line, a busy turn takes steers.
  const lineWaiters: ((line: string | null) => void)[] = [];
  let busy = false;
  let rl: readline.Interface | null = null;
  const ask = (question: string) =>
    new Promise<string | null>((resolve) => {
      process.stdout.write(question);
      lineWaiters.push(resolve);
    });
  const cancelWaiters = () => {
    while (lineWaiters.length > 0) {
      const waiter = lineWaiters.shift();
      waiter?.(null);
    }
  };

  let toolEngine!: ToolEngine;
  const onApproval = async (req: PendingApproval) => {
    if (args.yes) return toolEngine.resolveApproval(req.id, { approved: true, allowForSession: true });
    if (!interactive) {
      process.stderr.write(dim(`\n[denied ${req.toolName}: run with --yes to allow tools that need approval]\n`));
      return toolEngine.resolveApproval(req.id, { approved: false });
    }
    const risk = req.riskLevel === 'high' ? red('high risk') : req.riskLevel === 'medium' ? yellow('medium risk') : 'low risk';
    const rawAns = await ask(`\n${yellow('?')} Allow ${bold(req.toolName)} ${dim(argsSummary(req.args))} (${risk}${req.reason ? `: ${req.reason}` : ''})\n  ${bold('y')} yes · ${bold('a')} always this session · ${bold('n')} no > `);
    if (rawAns === null) {
      return toolEngine.resolveApproval(req.id, { approved: false });
    }
    const ans = rawAns.trim().toLowerCase();
    toolEngine.resolveApproval(req.id, { approved: ans === 'y' || ans === 'yes' || ans === 'a', allowForSession: ans === 'a' });
  };

  toolEngine = new ToolEngine(
    store,
    safety,
    graphify,
    shellManager,
    ollama,
    mcpManager,
    codeIndex,
    memoryEngine,
    projectRunner,
    checkpointEngine,
    (req) => void onApproval(req),
    () => {},
    () => {}
  );
  const agentRunner = new AgentRunner(ollama, graphify, toolEngine, codeIndex, memoryEngine, projectRunner, diagnosticsEngine, cloudClient, undefined, logger);
  const rabbitManager = new RabbitManager(
    store.dataDir,
    ollama,
    toolEngine,
    codeIndex,
    graphify,
    () => {},
    () => {},
    (report) => {
      if (interactive) process.stdout.write(dim(`\n◆ ${report.kind === 'message' ? 'Message' : 'Report'} from ${report.rabbitName}: ${firstLine(report.summary, 120)}\n`));
    },
    logger
  );
  const reflexionEngine = new ReflexionEngine(store.dataDir);
  const traceRecorder = new TraceRecorder(store.dataDir);
  const rsiJournal = new RsiJournal(store.dataDir);
  const harnessRsi = new HarnessRsiEngine(store.dataDir);
  toolEngine.setRabbitManager(rabbitManager);
  const comms = new AgentComms(store.dataDir, rabbitManager);
  rabbitManager.setComms(comms);
  rabbitManager.setDiagnostics(diagnosticsEngine);
  rabbitManager.adoptOrphans(store.getSessions());
  toolEngine.setAgentComms(comms);
  toolEngine.setDiagnosticsEngine(diagnosticsEngine);
  toolEngine.setRsiEngines(rsiJournal, harnessRsi, reflexionEngine);
  agentRunner.setRsiEngines(rsiJournal, harnessRsi);
  agentRunner.setRabbitManager(rabbitManager);
  const hooksEngine = new HooksEngine(store.dataDir, (msg) => logger.info('hooks', msg));
  agentRunner.setHooksEngine(hooksEngine);
  agentRunner.setReflexionEngine(reflexionEngine);
  agentRunner.setTraceRecorder(traceRecorder);
  const mainSlash = createMainSlash({ store, hooksEngine, workspace: () => ws });

  toolEngine.setQuestionHandler((q: PendingUserQuestion) => {
    void (async () => {
      if (!interactive) return toolEngine.resolveQuestion(q.id, { cancelled: true, answers: {} });
      process.stdout.write(`\n${magenta('?')} ${bold(q.title)}${q.context ? `\n  ${dim(q.context)}` : ''}\n`);
      const answers: Record<string, string[]> = {};
      for (const item of q.questions) {
        if (turnAborted) return toolEngine.resolveQuestion(q.id, { cancelled: true, answers: {} });
        process.stdout.write(`  ${item.question}\n`);
        item.options.forEach((o, i) => process.stdout.write(`    ${bold(String(i + 1))}. ${o.label}${o.description ? dim(` — ${o.description}`) : ''}\n`));
        const rawLine = await ask(`  ${dim(item.multiSelect ? 'numbers (comma-separated) or your own answer' : 'number or your own answer')} > `);
        if (rawLine === null || turnAborted) return toolEngine.resolveQuestion(q.id, { cancelled: true, answers: {} });
        const raw = rawLine.trim();
        const nums = raw.split(/[\s,]+/).map((n) => Number(n)).filter((n) => Number.isInteger(n) && n >= 1 && n <= item.options.length);
        answers[item.id] = nums.length && /^[\d\s,]+$/.test(raw) ? nums.map((n) => item.options[n - 1].label) : raw ? [raw] : [];
      }
      toolEngine.resolveQuestion(q.id, { answers });
    })();
  });

  // Live MCP connections for this run (the saved "connected" status belongs to the app's process).
  const mcpLive = new Map<string, Awaited<ReturnType<MCPManager['connect']>>>();
  const runtimeConfig = (): AgentConfig => {
    const base = store.getConfig();
    const graphForWs = graphify.getGraph().workspacePath === ws;
    return {
      ...base,
      surface: 'cli',
      workspacePath: ws,
      windowsControlEnabled: false,
      ...(args.model ? { activeModel: args.model } : {}),
      ...(args.noThinking ? { enableThinking: false } : {}),
      // The knowledge graph on disk belongs to the app's workspace; only use it here if it matches.
      intelligence: { ...base.intelligence, graphRagEnabled: base.intelligence.graphRagEnabled && graphForWs },
      mcpServers: base.mcpServers.map((s) => {
        const live = mcpLive.get(s.id);
        return live?.ok ? { ...s, status: 'connected' as const, discoveredTools: live.tools } : { ...s, status: 'disconnected' as const };
      }),
    };
  };

  // ---- Ollama + index ----
  let cfg = runtimeConfig();
  const status = await ollama.getStatus(cfg.ollamaBaseUrl);
  if (!status.online) {
    process.stderr.write(dim('Starting Ollama…\n'));
    await ollama.startOllamaServer(cfg.ollamaBaseUrl).catch(() => ({ started: false }));
    const again = await ollama.getStatus(cfg.ollamaBaseUrl);
    if (!again.online) {
      console.error(red(`Ollama isn't reachable at ${cfg.ollamaBaseUrl}. Start it (ollama serve) and try again.`));
      return 1;
    }
  }
  try {
    codeIndex.indexWorkspace(ws);
  } catch {
    // a repo map is a bonus, not a requirement
  }
  for (const s of cfg.mcpServers.filter((x) => x.enabled)) {
    void mcpManager.connect(s).then((res) => mcpLive.set(s.id, res)).catch(() => {});
  }

  // ---- session ----
  const newSession = (): ChatSession => ({
    id: `session-${Date.now()}`,
    title: 'Terminal chat',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    model: cfg.activeModel,
    messages: [],
    brief: undefined,
  });
  /** Chats started from the CLI remember their folder in the title suffix, so -c finds them. */
  const folderTag = `· ${path.basename(ws)}`;
  const cliSessions = () => store.getSessions().filter((s) => s.title.endsWith(folderTag));
  let session: ChatSession = newSession();
  if (args.resume) {
    const all = store.getSessions();
    const found =
      args.resume === true
        ? cliSessions().sort((a, b) => b.updatedAt - a.updatedAt)[0]
        : all.find((s) => s.id === args.resume || s.id.endsWith(String(args.resume)));
    if (found) session = found;
    else if (args.resume !== true) process.stderr.write(yellow(`No chat "${args.resume}"; starting a new one.\n`));
  }
  /** The chat as it was last read or saved here, so a save sends only what this terminal changed. */
  let savedSession: ChatSession | null = session.messages.length ? structuredClone(session) : null;
  const persist = () => {
    session.updatedAt = Date.now();
    const before = savedSession?.id === session.id ? [savedSession] : [];
    const changes = diffChats(before, [session]);
    let all = changes ? store.applyChats([changes]) : store.getSessions();
    if (!all.some((s) => s.id === session.id)) {
      // Deleted in the app while it is still in use here: keep it.
      all = store.applyChats([{ added: [session], patched: [], deleted: [] }]);
    }
    // Messages added to this chat in the app meanwhile belong to it here too.
    const now = all.find((s) => s.id === session.id);
    if (now) Object.assign(session, structuredClone(now));
    savedSession = structuredClone(session);
  };

  let lastBudget: ContextBudgetBreakdown | null = null;
  const queued: { text: string; stride?: AgentStrideMode }[] = [];

  // ---- one turn ----
  /** Unfinished turns continued automatically since the user's last own message. */
  let autoContinues = 0;
  let nextTurnIsAuto = false;
  const runTurn = async (text: string, stride?: AgentStrideMode): Promise<ChatMessage | null> => {
    if (!nextTurnIsAuto) autoContinues = 0;
    nextTurnIsAuto = false;
    cfg = runtimeConfig();
    const { attachments, images, missing } = parseMentions(text, ws);
    if (missing.length) process.stdout.write(dim(`(not found: ${missing.join(', ')})\n`));
    // The app may have continued this chat since the last turn here.
    const latest = store.getSessions().find((s) => s.id === session.id);
    if (latest) {
      Object.assign(session, latest);
      savedSession = structuredClone(latest);
    }
    const history = [...session.messages];
    const userMsg: ChatMessage = {
      id: `msg-u-${Date.now()}`,
      role: 'user',
      content: text,
      timestamp: Date.now(),
      attachments: attachments.map((a) => ({ path: a.path, name: a.name })),
      images: images.length ? images : undefined,
    };
    if (session.messages.length === 0) session.title = `${text.replace(/\s+/g, ' ').slice(0, 42)} ${folderTag}`;
    session.messages.push(userMsg);
    persist();

    busy = true;
    turnAborted = false;
    let streamedChars = 0;
    let inThinking = false;
    let atLineStart = true;
    /** Reply text since the last tool line: a stream reset erases it in place on a terminal. */
    let segment = '';
    const write = (s: string) => {
      if (!s) return;
      process.stdout.write(s);
      segment += s;
      atLineStart = s.endsWith('\n');
    };
    const markSegment = () => {
      segment = '';
    };
    const endThinking = () => {
      if (inThinking) {
        write('\n');
        inThinking = false;
      }
    };
    const seenTools = new Set<string>();
    const printTool = (r: ToolCallRecord) => {
      if (r.status === 'pending_approval') return;
      if (r.status === 'running') {
        if (seenTools.has(r.id)) return;
        seenTools.add(r.id);
        endThinking();
        write(`${atLineStart ? '' : '\n'}${cyan('▸')} ${bold(r.name)} ${dim(argsSummary(r.arguments))}\n`);
        markSegment();
        return;
      }
      if (!seenTools.has(r.id)) {
        seenTools.add(r.id);
        endThinking();
        write(`${atLineStart ? '' : '\n'}${cyan('▸')} ${bold(r.name)} ${dim(argsSummary(r.arguments))}\n`);
      }
      const mark = r.status === 'completed' ? green('✓') : r.status === 'denied' ? yellow('⊘') : red('✗');
      write(`${atLineStart ? '' : '\n'}  ${mark} ${dim(firstLine(r.result || r.status))}${r.durationMs ? dim(` (${(r.durationMs / 1000).toFixed(1)}s)`) : ''}\n`);
      markSegment();
    };

    write(`\n${bold(magenta(cfg.assistantNickname || 'Otto'))} ${dim(`· ${cfg.activeModel}`)}\n`);
    markSegment();
    try {
      const msg = await agentRunner.runTurn({
        config: cfg,
        sessionId: session.id,
        sessionContext: sessionContextFor(store.getSessions(), session.id),
        history,
        userPrompt: text,
        attachments,
        images: images.length ? images : undefined,
        activeFile,
        strideMode: stride || cfg.strideMode || 'instinct',
        callbacks: {
          onToken: (t) => {
            endThinking();
            streamedChars += t.length;
            write(t);
          },
          onThinking: (c) => {
            if (!inThinking) {
              write(`${atLineStart ? '' : '\n'}${dim('thinking… ')}`);
              inThinking = true;
            }
            write(dim(c.replace(/\n{2,}/g, '\n')));
          },
          onToolUpdate: printTool,
          onGraphContext: () => {},
          onStatus: () => {},
          onResetStream: () => {
            // The partial reply was discarded (it was reasoning, a tool call, or a steer cut it off).
            inThinking = false;
            if (process.stdout.isTTY && segment) {
              const rows = terminalRows(segment, process.stdout.columns || 80);
              process.stdout.write(`\r${rows > 1 ? `\x1b[${rows - 1}A` : ''}\x1b[J`);
            } else if (segment) {
              process.stdout.write('\n');
            }
            segment = '';
            atLineStart = true;
            streamedChars = 0;
          },
          onBudget: (b) => {
            lastBudget = b;
          },
          onTasks: (tasks) => {
            const done = tasks.filter((t) => t.status === 'done').length;
            const cur = tasks.find((t) => t.status === 'in_progress');
            write(`${atLineStart ? '' : '\n'}${dim(`☐ tasks ${done}/${tasks.length}${cur ? ` · ${cur.label}` : ''}`)}\n`);
          },
        },
      });
      endThinking();
      if (streamedChars === 0 && msg.content) write(msg.content);
      write('\n');
      session.messages.push(msg);
      persist();
      for (const s of msg.unconsumedSteers || []) queued.push({ text: s });
      const goalOn = Boolean(goal && goal.status === 'active');
      if (!msg.unconsumedSteers?.length && shouldAutoContinue(msg, autoContinues, goalOn)) {
        autoContinues += 1;
        nextTurnIsAuto = true;
        write(dim(`↻ still working when the step limit hit — continuing (${autoContinues}/${AUTO_CONTINUE_LIMIT})\n`));
        queued.unshift({ text: CONTINUE_PROMPT });
      }
      return msg;
    } catch (err) {
      endThinking();
      const e = err instanceof Error ? err.message : String(err);
      const help = explainError(e);
      write(`\n${red(help.kind === 'unknown' ? `Error: ${e}` : `${help.title}.`)} ${help.kind === 'unknown' ? '' : help.detail}\n`);
      if (help.kind !== 'unknown') write(dim(`(${e})\n`));
      session.messages.push({ id: `msg-err-${Date.now()}`, role: 'assistant', content: `**Unable to complete response:** ${e}`, timestamp: Date.now(), model: cfg.activeModel });
      persist();
      return null;
    } finally {
      cancelWaiters();
      busy = false;
    }
  };

  const shutdown = (code: number) => {
    try {
      rabbitManager.stopAll();
      toolEngine.processes.stopAll();
      mcpManager.disconnectAll();
      shellManager.killAll();
    } catch {
      // closing anyway
    }
    rl?.close();
    process.exit(code);
  };

  // ---- /goal: keep working across turns until the goal is checked and met ----
  let goal: GoalState | null = null;
  let turnAborted = false;
  const goalCommand = (cmd: GoalCommand): string => {
    if (cmd.kind === 'status') return goalStatusLine(goal);
    if (cmd.kind === 'stop') {
      if (!goal || goal.status !== 'active') return 'No goal is running.';
      goal = { ...goal, status: 'stopped', note: 'stopped by you' };
      if (busy) {
        turnAborted = true;
        cancelWaiters();
        agentRunner.abort();
      }
      return 'Goal stopped. /goal resume picks it up again.';
    }
    if (cmd.kind === 'resume') {
      if (!goal) return 'No goal to resume. Use /goal <what you want done>.';
      goal = resumeGoal({ ...goal, sessionId: session.id });
      queued.push({ text: goalContinuePrompt(goal) });
      return `Resuming goal: ${goal.text}`;
    }
    goal = newGoal(cmd.text, session.id);
    queued.push({ text: goalKickoffPrompt(goal) });
    return `Goal set: ${goal.text}\nOtto keeps working until it checks the goal is met (up to ${goal.maxTurns} turns). /goal stop stops it.`;
  };
  /** After each turn: queue the next goal turn, or say why the goal ended. */
  const afterGoalTurn = (msg: ChatMessage | null) => {
    if (!goal || goal.status !== 'active' || goal.sessionId !== session.id) return;
    const step = nextGoalStep(goal, {
      id: msg?.id || `failed-${Date.now()}`,
      content: msg?.content || '',
      toolCalls: msg?.toolCalls?.length || 0,
      aborted: !msg || turnAborted,
    });
    if (step.action === 'none') return;
    goal = step.goal;
    if (step.action === 'continue') {
      process.stdout.write(dim(`\n◎ goal: ${goal.note} — continuing\n`));
      queued.push({ text: step.prompt });
    } else process.stdout.write(`\n${bold('◎')} ${step.message}\n`);
  };

  // ---- one-shot (-p, or piped) ----
  if (!interactive) {
    let msg: ChatMessage | null;
    const p0 = parseSlash(prompt!);
    if (p0 && p0.name === 'goal') {
      console.log(goalCommand(parseGoalArgs(p0.args)));
      msg = null;
    } else {
      msg = await runTurn(prompt!, args.stride);
      afterGoalTurn(msg);
    }
    while (queued.length) {
      msg = await runTurn(queued.shift()!.text, args.stride);
      afterGoalTurn(msg);
    }
    // `goal` is set inside goalCommand/afterGoalTurn, which TypeScript does not follow here.
    const g = goal as GoalState | null;
    if (g) console.log(goalStatusLine(g));
    if (g && p0?.name === 'goal') {
      shutdown(g.status === 'done' ? 0 : 1);
      return g.status === 'done' ? 0 : 1;
    }
    shutdown(msg ? 0 : 1);
    return msg ? 0 : 1;
  }

  // ---- interactive ----
  const slashApi: SlashApi = {
    indexWorkspace: async () => graphify.indexWorkspace(ws),
    queryGraph: async (q, k) => graphify.retrieveContext(q, k ?? 6, ws),
    getGraph: async () => graphify.getGraph(),
    slashCommand: async (input) => mainSlash.hooks(input) ?? mainSlash.agents(input) ?? safety.handleSlashCommand(input, () => {}),
    ollamaPull: async (model) => {
      let lastPct = -1;
      const res = await ollama.pullModel(runtimeConfig().ollamaBaseUrl, model, (ev) => {
        const pct = Math.floor(ev.percent ?? 0);
        if (pct !== lastPct && pct % 5 === 0) {
          lastPct = pct;
          process.stdout.write(dim(`\r  pulling ${model}: ${pct}% ${ev.status || ''}   `));
        }
      });
      process.stdout.write(res.ok ? green(`\n  ${model} installed.\n`) : red(`\n  Pull failed: ${res.error}\n`));
      return res;
    },
    memoryCompactNow: async (history, opts) => {
      const c = runtimeConfig();
      return memoryEngine.compactHistoryIfNeeded({ config: c, history, historyTokenBudget: Math.max(600, Math.round(c.numCtx * 0.15)), force: true, sessionId: opts?.sessionId, focus: opts?.focus });
    },
  };

  const sideChat = async (question: string) => {
    if (!question) return void process.stdout.write(dim('Usage: /btw <question>\n'));
    const c = runtimeConfig();
    const recent = session.messages.filter((m) => m.role === 'user' || m.role === 'assistant').slice(-6);
    process.stdout.write(dim('(side answer, not saved to this chat)\n'));
    try {
      await ollama.streamChat({
        baseUrl: c.ollamaBaseUrl,
        model: c.activeModel,
        messages: [
          { role: 'system', content: 'Answer the side question briefly. It is separate from the main task.' },
          ...recent.map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content.slice(0, 2000) })),
          { role: 'user', content: question },
        ],
        think: false,
        options: { num_ctx: Math.min(c.numCtx, 8192), temperature: c.temperature },
        onToken: (t) => process.stdout.write(t),
      });
    } catch (err) {
      process.stdout.write(red(String(err instanceof Error ? err.message : err)));
    }
    process.stdout.write('\n');
  };

  const listSessions = () => {
    const mine = cliSessions().sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 15);
    if (!mine.length) return 'No terminal chats in this folder yet.';
    return mine.map((s, i) => `${String(i + 1).padStart(2)}. ${s.title.replace(` ${folderTag}`, '')} ${dim(`(${s.messages.length} msgs, ${ago(s.updatedAt)}, ${s.id})`)}`).join('\n') + `\n${dim('/resume <number or id> to switch')}`;
  };

  /** CLI-only commands, then the shared slash runner (same as the app). */
  const handleCommand = async (line: string): Promise<boolean> => {
    const p = parseSlash(line);
    if (!p) return false;
    if (p.name === 'exit' || p.name === 'quit' || p.name === 'q') shutdown(0);
    if (p.name === 'sessions') {
      console.log(listSessions());
      return true;
    }
    if (p.name === 'resume') {
      const mine = cliSessions().sort((a, b) => b.updatedAt - a.updatedAt);
      const n = Number(p.args);
      const pick = Number.isInteger(n) && n >= 1 ? mine[n - 1] : store.getSessions().find((s) => s.id === p.args || s.id.endsWith(p.args));
      if (!pick) {
        console.log(p.args ? `No chat "${p.args}".` : listSessions());
        return true;
      }
      session = pick;
      savedSession = structuredClone(pick);
      console.log(dim(`Resumed "${pick.title}" (${pick.messages.length} messages).`));
      return true;
    }
    if (p.name === 'help' || p.name === '?') {
      console.log(`${slashHelpText('cli')}\n\nTerminal\n  ${'/sessions'.padEnd(34)} List chats started in this folder\n  ${'/resume <n|id>'.padEnd(34)} Switch to another chat\n  ${'/exit'.padEnd(34)} Quit (also Ctrl+C twice)`);
      return true;
    }
    const host: SlashHost = {
      scope: 'cli',
      api: slashApi,
      config: runtimeConfig(),
      updateConfig: async (fn) => {
        store.saveConfig(fn(store.getConfig()));
      },
      sessionId: session.id,
      messages: session.messages,
      lastBudget,
      memoryState: memoryEngine.getState(ws),
      checkpoints: checkpointEngine.list(),
      newChat: () => {
        session = newSession();
        lastBudget = null;
        console.log(dim('New chat.'));
      },
      clearChat: () => {
        session.messages = [];
        lastBudget = null;
        persist();
        console.log(dim('Chat cleared.'));
      },
      stop: () => agentRunner.abort(),
      send: (text, stride) => queued.push({ text, stride }),
      setViewMode: () => {},
      openSettings: () => {},
      restoreCheckpoint: async (id) => checkpointEngine.restore(id),
      sideChat: (q) => queued.push({ text: `\u0000btw ${q}` }),
      goal: goalCommand,
      exportMarkdown: async (md) => {
        const file = path.join(ws, `otto-chat-${session.id.replace(/\D/g, '').slice(-8) || Date.now()}.md`);
        fs.writeFileSync(file, md, 'utf8');
        return `Saved ${file}`;
      },
    };
    const res = await runSlash(line, host);
    if (!res.handled) return false;
    if (res.output) console.log(res.output);
    return true;
  };

  const processQueue = async () => {
    while (queued.length && !busy) {
      const next = queued.shift()!;
      if (next.text.startsWith('\u0000btw ')) await sideChat(next.text.slice(5));
      else afterGoalTurn(await runTurn(next.text, next.stride ?? args.stride));
    }
    rl?.prompt();
  };

  const c0 = runtimeConfig();
  console.log(`${bold(magenta(c0.assistantName || 'Otto'))} ${dim(`CLI · ${c0.activeModel} · ${Math.round(c0.numCtx / 1024)}K · ${args.stride || c0.strideMode || 'instinct'} · ${ws}`)}`);
  console.log(dim(session.messages.length ? `Resumed "${session.title}" (${session.messages.length} messages).` : '/help for commands · @file to attach · Ctrl+C stops · /exit quits'));

  rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: `${cyan('›')} `, terminal: Boolean(process.stdin.isTTY) });
  let lastSigint = 0;
  rl.on('SIGINT', () => {
    if (busy) {
      turnAborted = true;
      cancelWaiters();
      if (goal && goal.status === 'active') {
        goal = { ...goal, status: 'stopped', note: 'stopped by you' };
      }
      agentRunner.abort();
      process.stdout.write(yellow('\n(stopping…)\n'));
      return;
    }
    if (Date.now() - lastSigint < 1500) shutdown(0);
    lastSigint = Date.now();
    process.stdout.write(dim('\n(Ctrl+C again to exit)\n'));
    rl?.prompt();
  });
  rl.on('close', () => shutdown(0));
  rl.on('line', (raw) => {
    const line = raw.trim();
    const waiter = lineWaiters.shift();
    if (waiter) return waiter(line);
    if (!line) return void (busy || rl?.prompt());
    if (busy) {
      // Allow immediate stop / goal control even while a turn is actively running.
      const lower = line.toLowerCase();
      if (lower === '/stop') {
        turnAborted = true;
        if (goal && goal.status === 'active') {
          goal = { ...goal, status: 'stopped', note: 'stopped by you' };
        }
        agentRunner.abort();
        process.stdout.write(yellow('\n(stopping…)\n'));
        return;
      }
      if (/^\/goal(?:\s+(?:stop|status))?$/i.test(line)) {
        const parsed = parseSlash(line);
        if (parsed) {
          process.stdout.write(`\n${goalCommand(parseGoalArgs(parsed.args))}\n`);
          return;
        }
      }
      // Typing while Otto works steers the running turn.
      if (agentRunner.steer(line)) {
        session.messages.push({ id: `msg-u-steer-${Date.now()}`, role: 'user', content: line, timestamp: Date.now(), steer: true });
        persist();
        process.stdout.write(dim(`\n↪ steering: ${line}\n`));
      } else queued.push({ text: line });
      return;
    }
    void (async () => {
      if (line.startsWith('/') && (await handleCommand(line))) return processQueue();
      queued.push({ text: line });
      await processQueue();
    })();
  });

  if (prompt) queued.push({ text: prompt });
  await processQueue();
  return new Promise<number>(() => {});
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(err instanceof Error ? err.stack || err.message : String(err));
      process.exit(1);
    }
  );
}
