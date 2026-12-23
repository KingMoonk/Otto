import { TeamPlanPanel } from '../components/TeamPlanPanel';
import { TurnChangesCard } from '../components/TurnChangesCard';
import { summarizeTurnChanges, type TurnChanges } from '../../shared/turnChanges';
import ErrorFixBar from '../components/ErrorFixBar';
import { IsolationHintBar } from '../components/IsolationHintBar';
import LiveTurnClock from '../components/LiveTurnClock';
import { CONTINUE_PROMPT } from '../../shared/autoContinue';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { GoalBar } from '../components/GoalBar';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowDown,
  ArrowUpRight,
  Brain,
  Camera,
  Check,
  Play,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cloud,
  Code2,
  Compass,
  Copy,
  Cpu,
  Download,
  Folder,
  FolderOpen,
  FolderPlus,
  GitBranch,
  HelpCircle,
  Image as ImageIcon,
  Loader2,
  Mic,
  MoreHorizontal,
  Paperclip,
  Plus,
  RotateCcw,
  ScrollText,
  Send,
  Sparkles,
  Square,
  ThumbsUp,
  Trash2,
  User,
  Volume2,
  Wrench,
  X,
  XCircle,
  Zap,
  Bot,
} from 'lucide-react';
import type {
  AgentStrideMode,
  ChatImageAttachment,
  ChatMessage,
  FileEntry,
  RabbitRecord,
  ToolCallRecord,
} from '../../shared/types';
import { useApp } from '../context/AppContext';
import { findSlash, slashSuggestions as getSlashSuggestions } from '../../shared/slashCommands';
import { runSlash, type SlashHost } from '../lib/slashRunner';
import { parseSpiderSlashCommand } from '../lib/spiderSlash';
import { getApi } from '../lib/ipc';
import { renderSafeMarkdown } from '../lib/markdown';
import { AskUserQuestionCard } from '../components/AskUserQuestionCard';
import { MascotMark } from '../components/MascotMark';
import { ComposerCritter, type CritterState } from '../components/ComposerCritter';
import { ComposerCircuitry } from '../components/ComposerCircuitry';
import { buildSessionTree, flattenSessionTree } from '../../shared/sessionTree';
import { AgentWorkChain } from '../components/AgentWorkChain';
import { resolveChain } from '../../shared/agentChain';
import {
  MentionPicker,
  resolvePinnedMentions,
  type PinnedMention,
} from '../components/MentionPicker';

function renderMarkdown(md: string): string {
  return renderSafeMarkdown(md);
}

/** Streaming partials change every flush; don't let them churn the shared render cache. */
function renderStreamingMarkdown(md: string): string {
  return renderSafeMarkdown(md, { cache: false });
}

const NO_RABBITS: RabbitRecord[] = [];
const RABBIT_TOOLS = new Set(['spawn_ottobot', 'message_ottobot']);

/** Distance (px) from the bottom within which the feed counts as "following" new output. */
const STICK_TO_BOTTOM_PX = 80;

/**
 * Closes a popover on Escape or on a pointer-down outside `ref` (in addition to the existing
 * mouse-leave behaviour), so keyboard and touchpad users can dismiss it.
 */
function useDismiss(
  open: boolean,
  close: () => void,
  ref: React.RefObject<HTMLElement | null>
): void {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close();
      }
    };
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onDown);
    };
  }, [open, close, ref]);
}

function normalizeTag(name: string): string {
  const t = (name || '').trim().toLowerCase();
  if (!t) return '';
  return t.includes(':') ? t : `${t}:latest`;
}

function tagsMatch(a: string, b: string): boolean {
  return Boolean(a && b) && normalizeTag(a) === normalizeTag(b);
}


const STRIDE_MODES: {
  id: AgentStrideMode;
  label: string;
  desc: string;
  accent: string;
  icon: React.FC<{ className?: string }>;
  /** Shown once, the first time this mode is picked. */
  tip: string;
}[] = [
  {
    id: 'instinct',
    label: 'Instinct',
    desc: 'Otto decides for each message whether to answer, plan or build',
    accent: 'text-cyan-300 border-cyan-500/45 bg-cyan-500/12',
    icon: Sparkles,
    tip: 'Instinct: Otto picks the right approach for each message. Good default.',
  },
  {
    id: 'plan',
    label: 'Plan',
    desc: 'Otto writes a step-by-step plan first and waits for your go',
    accent: 'text-orange-300 border-orange-500/50 bg-orange-500/12',
    icon: Compass,
    tip: 'Plan: Otto writes a plan and changes nothing. Press "Approve plan & build" when it looks right.',
  },
  {
    id: 'ask',
    label: 'Ask',
    desc: 'Quick answers and explanations, no file changes',
    accent: 'text-sky-300 border-sky-500/45 bg-sky-500/12',
    icon: HelpCircle,
    tip: 'Ask: quick answers only. Otto reads but never edits your files.',
  },
  {
    id: 'sprint',
    label: 'Sprint',
    desc: 'Otto does the work: edits files, runs commands, calls in Ottobots',
    accent: 'text-emerald-300 border-emerald-500/50 bg-emerald-500/12',
    icon: Zap,
    tip: 'Sprint: Otto builds and fixes things on its own and checks the result before it says done.',
  },
];

function extractInlineImageDataUrl(text?: string): string | null {
  if (!text) return null;
  const m = text.match(/data:image\/(?:png|jpeg|jpg|webp|gif|svg\+xml);base64,[A-Za-z0-9+/=]+/i);
  return m ? m[0] : null;
}

/** The Ottobot a spawn_ottobot / message_ottobot call talked to, if any. */
function matchRabbitForTool(tc: ToolCallRecord, rabbits: RabbitRecord[]): RabbitRecord | null {
  if (tc.name !== 'spawn_ottobot' && tc.name !== 'message_ottobot') return null;
  const idMatch = (tc.result || '').match(/rabbit-[a-z0-9-]+/i)?.[0];
  if (idMatch) {
    const byId = rabbits.find((r) => r.id.toLowerCase() === idMatch.toLowerCase());
    if (byId) return byId;
  }
  const argName = String(tc.arguments?.rabbitId || tc.arguments?.name || '').toLowerCase();
  if (argName) {
    return rabbits.find((r) => r.id.toLowerCase() === argName || r.name.toLowerCase() === argName) || null;
  }
  return null;
}

function rabbitJump(tc: ToolCallRecord, rabbits: RabbitRecord[], onOpenRabbit: (id: string) => void): React.ReactNode {
  const r = matchRabbitForTool(tc, rabbits);
  if (!r) return null;
  return (
    <button
      type="button"
      onClick={() => onOpenRabbit(r.id)}
      className="px-2 py-0.5 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-200 text-[10px] flex items-center gap-1 transition shrink-0"
      title={`Open Ottobot ${r.name} in main chat`}
    >
      <Bot className="w-3 h-3" />
      <span>Open {r.name} →</span>
    </button>
  );
}

// Receives rabbits/onOpenRabbit as props instead of calling useApp(): a context subscription here
// re-rendered every tool card of every message on each streaming flush.
const ToolCallBadge = React.memo(function ToolCallBadge({
  tc,
  onPreviewImage,
  rabbits,
  onOpenRabbit,
}: {
  tc: ToolCallRecord;
  onPreviewImage?: (src: string, alt?: string) => void;
  rabbits: RabbitRecord[];
  onOpenRabbit: (rabbitId: string) => void;
}) {
  const [open, setOpen] = useState(false);

  // If this tool call spawned or messaged an Ottobot, offer 1-click jump straight into that Ottobot thread!
  const matchedRabbit = useMemo(() => matchRabbitForTool(tc, rabbits), [rabbits, tc]);

  const inlineImg = useMemo(() => extractInlineImageDataUrl(tc.result), [tc.result]);
  const isRunning = tc.status === 'running';

  return (
    <div
      className={`rounded-xl text-xs overflow-hidden shadow-sm transition-all ${
        isRunning
          ? 'action-emerald-aura bg-[#081312]'
          : 'bg-[#0a0e17] border border-slate-800/90'
      }`}
    >
      <div className="w-full px-3 py-1.5 flex items-center justify-between gap-2 hover:bg-slate-800/40 transition">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          title={open ? 'Hide tool arguments and output' : 'Show tool arguments and output'}
          className="flex-1 min-w-0 flex items-center gap-2 text-left"
        >
          {isRunning ? (
            <Loader2 className="w-3.5 h-3.5 text-emerald-400 animate-spin shrink-0" />
          ) : tc.status === 'completed' ? (
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          ) : (
            <XCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
          )}
          <Wrench className={`w-3 h-3 shrink-0 ${isRunning ? 'text-emerald-300' : 'text-amber-300'}`} />
          <span
            className={`font-mono font-medium truncate ${
              isRunning ? 'text-glimmer-active' : 'text-slate-200'
            }`}
          >
            {tc.name}
          </span>
          {tc.source && tc.source !== 'builtin' && (
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-fuchsia-500/15 text-fuchsia-300 border border-fuchsia-500/30 uppercase shrink-0">
              {tc.source}
            </span>
          )}
        </button>
        <div className="flex items-center gap-2 text-[10px] text-slate-500 shrink-0">
          {matchedRabbit && (
            <button
              type="button"
              onClick={() => onOpenRabbit(matchedRabbit.id)}
              className="px-2 py-0.5 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-200 flex items-center gap-1 transition"
              title={`Open Ottobot ${matchedRabbit.name} in main chat`}
            >
              <Bot className="w-3 h-3" />
              <span>Open {matchedRabbit.name} →</span>
            </button>
          )}
          {tc.durationMs !== undefined && <span>{tc.durationMs}ms</span>}
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            className="text-slate-500 hover:text-slate-300"
            aria-label={open ? `Collapse ${tc.name} details` : `Expand ${tc.name} details`}
            aria-expanded={open}
          >
            {open ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
          </button>
        </div>
      </div>
      {inlineImg && !open && (
        <div className="px-3 pb-2 pt-0.5">
          <img
            src={inlineImg}
            alt={tc.name}
            loading="lazy"
            onClick={() => onPreviewImage?.(inlineImg, tc.name)}
            className="max-w-full max-h-48 rounded-lg border border-slate-700/80 cursor-zoom-in hover:border-cyan-400/60 transition"
          />
        </div>
      )}
      {open && (
        <div className="px-3 pb-2.5 pt-1.5 border-t border-slate-800/70 space-y-1.5">
          <div className="text-[10px] uppercase tracking-wider text-slate-500">Arguments</div>
          <pre className="text-[11px] font-mono text-indigo-200 bg-black/40 rounded-lg p-2 overflow-x-auto max-h-32">
            {JSON.stringify(tc.arguments, null, 2)}
          </pre>
          {inlineImg && (
            <img
              src={inlineImg}
              alt={tc.name}
              loading="lazy"
              onClick={() => onPreviewImage?.(inlineImg, tc.name)}
              className="max-w-full max-h-56 rounded-lg border border-slate-700/80 cursor-zoom-in"
            />
          )}
          {tc.result && (
            <>
              <div className="text-[10px] uppercase tracking-wider text-slate-500">Output</div>
              <pre className="text-[11px] font-mono text-slate-300 bg-black/40 rounded-lg p-2 overflow-x-auto max-h-48 whitespace-pre-wrap">
                {tc.result.length > 3500 ? `${tc.result.slice(0, 3500)}…` : tc.result}
              </pre>
            </>
          )}
        </div>
      )}
    </div>
  );
});

/**
 * Memoized: during streaming only the live bubble changes, so finished messages must not re-render
 * (and re-parse their markdown) on every flush. All callback props are stable.
 */
type RewindMode = 'both' | 'chat' | 'code' | 'fork';

const MessageBubble = React.memo(function MessageBubble({
  msg,
  prevUserPrompt,
  onRegenerate,
  onApprovePlan,
  onContinue,
  onRewind,
  onSpeak,
  onContinueInCode,
  onPreviewImage,
  rabbits,
  onOpenRabbit,
  workspacePath,
  onOpenFile,
}: {
  msg: ChatMessage;
  prevUserPrompt?: string;
  onRegenerate?: () => void;
  /** Shown on the latest plan reply: runs the plan in Sprint. */
  onApprovePlan?: () => void;
  /** Shown on the latest reply when it stopped at the step limit mid-work. */
  onContinue?: () => void;
  /** User messages: go back to before this message (files, chat, both) or fork a new chat from here. */
  onRewind?: (mode: RewindMode) => void;
  onSpeak?: (text: string) => void;
  onContinueInCode?: (summary: string) => void;
  onPreviewImage?: (src: string, alt?: string) => void;
  rabbits: RabbitRecord[];
  onOpenRabbit: (rabbitId: string) => void;
  workspacePath?: string;
  onOpenFile?: (fullPath: string, line?: number) => void;
}) {
  const chainSteps = useMemo(
    () => (msg.role === 'user' ? [] : resolveChain(msg.chain, msg.thinking, msg.toolCalls)),
    [msg.role, msg.chain, msg.thinking, msg.toolCalls]
  );
  const [copied, setCopied] = useState(false);
  const [rewindOpen, setRewindOpen] = useState(false);
  const [savedTrace, setSavedTrace] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isUser = msg.role === 'user';
  const html = useMemo(() => (isUser ? '' : renderMarkdown(msg.content)), [isUser, msg.content]);

  useEffect(
    () => () => {
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    },
    []
  );

  // Enhance rendered markdown <pre> blocks with clean hover Copy buttons
  useEffect(() => {
    const el = bodyRef.current;
    if (!el || isUser) return;
    const pres = el.querySelectorAll('pre');
    pres.forEach((pre) => {
      if (pre.querySelector('.copy-code-btn')) return;
      pre.style.position = 'relative';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className =
        'copy-code-btn absolute top-2 right-2 px-2 py-0.5 rounded bg-slate-800/90 hover:bg-indigo-600 text-[10px] font-sans text-slate-200 border border-slate-700 transition';
      btn.textContent = 'Copy';
      btn.setAttribute('aria-label', 'Copy code');
      btn.onclick = () => {
        const codeText = pre.querySelector('code')?.textContent || pre.textContent || '';
        void navigator.clipboard.writeText(codeText).catch(() => {});
        btn.textContent = 'Copied!';
        setTimeout(() => {
          btn.textContent = 'Copy';
        }, 1400);
      };
      pre.appendChild(btn);
    });
    // Wire click-to-lightbox on any inline markdown <img> (charts, screenshots, web images)
    const imgs = el.querySelectorAll('img');
    imgs.forEach((img) => {
      img.style.cursor = 'zoom-in';
      img.onclick = () => {
        if (img.src) onPreviewImage?.(img.src, img.alt || 'Image');
      };
    });
  }, [html, isUser, onPreviewImage]);

  const handleCopy = () => {
    void navigator.clipboard.writeText(msg.content).catch(() => {});
    setCopied(true);
    if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = setTimeout(() => setCopied(false), 1400);
  };

  return (
    <div className={`group flex gap-3 ${isUser ? 'justify-end' : 'justify-start'}`}>
      {!isUser && (
        <div className="w-8 h-8 rounded-xl bg-[var(--sa-surface)] border border-[var(--sa-border)] flex items-center justify-center shrink-0 mt-0.5 shadow-sm">
          <MascotMark state="idle" size={26} animate={false} />
        </div>
      )}

      <div
        className={`max-w-[85%] space-y-2 ${
          isUser ? 'items-end flex flex-col' : 'items-start flex flex-col min-w-0 flex-1'
        }`}
      >
        {/* Work chain: context, thinking and tool calls in order, each expandable */}
        {!isUser && (chainSteps.length > 0 || (msg.graphContextNodes && msg.graphContextNodes.length > 0) || (msg.tasks && msg.tasks.length > 0)) && (
          <AgentWorkChain
            tasks={msg.tasks}
            steps={chainSteps}
            toolCalls={msg.toolCalls || []}
            finishedAt={msg.timestamp}
            contextNodes={msg.graphContextNodes}
            workspacePath={workspacePath}
            onOpenFile={onOpenFile}
            onPreviewImage={onPreviewImage}
            renderToolExtra={(tc) => rabbitJump(tc, rabbits, onOpenRabbit)}
          />
        )}

        {onApprovePlan && (
          <button
            type="button"
            onClick={onApprovePlan}
            className="order-last inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-500/15 border border-emerald-400/40 text-emerald-200 hover:bg-emerald-500/25 transition"
            title="Switch this turn to Sprint and carry out the plan"
          >
            <Check className="w-3.5 h-3.5" /> Approve plan &amp; build
          </button>
        )}

        {onContinue && (
          <button
            type="button"
            onClick={onContinue}
            className="order-last inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-sky-500/15 border border-sky-400/40 text-sky-200 hover:bg-sky-500/25 transition"
            title="Otto ran out of steps for this turn: let it keep going"
          >
            <Play className="w-3.5 h-3.5" /> Continue
          </button>
        )}

        {/* Message Bubble */}
        <div
          className={`rounded-2xl px-4 py-3 ${
            isUser
              ? 'bg-[#212530] border border-zinc-700/70 text-zinc-100 rounded-br-sm'
              : 'bg-[#14171f] border border-zinc-800/90 text-zinc-100 rounded-bl-sm w-full'
          }`}
        >
          {msg.attachments && msg.attachments.length > 0 && (
            <div className="flex flex-wrap gap-1 mb-2">
              {msg.attachments.map((a) => (
                <span
                  key={a.path}
                  className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-md bg-black/25 text-indigo-100"
                >
                  <Paperclip className="w-2.5 h-2.5" />
                  {a.name}
                </span>
              ))}
            </div>
          )}

          {msg.images && msg.images.length > 0 && (
            <div className="flex flex-wrap gap-1.5 mb-2">
              {msg.images.map((img) => {
                const src = `data:${img.mimeType};base64,${img.base64}`;
                return (
                  <img
                    key={img.id}
                    src={src}
                    alt={img.name}
                    loading="lazy"
                    onClick={() => onPreviewImage?.(src, img.name)}
                    className="max-w-full max-h-40 rounded-lg border border-zinc-700/80 object-contain cursor-zoom-in hover:border-cyan-400/60 transition"
                  />
                );
              })}
            </div>
          )}

          {isUser ? (
            <div className="text-sm whitespace-pre-wrap break-words [overflow-wrap:anywhere] leading-relaxed flex items-start gap-1.5">
              {msg.voiceOrigin && (
                <Mic className="w-3.5 h-3.5 text-cyan-200 shrink-0 mt-1" aria-label="Sent by voice" />
              )}
              <span data-spider-text="true" className="min-w-0">{msg.content}</span>
            </div>
          ) : msg.error ? (
            <ErrorFixBar raw={msg.error} onRetry={onRegenerate} />
          ) : (
            <div ref={bodyRef} className="md-body" dangerouslySetInnerHTML={{ __html: html }} />
          )}
        </div>
        {!isUser && <IsolationHintBar toolCalls={msg.toolCalls} />}

        {/* Clean Metadata + Hover Action Bar */}
        <div className="flex items-center gap-2 text-[10px] text-slate-500 px-1">
          {msg.model && <span className="font-mono text-slate-400">{msg.model}</span>}
          <span>
            {new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </span>
          {!isUser && (
            <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition ml-1">
              <button
                type="button"
                onClick={handleCopy}
                className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-white transition"
                title={copied ? 'Copied' : 'Copy message'}
                aria-label={copied ? 'Copied' : 'Copy message'}
              >
                {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
              </button>
              {onSpeak && (
                <button
                  type="button"
                  onClick={() => onSpeak(msg.content)}
                  className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-cyan-300 transition"
                  title="Read aloud"
                  aria-label="Read aloud"
                >
                  <Volume2 className="w-3 h-3" />
                </button>
              )}
              {onRegenerate && (
                <button
                  type="button"
                  onClick={onRegenerate}
                  className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-indigo-300 transition"
                  title="Ask again (re-sends your last message)"
                  aria-label="Regenerate response"
                >
                  <RotateCcw className="w-3 h-3" />
                </button>
              )}
              {onContinueInCode && (
                <button
                  type="button"
                  onClick={() =>
                    onContinueInCode(
                      `${prevUserPrompt ? `User: ${prevUserPrompt.slice(0, 260)}\n` : ''}Assistant: ${msg.content.slice(0, 480)}`
                    )
                  }
                  className="px-1.5 py-0.5 rounded hover:bg-cyan-500/20 text-cyan-300/90 hover:text-cyan-200 flex items-center gap-1 transition"
                  title="Continue this thread directly in Code Mode"
                >
                  <Code2 className="w-3 h-3" />
                  <span>Code →</span>
                </button>
              )}
              {prevUserPrompt && (
                <button
                  type="button"
                  disabled={savedTrace}
                  aria-label={savedTrace ? 'Saved to training dataset' : 'Save this reply as a good example'}
                  onClick={async () => {
                    try {
                      await getApi().tracesRecordLike({
                        userPrompt: prevUserPrompt,
                        assistantReply: msg.content,
                        model: msg.model,
                        turnId: msg.turnId,
                        source: 'user_thumbs_up',
                      });
                      setSavedTrace(true);
                    } catch (err) {
                      console.error('[Otto] Failed to save liked reply:', err);
                    }
                  }}
                  className={`p-1 rounded hover:bg-slate-800 transition ${
                    savedTrace ? 'text-emerald-400' : 'text-slate-400 hover:text-emerald-300'
                  }`}
                  title={savedTrace ? 'Saved to fine-tuning dataset!' : 'Save good reply to QLoRA training dataset'}
                >
                  <ThumbsUp className="w-3 h-3" />
                </button>
              )}
            </div>
          )}
        </div>
        {isUser && msg.steer && (
          <div className="text-[10px] text-sky-400/80" title="Sent while Otto was working; fed into that running turn">
            ↪ steered the running turn
          </div>
        )}
        {isUser && onRewind && (
          <div className="flex items-center gap-1 text-[10px] opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition">
            {!rewindOpen ? (
              <button
                type="button"
                onClick={() => setRewindOpen(true)}
                className="px-1.5 py-0.5 rounded hover:bg-slate-800 text-slate-400 hover:text-amber-200 flex items-center gap-1"
                title="Go back to before this message"
              >
                <RotateCcw className="w-3 h-3" /> Rewind
              </button>
            ) : (
              <>
                {(
                  [
                    ['both', 'Code + chat', 'Undo file edits made since this message and remove the chat from here'],
                    ['chat', 'Chat only', 'Remove the chat from here; files stay as they are'],
                    ['code', 'Code only', 'Undo file edits made since this message; keep the chat'],
                    ['fork', 'Fork', 'New chat with everything before this message'],
                  ] as [RewindMode, string, string][]
                ).map(([mode, label, tip]) => (
                  <button
                    key={mode}
                    type="button"
                    title={tip}
                    onClick={() => {
                      setRewindOpen(false);
                      onRewind(mode);
                    }}
                    className="px-1.5 py-0.5 rounded border border-slate-700 hover:border-amber-400/60 text-slate-300 hover:text-amber-100"
                  >
                    {label}
                  </button>
                ))}
                <button type="button" onClick={() => setRewindOpen(false)} className="px-1 text-slate-500 hover:text-slate-300" aria-label="Cancel">
                  <X className="w-3 h-3" />
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {isUser && (
        <div className="w-7 h-7 rounded-xl bg-slate-800 border border-slate-700 flex items-center justify-center shrink-0 mt-0.5">
          <User className="w-4 h-4 text-slate-300" />
        </div>
      )}
    </div>
  );
});

const SAFE_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp', 'image/avif']);

function safeImageDataUrl(mimeType: string | undefined, base64: string | undefined): string {
  const cleanMime = (mimeType || '').trim().toLowerCase();
  const mime = SAFE_IMAGE_MIMES.has(cleanMime) ? cleanMime : 'image/png';
  const cleanB64 = (base64 || '').replace(/[^A-Za-z0-9+/=]/g, '');
  return `data:${mime};base64,${cleanB64}`;
}

export const ChatPanel: React.FC = () => {
  const {
    config,
    updateConfig,
    ollamaStatus,
    refreshOllama,
    modelMemoryState,
    notifyUserTyping,
    pullProgress,
    startModelPull,
    logs,
    clearLogs,
    sessions,
    activeSessionId,
    setActiveSessionId,
    createNewSession,
    deleteSession,
    recentWorkAreas,
    setSessionWorkspace,
    startScratchWorkspaceForActiveSession,
    pickWorkspaceForActiveSession,
    createGitWorktreeForActiveSession,
    mergeActiveGitWorktree,
    discardActiveGitWorktree,
    promoteActiveScratchWorkspace,
    streaming,
    externalTurnActive,
    lastBudget,
    sendChatMessage,
    abortChat,
    steerChat,
    attachedFiles,
    removeAttachment,
    focusPanel,
    pendingQuestion,
    resolveQuestion,
    continueInCodeMode,
    openSideChatSplit,
    dispatchSpiderCommand,
    rabbits,
    rabbitStreams,
    activeThreadId,
    selectThread,
    spawnRabbit,
    sendRabbitMessage,
    stopRabbit,
    deleteRabbit,
    forwardRabbitToLead,
    appendChatNote,
    clearActiveChat,
    truncateChatAt,
    forkChatAt,
    memoryState,
    checkpoints,
    restoreCheckpoint,
    setViewMode,
    openSettings,
    goal,
    goalCommand,
  } = useApp();

  const [input, setInput] = useState('');
  const [showLogs, setShowLogs] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [pastedImages, setPastedImages] = useState<ChatImageAttachment[]>([]);
  const [useCloudNext, setUseCloudNext] = useState(false);
  const [workspaceFiles, setWorkspaceFiles] = useState<FileEntry[]>([]);
  const [pinnedMentions, setPinnedMentions] = useState<PinnedMention[]>([]);
  const [lightboxImg, setLightboxImg] = useState<{ src: string; alt: string } | null>(null);
  const [chatHeaderMenuOpen, setChatHeaderMenuOpen] = useState(false);
  const [workAreaMenuOpen, setWorkAreaMenuOpen] = useState(false);
  const [workAreaNotice, setWorkAreaNotice] = useState<string | null>(null);
  const [strideMenuOpen, setStrideMenuOpen] = useState(false);
  const [teamOpen, setTeamOpen] = useState(false);
  const teamAutoOpenedRef = useRef(new Set<string>());
  const [strideTip, setStrideTip] = useState<string | null>(null);
  useEffect(() => {
    if (!strideTip) return;
    const t = setTimeout(() => setStrideTip(null), 6000);
    return () => clearTimeout(t);
  }, [strideTip]);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [composerHeight, setComposerHeight] = useState<number>(() => {
    const saved = Number(localStorage.getItem('sa.chat.composerH'));
    return saved >= 40 && saved <= 240 ? saved : 48;
  });
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const headerMenuRef = useRef<HTMLDivElement>(null);
  const workAreaMenuRef = useRef<HTMLDivElement>(null);
  const strideMenuRef = useRef<HTMLDivElement>(null);
  const attachMenuRef = useRef<HTMLDivElement>(null);
  const lightboxCloseRef = useRef<HTMLButtonElement>(null);
  // Auto-scroll only while the user is following the bottom of the feed; scrolling up to read
  // earlier output must not be yanked back down on every streamed token.
  const stickToBottomRef = useRef(true);
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);

  const strideMode: AgentStrideMode = config?.strideMode || 'instinct';

  const closeHeaderMenu = useCallback(() => setChatHeaderMenuOpen(false), []);
  const closeWorkAreaMenu = useCallback(() => setWorkAreaMenuOpen(false), []);
  const closeStrideMenu = useCallback(() => setStrideMenuOpen(false), []);
  const closeAttachMenu = useCallback(() => setAttachMenuOpen(false), []);
  useDismiss(chatHeaderMenuOpen, closeHeaderMenu, headerMenuRef);
  useDismiss(workAreaMenuOpen, closeWorkAreaMenu, workAreaMenuRef);
  useDismiss(strideMenuOpen, closeStrideMenu, strideMenuRef);
  useDismiss(attachMenuOpen, closeAttachMenu, attachMenuRef);

  useEffect(() => {
    if (!lightboxImg) return;
    lightboxCloseRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightboxImg(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightboxImg]);

  // Reset the auto-grown textarea once the composer is cleared (after send), otherwise it stays tall.
  useEffect(() => {
    if (input === '' && inputRef.current) inputRef.current.style.height = '';
  }, [input]);

  const composerResizeCleanupRef = useRef<(() => void) | null>(null);
  const [startingOllama, setStartingOllama] = useState(false);
  const [ollamaStartError, setOllamaStartError] = useState<string | null>(null);
  const [busyNotice, setBusyNotice] = useState<string | null>(null);

  useEffect(() => {
    if (ollamaStatus.online) setOllamaStartError(null);
  }, [ollamaStatus.online]);

  useEffect(() => {
    if (!streaming.active && !externalTurnActive) setBusyNotice(null);
  }, [streaming.active, externalTurnActive]);

  useEffect(() => {
    return () => {
      composerResizeCleanupRef.current?.();
      composerResizeCleanupRef.current = null;
    };
  }, []);

  const startComposerResize = (e: React.MouseEvent) => {
    e.preventDefault();
    composerResizeCleanupRef.current?.();
    const startY = e.clientY;
    const startH = composerHeight;
    let latest = startH;
    const onMove = (mv: MouseEvent) => {
      latest = Math.max(40, Math.min(240, startH + (startY - mv.clientY)));
      setComposerHeight(latest);
    };
    const cleanup = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', onUp);
      composerResizeCleanupRef.current = null;
    };
    const onUp = () => {
      cleanup();
      // Persist once at the end of the drag instead of on every mousemove.
      localStorage.setItem('sa.chat.composerH', String(Math.round(latest)));
    };
    composerResizeCleanupRef.current = cleanup;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('blur', onUp);
  };

  const handleUploadImageFiles = (files: FileList | null) => {
    if (!files) return;
    Array.from(files)
      .filter((f) => f.type.startsWith('image/'))
      .slice(0, 3)
      .forEach((file) => {
        const reader = new FileReader();
        reader.onload = () => {
          const dataUrl = String(reader.result || '');
          const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
          if (base64) {
            setPastedImages((prev) => [
              ...prev.slice(-2),
              {
                id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
                name: file.name || 'image.png',
                base64,
                mimeType: file.type || 'image/png',
              },
            ]);
          }
        };
        reader.readAsDataURL(file);
      });
  };

  useEffect(() => {
    void getApi()
      .listFiles(undefined, 3)
      .then(setWorkspaceFiles)
      .catch(() => {});
  }, [config?.workspacePath]);

  const mentionMatch = useMemo(() => {
    const m = input.match(/(?:^|\s)@([^\s]*)$/);
    return m ? m[1] : null;
  }, [input]);

  const assistantName = config?.assistantName || 'Otto';
  const assistantNick = config?.assistantNickname || 'Otto';
  const assistantFullLabel =
    assistantNick && assistantNick.toLowerCase() !== assistantName.toLowerCase()
      ? `${assistantName} (${assistantNick})`
      : assistantName;

  const commitRename = () => {
    const raw = nameDraft.trim();
    setEditingName(false);
    if (!raw) return;
    const paren = raw.match(/^(.+?)\s*\(([^)]+)\)\s*$/);
    const nextName = (paren ? paren[1] : raw).trim().slice(0, 40);
    const nextNick = (paren ? paren[2] : nextName.split(/\s+/)[0]).trim().slice(0, 20);
    if (!nextName) return;
    void updateConfig((c) => ({
      ...c,
      assistantName: nextName,
      assistantNickname: nextNick || nextName,
    }));
  };

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) || sessions[0],
    [sessions, activeSessionId]
  );

  const activeRabbit = useMemo(
    () => (activeThreadId !== 'lead' ? rabbits.find((r) => r.id === activeThreadId) || null : null),
    [activeThreadId, rabbits]
  );
  const activeRabbitStream = activeRabbit ? rabbitStreams[activeRabbit.id] || null : null;

  // Resolve exact matching value for <select> so HTML never mismatches `:latest` tags!
  const matchedInstalledModel = useMemo(
    () => ollamaStatus.installedModels.find((m) => tagsMatch(m.name, config?.activeModel || '')),
    [ollamaStatus.installedModels, config?.activeModel]
  );

  const errorLogCount = useMemo(() => logs.filter((l) => l.level === 'error').length, [logs]);
  const activePulls = useMemo(
    () => Object.values(pullProgress).filter((p) => !p.done),
    [pullProgress]
  );

  const scrollToBottom = useCallback((smooth = false) => {
    const el = scrollRef.current;
    if (!el) return;
    stickToBottomRef.current = true;
    setShowJumpToLatest(false);
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  }, []);

  const handleFeedScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= STICK_TO_BOTTOM_PX;
    stickToBottomRef.current = atBottom;
    if (atBottom) setShowJumpToLatest(false);
  }, []);

  // Switching session/thread always starts at the latest message.
  useEffect(() => {
    scrollToBottom();
  }, [activeSession?.id, activeThreadId, scrollToBottom]);

  // New content: follow it only if the user is already at the bottom; otherwise offer a jump button.
  // A message the user just sent always scrolls into view.
  const messageCount = activeSession?.messages.length ?? 0;
  const lastMessageRole = activeSession?.messages[messageCount - 1]?.role;
  const prevMessageCountRef = useRef(messageCount);
  useEffect(() => {
    const el = scrollRef.current;
    const userJustSent = messageCount > prevMessageCountRef.current && lastMessageRole === 'user';
    prevMessageCountRef.current = messageCount;
    if (!el) return;
    if (stickToBottomRef.current || userJustSent) {
      el.scrollTop = el.scrollHeight;
      stickToBottomRef.current = true;
    } else {
      setShowJumpToLatest(true);
    }
  }, [
    messageCount,
    lastMessageRole,
    streaming.content,
    streaming.thinking,
    streaming.toolCalls.length,
    activeRabbit?.messages.length,
    activeRabbitStream?.content,
    pendingQuestion?.id,
  ]);

  const openRabbitThread = useCallback((rabbitId: string) => selectThread(rabbitId, false), [selectThread]);
  // Stable (memoized bubbles): opens a file a tool step touched in the Code view.
  const openFileFromChain = useCallback(
    (fullPath: string, line?: number) => continueInCodeMode({ filePath: fullPath, line }),
    [continueInCodeMode]
  );
  const previewImage = useCallback(
    (src: string, alt?: string) => setLightboxImg({ src, alt: alt || 'Image' }),
    []
  );
  const speakText = useCallback((txt: string) => {
    void getApi()
      .voiceSpeak(txt.slice(0, 600))
      .catch(() => {});
  }, []);
  const continueWithSummary = useCallback(
    (summary: string) => continueInCodeMode({ summary }),
    [continueInCodeMode]
  );

  const streamingHtml = useMemo(
    () => (streaming.content ? renderStreamingMarkdown(streaming.content) : ''),
    [streaming.content]
  );
  const rabbitStreamHtml = useMemo(
    () => (activeRabbitStream?.content ? renderStreamingMarkdown(activeRabbitStream.content) : ''),
    [activeRabbitStream?.content]
  );

  // Previous user prompt for each assistant message, computed once per message-list change
  // (was an O(n²) reverse-scan on every render, i.e. on every streamed token).
  // For the last reply of each turn: the files Otto changed in it (from its undo checkpoints).
  const turnChanges = useMemo(() => {
    const msgs = activeSession?.messages || [];
    const out = new Map<string, TurnChanges>();
    let userTs: number | undefined;
    msgs.forEach((m, i) => {
      if (m.role === 'user') userTs = m.timestamp;
      const next = msgs[i + 1];
      if (m.role !== 'assistant' || userTs === undefined || (next && next.role === 'assistant')) return;
      const isLive = !next && streaming.active && streaming.sessionId === activeSession?.id;
      if (isLive) return;
      const res = summarizeTurnChanges(checkpoints, userTs, next ? next.timestamp : Infinity);
      if (res) out.set(m.id, res);
    });
    return out;
  }, [activeSession?.messages, activeSession?.id, checkpoints, streaming.active, streaming.sessionId]);
  const undoTurn = useCallback(
    async (ids: string[]) => {
      for (const id of ids) {
        const res = await restoreCheckpoint(id);
        if (!res.ok) {
          appendChatNote('Undo', `Couldn't undo every file: ${res.error || 'unknown error'}`);
          return;
        }
      }
    },
    [restoreCheckpoint, appendChatNote]
  );

  // The first time a chat runs two or more Ottobots at once, show who does what.
  useEffect(() => {
    const sid = activeSession?.id;
    if (!sid || teamAutoOpenedRef.current.has(sid)) return;
    if (rabbits.filter((r) => r.status === 'working').length >= 2) {
      teamAutoOpenedRef.current.add(sid);
      setTeamOpen(true);
    }
  }, [rabbits, activeSession?.id]);

  const prevUserPrompts = useMemo(() => {
    const out: (string | undefined)[] = [];
    let lastUser: string | undefined;
    for (const m of activeSession?.messages || []) {
      out.push(m.role === 'assistant' ? lastUser : undefined);
      if (m.role === 'user') lastUser = m.content;
    }
    return out;
  }, [activeSession?.messages]);

  /** Runs `fn` with the composer contents; restores them if building/sending the prompt throws. */
  const takeComposer = async (
    fn: (text: string, imgs: ChatImageAttachment[], mentionCtx: string) => Promise<unknown>
  ) => {
    const rawText = input;
    const imgs = [...pastedImages];
    const mentions = [...pinnedMentions];
    setInput('');
    setPastedImages([]);
    setPinnedMentions([]);
    try {
      const mentionCtx =
        mentions.length > 0 ? await resolvePinnedMentions(mentions, config?.workspacePath || '') : '';
      await fn(rawText, imgs, mentionCtx);
    } catch (err) {
      console.error('[Otto] Failed to send message:', err);
      setInput((cur) => cur || input);
      setPastedImages((cur) => (cur.length ? cur : imgs));
      setPinnedMentions((cur) => (cur.length ? cur : mentions));
    }
  };

  const handleSteerToRabbit = async () => {
    if (!input.trim()) return;
    await takeComposer(async (rawText, imgs, mentionCtx) => {
      const finalTask = mentionCtx ? `${mentionCtx}\n\n${rawText}` : rawText;
      await spawnRabbit({
        role: 'Side Steer Specialist',
        task: finalTask,
        images: imgs.length > 0 ? imgs : undefined,
        attachments: attachedFiles.map((f) => ({ path: f.path, name: f.name })),
        openImmediately: false,
      });
    });
    inputRef.current?.focus();
  };

  // Rewind: undo file edits since a message, drop the chat from it, both, or fork from it.
  const rewindTo = async (msg: ChatMessage, mode: RewindMode) => {
    if (mode === 'fork') {
      await forkChatAt(msg.id);
      setInput(msg.content);
      inputRef.current?.focus();
      return;
    }
    let note = '';
    if (mode === 'code' || mode === 'both') {
      const res = await getApi().checkpointsRestoreSince(msg.timestamp);
      note = res.ok
        ? res.count > 0
          ? `Restored ${res.restoredPaths.length} file(s) to how they were before this message.`
          : 'No agent file edits since this message.'
        : `Couldn't restore files: ${res.error || 'unknown error'}`;
    }
    if (mode === 'chat' || mode === 'both') {
      truncateChatAt(msg.id);
      setInput(msg.content);
      inputRef.current?.focus();
    }
    if (note) appendChatNote(mode === 'both' ? '/rewind' : '/rewind code', note);
  };

  // Plan mode is read-only; approving runs the plan in Sprint with write tools.
  const approvePlan = useCallback(() => {
    void sendChatMessage('The plan above is approved. Carry it out now: make the real file edits, keep the task list current, and verify the result.', {
      strideMode: 'sprint',
    });
  }, [sendChatMessage]);

  const continueTurn = useCallback(() => {
    void sendChatMessage(CONTINUE_PROMPT, { strideMode });
  }, [sendChatMessage, strideMode]);

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!input.trim()) return;

    // Slash commands from the shared list (/btw and /spider keep their own handling below).
    const slashHit = findSlash(input, 'chat');
    if (slashHit && slashHit.def.name !== 'btw' && slashHit.def.name !== 'spider') {
      const sendsPrompt =
        slashHit.def.name === 'init' ||
        (['plan', 'ask', 'sprint', 'instinct'].includes(slashHit.def.name) && Boolean(slashHit.args.trim()));
      if (sendsPrompt && (streaming.active || externalTurnActive)) {
        setBusyNotice(
          externalTurnActive
            ? 'Otto is currently busy in Code mode — wait for that turn to finish or stop it before running this command.'
            : 'Otto is currently busy with a turn — wait for it to finish or stop it before running this command.'
        );
        return;
      }
      const typed = input.trim();
      setInput('');
      const host: SlashHost = {
        scope: 'chat',
        config,
        updateConfig: (fn) => updateConfig(fn),
        sessionId: activeSession?.id || activeSessionId,
        messages: activeSession?.messages || [],
        lastBudget,
        memoryState,
        checkpoints,
        newChat: () => void createNewSession(),
        clearChat: clearActiveChat,
        stop: abortChat,
        send: (prompt, stride) => {
          if (streaming.active || externalTurnActive) {
            setBusyNotice('Otto is currently busy — wait for the active turn to finish or stop it first.');
            return;
          }
          void sendChatMessage(prompt, { strideMode: stride || strideMode });
        },
        setViewMode,
        openSettings: () => openSettings(),
        restoreCheckpoint,
        goal: goalCommand,
      };
      try {
        const res = await runSlash(typed, host);
        if (res.handled) {
          if (res.output) appendChatNote(typed, res.output);
          inputRef.current?.focus();
          return;
        }
      } catch (err) {
        appendChatNote(typed, `Command failed: ${err instanceof Error ? err.message : String(err)}`);
        return;
      }
      setInput(typed);
    }

    // `/spider <cmd>` -> choreograph Otto's spider companion directly (single move or comma-chained combo!)
    const spiderSteps = parseSpiderSlashCommand(input);
    if (spiderSteps) {
      setInput('');
      dispatchSpiderCommand(spiderSteps, 'chat');
      return;
    }

    // `/btw` or `/btw <question>` -> open a split Side Chat panel (and optionally ask the inline side question!)
    const btwMatch = input.trim().match(/^\/btw(?:\s+([\s\S]+))?$/i);
    if (btwMatch) {
      const sideQuestion = (btwMatch[1] || '').trim();
      if (sideQuestion && (streaming.active || externalTurnActive)) {
        setBusyNotice(
          externalTurnActive
            ? 'Otto is currently busy in Code mode — wait for that turn to finish or stop it before asking a /btw question.'
            : 'Otto is currently busy with a turn — wait for it to finish or stop it before asking a /btw question.'
        );
        return;
      }
      await takeComposer(async (_raw, imgs, mentionCtx) => {
        await openSideChatSplit('right');
        if (sideQuestion) {
          const finalPrompt = mentionCtx ? `${mentionCtx}\n\n${sideQuestion}` : sideQuestion;
          await sendChatMessage(finalPrompt, {
            images: imgs.length > 0 ? imgs : undefined,
            useCloud: useCloudNext && Boolean(config?.cloud.enabled && config?.cloud.hasApiKey),
            strideMode,
          });
        }
      });
      inputRef.current?.focus();
      return;
    }

    // If viewing an Ottobot thread, send directly to that Ottobot (with text + media + @mentions)!
    if (activeRabbit) {
      if (activeRabbit.status === 'working') return;
      const rabbitId = activeRabbit.id;
      await takeComposer(async (rawText, imgs, mentionCtx) => {
        const finalMsg = mentionCtx ? `${mentionCtx}\n\n${rawText}` : rawText;
        await sendRabbitMessage({
          rabbitId,
          content: finalMsg,
          images: imgs.length > 0 ? imgs : undefined,
          attachments: attachedFiles.map((f) => ({ path: f.path, name: f.name })),
        });
      });
      inputRef.current?.focus();
      return;
    }

    // Mid-turn: steer the running turn ONLY when it belongs to this session.
    // If another chat or Code mode is currently running, show a transient inline notice without polluting history.
    if (externalTurnActive) {
      setBusyNotice('Otto is currently busy in Code mode. Wait for that turn to finish or stop it in Code mode.');
      return;
    }
    if (streaming.active) {
      if (streaming.sessionId !== activeSession?.id) {
        setBusyNotice('Another chat session is currently running. Switch back to it to steer or stop it, or wait for it to finish.');
        return;
      }
      const text = input.trim();
      if (!text) return;
      const steered = await steerChat(text);
      if (steered) {
        setInput('');
      } else {
        // Turn may have just finished/aborted right before steer arrived; wait briefly for unwind before sending.
        const sent = await sendChatMessage(text, { strideMode });
        if (sent) {
          setInput('');
        } else {
          setBusyNotice('Previous turn is still wrapping up — press Enter again in a moment to send.');
        }
      }
      inputRef.current?.focus();
      return;
    }

    scrollToBottom();
    await takeComposer(async (rawText, imgs, mentionCtx) => {
      const finalPrompt = mentionCtx ? `${mentionCtx}\n\n${rawText}` : rawText;
      await sendChatMessage(finalPrompt, {
        images: imgs.length > 0 ? imgs : undefined,
        useCloud: useCloudNext && Boolean(config?.cloud.enabled && config?.cloud.hasApiKey),
        strideMode,
      });
    });
    inputRef.current?.focus();
  };

  const handleCaptureScreen = async () => {
    try {
      const res = await getApi().captureScreen();
      if (res.ok && res.image) {
        setPastedImages((prev) => [...prev.slice(-2), res.image!]);
      }
    } catch (err) {
      console.error('[Otto] Screen capture failed:', err);
    }
  };

  const handleComposerPaste = (e: React.ClipboardEvent) => {
    const items = Array.from(e.clipboardData.items || []);
    const imgItem = items.find((it) => it.type.startsWith('image/'));
    if (!imgItem) return;
    const file = imgItem.getAsFile();
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
      if (base64) {
        setPastedImages((prev) => [
          ...prev.slice(-2),
          {
            id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
            name: file.name || 'clipboard-image.png',
            base64,
            mimeType: file.type || 'image/png',
          },
        ]);
      }
    };
    reader.readAsDataURL(file);
  };

  // Stable identity (reads the latest values through a ref) so memoized bubbles don't re-render.
  const regenerateRef = useRef<() => void>(() => {});
  regenerateRef.current = () => {
    if (!activeSession || streaming.active || externalTurnActive) return;
    const lastUser = [...activeSession.messages].reverse().find((m) => m.role === 'user');
    if (lastUser) {
      // Asking again means the last answer missed: fine-tuning learns from that (and from the redo).
      const lastReply = [...activeSession.messages].reverse().find((m) => m.role === 'assistant');
      if (lastReply?.turnId) void getApi().tracesFeedback(lastReply.turnId, 'redone').catch(() => {});
      scrollToBottom();
      void sendChatMessage(lastUser.content, { strideMode });
    }
  };
  const handleRegenerateLast = useCallback(() => regenerateRef.current(), []);

  const slashSuggestions = useMemo(
    () =>
      getSlashSuggestions(input, 'chat').map((c) => ({
        cmd: `/${c.name}${c.args ? ' ' : ''}`,
        usage: `/${c.name}${c.args ? ` ${c.args}` : ''}`,
        desc: c.description,
      })),
    [input]
  );

  const quickPrompts = [
    'Summarize this workspace using Graphify and RepoMap.',
    'Check my GPU VRAM, RAM, and installed Ollama models.',
    'Review my current git status and recent changes.',
    '/safety status',
  ];

  const selectValue = matchedInstalledModel
    ? matchedInstalledModel.name
    : config?.activeModel || 'qwen3.5:9b';

  const activeWorkPath = activeSession?.workspacePath || config?.workspacePath || '';
  const activeWorkKind: 'scratch' | 'folder' | 'git-worktree' =
    activeSession?.workspaceKind ||
    (/[\\/]otto_worktrees[\\/]/i.test(activeWorkPath) ? 'scratch' : 'folder');
  const activeWorkName = useMemo(() => {
    const clean = activeWorkPath.replace(/[\\/]+$/, '');
    if (!clean) return 'No folder';
    const parts = clean.split(/[\\/]/);
    return parts[parts.length - 1] || clean;
  }, [activeWorkPath]);
  const activeWorkIsGit = useMemo(
    () =>
      recentWorkAreas.some(
        (r) => r.path.replace(/\\/g, '/').toLowerCase() === activeWorkPath.replace(/\\/g, '/').toLowerCase() && r.isGitRepo
      ),
    [recentWorkAreas, activeWorkPath]
  );

  const handleContinueSessionInCode = () => {
    const recent = (activeSession?.messages || [])
      .slice(-3)
      .map((m) => `${m.role === 'user' ? 'User' : assistantNick}: ${m.content.slice(0, 280)}`)
      .join('\n');
    continueInCodeMode({ summary: recent || undefined });
  };

  const isThisSessionStreaming = streaming.active && streaming.sessionId === activeSession?.id;
  const isOtherSessionStreaming = streaming.active && !isThisSessionStreaming;
  const voiceHotkeyLabel = (config?.voice.hotkey || 'CommandOrControl+Shift+Space')
    .replace(/CommandOrControl/gi, 'Ctrl')
    .replace(/Control/gi, 'Ctrl');

  // Determine reactive situational aura state for live UI!
  const isThinkingPhase =
    isThisSessionStreaming &&
    ((Boolean(streaming.thinking) && !streaming.content) ||
      strideMode === 'plan' ||
      /think|plan|reason|critiqu|compress/i.test(streaming.status));
  const isActionPhase =
    isThisSessionStreaming &&
    !isThinkingPhase &&
    (streaming.toolCalls.some((t) => t.status === 'running') ||
      strideMode === 'sprint' ||
      Boolean(streaming.content));
  const composerState: CritterState = pendingQuestion
    ? 'asking'
    : isThinkingPhase
      ? 'thinking'
      : isActionPhase
        ? 'working'
        : input.trim()
          ? 'typing'
          : 'idle';

  return (
    <div className="flex-1 min-h-0 min-w-0 flex flex-col bg-[var(--sa-bg)] relative overflow-hidden">
      {/* Ultra-Clean Minimal Chat Header */}
      <div className="px-3 py-1.5 border-b border-[var(--sa-border)] bg-[var(--sa-panel)] flex items-center justify-between gap-2 shrink-0 min-w-0">
        <div className="flex items-center gap-1.5 min-w-0 shrink">
          <select
            value={activeSession?.id || ''}
            onChange={(e) => setActiveSessionId(e.target.value)}
            aria-label="Chat session"
            title={activeSession?.title || 'Chat session'}
            className="bg-[#151821] border border-zinc-800 rounded-lg px-2.5 py-1 text-xs text-zinc-200 min-w-0 max-w-[165px] truncate focus:outline-none focus:border-zinc-600"
          >
            {flattenSessionTree(buildSessionTree(sessions)).map((n) => (
              <option key={n.session.id} value={n.session.id}>
                {n.depth > 0 ? `${'\u00a0\u00a0'.repeat(n.depth)}↳ ` : ''}
                {n.session.title}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => void createNewSession()}
            className="p-1.5 rounded-lg bg-[#151821] hover:bg-zinc-800 text-zinc-400 hover:text-zinc-100 border border-zinc-800 transition shrink-0"
            title="New chat session (isolated scratch worktree)"
            aria-label="New chat session"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>

          {/* Per-Chat Work Area Picker (Scratch Worktree or Repo / Folder) */}
          <div ref={workAreaMenuRef} className="relative min-w-0 shrink">
            <button
              type="button"
              onClick={() => setWorkAreaMenuOpen((v) => !v)}
              aria-haspopup="menu"
              aria-expanded={workAreaMenuOpen}
              title={`Work area: ${activeWorkPath || 'Not set'} — click to switch repo/folder or start from scratch`}
              className={`flex items-center gap-1.5 px-2 py-1 rounded-lg border text-[11px] max-w-[175px] transition ${
                workAreaMenuOpen
                  ? 'bg-zinc-800 border-zinc-600 text-zinc-100'
                  : activeWorkKind === 'git-worktree'
                    ? 'bg-violet-500/12 border-violet-500/40 text-violet-200 hover:bg-violet-500/20'
                    : activeWorkKind === 'scratch'
                      ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200 hover:bg-emerald-500/15'
                      : 'bg-[#151821] border-zinc-800 text-zinc-300 hover:border-zinc-700 hover:text-zinc-100'
              }`}
            >
              {activeWorkKind === 'git-worktree' ? (
                <GitBranch className="w-3 h-3 text-violet-400 shrink-0" />
              ) : activeWorkKind === 'scratch' ? (
                <FolderPlus className="w-3 h-3 text-emerald-400 shrink-0" />
              ) : activeWorkIsGit ? (
                <GitBranch className="w-3 h-3 text-cyan-400 shrink-0" />
              ) : (
                <Folder className="w-3 h-3 text-indigo-400 shrink-0" />
              )}
              <span className="truncate font-mono">
                {activeWorkKind === 'git-worktree'
                  ? activeSession?.gitWorktreeBranch || activeWorkName
                  : activeWorkKind === 'scratch'
                    ? 'scratch'
                    : activeWorkName}
              </span>
              <ChevronDown className="w-3 h-3 opacity-60 shrink-0" />
            </button>

            {workAreaMenuOpen && (
              <div
                role="menu"
                className="absolute left-0 top-9 z-40 w-72 py-1.5 rounded-xl bg-[#111520] border border-zinc-700/90 shadow-2xl"
              >
                <div className="px-3 py-1.5 border-b border-zinc-800/90">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] uppercase tracking-wider text-zinc-500 font-semibold">
                      Chat Work Area
                    </span>
                    {activeWorkPath && (
                      <button
                        type="button"
                        onClick={() => {
                          setWorkAreaMenuOpen(false);
                          void getApi().openInExplorer(activeWorkPath);
                        }}
                        className="text-[10px] text-cyan-400 hover:text-cyan-300 flex items-center gap-1"
                        title="Open this work area in Explorer"
                      >
                        <FolderOpen className="w-3 h-3" />
                        Open
                      </button>
                    )}
                  </div>
                  <div
                    className="text-[11px] font-mono text-zinc-300 truncate mt-0.5"
                    title={activeWorkPath}
                  >
                    {activeWorkPath || 'Not selected'}
                  </div>
                </div>

                <div className="py-1">
                  <button
                    type="button"
                    onClick={() => {
                      setWorkAreaMenuOpen(false);
                      void startScratchWorkspaceForActiveSession();
                    }}
                    className="w-full px-3 py-1.5 text-left text-xs text-emerald-200 hover:bg-white/10 flex items-center justify-between gap-2 transition"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <FolderPlus className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      <span className="truncate">Start from scratch</span>
                    </span>
                    <span className="text-[10px] text-zinc-500 shrink-0">new worktree</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setWorkAreaMenuOpen(false);
                      void pickWorkspaceForActiveSession();
                    }}
                    className="w-full px-3 py-1.5 text-left text-xs text-zinc-200 hover:bg-white/10 flex items-center gap-2 transition"
                  >
                    <FolderOpen className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                    <span>Choose repo or folder…</span>
                  </button>
                  {activeWorkKind === 'scratch' && (
                    <button
                      type="button"
                      onClick={async () => {
                        setWorkAreaMenuOpen(false);
                        const res = await promoteActiveScratchWorkspace();
                        if (res.ok && res.destination) {
                          setWorkAreaNotice(`Promoted ${res.copiedFiles} item(s) to ${res.destination}`);
                          setTimeout(() => setWorkAreaNotice(null), 5000);
                        } else if (!res.cancelled && res.error) {
                          setWorkAreaNotice(res.error);
                          setTimeout(() => setWorkAreaNotice(null), 5000);
                        }
                      }}
                      className="w-full px-3 py-1.5 text-left text-xs text-amber-200 hover:bg-white/10 flex items-center gap-2 transition"
                    >
                      <ArrowUpRight className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                      <span>Promote scratch to project…</span>
                    </button>
                  )}
                  {activeWorkKind === 'git-worktree' && (
                    <>
                      <button
                        type="button"
                        onClick={async () => {
                          setWorkAreaMenuOpen(false);
                          const res = await mergeActiveGitWorktree();
                          setWorkAreaNotice(res.message);
                          setTimeout(() => setWorkAreaNotice(null), 6000);
                        }}
                        className="w-full px-3 py-1.5 text-left text-xs text-violet-200 hover:bg-violet-500/15 flex items-center gap-2 transition"
                      >
                        <GitBranch className="w-3.5 h-3.5 text-violet-400 shrink-0" />
                        <span>Merge worktree back into repo</span>
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          setWorkAreaMenuOpen(false);
                          if (!window.confirm('Discard this isolated Git worktree and delete its temporary branch?')) return;
                          const res = await discardActiveGitWorktree();
                          setWorkAreaNotice(res.message);
                          setTimeout(() => setWorkAreaNotice(null), 5000);
                        }}
                        className="w-full px-3 py-1.5 text-left text-xs text-rose-300 hover:bg-rose-500/15 flex items-center gap-2 transition"
                      >
                        <Trash2 className="w-3.5 h-3.5 shrink-0" />
                        <span>Discard Git worktree</span>
                      </button>
                    </>
                  )}
                </div>

                {recentWorkAreas.length > 0 && (
                  <>
                    <div className="my-1 border-t border-zinc-800/90" />
                    <div className="px-3 py-1 text-[10px] uppercase tracking-wider text-zinc-500 font-semibold">
                      Recent repos &amp; folders
                    </div>
                    <div className="max-h-48 overflow-y-auto">
                      {recentWorkAreas.slice(0, 8).map((area) => {
                        const isCur =
                          area.path.replace(/\\/g, '/').toLowerCase() ===
                          activeWorkPath.replace(/\\/g, '/').toLowerCase();
                        return (
                          <div
                            key={area.path}
                            className={`flex items-center justify-between gap-1 px-2 py-1 hover:bg-white/10 transition ${
                              isCur ? 'bg-cyan-500/10 text-cyan-100' : 'text-zinc-200'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setWorkAreaMenuOpen(false);
                                void setSessionWorkspace(area.path, 'folder');
                              }}
                              title={`Open ${area.path} directly`}
                              className="flex items-center gap-2 min-w-0 flex-1 text-left text-xs px-1 py-0.5"
                            >
                              {area.isGitRepo ? (
                                <GitBranch className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                              ) : (
                                <Folder className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                              )}
                              <span className="min-w-0">
                                <span className="block truncate font-medium">{area.name}</span>
                                <span className="block truncate text-[10px] text-zinc-500 font-mono">
                                  {area.path}
                                </span>
                              </span>
                            </button>
                            {area.isGitRepo && (
                              <button
                                type="button"
                                onClick={async () => {
                                  setWorkAreaMenuOpen(false);
                                  const res = await createGitWorktreeForActiveSession(area.path);
                                  setWorkAreaNotice(
                                    res.ok
                                      ? `Created isolated Git worktree (${res.branch})`
                                      : res.error || 'Could not create worktree'
                                  );
                                  setTimeout(() => setWorkAreaNotice(null), 5000);
                                }}
                                title={`Create an isolated Git branch worktree from ${area.name} (leaves main checkout untouched)`}
                                className="px-1.5 py-0.5 rounded bg-violet-500/15 hover:bg-violet-500/30 border border-violet-500/35 text-[10px] text-violet-200 shrink-0"
                              >
                                + Branch
                              </button>
                            )}
                            {isCur && <Check className="w-3.5 h-3.5 text-cyan-400 shrink-0" />}
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
          {workAreaNotice && (
            <span className="text-[10px] text-cyan-300 truncate max-w-[200px]" title={workAreaNotice}>
              {workAreaNotice}
            </span>
          )}
        </div>

        {/* Inline Model, Context Window & Single Clean More Menu */}
        <div ref={headerMenuRef} className="flex items-center gap-1.5 relative shrink-0">
          <select
            aria-label="Active model"
            value={selectValue}
            onChange={(e) => {
              if (e.target.value === '__open_models__') {
                focusPanel('models');
                return;
              }
              void updateConfig((c) => ({ ...c, activeModel: e.target.value }));
            }}
            className={`bg-[#151821] border rounded-lg px-2 py-1 text-xs font-mono max-w-[165px] focus:outline-none focus:border-zinc-500 ${
              matchedInstalledModel || !ollamaStatus.online
                ? 'border-zinc-800 text-zinc-200'
                : 'border-amber-500/40 text-amber-200'
            }`}
            title="Active Ollama model"
          >
            {!matchedInstalledModel && (
              <option value={selectValue}>
                {ollamaStatus.online ? `${selectValue} (not installed)` : selectValue}
              </option>
            )}
            {ollamaStatus.installedModels.map((m) => (
              <option key={m.name} value={m.name}>
                {m.name}
              </option>
            ))}
            <option value="__open_models__">+ Install more models...</option>
          </select>

          <select
            value={config?.numCtx || 8192}
            onChange={(e) => void updateConfig((c) => ({ ...c, numCtx: Number(e.target.value) }))}
            className="bg-[#151821] border border-zinc-800 rounded-lg px-1.5 py-1 text-[11px] font-mono text-zinc-300 focus:outline-none focus:border-zinc-500"
            title="Context window size (how much conversation the model can see)"
            aria-label="Context window size"
          >
            <option value={2048}>2K</option>
            <option value={4096}>4K</option>
            <option value={8192}>8K</option>
            <option value={12288}>12K</option>
            <option value={16384}>16K</option>
            <option value={32768}>32K</option>
            <option value={65536}>64K</option>
            <option value={131072}>128K</option>
          </select>

          <button
            type="button"
            onClick={() => setChatHeaderMenuOpen((v) => !v)}
            aria-haspopup="menu"
            aria-expanded={chatHeaderMenuOpen}
            aria-label="More session actions"
            className={`p-1.5 rounded-lg border text-xs relative transition ${
              chatHeaderMenuOpen || showLogs || config?.enableThinking
                ? 'bg-zinc-800 border-zinc-600 text-zinc-100'
                : 'bg-[#151821] border-zinc-800 text-zinc-400 hover:text-zinc-100'
            }`}
            title="More session actions (Continue in Code, Deep Thinking, Logs, Delete)"
          >
            <MoreHorizontal className="w-3.5 h-3.5" />
            {errorLogCount > 0 && (
              <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-rose-500" />
            )}
          </button>

          {chatHeaderMenuOpen && (
            <div
              role="menu"
              className="absolute right-0 top-9 z-40 w-52 py-1 rounded-xl bg-[#111520] border border-zinc-700/90 shadow-2xl"
              onMouseLeave={() => setChatHeaderMenuOpen(false)}
            >
              <button
                onClick={() => {
                  setChatHeaderMenuOpen(false);
                  handleContinueSessionInCode();
                }}
                className="w-full px-3 py-1.5 text-left text-xs text-cyan-200 hover:bg-white/10 flex items-center gap-2 transition"
              >
                <Code2 className="w-3.5 h-3.5 text-cyan-400" />
                <span>Continue in Code →</span>
              </button>
              <button
                onClick={() => {
                  void updateConfig((c) => ({ ...c, enableThinking: !c.enableThinking }));
                  setChatHeaderMenuOpen(false);
                }}
                className="w-full px-3 py-1.5 text-left text-xs text-zinc-200 hover:bg-white/10 flex items-center justify-between gap-2 transition"
              >
                <span className="flex items-center gap-2">
                  <Brain className="w-3.5 h-3.5 text-orange-400" />
                  <span>Deep Thinking</span>
                </span>
                <span className="text-[10px] font-mono text-zinc-400">
                  {config?.enableThinking ? 'ON' : 'OFF'}
                </span>
              </button>
              <button
                onClick={() => {
                  setShowLogs((v) => !v);
                  setChatHeaderMenuOpen(false);
                }}
                className="w-full px-3 py-1.5 text-left text-xs text-zinc-200 hover:bg-white/10 flex items-center justify-between gap-2 transition"
              >
                <span className="flex items-center gap-2">
                  <ScrollText className="w-3.5 h-3.5 text-zinc-400" />
                  <span>Diagnostic Logs</span>
                </span>
                {errorLogCount > 0 && (
                  <span className="px-1.5 py-0.2 rounded-full bg-rose-500/20 text-rose-300 text-[10px] font-mono">
                    {errorLogCount}
                  </span>
                )}
              </button>
              {activeSession && (
                <>
                  <div className="my-1 border-t border-zinc-800" />
                  <button
                    type="button"
                    onClick={() => {
                      setChatHeaderMenuOpen(false);
                      const count = activeSession.messages.length;
                      if (
                        count > 0 &&
                        !window.confirm(
                          `Delete "${activeSession.title}" and its ${count} message${count === 1 ? '' : 's'}? This can't be undone.`
                        )
                      ) {
                        return;
                      }
                      void deleteSession(activeSession.id);
                    }}
                    className="w-full px-3 py-1.5 text-left text-xs text-rose-300 hover:bg-rose-500/15 flex items-center gap-2 transition"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete Session</span>
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Inline Ollama Offline Notice */}
      {!ollamaStatus.online && !(config?.cloud.enabled && config?.cloud.hasApiKey) && (
        <div className="px-3 py-1.5 bg-amber-500/10 border-b border-amber-500/25 flex items-center justify-between gap-2 text-[11px] text-amber-200 shrink-0">
          <span className="truncate">
            {ollamaStartError || 'Ollama is offline — start it to chat locally with your installed models.'}
          </span>
          <button
            type="button"
            disabled={startingOllama}
            onClick={async () => {
              setStartingOllama(true);
              setOllamaStartError(null);
              try {
                const res = await getApi().ollamaStart();
                if (!res.started) {
                  setOllamaStartError(res.message || 'Could not start Ollama.');
                } else {
                  await refreshOllama();
                }
              } catch (err) {
                setOllamaStartError(err instanceof Error ? err.message : 'Could not start Ollama.');
              } finally {
                setStartingOllama(false);
              }
            }}
            className="px-2 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-100 font-medium shrink-0 disabled:opacity-50 transition"
          >
            {startingOllama ? 'Starting…' : 'Start Ollama'}
          </button>
        </div>
      )}

      {/* Transient busy notice (never written to chat history) */}
      {busyNotice && (
        <div
          role="status"
          className="px-3 py-1.5 bg-amber-500/10 border-b border-amber-500/25 flex items-center justify-between gap-2 text-[11px] text-amber-200 shrink-0"
        >
          <span className="truncate">{busyNotice}</span>
          <div className="flex items-center gap-1.5 shrink-0">
            {externalTurnActive && (
              <button
                type="button"
                onClick={() => {
                  void abortChat().catch(() => {});
                  setBusyNotice(null);
                }}
                className="px-2 py-0.5 rounded bg-rose-600/80 hover:bg-rose-500 text-white font-medium text-[10px] transition"
              >
                Stop Code turn
              </button>
            )}
            <button
              type="button"
              onClick={() => setBusyNotice(null)}
              className="p-0.5 rounded hover:bg-amber-500/20 text-amber-300 shrink-0"
              aria-label="Dismiss notice"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        </div>
      )}

      {/* Always-Visible Ottobots Roster Strip (Lead Otto + Every Spawned Ottobot) */}
      {rabbits.length > 0 && (
        <div className="px-3 py-1.5 bg-[#0e1118] border-b border-zinc-800/80 flex items-center gap-1.5 overflow-x-auto shrink-0">
          <button
            onClick={() => selectThread('lead', false)}
            className={`px-2 py-0.5 rounded-md text-[11px] font-medium flex items-center gap-1.5 shrink-0 border transition ${
              activeThreadId === 'lead'
                ? 'bg-zinc-200 text-zinc-950 border-zinc-200'
                : 'bg-[#151821] text-zinc-300 border-zinc-800 hover:border-zinc-700'
            }`}
            title={`Lead agent (${assistantFullLabel})`}
          >
            <Sparkles className="w-3 h-3" />
            <span>{assistantNick}</span>
            <span className="text-[9px] uppercase opacity-70">Lead</span>
          </button>

          <span className="text-zinc-700 text-xs shrink-0">/</span>

          {rabbits.map((r) => {
            const selected = activeThreadId === r.id;
            return (
              <div
                key={r.id}
                role="button"
                tabIndex={0}
                aria-pressed={selected}
                onClick={() => selectThread(r.id, false)}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return;
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    selectThread(r.id, false);
                  }
                }}
                className={`group px-2 py-0.5 rounded-md text-[11px] flex items-center gap-1.5 shrink-0 cursor-pointer border transition ${
                  selected
                    ? 'bg-emerald-500/18 text-emerald-100 border-emerald-500/50 font-medium'
                    : 'bg-[#141720] text-zinc-300 border-zinc-800 hover:border-zinc-600'
                }`}
                title={`${r.name} — ${r.role} (${r.model}) • Click to talk directly in main chat`}
              >
                {r.status === 'working' ? (
                  <Loader2 className="w-3 h-3 text-emerald-400 animate-spin" />
                ) : (
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      r.status === 'error'
                        ? 'bg-rose-400'
                        : r.status === 'completed'
                          ? 'bg-emerald-400'
                          : 'bg-zinc-500'
                    }`}
                  />
                )}
                <span className="max-w-[120px] truncate">{r.name}</span>
                <span className="text-[10px] text-zinc-500 hidden sm:inline max-w-[90px] truncate">
                  {r.role}
                </span>
                {r.unreadCount > 0 && !selected && (
                  <span className="px-1 rounded-full bg-emerald-500/25 text-emerald-300 text-[9px] font-mono">
                    {r.unreadCount}
                  </span>
                )}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void deleteRabbit(r.id);
                  }}
                  className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 group-focus-within:opacity-100 text-zinc-500 hover:text-rose-300 ml-0.5"
                  title={`Dismiss Ottobot ${r.name}`}
                  aria-label={`Dismiss Ottobot ${r.name}`}
                >
                  <X className="w-2.5 h-2.5" />
                </button>
              </div>
            );
          })}
          <button
            type="button"
            onClick={() => setTeamOpen((v) => !v)}
            aria-expanded={teamOpen}
            className={`ml-auto px-2 py-0.5 rounded-md text-[11px] shrink-0 border transition ${
              teamOpen ? 'bg-zinc-800 text-zinc-100 border-zinc-600' : 'text-zinc-400 border-zinc-800 hover:border-zinc-600'
            }`}
            title="Show each Ottobot's job and the files it owns"
          >
            Who does what
          </button>
        </div>
      )}
      {rabbits.length > 0 && teamOpen && <TeamPlanPanel rabbits={rabbits} leadName={assistantNick} />}

      {/* Active Ottobot Takeover Header Banner */}
      {activeRabbit && (
        <div className="px-3 py-2 bg-[#10171a] border-b border-emerald-500/30 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <button
              onClick={() => selectThread('lead', false)}
              className="px-2 py-1 rounded-md bg-zinc-200 hover:bg-white text-zinc-950 text-[11px] font-medium flex items-center gap-1 shrink-0 transition"
              title={`Back to ${assistantFullLabel} main thread`}
            >
              <ArrowLeft className="w-3 h-3" />
              Back to {assistantNick}
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-100">
                <Bot className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span className="truncate">{activeRabbit.name}</span>
                <span className="text-[10px] text-zinc-400 font-normal truncate">
                  • {activeRabbit.role}
                </span>
                <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-zinc-900 border border-zinc-800 text-zinc-400">
                  {activeRabbit.model}
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              onClick={() => void forwardRabbitToLead(activeRabbit.id)}
              className="px-2 py-1 rounded-md bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-200 text-[11px] flex items-center gap-1 transition"
              title={`Send ${activeRabbit.name}'s latest findings to ${assistantNick}'s Lead Inbox`}
            >
              <ArrowUpRight className="w-3 h-3 text-emerald-400" />
              Report to {assistantNick}
            </button>
            {activeRabbit.status === 'working' && (
              <button
                onClick={() => void stopRabbit(activeRabbit.id)}
                className="px-2 py-1 rounded-md bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 text-[11px] flex items-center gap-1"
              >
                <Square className="w-2.5 h-2.5 fill-current" />
                Stop
              </button>
            )}
          </div>
        </div>
      )}

      {/* Collapsible Diagnostic Log Bar */}
      {showLogs && (
        <div className="px-3 py-2 bg-[#070a10] border-b border-slate-800 space-y-1 shrink-0">
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-indigo-300 font-semibold">Live Diagnostics</span>
            <button onClick={() => void clearLogs()} className="text-slate-400 hover:text-rose-300">
              Clear
            </button>
          </div>
          <div className="max-h-28 overflow-y-auto font-mono text-[10px] space-y-0.5">
            {logs.length === 0 ? (
              <div className="text-slate-500">No events logged yet.</div>
            ) : (
              logs.slice(0, 30).map((l) => (
                <div key={l.id} className="flex gap-2">
                  <span className="text-slate-500 shrink-0">
                    {new Date(l.timestamp).toLocaleTimeString()}
                  </span>
                  <span
                    className={`uppercase shrink-0 ${
                      l.level === 'error'
                        ? 'text-rose-400'
                        : l.level === 'warn'
                          ? 'text-amber-300'
                          : 'text-emerald-400'
                    }`}
                  >
                    {l.level}
                  </span>
                  <span className="text-slate-200 break-all">
                    [{l.scope}] {l.message}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* Smart Action Banner when Selected Model Isn't Installed Yet */}
      {ollamaStatus.online && !matchedInstalledModel && (
        <div className="px-3 py-2 bg-[#14171f] border-b border-zinc-800 flex flex-wrap items-center justify-between gap-2 shrink-0 text-xs">
          <div className="flex items-center gap-2 text-zinc-300 min-w-0">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-400/90 shrink-0" />
            <span className="truncate">
              {ollamaStatus.installedModels.length === 0 ? (
                <>No local Ollama models installed yet:</>
              ) : (
                <>
                  <span className="font-mono text-zinc-100">{config?.activeModel}</span> is not installed yet.
                </>
              )}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {ollamaStatus.installedModels.length > 0 ? (
              <button
                onClick={() =>
                  void updateConfig((c) => ({
                    ...c,
                    activeModel: ollamaStatus.installedModels[0].name,
                  }))
                }
                className="px-2.5 py-1 rounded-lg bg-zinc-200 hover:bg-white text-zinc-950 font-medium text-[11px]"
              >
                Use {ollamaStatus.installedModels[0].name}
              </button>
            ) : (
              <>
                <button
                  onClick={() => void startModelPull('qwen3.5:4b')}
                  className="px-2.5 py-1 rounded-lg bg-zinc-200 hover:bg-white text-zinc-950 font-medium text-[11px] flex items-center gap-1"
                >
                  <Download className="w-3 h-3" />
                  Install qwen3.5:4b
                </button>
                <button
                  onClick={() => void startModelPull('ministral-3:8b')}
                  className="px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700 font-medium text-[11px] flex items-center gap-1"
                >
                  <Download className="w-3 h-3" />
                  ministral-3:8b
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Live Inline Download Progress Bar inside Chat */}
      {activePulls.length > 0 && (
        <div className="px-3 py-2 bg-[#0c1524] border-b border-cyan-500/35 space-y-1 shrink-0">
          {activePulls.map((ev) => (
            <div key={ev.model} className="space-y-1 text-xs">
              <div className="flex items-center justify-between text-cyan-200">
                <span className="flex items-center gap-1.5 font-mono">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-cyan-400" />
                  Installing {ev.model} — {ev.status}
                </span>
                <span className="font-mono text-[11px]">
                  {ev.percent !== undefined ? `${ev.percent}%` : '...'}
                  {ev.speedMBps ? ` (${ev.speedMBps} MB/s)` : ''}
                </span>
              </div>
              <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-indigo-500 via-cyan-400 to-emerald-400 transition-all"
                  style={{ width: `${Math.max(4, ev.percent ?? 10)}%` }}
                />
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Messages Feed (Either Lead Jack Rabbit Thread OR Selected Rabbit Subagent Thread!) */}
      <div className="flex-1 min-h-0 relative flex flex-col">
      <div
        ref={scrollRef}
        onScroll={handleFeedScroll}
        role="log"
        aria-label="Conversation"
        aria-busy={streaming.active}
        className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-4 py-5 space-y-5"
      >
        {activeRabbit ? (
          <>
            {activeRabbit.messages.map((rm) => {
              const isFromRabbit = rm.sender === 'rabbit';
              const isFromLead = rm.sender === 'lead' || (rm.sender === 'peer' && rm.fromId === 'otto');
              const isPeer = rm.sender === 'peer';
              const isSystem = rm.sender === 'system';
              if (isSystem) {
                return (
                  <div key={rm.id} className="text-center text-[11px] text-zinc-500 font-mono py-1">
                    {rm.content}
                  </div>
                );
              }
              return (
                <div
                  key={rm.id}
                  className={`flex gap-3 ${!isFromRabbit ? 'flex-row-reverse' : 'flex-row'}`}
                >
                  <div
                    className={`w-7 h-7 rounded-lg shrink-0 flex items-center justify-center mt-0.5 border ${
                      isFromRabbit
                        ? 'bg-[#101c19] border-emerald-500/40 text-emerald-300'
                        : isFromLead
                          ? 'bg-zinc-800 border-zinc-600 text-zinc-200'
                          : 'bg-zinc-800 border-zinc-700 text-zinc-300'
                    }`}
                  >
                    {isFromRabbit || (isPeer && !isFromLead && rm.fromId !== 'user') ? (
                      <Bot className="w-3.5 h-3.5" />
                    ) : isFromLead ? (
                      <Sparkles className="w-3.5 h-3.5" />
                    ) : (
                      <User className="w-3.5 h-3.5" />
                    )}
                  </div>
                  <div
                    className={`max-w-[85%] space-y-1.5 flex flex-col ${
                      !isFromRabbit ? 'items-end' : 'items-start'
                    }`}
                  >
                    <div className="text-[10px] text-zinc-500 px-1 flex items-center gap-1.5">
                      <span className="font-medium text-zinc-400">
                        {isFromRabbit
                          ? activeRabbit.name
                          : isPeer
                            ? `${rm.fromName || rm.fromId || 'Agent'}${rm.boardName ? ` · #${rm.boardName}` : ' · direct message'}`
                            : isFromLead
                            ? `${assistantNick} (Lead)`
                            : 'You'}
                      </span>
                      <span>
                        {new Date(rm.timestamp).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>

                    {isFromRabbit && rm.toolCalls && rm.toolCalls.length > 0 && (
                      <div className="w-full space-y-1">
                        {rm.toolCalls.map((tc) => (
                          <ToolCallBadge
                            key={tc.id}
                            tc={tc}
                            onPreviewImage={previewImage}
                            rabbits={rabbits}
                            onOpenRabbit={openRabbitThread}
                          />
                        ))}
                      </div>
                    )}

                    <div
                      className={`rounded-2xl px-4 py-3 ${
                        !isFromRabbit
                          ? 'bg-[#212530] border border-zinc-700/70 text-zinc-100 rounded-br-sm'
                          : 'bg-[#14171f] border border-zinc-800/90 text-zinc-100 rounded-bl-sm w-full'
                      }`}
                    >
                      {rm.images && rm.images.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 mb-2">
                          {rm.images.map((img) => (
                            <img
                              key={img.id}
                              src={`data:${img.mimeType};base64,${img.base64}`}
                              alt={img.name}
                              loading="lazy"
                              onClick={() =>
                                previewImage(`data:${img.mimeType};base64,${img.base64}`, img.name)
                              }
                              className="max-w-full max-h-36 rounded-lg border border-zinc-700/80 object-contain cursor-zoom-in"
                            />
                          ))}
                        </div>
                      )}
                      {!isFromRabbit ? (
                        <div className="text-sm whitespace-pre-wrap break-words [overflow-wrap:anywhere] leading-relaxed">
                          {rm.content}
                        </div>
                      ) : (
                        <div
                          className="md-body"
                          dangerouslySetInnerHTML={{ __html: renderMarkdown(rm.content) }}
                        />
                      )}
                    </div>
                  </div>
                </div>
              );
            })}

            {(activeRabbit.status === 'working' || activeRabbitStream) && (
              <div className="flex gap-3">
                <div className="w-7 h-7 rounded-lg bg-[#101c19] border border-emerald-500/40 text-emerald-300 shrink-0 flex items-center justify-center">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                </div>
                <div className="max-w-[85%] space-y-2 flex-1">
                  <div className="text-xs text-emerald-300 flex items-center gap-1.5">
                    <span>{activeRabbitStream?.status || `${activeRabbit.name} working...`}</span>
                  </div>
                  {activeRabbitStream?.toolCalls.map((tc) => (
                    <ToolCallBadge
                      key={tc.id}
                      tc={tc}
                      onPreviewImage={previewImage}
                      rabbits={rabbits}
                      onOpenRabbit={openRabbitThread}
                    />
                  ))}
                  {activeRabbitStream?.content && (
                    <div className="rounded-2xl rounded-bl-sm px-4 py-3 bg-[#14171f] border border-emerald-500/35">
                      <div className="md-body" dangerouslySetInnerHTML={{ __html: rabbitStreamHtml }} />
                    </div>
                  )}
                </div>
              </div>
            )}

            {activeRabbit.messages.length === 0 && !activeRabbitStream && activeRabbit.status !== 'working' && (
              <div className="text-center text-xs text-zinc-500 py-10">
                No messages with {activeRabbit.name} yet. Type below to talk to this Ottobot directly.
              </div>
            )}

            {/* The lead agent may be blocked on a question while you're viewing an Ottobot thread. */}
            {pendingQuestion && (
              <div className="pt-1">
                <AskUserQuestionCard
                  key={pendingQuestion.id}
                  question={pendingQuestion}
                  onRespond={(r) => void resolveQuestion(r)}
                />
              </div>
            )}
          </>
        ) : (!activeSession || activeSession.messages.length === 0) && !isThisSessionStreaming ? (
          <div className="h-full flex flex-col items-center justify-center text-center px-4 py-6">
            <div className="mb-2.5 flex items-center justify-center rounded-3xl p-2 bg-[var(--sa-surface)]/80 border border-[var(--sa-border)] shadow-[0_0_32px_-8px_var(--sa-glow)]">
              <MascotMark state={pendingQuestion ? 'asking' : 'idle'} size={76} animate />
            </div>
            {editingName ? (
              <input
                autoFocus
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
                onBlur={commitRename}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitRename();
                  if (e.key === 'Escape') setEditingName(false);
                }}
                className="px-2.5 py-1 rounded-lg bg-zinc-900 border border-zinc-600 text-sm text-center text-white focus:outline-none"
              />
            ) : (
              <h2
                onDoubleClick={() => {
                  setNameDraft(assistantFullLabel);
                  setEditingName(true);
                }}
                title="Double-click to rename (or ask the model to rename itself)"
                className="text-base font-medium tracking-tight text-zinc-100 cursor-text hover:underline decoration-dotted underline-offset-4"
              >
                {assistantFullLabel}
              </h2>
            )}
            <p className="text-xs text-zinc-500 max-w-sm mt-1 leading-relaxed">
              OTTO · Your AI workspace — local Ollama Chat, Code &amp; CLI with{' '}
              <kbd className="px-1 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-300 font-mono text-[10px]">
                {voiceHotkeyLabel}
              </kbd>{' '}
              voice.
            </p>

            {/* Modern New-Chat Work Area Selector */}
            <div className="mt-5 w-full max-w-md rounded-2xl bg-[#11141c] border border-zinc-800/90 p-3.5 text-left shadow-lg">
              <div className="flex items-center justify-between gap-2 mb-2.5">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span
                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                      activeWorkKind === 'scratch' ? 'bg-emerald-400' : 'bg-cyan-400'
                    }`}
                  />
                  <span className="text-[11px] font-medium text-zinc-300 shrink-0">Work area</span>
                  <span
                    className="text-[11px] font-mono text-zinc-400 truncate"
                    title={activeWorkPath}
                  >
                    · {activeWorkKind === 'scratch' ? `scratch/${activeWorkName}` : activeWorkName}
                  </span>
                </div>
                {activeWorkPath && (
                  <button
                    type="button"
                    onClick={() => void getApi().openInExplorer(activeWorkPath)}
                    className="text-[10px] text-zinc-400 hover:text-zinc-200 flex items-center gap-1 shrink-0 transition"
                    title={activeWorkPath}
                  >
                    <FolderOpen className="w-3 h-3" />
                    Open
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => void startScratchWorkspaceForActiveSession()}
                  className={`flex items-center gap-2 px-3 py-2 rounded-xl border text-xs transition ${
                    activeWorkKind === 'scratch'
                      ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-100 hover:bg-emerald-500/18'
                      : 'bg-[#161a24] border-zinc-800 text-zinc-200 hover:border-zinc-700 hover:bg-[#1b202c]'
                  }`}
                >
                  <FolderPlus className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span className="min-w-0 text-left">
                    <span className="block font-medium leading-tight">Start from scratch</span>
                    <span className="block text-[10px] text-zinc-400 truncate">
                      Isolated worktree
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => void pickWorkspaceForActiveSession()}
                  className={`flex items-center gap-2 px-3 py-2 rounded-xl border text-xs transition ${
                    activeWorkKind === 'folder'
                      ? 'bg-cyan-500/12 border-cyan-500/35 text-cyan-100 hover:bg-cyan-500/18'
                      : 'bg-[#161a24] border-zinc-800 text-zinc-200 hover:border-zinc-700 hover:bg-[#1b202c]'
                  }`}
                >
                  <FolderOpen className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                  <span className="min-w-0 text-left">
                    <span className="block font-medium leading-tight">Choose repo / folder</span>
                    <span className="block text-[10px] text-zinc-400 truncate">
                      Work in existing code
                    </span>
                  </span>
                </button>
              </div>

              {recentWorkAreas.length > 0 && (
                <div className="mt-2.5 pt-2.5 border-t border-zinc-800/80">
                  <div className="text-[10px] uppercase tracking-wider text-zinc-500 mb-1.5">
                    Recent repos &amp; folders
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {recentWorkAreas.slice(0, 5).map((area) => {
                      const isCur =
                        area.path.replace(/\\/g, '/').toLowerCase() ===
                        activeWorkPath.replace(/\\/g, '/').toLowerCase();
                      return (
                        <button
                          key={area.path}
                          type="button"
                          onClick={() => void setSessionWorkspace(area.path, 'folder')}
                          title={area.path}
                          className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-lg border text-[11px] max-w-[180px] transition ${
                            isCur
                              ? 'bg-cyan-500/15 border-cyan-500/45 text-cyan-100'
                              : 'bg-[#161a24] border-zinc-800 text-zinc-300 hover:border-zinc-600 hover:text-zinc-100'
                          }`}
                        >
                          {area.isGitRepo ? (
                            <GitBranch className="w-3 h-3 text-cyan-400 shrink-0" />
                          ) : (
                            <Folder className="w-3 h-3 text-zinc-400 shrink-0" />
                          )}
                          <span className="truncate">{area.name}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-4 w-full max-w-md">
              {quickPrompts.slice(0, 2).map((qp) => (
                <button
                  key={qp}
                  onClick={() => {
                    if (externalTurnActive) {
                      setBusyNotice('Otto is currently busy in Code mode. Wait for that turn to finish or stop it in Code mode.');
                      return;
                    }
                    if (streaming.active) {
                      setBusyNotice('Another chat session is currently running. Switch back to it or wait for it to finish.');
                      return;
                    }
                    void sendChatMessage(qp);
                  }}
                  className="text-left p-3 rounded-xl bg-[#14171f] hover:bg-[#1a1e28] border border-zinc-800/90 hover:border-zinc-700 text-xs text-zinc-300 transition"
                >
                  {qp}
                </button>
              ))}
            </div>
            {pendingQuestion && (
              <div className="w-full max-w-md mt-4 text-left">
                <AskUserQuestionCard
                  key={pendingQuestion.id}
                  question={pendingQuestion}
                  onRespond={(r) => void resolveQuestion(r)}
                />
              </div>
            )}
          </div>
        ) : (
          <>
            {activeSession?.messages.map((msg, idx) => (
              <MessageBubble
                key={msg.id}
                msg={msg}
                prevUserPrompt={prevUserPrompts[idx]}
                onRegenerate={
                  idx === activeSession.messages.length - 1 && msg.role === 'assistant' && !streaming.active && !externalTurnActive
                    ? handleRegenerateLast
                    : undefined
                }
                onApprovePlan={
                  idx === activeSession.messages.length - 1 && msg.role === 'assistant' && msg.stride === 'plan' && !streaming.active && !externalTurnActive
                    ? approvePlan
                    : undefined
                }
                onContinue={
                  idx === activeSession.messages.length - 1 && msg.role === 'assistant' && msg.unfinished && !streaming.active && !externalTurnActive
                    ? continueTurn
                    : undefined
                }
                onRewind={msg.role === 'user' && !streaming.active && !externalTurnActive ? (mode) => void rewindTo(msg, mode) : undefined}
                onSpeak={speakText}
                onContinueInCode={continueWithSummary}
                onPreviewImage={previewImage}
                // Only messages that spawned/messaged an Ottobot need the roster; passing a constant
                // otherwise keeps every other bubble from re-rendering when Ottobot status changes.
                rabbits={msg.toolCalls?.some((t) => RABBIT_TOOLS.has(t.name)) ? rabbits : NO_RABBITS}
                onOpenRabbit={openRabbitThread}
                workspacePath={config?.workspacePath}
                onOpenFile={openFileFromChain}
              />
            )).flatMap((el, idx) => {
              const msg = activeSession.messages[idx];
              const ch = turnChanges.get(msg.id);
              return ch
                ? [
                    el,
                    <TurnChangesCard
                      key={`${msg.id}-changes`}
                      changes={ch}
                      workspacePath={config?.workspacePath}
                      onUndo={undoTurn}
                      onOpenFile={openFileFromChain}
                    />,
                  ]
                : [el];
            })}

            {/* Live Streaming Turn — Reactive 8-Legged OmniMech + Magma Thinking & Emerald Action Auras */}
            {streaming.active && streaming.sessionId === activeSession?.id && (
              <div className="flex gap-3 justify-start">
                <div
                  className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 mt-0.5 border transition-all ${
                    isThinkingPhase
                      ? 'bg-orange-500/15 border-orange-500/55 shadow-[0_0_18px_rgba(249,115,22,0.38)]'
                      : 'bg-emerald-500/15 border-emerald-500/55 shadow-[0_0_18px_rgba(16,185,129,0.38)]'
                  }`}
                >
                  <MascotMark
                    state={isThinkingPhase ? 'thinking' : 'working'}
                    size={36}
                    animate
                  />
                </div>
                <div className="flex-1 min-w-0 space-y-2">
                  {/* Shimmering Live Status Line */}
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                    <Loader2
                      className={`w-3.5 h-3.5 animate-spin ${
                        isThinkingPhase ? 'text-orange-400' : 'text-emerald-400'
                      }`}
                    />
                    <span
                      className={`font-medium ${
                        isThinkingPhase ? 'text-glimmer-magma' : 'text-glimmer-active'
                      }`}
                    >
                      {streaming.status}
                    </span>
                    <span className="text-[10px] font-mono uppercase px-1.5 py-0.2 rounded bg-white/5 border border-white/10 text-zinc-400">
                      {strideMode}
                    </span>
                    <LiveTurnClock
                      startedAt={streaming.startedAt}
                      activity={`${streaming.status}|${streaming.content.length}|${streaming.chain.length}|${streaming.toolCalls.length}|${streaming.thinking?.length ?? 0}`}
                      toolRunning={streaming.toolCalls.some((t) => t.status === 'running')}
                    />
                  </div>

                  {/* Live work chain: thinking streams into its own section, tool calls join the chain as they run */}
                  {(streaming.chain.length > 0 || streaming.graphNodes.length > 0 || (streaming.tasks && streaming.tasks.length > 0)) && (
                    <AgentWorkChain
                      live
                      tasks={streaming.tasks}
                      steps={streaming.chain}
                      toolCalls={streaming.toolCalls}
                      startedAt={streaming.startedAt}
                      contextNodes={streaming.graphNodes}
                      workspacePath={config?.workspacePath}
                      onOpenFile={openFileFromChain}
                      onPreviewImage={previewImage}
                      renderToolExtra={(tc) => rabbitJump(tc, rabbits, openRabbitThread)}
                    />
                  )}

                  {/* Live Streaming Response Bubble */}
                  {streaming.content && (
                    <div
                      data-streaming-bubble="true"
                      className={`rounded-2xl rounded-bl-sm px-4 py-3 bg-[#111722]/95 ${
                        strideMode === 'plan' ? 'thinking-magma-aura' : 'action-emerald-aura'
                      }`}
                    >
                      <div className="md-body" dangerouslySetInnerHTML={{ __html: streamingHtml }} />
                      <span
                        aria-hidden="true"
                        className="inline-block w-1.5 h-4 bg-emerald-400 animate-pulse ml-1 align-middle rounded-sm"
                      />
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Native Ask User Question Card (Claude-Desktop Style) */}
            {pendingQuestion && (
              <div className="pt-1">
                <AskUserQuestionCard
                  key={pendingQuestion.id}
                  question={pendingQuestion}
                  onRespond={(r) => void resolveQuestion(r)}
                />
              </div>
            )}
          </>
        )}
      </div>
      {showJumpToLatest && (
        <button
          type="button"
          onClick={() => scrollToBottom(true)}
          className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 px-3 py-1 rounded-full bg-[#111520]/95 border border-[var(--sa-border-strong)] text-[11px] text-zinc-200 shadow-xl flex items-center gap-1.5 hover:bg-[#171c2a] transition"
        >
          <ArrowDown className="w-3 h-3 text-[var(--sa-accent)]" />
          {streaming.active ? 'New output below' : 'Jump to latest'}
        </button>
      )}
      </div>

      {/* Resizable Top Border + Modern Reactive Composer */}
      <form
        onSubmit={handleSubmit}
        className="px-3 pb-3 pt-1.5 border-t border-[var(--sa-border)] bg-[var(--sa-panel)] shrink-0 relative"
      >
        <GoalBar goal={goal} sessionId={activeSession?.id || activeSessionId} onCommand={(cmd) => {
            const out = goalCommand(cmd);
            appendChatNote(`/goal ${cmd.kind === 'set' ? cmd.text : cmd.kind}`, out);
            return out;
          }} />
        {/* Tactile Drag-to-Resize Handle for Composer Box */}
        <div
          onMouseDown={startComposerResize}
          onDoubleClick={() => {
            setComposerHeight(48);
            localStorage.setItem('sa.chat.composerH', '48');
          }}
          title="Drag to resize the message box • Double-click to reset"
          aria-hidden="true"
          className="h-2 -mt-2 mb-1 flex items-center justify-center cursor-row-resize group"
        >
          <div className="w-10 h-0.5 rounded-full bg-zinc-700/60 group-hover:bg-[var(--sa-accent)] transition" />
        </div>
        {slashSuggestions.length > 0 && (
          <div className="absolute left-3 right-3 bottom-full mb-1.5 rounded-xl bg-[#131b2c] border border-slate-700/90 shadow-2xl p-1.5 space-y-0.5 z-30 max-h-60 overflow-y-auto">
            {slashSuggestions.map((s) => (
              <button
                key={s.cmd}
                type="button"
                onClick={() => {
                  setInput(s.cmd);
                  inputRef.current?.focus();
                }}
                className="w-full px-2.5 py-1.5 rounded-lg hover:bg-indigo-500/20 text-left flex items-center justify-between gap-2 text-xs"
              >
                <span className="font-mono text-cyan-300 shrink-0">{s.usage}</span>
                <span className="text-[11px] text-slate-400 truncate">{s.desc}</span>
              </button>
            ))}
          </div>
        )}

        <MentionPicker
          query={mentionMatch}
          inputRef={inputRef}
          files={workspaceFiles}
          onSelect={(item) => {
            setPinnedMentions((prev) => (prev.some((x) => x.id === item.id) ? prev : [...prev, item]));
            setInput((prev) => prev.replace(/(^|\s)@[^\s]*$/, '$1'));
            inputRef.current?.focus();
          }}
          onClose={() => setInput((prev) => prev.replace(/(^|\s)@[^\s]*$/, '$1'))}
        />

        {pinnedMentions.length > 0 && (
          <div className="flex flex-wrap gap-1.5 mb-2">
            {pinnedMentions.map((m) => (
              <span
                key={m.id}
                className="inline-flex items-center gap-1 text-[11px] font-mono px-2 py-0.5 rounded-md bg-zinc-800/90 text-zinc-200 border border-zinc-700"
              >
                <span className="max-w-[260px] truncate">
                  @{m.kind}: {m.label.replace(/^@\w+\s*/, '')}
                </span>
                <button
                  type="button"
                  onClick={() => setPinnedMentions((prev) => prev.filter((x) => x.id !== m.id))}
                  className="hover:text-rose-300 shrink-0"
                  aria-label={`Remove ${m.label}`}
                  title="Remove"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            ))}
          </div>
        )}

        {attachedFiles.length > 0 && (
          <div className="flex flex-wrap gap-1.5 mb-2">
            {attachedFiles.map((f) => (
              <span
                key={f.path}
                className="inline-flex items-center gap-1.5 text-[11px] px-2 py-0.5 rounded-md bg-sky-500/15 text-sky-200 border border-sky-500/30"
              >
                <Paperclip className="w-3 h-3 shrink-0" />
                <span className="max-w-[220px] truncate" title={f.path}>
                  {f.name}
                </span>
                <button
                  type="button"
                  onClick={() => removeAttachment(f.path)}
                  className="hover:text-rose-300 shrink-0"
                  aria-label={`Remove attachment ${f.name}`}
                  title="Remove attachment"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            ))}
          </div>
        )}

        {pastedImages.length > 0 && (
          <div className="flex flex-wrap gap-2 mb-2">
            {pastedImages.map((img) => (
              <div key={img.id} className="relative">
                <img
                  src={safeImageDataUrl(img.mimeType, img.base64)}
                  alt={img.name}
                  className="h-14 w-24 object-cover rounded-lg border border-zinc-700"
                />
                <button
                  type="button"
                  onClick={() => setPastedImages((prev) => prev.filter((x) => x.id !== img.id))}
                  className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full bg-zinc-900 border border-zinc-700 text-zinc-300 hover:text-rose-300 flex items-center justify-center"
                  aria-label={`Remove image ${img.name}`}
                  title="Remove image"
                >
                  <X className="w-2.5 h-2.5" />
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Clean 2-Row Flush-Left Composer (No input overlay effects + OmniMech right beside cursor!) */}
        <div data-otto-composer="true" className="group relative isolate rounded-2xl bg-[var(--sa-surface)] border border-[var(--sa-border-strong)] focus-within:border-[var(--sa-accent)]/60 transition flex flex-col">
          <ComposerCircuitry
            state={composerState}
            meter={
              lastBudget
                ? {
                    used: lastBudget.total,
                    max: lastBudget.maxBudget,
                    detail:
                      lastBudget.activeToolCount !== undefined && lastBudget.deferredToolCount !== undefined
                        ? `${lastBudget.activeToolCount}/${lastBudget.activeToolCount + lastBudget.deferredToolCount} tools loaded${lastBudget.toolSchemaTokensSaved ? `, ~${(lastBudget.toolSchemaTokensSaved / 1000).toFixed(1)}K tokens saved` : ''}`
                        : undefined,
                  }
                : { used: 0, max: config?.numCtx || 8192 }
            }
          />
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif,image/bmp,image/avif"
            multiple
            className="hidden"
            onChange={(e) => {
              handleUploadImageFiles(e.target.files);
              e.target.value = '';
            }}
          />

          {/* Row 1: Inline Spider Animation directly left of the cursor | line + flush-left textarea */}
          <div className="flex items-start gap-2 pl-2.5 pr-3.5 pt-2.5 pb-1">
            {!activeRabbit && (
              <div
                className="pt-0.5 shrink-0 flex items-center"
                title={
                  isThinkingPhase
                    ? `${assistantNick} reasoning`
                    : isActionPhase
                      ? `${assistantNick} working`
                      : `${assistantNick} ready`
                }
              >
                <ComposerCritter state={composerState} size={24} />
              </div>
            )}
            <div className="relative flex-1 min-w-0">
              {/* The empty box shows only a blinking caret; the real one takes over on focus. */}
              {!input && <span aria-hidden="true" className="composer-ghost-caret" />}
              {!input && (
                <span aria-hidden="true" className="composer-slash-hint">
                  / for commands
                </span>
              )}
              <textarea
                ref={inputRef}
                rows={1}
                value={input}
                style={{ minHeight: `${Math.max(40, composerHeight)}px` }}
                onPaste={handleComposerPaste}
                onChange={(e) => {
                  const nextVal = e.target.value;
                  setInput(nextVal);
                  notifyUserTyping(nextVal);
                  e.target.style.height = 'auto';
                  e.target.style.height = `${Math.max(40, Math.max(composerHeight, Math.min(240, e.target.scrollHeight)))}px`;
                }}
                aria-label={activeRabbit ? `Message ${activeRabbit.name}` : `Message ${assistantNick}`}
                onKeyDown={(e) => {
                  // Don't send while an IME composition (Chinese/Japanese/Korean input) is being confirmed.
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  // Tab completes the first matching slash command.
                  if (e.key === 'Tab' && !e.shiftKey && slashSuggestions.length > 0) {
                    e.preventDefault();
                    setInput(slashSuggestions[0].cmd);
                    return;
                  }
                  if (e.key === 'Enter' && e.ctrlKey && !activeRabbit) {
                    e.preventDefault();
                    void handleSteerToRabbit();
                  } else if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void handleSubmit();
                  }
                }}
                className={`${streaming.active ? 'caret-magma' : 'caret-ready'} w-full min-w-0 bg-transparent text-sm text-zinc-100 placeholder:text-zinc-500 resize-none focus:outline-none py-0 max-h-[240px] leading-relaxed`}
              />
            </div>
          </div>

          {/* Row 2: Minimal Bottom Bar (Single Mode Picker + Single Attach Menu + Mic on left, Send/Stop on right) */}
          <div className="relative z-[12] px-2 pb-2 pt-1 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1 min-w-0 relative">
              {modelMemoryState.warming && (
                <span
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-cyan-500/10 border border-cyan-500/30 text-[10px] font-mono text-cyan-300 shrink-0"
                  title={`Pre-warming ${modelMemoryState.warmingModel || config?.activeModel || 'model'} into VRAM while you type`}
                >
                  <Loader2 className="w-2.5 h-2.5 animate-spin" />
                  Warming…
                </span>
              )}
              {/* Compact Single Stride Mode Selector (replaces 4 pill row above!) */}
              {!activeRabbit && (() => {
                const activeMeta = STRIDE_MODES.find((m) => m.id === strideMode) || STRIDE_MODES[0];
                const ActiveIcon = activeMeta.icon;
                return (
                  <div ref={strideMenuRef} className="relative">
                    <button
                      type="button"
                      aria-haspopup="menu"
                      aria-expanded={strideMenuOpen}
                      onClick={() => {
                        setStrideMenuOpen((v) => !v);
                        setAttachMenuOpen(false);
                      }}
                      className="group/stride px-2 py-1 rounded-lg hover:bg-white/10 text-[11px] font-medium text-zinc-300 flex items-center gap-1 transition"
                      title={`${activeMeta.label}: ${activeMeta.desc}`}
                      aria-label={`Stride mode: ${activeMeta.label}`}
                    >
                      <ActiveIcon className="w-3.5 h-3.5 text-[var(--sa-accent)]" />
                      {/* The mode name slides out on hover so the idle box stays clean. */}
                      <span className="max-w-0 overflow-hidden whitespace-nowrap opacity-0 transition-all duration-200 group-hover/stride:max-w-[70px] group-hover/stride:opacity-100 group-focus-visible/stride:max-w-[70px] group-focus-visible/stride:opacity-100">
                        {activeMeta.label}
                      </span>
                      <ChevronDown className="w-2.5 h-2.5 text-zinc-500" />
                    </button>
                    {strideTip && !strideMenuOpen && (
                      <div
                        role="status"
                        onClick={() => setStrideTip(null)}
                        className="absolute left-0 bottom-9 z-40 w-64 px-3 py-2 rounded-xl bg-[#111520] border border-sky-500/40 shadow-2xl text-[11px] leading-snug text-zinc-200 cursor-pointer"
                      >
                        {strideTip}
                      </div>
                    )}
                    {strideMenuOpen && (
                      <div
                        role="menu"
                        className="absolute left-0 bottom-9 z-40 w-60 py-1 rounded-xl bg-[#111520] border border-zinc-700/90 shadow-2xl"
                        onMouseLeave={() => setStrideMenuOpen(false)}
                      >
                        {STRIDE_MODES.map((m) => {
                          const Icon = m.icon;
                          const isCur = m.id === strideMode;
                          return (
                            <button
                              key={m.id}
                              type="button"
                              role="menuitemradio"
                              aria-checked={isCur}
                              title={m.desc}
                              onClick={() => {
                                void updateConfig((c) => ({ ...c, strideMode: m.id }));
                                setStrideMenuOpen(false);
                                const seenKey = `otto.strideTipSeen.${m.id}`;
                                if (!localStorage.getItem(seenKey)) {
                                  localStorage.setItem(seenKey, '1');
                                  setStrideTip(m.tip);
                                }
                              }}
                              className={`w-full px-3 py-1.5 text-left text-xs flex items-start justify-between gap-2 hover:bg-white/10 transition ${
                                isCur ? 'text-cyan-200 font-medium' : 'text-zinc-300'
                              }`}
                            >
                              <span className="flex items-start gap-2 min-w-0">
                                <Icon className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                                <span className="min-w-0">
                                  <span className="block">{m.label}</span>
                                  <span className="block text-[10px] font-normal text-zinc-500 leading-snug">
                                    {m.desc}
                                  </span>
                                </span>
                              </span>
                              {isCur && <Check className="w-3 h-3 text-cyan-400 mt-0.5 shrink-0" />}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Single Clean + Attach Menu (Upload Image / Capture Screenshot / Cloud Toggle) */}
              <div ref={attachMenuRef} className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setAttachMenuOpen((v) => !v);
                    setStrideMenuOpen(false);
                  }}
                  className="p-1.5 rounded-lg hover:bg-white/10 text-zinc-400 hover:text-zinc-100 transition shrink-0"
                  title="Attach image or capture screenshot"
                  aria-label="Attach image or capture screenshot"
                  aria-haspopup="menu"
                  aria-expanded={attachMenuOpen}
                >
                  <Plus className="w-4 h-4" />
                </button>
                {attachMenuOpen && (
                  <div
                    role="menu"
                    className="absolute left-0 bottom-9 z-40 w-44 py-1 rounded-xl bg-[#111520] border border-zinc-700/90 shadow-2xl"
                    onMouseLeave={() => setAttachMenuOpen(false)}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setAttachMenuOpen(false);
                        fileInputRef.current?.click();
                      }}
                      className="w-full px-3 py-1.5 text-left text-xs text-zinc-200 hover:bg-white/10 flex items-center gap-2 transition"
                    >
                      <ImageIcon className="w-3.5 h-3.5 text-zinc-400" />
                      <span>Upload Image</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAttachMenuOpen(false);
                        void handleCaptureScreen();
                      }}
                      className="w-full px-3 py-1.5 text-left text-xs text-zinc-200 hover:bg-white/10 flex items-center gap-2 transition"
                    >
                      <Camera className="w-3.5 h-3.5 text-zinc-400" />
                      <span>Capture Screen</span>
                    </button>
                    {config?.cloud.enabled && config?.cloud.hasApiKey && (
                      <button
                        type="button"
                        onClick={() => {
                          setUseCloudNext((v) => !v);
                          setAttachMenuOpen(false);
                        }}
                        className="w-full px-3 py-1.5 text-left text-xs text-zinc-200 hover:bg-white/10 flex items-center justify-between gap-2 transition"
                      >
                        <span className="flex items-center gap-2">
                          <Cloud className="w-3.5 h-3.5 text-zinc-400" />
                          <span>Cloud Model</span>
                        </span>
                        <span className="text-[10px] font-mono text-zinc-400">
                          {useCloudNext ? 'ON' : 'OFF'}
                        </span>
                      </button>
                    )}
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => void getApi().toggleVoiceHud(true).catch(() => {})}
                className="p-1.5 rounded-lg hover:bg-white/10 text-zinc-400 hover:text-zinc-100 transition shrink-0"
                title={`Voice (${voiceHotkeyLabel})`}
                aria-label="Open voice companion"
              >
                <Mic className="w-4 h-4" />
              </button>

              {!activeRabbit && isThisSessionStreaming && (
                <span className="hidden sm:inline text-[11px] text-zinc-400 ml-1 truncate">
                  {isThinkingPhase ? 'Reasoning...' : 'Working...'}
                </span>
              )}
              {!activeRabbit && isOtherSessionStreaming && (
                <span className="hidden sm:inline text-[11px] text-amber-300/80 ml-1 truncate">
                  Another chat is running…
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {activeRabbit ? (
                activeRabbit.status === 'working' ? (
                  <button
                    type="button"
                    onClick={() => void stopRabbit(activeRabbit.id)}
                    className="p-2 rounded-xl bg-zinc-700 hover:bg-zinc-600 text-white transition shrink-0"
                    title={`Stop ${activeRabbit.name}`}
                    aria-label={`Stop ${activeRabbit.name}`}
                  >
                    <Square className="w-4 h-4 fill-current" />
                  </button>
                ) : (
                  <button
                    type="submit"
                    disabled={!input.trim()}
                    className="p-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-30 disabled:cursor-not-allowed text-zinc-950 transition shrink-0"
                    title={`Send to ${activeRabbit.name} (Enter)`}
                    aria-label={`Send to ${activeRabbit.name}`}
                  >
                    <Send className="w-4 h-4" />
                  </button>
                )
              ) : isThisSessionStreaming ? (
                <div className="flex items-center gap-1 shrink-0">
                  {input.trim() && (
                    <button
                      type="button"
                      onClick={() => void handleSteerToRabbit()}
                      className="px-2.5 py-1.5 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-200 text-xs font-medium flex items-center gap-1 transition"
                      title="Send this side steer ask to a new Ottobot without interrupting Otto"
                    >
                      <Bot className="w-3.5 h-3.5" />
                      <span>→ Ottobot</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void abortChat().catch(() => {})}
                    className="p-2 rounded-xl bg-zinc-700 hover:bg-zinc-600 text-white transition shrink-0"
                    title="Stop generation"
                    aria-label="Stop generation"
                  >
                    <Square className="w-4 h-4 fill-current" />
                  </button>
                </div>
              ) : (
                <button
                  type="submit"
                  disabled={!input.trim()}
                  className="p-2 rounded-xl bg-[var(--sa-accent)] hover:brightness-110 disabled:opacity-25 disabled:cursor-not-allowed text-zinc-950 transition shrink-0"
                  title="Send message (Enter • Shift+Enter for a new line • Ctrl+Enter to delegate to an Ottobot)"
                  aria-label="Send message"
                >
                  <Send className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        </div>

      </form>

      {/* In-Chat Image / Visual Chart Lightbox */}
      {lightboxImg && (
        <div
          onClick={() => setLightboxImg(null)}
          role="dialog"
          aria-modal="true"
          aria-label={lightboxImg.alt || 'Image preview'}
          className="fixed inset-0 z-[150] bg-black/85 backdrop-blur-md flex items-center justify-center p-6"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative max-w-[92vw] max-h-[90vh] flex flex-col items-center gap-3"
          >
            <div className="flex items-center justify-between w-full gap-4 px-1">
              <span className="text-xs font-mono text-zinc-300 truncate">{lightboxImg.alt}</span>
              <div className="flex items-center gap-2 shrink-0">
                <a
                  href={lightboxImg.src}
                  download={lightboxImg.alt.replace(/[^a-z0-9._-]+/gi, '_') || 'image.png'}
                  className="px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 text-xs flex items-center gap-1"
                >
                  <Download className="w-3.5 h-3.5" />
                  Save
                </a>
                <button
                  ref={lightboxCloseRef}
                  type="button"
                  onClick={() => setLightboxImg(null)}
                  className="p-1.5 rounded-lg bg-zinc-800 hover:bg-rose-500/30 text-zinc-300 hover:text-white"
                  aria-label="Close image preview"
                  title="Close (Esc)"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <img
              src={lightboxImg.src}
              alt={lightboxImg.alt}
              className="max-w-[88vw] max-h-[80vh] rounded-xl border border-zinc-700 shadow-2xl object-contain bg-[#090d14]"
            />
          </div>
        </div>
      )}
    </div>
  );
};
