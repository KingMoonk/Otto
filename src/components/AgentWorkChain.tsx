import React, { useEffect, useMemo, useRef, useState } from 'react';
import './AgentWorkChain.css';
import {
  AlertTriangle,
  Brain,
  Camera,
  CheckCircle2,
  ChevronRight,
  Code2,
  Cpu,
  ExternalLink,
  FileText,
  Globe,
  Loader2,
  Monitor,
  Network,
  PenLine,
  Search,
  Sparkles,
  Terminal,
  Users,
  Wrench,
  XCircle, Check } from 'lucide-react';
import type { ToolCallRecord } from '../../shared/types';
import { useStayAtEnd } from '../lib/useStayAtEnd';
import {
  parseSearchResults,
  summarizeChain,
  toolFamily,
  toolSubject,
  type AgentChainStep,
  type ToolFamily, type AgentTask } from '../../shared/agentChain';
import {
  isComputerUseTool,
  parseComputerUseResult,
  type ComputerUseBadge,
  type ComputerUseSummary,
} from '../lib/computerUseSummary';

const FAMILY_ICON: Record<ToolFamily, React.ComponentType<{ className?: string }>> = {
  read: FileText,
  edit: PenLine,
  run: Terminal,
  web: Globe,
  search: Search,
  memory: Network,
  agent: Users,
  app: Cpu,
  other: Wrench,
};

function fmtDuration(ms: number): string {
  if (!(ms >= 0)) return '';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s < 10 ? s.toFixed(1) : Math.round(s)}s`;
  return `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`;
}

function wordCount(text: string): number {
  return (text.match(/\S+/g) || []).length;
}

function inlineImage(text?: string): string | null {
  if (!text) return null;
  const m = text.match(/data:image\/(?:png|jpeg|jpg|webp|gif|svg\+xml);base64,[A-Za-z0-9+/=]+/i);
  return m ? m[0] : null;
}

/**
 * Height-animated disclosure (grid rows 0fr -> 1fr). Content mounts on open and stays mounted
 * until the close animation ends, so heavy tool output isn't rendered while hidden.
 */
const Reveal: React.FC<{ open: boolean; children: React.ReactNode }> = ({ open, children }) => {
  const [mounted, setMounted] = useState(open);
  const [shown, setShown] = useState(open);
  useEffect(() => {
    if (open) {
      setMounted(true);
      // Next frame, so the 0fr -> 1fr transition runs from the collapsed state.
      const r = requestAnimationFrame(() => setShown(true));
      return () => cancelAnimationFrame(r);
    }
    setShown(false);
    const t = setTimeout(() => setMounted(false), 340);
    return () => clearTimeout(t);
  }, [open]);
  return (
    <div className={`otto-reveal ${shown ? 'is-open' : ''}`} aria-hidden={!open}>
      <div className="otto-reveal-inner">{mounted ? children : null}</div>
    </div>
  );
};

const Block: React.FC<{ label?: string; tone?: string; children: React.ReactNode; className?: string }> = ({
  label,
  tone = 'text-slate-300',
  children,
  className = '',
}) => (
  <div className="space-y-1">
    {label && <div className="text-[9.5px] uppercase tracking-[0.14em] text-slate-500">{label}</div>}
    <pre
      className={`otto-chain-pre text-[11px] font-mono ${tone} rounded-lg p-2 overflow-auto max-h-72 whitespace-pre-wrap break-words ${className}`}
    >
      {children}
    </pre>
  </div>
);

function clip(text: string, max = 6000): string {
  return text.length > max ? `${text.slice(0, max)}\n… (${(text.length - max).toLocaleString()} more characters)` : text;
}

const BADGE_TONE: Record<ComputerUseBadge['tone'], string> = {
  emerald: 'bg-emerald-500/12 text-emerald-200 border-emerald-500/30',
  amber: 'bg-amber-500/14 text-amber-200 border-amber-500/35',
  rose: 'bg-rose-500/14 text-rose-200 border-rose-500/35',
  cyan: 'bg-cyan-500/12 text-cyan-200 border-cyan-500/30',
};

const STATE_TONE: Record<string, string> = {
  disabled: 'bg-rose-500/15 text-rose-200 border-rose-500/30',
  focused: 'bg-cyan-500/15 text-cyan-200 border-cyan-500/30',
  selected: 'bg-cyan-500/15 text-cyan-200 border-cyan-500/30',
  on: 'bg-emerald-500/15 text-emerald-200 border-emerald-500/30',
  'out of view': 'bg-amber-500/15 text-amber-200 border-amber-500/30',
};

const ComputerUseCard: React.FC<{ cu: ComputerUseSummary; rawResult: string }> = ({ cu, rawResult }) => {
  const inlineControls = cu.controls.slice(0, 10);
  const extraControls = cu.controls.slice(10);

  return (
    <div className="space-y-2">
      {/* Header strip: window / process / screenshot pill */}
      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
        {cu.kind === 'screenshot' ? (
          <Camera className="w-3.5 h-3.5 text-cyan-300 shrink-0" />
        ) : (
          <Monitor className="w-3.5 h-3.5 text-cyan-300 shrink-0" />
        )}
        {cu.windowTitle && <span className="font-medium text-slate-100 truncate max-w-[260px]">{cu.windowTitle}</span>}
        {cu.badge && (
          <span className={`px-1.5 py-0.5 rounded-md border text-[10px] font-mono ${BADGE_TONE[cu.badge.tone]}`}>
            {cu.badge.text}
          </span>
        )}
        {cu.postedInBackground && (
          <span className="px-1.5 py-0.5 rounded-md border border-amber-500/30 bg-amber-500/10 text-amber-200 text-[10px]">
            background input
          </span>
        )}
        {cu.screenshotUnchanged && (
          <span className="px-1.5 py-0.5 rounded-md border border-amber-500/30 bg-amber-500/10 text-amber-200 text-[10px]">
            screen unchanged
          </span>
        )}
      </div>

      {/* Stopped early or refused callout */}
      {cu.stopReason && (
        <div
          className={`rounded-lg border px-2.5 py-1.5 text-[11px] space-y-1 ${
            cu.outcome === 'blocked'
              ? 'border-rose-500/35 bg-rose-950/30 text-rose-100'
              : 'border-amber-500/35 bg-amber-950/25 text-amber-100'
          }`}
        >
          <div className="flex items-start gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span>{cu.stopReason}</span>
          </div>
          {cu.notDone.length > 0 && (
            <div className="flex flex-wrap items-center gap-1 pt-0.5 text-[10px]">
              <span className="text-slate-400">Not done:</span>
              {cu.notDone.map((step, i) => (
                <span key={`${step}-${i}`} className="px-1.5 py-0.5 rounded bg-black/35 border border-white/10 font-mono text-slate-200">
                  {step}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {cu.skippedActions && (
        <div className="text-[10.5px] text-amber-200/90 font-mono px-2 py-1 rounded bg-amber-500/10 border border-amber-500/20">
          Skipped: {cu.skippedActions}
        </div>
      )}

      {cu.newWindowOpened && (
        <div className="text-[11px] text-cyan-100 px-2.5 py-1 rounded-lg bg-cyan-500/10 border border-cyan-500/25">
          New window opened: <span className="font-mono font-medium">“{cu.newWindowOpened}”</span>
        </div>
      )}

      {cu.pageError && (
        <div className="text-[11px] text-rose-100 px-2.5 py-1.5 rounded-lg bg-rose-500/12 border border-rose-500/30 font-mono">
          Page JS error: {cu.pageError}
        </div>
      )}

      {cu.screenshotInfo && (
        <div className="text-[11px] text-slate-300">{cu.screenshotInfo}</div>
      )}

      {/* Numbered UI Automation controls */}
      {(cu.controls.length > 0 || cu.texts.length > 0 || cu.pageTexts.length > 0) && (
        <div className="rounded-lg bg-black/30 border border-white/8 p-2 space-y-1.5">
          <div className="flex items-center justify-between text-[10px] uppercase tracking-[0.12em] text-slate-400">
            <span>
              Controls{cu.controlsTitle ? ` · ${cu.controlsTitle}` : ''}
            </span>
            <span className="font-mono">
              {cu.controls.length + cu.texts.length}
              {cu.moreControlsCount ? ` (+${cu.moreControlsCount} more)` : ''}
            </span>
          </div>
          {inlineControls.length > 0 && (
            <ul className="space-y-1">
              {inlineControls.map((c) => (
                <li key={c.num} className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono">
                  <span className="text-cyan-300 font-semibold shrink-0">#{c.num}</span>
                  <span className="text-slate-400 shrink-0">{c.role}</span>
                  <span className="text-slate-100 truncate max-w-[260px]">
                    {c.name.startsWith('without a name') ? c.name : `“${c.name}”`}
                  </span>
                  {c.value !== undefined && c.value !== '' && (
                    <span className="text-emerald-300/90 truncate max-w-[180px]">= “{c.value}”</span>
                  )}
                  {c.states.map((st) => (
                    <span
                      key={st}
                      className={`px-1.5 py-0 rounded border text-[9.5px] ${
                        STATE_TONE[st] || 'bg-white/5 text-slate-300 border-white/10'
                      }`}
                    >
                      {st}
                    </span>
                  ))}
                </li>
              ))}
            </ul>
          )}
          {extraControls.length > 0 && (
            <details className="pt-0.5">
              <summary className="text-[10.5px] text-cyan-300/80 hover:text-cyan-200 cursor-pointer select-none">
                Show {extraControls.length} more controls
              </summary>
              <ul className="space-y-1 pt-1.5">
                {extraControls.map((c) => (
                  <li key={c.num} className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono">
                    <span className="text-cyan-300 font-semibold shrink-0">#{c.num}</span>
                    <span className="text-slate-400 shrink-0">{c.role}</span>
                    <span className="text-slate-100 truncate max-w-[260px]">
                      {c.name.startsWith('without a name') ? c.name : `“${c.name}”`}
                    </span>
                    {c.value !== undefined && c.value !== '' && (
                      <span className="text-emerald-300/90 truncate max-w-[180px]">= “{c.value}”</span>
                    )}
                    {c.states.map((st) => (
                      <span
                        key={st}
                        className={`px-1.5 py-0 rounded border text-[9.5px] ${
                          STATE_TONE[st] || 'bg-white/5 text-slate-300 border-white/10'
                        }`}
                      >
                        {st}
                      </span>
                    ))}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {cu.texts.length > 0 && (
            <div className="flex flex-wrap gap-1 pt-1 border-t border-white/5">
              {cu.texts.slice(0, 12).map((t) => (
                <span key={t.num} className="px-1.5 py-0.5 rounded bg-white/5 text-[10px] font-mono text-slate-300">
                  <span className="text-cyan-300/80">#{t.num}</span> {t.text}
                </span>
              ))}
              {cu.texts.length > 12 && (
                <span className="text-[10px] text-slate-500 self-center">+{cu.texts.length - 12} texts</span>
              )}
            </div>
          )}
          {cu.pageTexts.length > 0 && (
            <div className="flex flex-wrap items-center gap-1 pt-1 border-t border-white/5">
              <span className="text-[9.5px] uppercase tracking-wider text-slate-500 mr-0.5">Page text:</span>
              {cu.pageTexts.slice(0, 10).map((t, i) => (
                <span key={`${t}-${i}`} className="px-1.5 py-0.5 rounded bg-white/5 text-[10px] text-slate-300">
                  {t}
                </span>
              ))}
              {cu.pageTexts.length > 10 && (
                <span className="text-[10px] text-slate-500">+{cu.pageTexts.length - 10} more</span>
              )}
            </div>
          )}
        </div>
      )}

      {/* Process metadata & stdout/stderr */}
      {cu.processLine && (
        <div className="text-[10.5px] font-mono text-slate-400">
          {cu.processLine}
          {cu.processCommand ? ` · ${cu.processCommand}` : ''}
        </div>
      )}
      {cu.processOutput && (
        <Block label="Program output" tone="text-slate-300">
          {clip(cu.processOutput, 3000)}
        </Block>
      )}
      {!cu.processOutput && !cu.controls.length && !cu.stopReason && !cu.screenshotInfo && rawResult && (
        <Block label="Output" tone="text-slate-300">
          {clip(rawResult, 3000)}
        </Block>
      )}
    </div>
  );
};

interface ToolDetailProps {
  tc: ToolCallRecord;
  workspacePath?: string;
  onOpenFile?: (fullPath: string, line?: number) => void;
  onPreviewImage?: (src: string, alt?: string) => void;
}

/** The verbose view of one tool call, shaped by what kind of tool it is. */
const ToolDetail: React.FC<ToolDetailProps> = ({ tc, workspacePath, onOpenFile, onPreviewImage }) => {
  const fam = toolFamily(tc.name);
  const a = tc.arguments || {};
  const result = tc.result || '';
  const img = inlineImage(result);
  const cu = isComputerUseTool(tc.name) ? parseComputerUseResult(tc.name, result) : null;
  const failed =
    tc.status === 'error' ||
    tc.status === 'denied' ||
    cu?.outcome === 'blocked' ||
    /^(Edit failed|Error|File not found)/.test(result);
  const filePath = typeof a.path === 'string' ? a.path : '';
  const fullPath =
    filePath && workspacePath && !/^([a-zA-Z]:[\\/]|\/)/.test(filePath)
      ? `${workspacePath.replace(/[\\/]+$/, '')}/${filePath.replace(/^\.?[\\/]+/, '')}`
      : filePath;
  const line = typeof a.startLine === 'number' ? a.startLine : typeof a.line === 'number' ? a.line : undefined;

  const fileBar = filePath ? (
    <div className="flex items-center gap-2 text-[11px]">
      <Code2 className="w-3.5 h-3.5 text-cyan-300 shrink-0" />
      <span className="font-mono text-cyan-100 truncate">{filePath}</span>
      {line !== undefined && <span className="text-slate-500">line {line}</span>}
      <span className="flex-1" />
      {onOpenFile && (
        <button
          type="button"
          onClick={() => onOpenFile(fullPath, line)}
          className="otto-chain-chip px-2 py-0.5 rounded-md text-cyan-200 hover:text-white flex items-center gap-1"
        >
          Open in Code <ExternalLink className="w-3 h-3" />
        </button>
      )}
    </div>
  ) : null;

  let body: React.ReactNode;
  if (fam === 'edit' && tc.name === 'edit_file') {
    body = (
      <>
        {fileBar}
        {typeof a.target === 'string' && (
          <Block label="Replaced" tone="text-rose-200/90" className="otto-diff-del">
            {clip(a.target, 3000)}
          </Block>
        )}
        {typeof a.replacement === 'string' && (
          <Block label="With" tone="text-emerald-200/90" className="otto-diff-add">
            {clip(a.replacement, 3000)}
          </Block>
        )}
        {result && <Block label="Result" tone={failed ? 'text-rose-300' : 'text-slate-400'}>{clip(result, 1500)}</Block>}
      </>
    );
  } else if (fam === 'edit' && tc.name === 'write_file') {
    body = (
      <>
        {fileBar}
        {typeof a.content === 'string' && (
          <Block label={`New content · ${a.content.split('\n').length} lines`} tone="text-emerald-200/90" className="otto-diff-add">
            {clip(a.content, 4000)}
          </Block>
        )}
        {result && <Block label="Result" tone={failed ? 'text-rose-300' : 'text-slate-400'}>{clip(result, 1500)}</Block>}
      </>
    );
  } else if (fam === 'read') {
    body = (
      <>
        {fileBar}
        {result && <Block label="What Otto saw" tone={failed ? 'text-rose-300' : 'text-slate-300'}>{clip(result)}</Block>}
      </>
    );
  } else if (cu) {
    body = <ComputerUseCard cu={cu} rawResult={result} />;
  } else if (fam === 'run') {
    const cmd = typeof a.command === 'string' ? a.command : tc.name.replace(/_/g, ' ');
    body = (
      <div className="otto-terminal rounded-lg overflow-hidden">
        <div className="px-2.5 py-1 text-[10px] text-slate-500 border-b border-white/5 flex items-center gap-1.5">
          <Terminal className="w-3 h-3" /> {typeof a.cwd === 'string' ? a.cwd : 'workspace'}
        </div>
        <pre className="p-2.5 text-[11px] font-mono whitespace-pre-wrap break-words max-h-80 overflow-auto">
          <span className="text-emerald-300">$ </span>
          <span className="text-slate-100">{cmd}</span>
          {'\n'}
          <span className={failed ? 'text-rose-300' : 'text-slate-400'}>{clip(result || (tc.status === 'running' ? '…' : ''))}</span>
        </pre>
      </div>
    );
  } else if (tc.name === 'web_search') {
    const results = parseSearchResults(result);
    body = (
      <>
        <div className="flex items-center gap-2 text-[11px]">
          <Search className="w-3.5 h-3.5 text-sky-300" />
          <span className="text-sky-100">“{String(a.query || '')}”</span>
          {results.length > 0 && <span className="text-slate-500">{results.length} results</span>}
        </div>
        {results.length > 0 ? (
          <ol className="space-y-1.5">
            {results.map((r, i) => (
              <li key={`${r.url}-${i}`} className="otto-chain-result rounded-lg px-2.5 py-1.5" style={{ animationDelay: `${i * 45}ms` }}>
                <a href={r.url} target="_blank" rel="noreferrer" className="text-[11.5px] text-sky-200 hover:text-white font-medium line-clamp-1">
                  {r.title}
                </a>
                <div className="text-[10px] font-mono text-emerald-300/70 truncate">{r.url}</div>
                {r.snippet && <div className="text-[11px] text-slate-400 line-clamp-2">{r.snippet}</div>}
              </li>
            ))}
          </ol>
        ) : (
          result && <Block>{clip(result)}</Block>
        )}
      </>
    );
  } else if (fam === 'web') {
    const url = String(a.url || '');
    body = (
      <>
        {url && (
          <a href={url} target="_blank" rel="noreferrer" className="flex items-center gap-1.5 text-[11px] text-sky-200 hover:text-white font-mono truncate">
            <Globe className="w-3.5 h-3.5 shrink-0" /> {url}
          </a>
        )}
        {result && <Block label="Page content" tone={failed ? 'text-rose-300' : 'text-slate-300'}>{clip(result)}</Block>}
      </>
    );
  } else {
    body = (
      <>
        {fileBar}
        {result && <Block label="Output" tone={failed ? 'text-rose-300' : 'text-slate-300'}>{clip(result)}</Block>}
      </>
    );
  }

  return (
    <div className="space-y-2 pt-1">
      {body}
      {img && (
        <img
          src={img}
          alt={tc.name}
          loading="lazy"
          onClick={() => onPreviewImage?.(img, tc.name)}
          className="max-w-full max-h-56 rounded-lg border border-slate-700/80 cursor-zoom-in"
        />
      )}
      <details className="otto-raw">
        <summary className="text-[10px] uppercase tracking-[0.14em] text-slate-500 hover:text-slate-300 cursor-pointer select-none">
          Raw call
        </summary>
        <Block tone="text-indigo-200">{JSON.stringify({ tool: tc.name, arguments: a, source: tc.source || 'builtin' }, null, 2)}</Block>
      </details>
    </div>
  );
};

/** One thinking segment: preview line when closed, the full stream when open. */
const ThinkingStep: React.FC<{
  step: Extract<AgentChainStep, { kind: 'thinking' }>;
  index: number;
  live: boolean;
  open: boolean;
  onToggle: () => void;
}> = ({ step, index, live, open, onToggle }) => {
  const active = live && step.endedAt === undefined;
  const { attach, moved, follow } = useStayAtEnd(active);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [active]);
  useEffect(() => {
    // Follow the stream while it is open and live, unless someone reads further up.
    if (active && open) follow();
  }, [step.text, active, open, follow]);
  const ms = step.startedAt ? (step.endedAt ?? (active ? now : undefined) ?? step.startedAt) - step.startedAt : undefined;
  const text = step.text.trim();
  const preview = active ? text.split('\n').filter(Boolean).pop() || '' : text.split(/(?<=[.!?])\s|\n/)[0] || '';

  return (
    <li className="otto-chain-step" data-kind="thinking" data-active={active || undefined}>
      <span className={`otto-chain-node is-thinking ${active ? 'is-active' : ''}`} aria-hidden="true" />
      <div className={`otto-chain-card ${active ? 'thinking-magma-aura is-live' : ''}`}>
        <button type="button" onClick={onToggle} aria-expanded={open} className="otto-chain-row">
          <Brain className={`w-3.5 h-3.5 shrink-0 ${active ? 'text-orange-300' : 'text-orange-300/70'}`} />
          <span className={`font-semibold ${active ? 'text-glimmer-magma' : 'text-orange-100/90'}`}>
            {active ? 'Thinking' : index === 0 ? 'Thought' : 'Thought again'}
          </span>
          {!open && preview && <span className="truncate text-orange-100/45 italic min-w-0">{preview}</span>}
          <span className="flex-1" />
          <span className="otto-chain-meta">
            {ms !== undefined && ms >= 1000 ? `${fmtDuration(ms)} · ` : ''}
            {wordCount(text)} words
          </span>
          <ChevronRight className={`otto-chevron w-3.5 h-3.5 text-orange-200/60 ${open ? 'is-open' : ''}`} />
        </button>
        <Reveal open={open}>
          <div
            ref={attach}
            onScroll={moved}
            className="mx-2.5 mb-2.5 mt-0.5 px-3 py-2 rounded-lg bg-black/35 border border-orange-500/15 text-[11.5px] leading-relaxed text-orange-50/80 whitespace-pre-wrap max-h-72 overflow-y-auto"
          >
            {text}
            {active && <span className="otto-caret otto-caret-magma" aria-hidden="true" />}
          </div>
        </Reveal>
      </div>
    </li>
  );
};

const ToolStep: React.FC<
  ToolDetailProps & { open: boolean; onToggle: () => void; extra?: React.ReactNode }
> = ({ tc, open, onToggle, extra, ...rest }) => {
  const fam = toolFamily(tc.name);
  const Icon = FAMILY_ICON[fam];
  const running = tc.status === 'running' || tc.status === 'pending_approval';
  const cu = !running && isComputerUseTool(tc.name) ? parseComputerUseResult(tc.name, tc.result) : null;
  const partialStop = cu?.outcome === 'partial';
  const failed =
    tc.status === 'error' ||
    tc.status === 'denied' ||
    cu?.outcome === 'blocked' ||
    /^(Edit failed|Error|File not found)/.test(tc.result || '');
  const subject = toolSubject(tc);
  const resultCount = tc.name === 'web_search' ? parseSearchResults(tc.result || '').length : 0;

  return (
    <li className="otto-chain-step" data-kind="tool" data-family={fam} data-active={running || undefined}>
      <span
        key={tc.status}
        className={`otto-chain-node is-tool ${running ? 'is-active' : failed ? 'is-error' : 'is-done'}`}
        aria-hidden="true"
      />
      <div className={`otto-chain-card ${running ? 'action-emerald-aura is-live' : ''} ${failed ? 'is-failed' : ''}`}>
        <div className="otto-chain-row">
          <button type="button" onClick={onToggle} aria-expanded={open} className="flex items-center gap-2 min-w-0 flex-1 text-left">
            {running ? (
              <Loader2 className="w-3.5 h-3.5 text-emerald-300 animate-spin shrink-0" />
            ) : (
              <Icon
                className={`w-3.5 h-3.5 shrink-0 ${
                  failed ? 'text-rose-300' : partialStop ? 'text-amber-300' : 'text-emerald-300/85'
                }`}
              />
            )}
            <span className={`font-mono font-medium shrink-0 ${running ? 'text-glimmer-active' : 'text-slate-100'}`}>{tc.name}</span>
            {subject && <span className="truncate text-slate-400 font-mono text-[10.5px] min-w-0">{subject}</span>}
          </button>
          {extra}
          {cu?.badge && (
            <span className={`px-1.5 py-0.5 rounded border text-[9.5px] font-mono shrink-0 ${BADGE_TONE[cu.badge.tone]}`}>
              {cu.badge.text}
            </span>
          )}
          <span className="otto-chain-meta">
            {tc.status === 'pending_approval' && 'waiting for you · '}
            {resultCount > 0 && `${resultCount} results · `}
            {tc.source && tc.source !== 'builtin' && `${tc.source} · `}
            {tc.durationMs !== undefined ? fmtDuration(tc.durationMs) : running ? 'running' : ''}
          </span>
          {!running &&
            (failed ? (
              <XCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
            ) : partialStop ? (
              <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            ) : (
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400/90 shrink-0" />
            ))}
          <button type="button" onClick={onToggle} aria-label={open ? 'Hide details' : 'Show details'} className="shrink-0">
            <ChevronRight className={`otto-chevron w-3.5 h-3.5 text-slate-400 ${open ? 'is-open' : ''}`} />
          </button>
        </div>
        <Reveal open={open}>
          <div className="px-2.5 pb-2.5">
            <ToolDetail tc={tc} {...rest} />
          </div>
        </Reveal>
      </div>
    </li>
  );
};

/** The agent's task list: always visible, so the plan and progress read at a glance. */
export const TaskList: React.FC<{ tasks: AgentTask[]; live: boolean }> = ({ tasks, live }) => {
  const done = tasks.filter((t) => t.status === 'done').length;
  return (
    <div className={`otto-tasks ${live ? 'is-live' : ''}`}>
      <div className="otto-tasks-head">
        <span>Tasks</span>
        <span className="otto-tasks-count">
          {done}/{tasks.length}
        </span>
        <span className="otto-tasks-bar">
          <span style={{ width: `${tasks.length ? (done / tasks.length) * 100 : 0}%` }} />
        </span>
      </div>
      <ol className="otto-tasks-list">
        {tasks.map((t, i) => (
          <li key={i} data-status={t.status}>
            <span className="otto-task-box" aria-hidden>
              {t.status === 'done' ? <Check className="w-3 h-3" /> : t.status === 'in_progress' ? <span className="otto-task-dot" /> : null}
            </span>
            <span className="otto-task-label">{t.label}</span>
          </li>
        ))}
      </ol>
    </div>
  );
};

export interface AgentWorkChainProps {
  /** The agent's task list for the turn, if it wrote one. */
  tasks?: AgentTask[];
  steps: AgentChainStep[];
  toolCalls: ToolCallRecord[];
  /** Streaming turn (auto-opens, follows the newest step, ticks the timer). */
  live?: boolean;
  /** Live, and the text of the answer is coming in. */
  writing?: boolean;
  startedAt?: number;
  finishedAt?: number;
  /** Knowledge-graph context Otto pulled in for this turn. */
  contextNodes?: string[];
  workspacePath?: string;
  onOpenFile?: (fullPath: string, line?: number) => void;
  onPreviewImage?: (src: string, alt?: string) => void;
  /** Extra controls on a tool row (e.g. jump to an Ottobot thread). */
  renderToolExtra?: (tc: ToolCallRecord) => React.ReactNode;
}

/**
 * Otto's reasoning and actions for one turn as a single timeline: thinking segments and tool
 * calls in the order they happened, each expandable to the full detail.
 */
export const AgentWorkChain: React.FC<AgentWorkChainProps> = ({
  tasks,
  steps,
  toolCalls,
  live = false,
  writing = false,
  startedAt,
  finishedAt,
  contextNodes,
  workspacePath,
  onOpenFile,
  onPreviewImage,
  renderToolExtra,
}) => {
  const [open, setOpen] = useState(live);
  // Per-step overrides of the default open state (key: step index).
  const [stepOpen, setStepOpen] = useState<Record<number, boolean>>({});
  const [now, setNow] = useState(Date.now());
  const wasLive = useRef(live);

  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [live]);

  useEffect(() => {
    // A finished turn folds itself away so the answer leads.
    if (wasLive.current && !live) setOpen(false);
    wasLive.current = live;
  }, [live]);

  const byId = useMemo(() => new Map(toolCalls.map((t) => [t.id, t])), [toolCalls]);
  const summary = useMemo(() => summarizeChain(steps, toolCalls), [steps, toolCalls]);
  const first = steps.find((s) => s.startedAt)?.startedAt ?? startedAt;
  const elapsed = live ? (startedAt ? now - startedAt : undefined) : first && finishedAt ? finishedAt - first : undefined;
  const lastIdx = steps.length - 1;
  const running = toolCalls.filter((t) => t.status === 'running').length;

  if (steps.length === 0 && !(contextNodes && contextNodes.length) && !(tasks && tasks.length)) return null;

  const isStepOpen = (i: number, s: AgentChainStep): boolean => {
    if (stepOpen[i] !== undefined) return stepOpen[i];
    // Live: the thinking being streamed right now is open; everything else starts closed.
    return live && i === lastIdx && s.kind === 'thinking' && s.endedAt === undefined;
  };
  const toggleStep = (i: number, s: AgentChainStep) => setStepOpen((m) => ({ ...m, [i]: !isStepOpen(i, s) }));

  return (
    <div className={`otto-chain-wrap w-full ${live ? 'is-live' : ''}`}>
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="otto-chain-head">
        <span className={`otto-chain-head-icon ${live ? 'is-live' : ''}`}>
          {live ? <Sparkles className="w-3.5 h-3.5" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
        </span>
        <span className={`font-semibold ${live ? 'text-glimmer-active' : 'text-slate-200'}`}>
          {live ? (running ? 'Working' : writing ? 'Writing' : 'Thinking') : 'Worked'}
          {elapsed !== undefined && elapsed > 0 ? ` ${live ? '· ' : 'for '}${fmtDuration(elapsed)}` : ''}
        </span>
        <span className="flex items-center gap-1 min-w-0 overflow-hidden">
          {summary.map((p) => (
            <span key={p} className="otto-chain-chip px-1.5 py-[1px] rounded-md text-[10px] text-slate-300 whitespace-nowrap">
              {p}
            </span>
          ))}
        </span>
        <span className="flex-1" />
        <span className="text-[10px] text-slate-500 shrink-0">{steps.length} steps</span>
        <ChevronRight className={`otto-chevron w-3.5 h-3.5 text-slate-400 ${open ? 'is-open' : ''}`} />
      </button>

      {tasks && tasks.length > 0 && <TaskList tasks={tasks} live={live} />}

      <Reveal open={open}>
        <ol className={`otto-chain ${live ? 'is-live' : ''}`}>
          {contextNodes && contextNodes.length > 0 && (
            <li className="otto-chain-step" data-kind="context">
              <span className="otto-chain-node is-context" aria-hidden="true" />
              <div className="otto-chain-card">
                <div className="otto-chain-row">
                  <Network className="w-3.5 h-3.5 text-fuchsia-300 shrink-0" />
                  <span className="font-semibold text-fuchsia-100/90 shrink-0">Context</span>
                  <span className="flex flex-wrap gap-1 min-w-0">
                    {contextNodes.slice(0, 8).map((n) => (
                      <span key={n} className="text-[10px] px-1.5 py-[1px] rounded-md bg-fuchsia-500/10 border border-fuchsia-500/25 text-fuchsia-200/90">
                        {n}
                      </span>
                    ))}
                  </span>
                </div>
              </div>
            </li>
          )}
          {steps.map((s, i) => {
            if (s.kind === 'thinking') {
              const idx = steps.slice(0, i).filter((x) => x.kind === 'thinking').length;
              return (
                <ThinkingStep key={`th-${i}`} step={s} index={idx} live={live} open={isStepOpen(i, s)} onToggle={() => toggleStep(i, s)} />
              );
            }
            const tc = byId.get(s.id);
            if (!tc) return null;
            return (
              <ToolStep
                key={s.id}
                tc={tc}
                open={isStepOpen(i, s)}
                onToggle={() => toggleStep(i, s)}
                workspacePath={workspacePath}
                onOpenFile={onOpenFile}
                onPreviewImage={onPreviewImage}
                extra={renderToolExtra?.(tc)}
              />
            );
          })}
          {!live && steps.length > 0 && (
            <li className="otto-chain-step" data-kind="end">
              <span className="otto-chain-node is-end" aria-hidden="true" />
              <div className="otto-chain-row otto-chain-end text-[10.5px] text-slate-500">Answer below</div>
            </li>
          )}
        </ol>
      </Reveal>
    </div>
  );
};
