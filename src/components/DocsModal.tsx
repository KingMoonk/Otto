import React, { useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  Brain,
  Code2,
  Cpu,
  Keyboard,
  Plug,
  Search,
  Sparkles,
  Wrench,
  X,
  Zap,
  Bot,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { formatVoiceHotkey, useDialogA11y } from './dialogHelpers';

type DocSectionId =
  | 'overview'
  | 'stride'
  | 'ide'
  | 'harness'
  | 'rabbits'
  | 'tools'
  | 'shortcuts';

const DOC_SECTIONS: {
  id: DocSectionId;
  label: string;
  icon: React.FC<{ className?: string }>;
  /** Extra words the topic filter should match (it used to match titles only). */
  keywords: string;
}[] = [
  {
    id: 'overview',
    label: 'Overview & Philosophy',
    icon: Sparkles,
    keywords: 'otto companion voice vision vram local resize',
  },
  {
    id: 'stride',
    label: 'Stride Modes & Auras',
    icon: Zap,
    keywords: 'instinct plan ask sprint mode aura magma emerald',
  },
  {
    id: 'ide',
    label: 'Ultra-Fast Code IDE',
    icon: Code2,
    keywords: 'editor codemirror tabs minimap multi-cursor autocomplete fim checkpoint undo',
  },
  {
    id: 'harness',
    label: 'Hyper-Harness v2.0',
    icon: Brain,
    keywords: 'repomap memory playbook reflexion kv cache qlora traces bm25 embedding',
  },
  {
    id: 'rabbits',
    label: 'Ottobots (subagents)',
    icon: Bot,
    keywords: 'subagent parallel report inbox',
  },
  {
    id: 'tools',
    label: '56+ Tools & GitHub MCP',
    icon: Plug,
    keywords: 'mcp plugin blender playwright context7 server',
  },
  {
    id: 'shortcuts',
    label: 'Keyboard Shortcuts',
    icon: Keyboard,
    keywords: 'hotkey keys keyboard ctrl shift f1 palette',
  },
];

export const DocsModal: React.FC = () => {
  const { docsOpen, closeDocs, openSettings, setViewMode, tools, config, pendingApproval } = useApp();
  const [section, setSection] = useState<DocSectionId>('overview');
  const [search, setSearch] = useState('');
  const dialogRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  useDialogA11y(docsOpen && !pendingApproval, dialogRef, closeDocs);

  // Each topic starts at the top instead of inheriting the previous topic's scroll offset.
  useEffect(() => {
    contentRef.current?.scrollTo({ top: 0 });
  }, [section]);

  if (!docsOpen) return null;

  const voiceHotkey = formatVoiceHotkey(config?.voice.hotkey);
  const q = search.trim().toLowerCase();
  const visibleSections = DOC_SECTIONS.filter(
    (s) =>
      !q || s.label.toLowerCase().includes(q) || s.id.includes(q) || s.keywords.includes(q)
  );
  // If the filter hides the open topic, show the first match instead of stale content.
  const activeSection: DocSectionId =
    visibleSections.length === 0 || visibleSections.some((s) => s.id === section)
      ? section
      : visibleSections[0].id;

  return (
    <div
      onClick={closeDocs}
      className="fixed inset-0 z-[135] bg-black/70 backdrop-blur-md flex items-center justify-center p-4"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="docs-dialog-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-4xl h-[82vh] min-h-[320px] rounded-2xl bg-[var(--sa-panel)] border border-[var(--sa-border-strong)] shadow-2xl flex flex-col overflow-hidden focus:outline-none"
      >
        {/* Top Bar */}
        <div className="h-12 shrink-0 px-4 border-b border-[var(--sa-border)] bg-[var(--sa-surface)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <BookOpen className="w-4 h-4 text-[var(--sa-accent)] shrink-0" />
            <span id="docs-dialog-title" className="text-sm font-semibold text-zinc-100 truncate">
              Otto — Field Manual &amp; Architecture
            </span>
            <span className="hidden sm:inline text-[10px] font-mono px-1.5 py-0.5 rounded bg-[var(--sa-accent-soft)] text-[var(--sa-accent)] border border-[var(--sa-border-strong)] shrink-0">
              v1.0 • Local-First
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && visibleSections[0]) setSection(visibleSections[0].id);
                }}
                placeholder="Filter topics..."
                aria-label="Filter guide topics"
                className="w-32 sm:w-44 pl-7 pr-2.5 py-1 rounded-lg bg-[var(--sa-bg)] border border-[var(--sa-border)] text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-[var(--sa-accent)]"
              />
            </div>
            <button
              onClick={closeDocs}
              className="p-1.5 rounded-lg hover:bg-white/10 text-zinc-400 hover:text-white transition"
              title="Close Guide (Esc)"
              aria-label="Close guide"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Two-Column Body */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* Left TOC */}
          <nav
            aria-label="Guide topics"
            className="w-40 sm:w-56 shrink-0 border-r border-[var(--sa-border)] bg-[var(--sa-bg)]/60 p-2.5 space-y-1 overflow-y-auto"
          >
            {visibleSections.length === 0 && (
              <div className="px-2 py-2 text-[11px] text-zinc-500">
                No topics match &quot;{search.trim()}&quot;.{' '}
                <button onClick={() => setSearch('')} className="underline hover:text-zinc-300">
                  Clear
                </button>
              </div>
            )}
            {visibleSections.map((s) => {
              const Icon = s.icon;
              const active = activeSection === s.id;
              return (
                <button
                  key={s.id}
                  aria-current={active ? 'page' : undefined}
                  title={s.label}
                  onClick={() => setSection(s.id)}
                  className={`w-full px-2.5 py-2 rounded-lg text-left text-xs flex items-center gap-2 transition ${
                    active
                      ? 'bg-[var(--sa-accent-soft)] text-[var(--sa-accent)] border border-[var(--sa-border-strong)] font-medium'
                      : 'text-zinc-400 hover:text-zinc-100 hover:bg-white/5 border border-transparent'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{s.label}</span>
                </button>
              );
            })}

            <div className="pt-3 mt-3 border-t border-[var(--sa-border)] space-y-1.5 px-1">
              <button
                onClick={() => {
                  closeDocs();
                  openSettings('marketplace');
                }}
                className="w-full px-2.5 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-[11px] text-zinc-300 flex items-center gap-1.5 transition"
              >
                <Wrench className="w-3 h-3 text-cyan-400" />
                Open MCP servers
              </button>
              <button
                onClick={() => {
                  closeDocs();
                  setViewMode('code');
                }}
                className="w-full px-2.5 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-[11px] text-zinc-300 flex items-center gap-1.5 transition"
              >
                <Code2 className="w-3 h-3 text-emerald-400" />
                Jump to Code IDE
              </button>
            </div>
          </nav>

          {/* Right Content */}
          <div
            ref={contentRef}
            className="flex-1 min-w-0 overflow-y-auto p-4 sm:p-6 space-y-5 text-xs text-zinc-300 leading-relaxed"
          >
            {activeSection === 'overview' && (
              <>
                <div className="space-y-1.5">
                  <h2 className="text-base font-semibold text-white">
                    Otto — Your Local-First AI Workspace
                  </h2>
                  <p className="text-zinc-400">
                    Engineered from the ground up so 4B–9B local models running inside{' '}
                    <span className="text-cyan-300 font-medium">8GB VRAM local GPUs + system RAM</span>{' '}
                    punch like frontier cloud systems — without burning tokens, losing context, or
                    one-shotting messy code.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {[
                    {
                      title: 'Lead Companion: Otto',
                      desc: 'Persistent assistant across Chat & Code modes. Double-click the name or ask Otto to rename itself anytime.',
                    },
                    {
                      title: 'Agent-Native Desktop',
                      desc: 'Otto can switch Chat/Code modes, change UI themes, swap Ollama models/ctx, set OS timers, plot inline SVG charts, or ask you structured questions inline.',
                    },
                    {
                      title: 'Universal Resizeability',
                      desc: 'Drag any dock divider, tear tabs out into floating always-on-top windows, or resize internal tool/file/graph/composer panes.',
                    },
                    {
                      title: 'Real-Time Voice & Vision',
                      desc: `Press ${voiceHotkey} anywhere for floating Whisper/Speech-to-Ollama-to-TTS voice, or paste/capture screenshots for local multimodal models.`,
                    },
                  ].map((c) => (
                    <div
                      key={c.title}
                      className="p-3.5 rounded-xl bg-[var(--sa-surface)] border border-[var(--sa-border)] space-y-1"
                    >
                      <div className="font-semibold text-zinc-100">{c.title}</div>
                      <p className="text-[11px] text-zinc-400">{c.desc}</p>
                    </div>
                  ))}
                </div>
              </>
            )}

            {activeSection === 'stride' && (
              <>
                <h2 className="text-base font-semibold text-white">
                  Otto Stride Modes &amp; Situational Reactive UI
                </h2>
                <p className="text-zinc-400">
                  Switch Stride modes in the Chat composer bar, in Settings (<kbd>Ctrl+,</kbd>), or
                  simply ask Otto to switch modes for you via <code className="text-cyan-300">app_set_agent_mode</code>.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {[
                    {
                      name: 'Instinct (Default)',
                      color: 'text-cyan-300 border-cyan-500/40',
                      desc: 'Dynamically senses your intent on every prompt — routing quick questions to Ask, design discussions to Plan, and concrete changes to Sprint.',
                    },
                    {
                      name: 'Plan',
                      color: 'text-orange-300 border-orange-500/40',
                      desc: 'Read-only architectural blueprint mode. Triggers the fiery magma-flow flames dotted aura while reasoning and uses Ask User Question for ambiguous decisions.',
                    },
                    {
                      name: 'Ask',
                      color: 'text-sky-300 border-sky-500/40',
                      desc: 'Ultra-fast conversational Q&A and codebase explanations citing exact file:line references without mutating files.',
                    },
                    {
                      name: 'Sprint',
                      color: 'text-emerald-300 border-emerald-500/40',
                      desc: 'Full autonomous multi-step execution: live file edits, terminal checks, Ottobot subagents, charts, timers, and post-edit TypeScript/Python verification.',
                    },
                  ].map((m) => (
                    <div
                      key={m.name}
                      className={`p-3.5 rounded-xl bg-[var(--sa-surface)] border ${m.color} space-y-1`}
                    >
                      <div className="font-semibold">{m.name}</div>
                      <p className="text-[11px] text-zinc-400">{m.desc}</p>
                    </div>
                  ))}
                </div>
                <div className="p-3.5 rounded-xl bg-[var(--sa-surface)] border border-[var(--sa-border)] space-y-1.5">
                  <div className="font-semibold text-zinc-100">Living Situational Visual Cues</div>
                  <ul className="list-disc pl-4 space-y-1 text-[11px] text-zinc-400">
                    <li>
                      <span className="text-orange-300 font-medium">Magma-Flow Flames Dotted Aura</span>: Appears around live thinking traces, Plan mode, and Code Canvas reasoning phases.
                    </li>
                    <li>
                      <span className="text-emerald-300 font-medium">Emerald Dotted Awareness Aura</span>: Appears around live tool executions, active streaming replies, and files Otto is reading or editing in real time.
                    </li>
                    <li>
                      <span className="text-cyan-300 font-medium">Continue in Code →</span>: Click the button in Chat (or ask Otto) to hand off your conversation directly into Code Mode&apos;s <kbd>Shift+Space</kbd> bubble.
                    </li>
                  </ul>
                </div>
              </>
            )}

            {activeSection === 'ide' && (
              <>
                <h2 className="text-base font-semibold text-white">
                  GPU-Accelerated Ultra-Fast Code Environment
                </h2>
                <p className="text-zinc-400">
                  Built on a persistent GPU-composited CodeMirror 6 engine with zero-teardown{' '}
                  <code className="text-cyan-300">EditorState</code> tab caching (24-tab LRU pool),
                  bespoke Carbon Studio syntax highlighting, and live AI co-editing.
                </p>
                <ul className="list-disc pl-5 space-y-1.5 text-[11px] text-zinc-300">
                  <li>
                    <strong>Sub-millisecond Tab Switching:</strong> Undo/redo stacks, folded code blocks, scroll position, and Lezer AST parse trees stay hot in RAM across tabs.
                  </li>
                  <li>
                    <strong>Sticky Breadcrumbs &amp; Active Symbol:</strong> Shows exact file path plus your enclosing function/class/component above the editor at all times.
                  </li>
                  <li>
                    <strong>Fuzzy Quick Open (<kbd>Ctrl+P</kbd>) &amp; Go-to-Line (<kbd>Ctrl+G</kbd>):</strong> Jump anywhere across the repository without touching your mouse.
                  </li>
                  <li>
                    <strong>GPU Canvas Minimap &amp; Multi-Cursor (<kbd>Ctrl+D</kbd> / <kbd>Alt+Click</kbd>):</strong> Live syntax overview with diagnostic &amp; AI awareness markers and drag-to-scrub navigation.
                  </li>
                  <li>
                    <strong>Local Ollama FIM Autocomplete:</strong> Gray ghost-text completions right at your cursor — press <kbd>Tab</kbd> to accept or <kbd>Esc</kbd> to dismiss.
                  </li>
                  <li>
                    <strong>Follow AI &amp; 1-Click Undo Checkpoints:</strong> Watch Otto stream edits line-by-line into the canvas with automatic pre-edit snapshots.
                  </li>
                </ul>
              </>
            )}

            {activeSection === 'harness' && (
              <>
                <h2 className="text-base font-semibold text-white">
                  Hyper-Harness v2.0 (8GB VRAM Intelligence Amplifiers)
                </h2>
                <div className="space-y-2 text-[11px] text-zinc-300">
                  <div className="p-3 rounded-xl bg-[var(--sa-surface)] border border-[var(--sa-border)]">
                    <div className="font-semibold text-cyan-300">1. PageRank RepoMap + Hybrid Semantic/BM25 Index</div>
                    <p className="text-zinc-400 mt-0.5">
                      Compresses your entire codebase into a ~800-token structural skeleton ranked by cross-file references, paired with local <code className="text-zinc-200">qwen3-embedding:0.6b</code> vectors pinned to System RAM so GPU VRAM stays free for inference.
                    </p>
                  </div>
                  <div className="p-3 rounded-xl bg-[var(--sa-surface)] border border-[var(--sa-border)]">
                    <div className="font-semibold text-emerald-300">2. Deferred Tool Schema Compression ({tools.length} Tools)</div>
                    <p className="text-zinc-400 mt-0.5">
                      Only ~8–12 intent-matched JSON tool schemas are sent per turn — saving 6,000+ context tokens while keeping all 56+ built-in and MCP tools discoverable on demand via <code className="text-zinc-200">tool_search</code>.
                    </p>
                  </div>
                  <div className="p-3 rounded-xl bg-[var(--sa-surface)] border border-[var(--sa-border)]">
                    <div className="font-semibold text-orange-300">3. Reflexion Playbook, AST Prefetch &amp; KV-Cache Stability</div>
                    <p className="text-zinc-400 mt-0.5">
                      Automatically distills lessons from compiler errors and your rules into a persistent workspace playbook, prefetches imported TS/JS symbol signatures before edits, compresses noisy shell logs, and keeps static system prompts prefix-cached for 3–5× faster follow-up turns.
                    </p>
                  </div>
                  <div className="p-3 rounded-xl bg-[var(--sa-surface)] border border-[var(--sa-border)]">
                    <div className="font-semibold text-fuchsia-300">4. 4-Tier Meta-Memory &amp; QLoRA Trace Recorder</div>
                    <p className="text-zinc-400 mt-0.5">
                      Pinned Core blocks + rolling compaction + episodic vector recall + Graphify knowledge graph. Thumbs-up replies record secret-scrubbed JSONL traces ready for 1-time local 8GB GPU Unsloth QLoRA fine-tuning in <code className="text-zinc-200">scripts/finetune-jack/</code>.
                    </p>
                  </div>
                </div>
              </>
            )}

            {activeSection === 'rabbits' && (
              <>
                <h2 className="text-base font-semibold text-white">
                  Ottobots — Disciplined Ollama Subagent Orchestration
                </h2>
                <p className="text-zinc-400">
                  Otto stays lean and single-threaded for routine tasks. It spawns focused
                  subagents called <strong>Ottobots</strong> only when you explicitly request one or
                  send a parallel side-steer while Otto is mid-task (<kbd>Ctrl+Enter</kbd> or the{' '}
                  <code className="text-emerald-300">→ Ottobot</code> button).
                </p>
                <ul className="list-disc pl-5 space-y-1.5 text-[11px] text-zinc-300">
                  <li>Always-visible counter &amp; roster in the top-right Titlebar and Chat header strip.</li>
                  <li>Click any Ottobot to take over the main Chat view and talk to it directly with text, images, and @mentions.</li>
                  <li>Use the top-right <strong>Back to Otto</strong> or <strong>Prev/Next (&lt; &gt;)</strong> arrows to swap threads instantaneously.</li>
                  <li>Click <strong>Report to Otto</strong> to push an Ottobot&apos;s findings straight into Otto&apos;s Lead Inbox.</li>
                </ul>
              </>
            )}

            {activeSection === 'tools' && (
              <>
                <h2 className="text-base font-semibold text-white">
                  56+ Homemade Deferred Tools &amp; 1-Click MCP servers
                </h2>
                <p className="text-zinc-400">
                  Otto ships zero-setup local tools for files, AST outline, git blame/log,
                  diagnostics, live OS timers, SVG charts, documents, OpenStreetMap geocoding,
                  desktop screenshots, and agent-native app controls — plus 17 verified open-source
                  GitHub MCP templates inside <strong>Settings → MCP servers</strong>:
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px]">
                  {[
                    'Blender 3D MCP (uvx)',
                    'Playwright Browser MCP',
                    'Context7 Live Docs',
                    'Desktop Commander MCP',
                    'Windows Desktop MCP',
                    'OpenStreetMap Geo MCP',
                    'Serena Semantic Code',
                    'MarkItDown Docs MCP',
                    'Word DOCX MCP',
                    'Mermaid Diagram MCP',
                    'Repomix Codebase Pack',
                    'DuckDuckGo Search MCP',
                  ].map((item) => (
                    <div
                      key={item}
                      className="px-2.5 py-2 rounded-lg bg-[var(--sa-surface)] border border-[var(--sa-border)] text-zinc-200 flex items-center gap-1.5"
                    >
                      <Cpu className="w-3 h-3 text-cyan-400 shrink-0" />
                      <span className="truncate">{item}</span>
                    </div>
                  ))}
                </div>
              </>
            )}

            {activeSection === 'shortcuts' && (
              <>
                <h2 className="text-base font-semibold text-white">Keyboard Shortcuts</h2>
                <div className="rounded-xl border border-[var(--sa-border)] overflow-hidden">
                  <table className="w-full text-left text-[11px]">
                    <thead className="bg-[var(--sa-surface)] text-zinc-400 uppercase text-[10px]">
                      <tr>
                        <th className="px-3 py-2">Shortcut</th>
                        <th className="px-3 py-2">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--sa-border)]">
                      {[
                        [voiceHotkey, 'Toggle Global Real-Time Voice HUD (Whisper/Speech → Ollama → TTS)'],
                        ['Shift + Space', 'Toggle Otto Floating Assistant Bubble in Code Mode'],
                        ['Ctrl + K', 'Open Global Command Palette'],
                        ['Ctrl + ,', 'Open Settings'],
                        ['Ctrl + Shift + M', 'Switch between Chat Mode and Code IDE Mode'],
                        ['F1', 'Open this Field Manual & Architecture Guide'],
                        ['Ctrl + P', 'Fuzzy Quick Open any workspace file (Code Mode)'],
                        ['Ctrl + G', 'Go to exact line number (Code Mode)'],
                        ['Ctrl + D', 'Select next occurrence / Multi-cursor (Code Mode)'],
                        ['Ctrl + S / Ctrl + F', 'Save active file / Find & Replace in editor'],
                        ['Ctrl + = / Ctrl + - / Ctrl + 0', 'Zoom editor font size up, down, or reset to 13px'],
                        ['Tab (with ghost text)', 'Accept local Ollama FIM inline autocomplete'],
                        ['Ctrl + Enter (in Chat)', 'Send message directly to a new Ottobot subagent'],
                      ].map(([keys, desc]) => (
                        <tr key={keys} className="hover:bg-white/[0.02]">
                          <td className="px-3 py-2 font-mono text-cyan-300 whitespace-nowrap">{keys}</td>
                          <td className="px-3 py-2 text-zinc-300">{desc}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
