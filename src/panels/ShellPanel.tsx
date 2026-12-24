import React, { useEffect, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { Play, Shield, Square, Terminal as TermIcon, Trash2 } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { getApi } from '../lib/ipc';
import { isTerminalClearCommand } from '../lib/panelHelpers';

const QUICK_CMDS = [
  { label: '/help', cmd: '/help' },
  { label: '/safety', cmd: '/safety status' },
  { label: 'ollama list', cmd: 'ollama list' },
  {
    label: 'nvidia-smi',
    cmd: 'nvidia-smi --query-gpu=name,memory.used,memory.total,utilization.gpu --format=csv',
  },
];

function formatLineForXterm(text: string, stream: 'stdout' | 'stderr' | 'system'): string {
  const crlf = text.replace(/\r?\n/g, '\r\n');
  if (stream === 'stderr') return `\x1b[38;5;203m${crlf}\x1b[0m`;
  if (stream === 'system') return `\x1b[38;5;116m${crlf}\x1b[0m`;
  return crlf;
}

const CODE_FONT_STACKS: Record<string, string> = {
  jetbrains: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
  cascadia: "'Cascadia Code', 'JetBrains Mono', Consolas, monospace",
  fira: "'Fira Code', 'Cascadia Code', Consolas, monospace",
  consolas: "Consolas, 'Cascadia Code', monospace",
};

/** Module-level: survives ShellPanel unmount/remount (view switches, dock moves). */
let mainShellStarted = false;

export const ShellPanel: React.FC = () => {
  const { config, shellLines, clearShellLines } = useApp();
  const api = getApi();
  const [cmdInput, setCmdInput] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [histIdx, setHistIdx] = useState(-1);

  const startedRef = useRef(false);
  const xtermHostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<XTerm | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const lastWrittenIdRef = useRef<string | null>(null);
  const hadLinesRef = useRef(false);
  const interactiveBufRef = useRef('');
  const historyRef = useRef<string[]>([]);
  historyRef.current = history;
  const termHistIdxRef = useRef(-1);

  useEffect(() => {
    const lastLine = shellLines[shellLines.length - 1]?.text || '';
    const shellExited = /\[Shell exited with code\b/i.test(lastLine);
    if (shellExited) mainShellStarted = false;
    // The shared 'main-shell' is started once per app session unless it previously exited.
    if (!startedRef.current && !mainShellStarted) {
      startedRef.current = true;
      mainShellStarted = true;
      void api.shellStart('main-shell');
    }
  }, [api, shellLines]);

  // Mount xterm.js terminal with ANSI 256-color support, ResizeObserver auto-fit, and direct typing
  useEffect(() => {
    const host = xtermHostRef.current;
    if (!host) return;

    const term = new XTerm({
      cursorBlink: config?.animationsEnabled !== false,
      fontSize: Math.max(10, Math.min(20, (config?.uiFontSize || 14) - 2)),
      lineHeight: 1.35,
      fontFamily: CODE_FONT_STACKS[config?.codeFontFamily || 'jetbrains'] || CODE_FONT_STACKS.jetbrains,
      convertEol: true,
      scrollback: 4000,
      theme: {
        background: '#080b10',
        foreground: '#e2e8f0',
        cursor: '#34d399',
        selectionBackground: 'rgba(148, 163, 184, 0.28)',
        black: '#0f172a',
        red: '#f87171',
        green: '#34d399',
        yellow: '#fbbf24',
        blue: '#60a5fa',
        magenta: '#c084fc',
        cyan: '#22d3ee',
        white: '#f1f5f9',
        brightBlack: '#64748b',
      },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    if (host.clientWidth > 0 && host.clientHeight > 0) {
      try {
        fit.fit();
      } catch {
        // ignore initial zero-height layout
      }
    }

    termRef.current = term;
    fitRef.current = fit;

    // Replay any existing lines when panel remounts
    if (shellLines.length === 0) {
      term.writeln(
        '\x1b[38;5;244mOtto CLI Terminal ready. Type directly here or use the bar below for \x1b[38;5;114m/help\x1b[38;5;244m, \x1b[38;5;114m/safety\x1b[38;5;244m, or \x1b[38;5;114mollama pull\x1b[38;5;244m.\x1b[0m'
      );
    } else {
      term.write(shellLines.map((ln) => formatLineForXterm(ln.text, ln.stream)).join(''));
      lastWrittenIdRef.current = shellLines[shellLines.length - 1]?.id || null;
    }

    const submitLine = () => {
      const line = interactiveBufRef.current.trim();
      interactiveBufRef.current = '';
      termHistIdxRef.current = -1;
      term.write('\r\n');
      if (!line) {
        void api.shellWriteRaw('main-shell', '\r\n');
        return;
      }
      setHistory((prev) => [line, ...prev.filter((h) => h !== line).slice(0, 59)]);
      if (isTerminalClearCommand(line)) {
        clearShellLines();
        term.clear();
        return;
      }
      void api.shellExec('main-shell', line);
    };

    const replaceInteractiveLine = (next: string) => {
      const prevLen = interactiveBufRef.current.length;
      if (prevLen > 0) term.write('\b \b'.repeat(prevLen));
      interactiveBufRef.current = next;
      if (next) term.write(next);
    };

    // Forward direct interactive typing (and pastes, which arrive as one multi-char chunk that
    // may contain several lines) right to the shell / slash engine
    const dataDisp = term.onData((data) => {
      if (data === '\x03') {
        interactiveBufRef.current = '';
        termHistIdxRef.current = -1;
        term.write('^C\r\n');
        void api.shellInterrupt('main-shell');
        return;
      }
      // Support ArrowUp / ArrowDown command history inside xterm; ignore other escape sequences
      if (data === '\x1b[A') {
        const list = historyRef.current;
        if (list.length > 0) {
          const nextIdx = Math.min(list.length - 1, termHistIdxRef.current + 1);
          termHistIdxRef.current = nextIdx;
          replaceInteractiveLine(list[nextIdx] || '');
        }
        return;
      }
      if (data === '\x1b[B') {
        const list = historyRef.current;
        if (termHistIdxRef.current <= 0) {
          termHistIdxRef.current = -1;
          replaceInteractiveLine('');
        } else {
          const nextIdx = termHistIdxRef.current - 1;
          termHistIdxRef.current = nextIdx;
          replaceInteractiveLine(list[nextIdx] || '');
        }
        return;
      }
      if (data.charCodeAt(0) === 0x1b) return;
      // Strip bracketed-paste markers if a shell ever enables them
      const chunk = data.replace(/\x1b\[20[01]~/g, '');
      let pending = '';
      const flushPending = () => {
        if (!pending) return;
        interactiveBufRef.current += pending;
        term.write(pending);
        pending = '';
      };
      for (let i = 0; i < chunk.length; i++) {
        const ch = chunk[i];
        if (ch === '\r' || ch === '\n') {
          // Treat CRLF as a single line break
          if (ch === '\r' && chunk[i + 1] === '\n') i++;
          flushPending();
          submitLine();
        } else if (ch === '\x7f' || ch === '\b') {
          flushPending();
          if (interactiveBufRef.current.length > 0) {
            interactiveBufRef.current = interactiveBufRef.current.slice(0, -1);
            term.write('\b \b');
          }
        } else if (ch === '\t') {
          pending += '  ';
        } else if (ch >= ' ') {
          pending += ch;
        }
      }
      flushPending();
    });

    // Ctrl+C copies when text is selected (otherwise it interrupts); Ctrl+V / Ctrl+Shift+V paste
    term.attachCustomKeyEventHandler((ev) => {
      if (ev.type !== 'keydown') return true;
      const mod = ev.ctrlKey || ev.metaKey;
      const key = ev.key.toLowerCase();
      if (mod && key === 'c' && (ev.shiftKey || term.hasSelection())) {
        const sel = term.getSelection();
        if (sel) void navigator.clipboard?.writeText(sel).catch(() => {});
        return false;
      }
      if (mod && key === 'v') {
        // Let the browser fire a native paste event, which xterm turns into onData
        return false;
      }
      return true;
    });

    // Fit at most once per frame, and never while hidden (0×0 would collapse the grid)
    let fitRaf = 0;
    const safeFit = () => {
      fitRaf = 0;
      if (host.clientWidth <= 0 || host.clientHeight <= 0) return;
      try {
        fit.fit();
      } catch {
        // ignore resize errors when hidden
      }
    };
    const ro = new ResizeObserver(() => {
      if (!fitRaf) fitRaf = requestAnimationFrame(safeFit);
    });
    ro.observe(host);

    return () => {
      dataDisp.dispose();
      ro.disconnect();
      if (fitRaf) cancelAnimationFrame(fitRaf);
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
      lastWrittenIdRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep xterm typography and cursor blink synced with user preferences
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.cursorBlink = config?.animationsEnabled !== false;
    term.options.fontSize = Math.max(10, Math.min(20, (config?.uiFontSize || 14) - 2));
    term.options.fontFamily =
      CODE_FONT_STACKS[config?.codeFontFamily || 'jetbrains'] || CODE_FONT_STACKS.jetbrains;
    try {
      fitRef.current?.fit();
    } catch {
      // ignore
    }
  }, [config?.animationsEnabled, config?.codeFontFamily, config?.uiFontSize]);

  // Stream incremental shell output into xterm.js cleanly
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    if (shellLines.length === 0) {
      if (hadLinesRef.current) {
        term.clear();
        hadLinesRef.current = false;
      }
      lastWrittenIdRef.current = null;
      return;
    }
    hadLinesRef.current = true;
    const lastId = lastWrittenIdRef.current;
    let startIdx = 0;
    if (lastId) {
      // Search from the end: the last written line is almost always near the tail
      let idx = -1;
      for (let i = shellLines.length - 1; i >= 0; i--) {
        if (shellLines[i].id === lastId) {
          idx = i;
          break;
        }
      }
      // If the last written line was trimmed out of the (capped) buffer, every remaining line is
      // newer than it, so write them all instead of dropping all but the final chunk.
      startIdx = idx >= 0 ? idx + 1 : 0;
    }
    if (startIdx < shellLines.length) {
      // One batched write for bursts of output instead of one write per chunk
      let out = '';
      for (let i = startIdx; i < shellLines.length; i++) {
        const ln = shellLines[i];
        out += formatLineForXterm(ln.text, ln.stream);
      }
      term.write(out);
    }
    lastWrittenIdRef.current = shellLines[shellLines.length - 1]?.id || null;
  }, [shellLines]);

  const runCmd = async (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    setHistory((prev) => [trimmed, ...prev.filter((h) => h !== trimmed).slice(0, 59)]);
    setHistIdx(-1);

    if (isTerminalClearCommand(trimmed)) {
      interactiveBufRef.current = '';
      termHistIdxRef.current = -1;
      clearShellLines();
      termRef.current?.clear();
      return;
    }

    await api.shellExec('main-shell', trimmed);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const c = cmdInput;
    setCmdInput('');
    await runCmd(c);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (history.length === 0) return;
      const next = Math.min(history.length - 1, histIdx + 1);
      setHistIdx(next);
      setCmdInput(history[next] || '');
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (histIdx <= 0) {
        setHistIdx(-1);
        setCmdInput('');
      } else {
        const next = histIdx - 1;
        setHistIdx(next);
        setCmdInput(history[next] || '');
      }
    }
  };

  return (
    <div className="@container flex-1 min-h-0 flex flex-col bg-[#080b10] font-mono">
      {/* Quick Slash & Ollama Bar */}
      <div className="px-2.5 py-1.5 bg-[#0e131d] border-b border-slate-800/90 flex items-center gap-2 shrink-0">
        <div className="flex items-center gap-1.5 shrink-0">
          <TermIcon className="w-3.5 h-3.5 text-emerald-400" />
          <span className="text-[11px] text-slate-300 font-sans font-medium hidden @sm:inline">ANSI Terminal</span>
          <span className="text-[10px] text-slate-500 hidden @lg:inline truncate max-w-[160px]">
            {config?.workspacePath}
          </span>
        </div>

        {/* These scroll when they do not fit; the buttons after them always stay in reach. */}
        <div className="flex-1 min-w-0 flex items-center gap-1 overflow-x-auto thin-scrollbar">
          {QUICK_CMDS.map((q) => (
            <button
              key={q.label}
              onClick={() => void runCmd(q.cmd)}
              className="px-2 py-0.5 rounded bg-slate-800/80 hover:bg-slate-700 text-[10px] text-slate-200 border border-slate-700/70 transition whitespace-nowrap shrink-0 first:ml-auto"
            >
              {q.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            onClick={() => void api.shellInterrupt('main-shell')}
            className="p-1 rounded bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 transition"
            title="Send Ctrl+C Interrupt"
            aria-label="Send Ctrl+C interrupt"
          >
            <Square className="w-3 h-3" />
          </button>
          <button
            onClick={() => {
              interactiveBufRef.current = '';
              termHistIdxRef.current = -1;
              clearShellLines();
              termRef.current?.clear();
            }}
            className="p-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-slate-200 transition"
            title="Clear terminal"
            aria-label="Clear terminal"
          >
            <Trash2 className="w-3 h-3" />
          </button>
        </div>
      </div>

      {/* xterm.js Full ANSI Terminal Canvas */}
      <div
        ref={xtermHostRef}
        className="flex-1 min-h-0 w-full p-1.5 overflow-hidden bg-[#080b10]"
      />

      {/* Quick Slash & Command Input Bar */}
      <form
        onSubmit={handleSubmit}
        className="px-3 py-1.5 bg-[#0c1018] border-t border-slate-800/90 flex items-center gap-2 shrink-0"
      >
        <div className="flex items-center gap-1.5 text-emerald-400 text-xs shrink-0">
          <Shield className="w-3.5 h-3.5 text-zinc-400" />
          <span>{typeof navigator !== 'undefined' && !/win/i.test(navigator.platform) ? '$' : 'PS>'}</span>
        </div>
        <input
          value={cmdInput}
          onChange={(e) => setCmdInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Type shell command, `ollama pull ...`, or `/safety`, `/allow`, `/help` (or click terminal above)"
          aria-label="Shell command"
          className="flex-1 min-w-0 bg-transparent text-xs text-slate-100 placeholder:text-slate-600 focus:outline-none"
        />
        <button
          type="submit"
          className="shrink-0 px-2.5 py-1 rounded-md bg-zinc-200 hover:bg-white text-zinc-950 text-[11px] font-sans font-medium flex items-center gap-1 transition"
        >
          <Play className="w-3 h-3" />
          Run
        </button>
      </form>
    </div>
  );
};
