import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Code2,
  Loader2,
  MessageSquare,
  Play,
  Plus,
  Save,
  Send,
  Sparkles,
  Trash2,
  Wand2,
  Wrench,
} from 'lucide-react';
import type { AgentToolDef, PermissionPolicy, ToolParameterSchema } from '../../shared/types';
import { useApp } from '../context/AppContext';
import { getApi } from '../lib/ipc';
import { useConfirmClick } from '../components/dialogHelpers';

const TOOL_NAME_RE = /^[a-z_][a-z0-9_]{1,63}$/;

const BLANK_TOOL: AgentToolDef = {
  id: '',
  name: 'my_custom_tool',
  description: 'Describe what this tool does for the Ollama agent',
  category: 'custom',
  builtin: false,
  enabled: true,
  defaultPolicy: 'allow',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Input parameter' },
    },
    required: ['query'],
  },
  code: `// Receives (args, ctx)
// ctx helpers: workspacePath, fetch, readFile, writeFile, listDir, queryGraph, addMemory, log
const input = String(args.query || '');
ctx.log('Running custom tool with:', input);
return { ok: true, echoed: input, timestamp: new Date().toISOString() };`,
};

export const ToolsPanel: React.FC = () => {
  const { tools, refreshTools } = useApp();
  const api = getApi();
  const { pending: pendingConfirm, confirm } = useConfirmClick();
  const [saveError, setSaveError] = useState('');
  const [saving, setSaving] = useState(false);
  const [suiteError, setSuiteError] = useState('');
  const [togglingTool, setTogglingTool] = useState<string | null>(null);

  const [view, setView] = useState<'suite' | 'canvas'>('suite');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [toolSearch, setToolSearch] = useState('');
  const [showSideChat, setShowSideChat] = useState(true);
  const [sideChatWidth, setSideChatWidth] = useState<number>(() => {
    const saved = Number(localStorage.getItem('sa.tools.chatW'));
    return saved >= 240 && saved <= 640 ? saved : 360;
  });

  const sideChatResizeCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    return () => {
      sideChatResizeCleanupRef.current?.();
      sideChatResizeCleanupRef.current = null;
    };
  }, []);

  const startSideChatResize = (e: React.MouseEvent) => {
    e.preventDefault();
    sideChatResizeCleanupRef.current?.();
    const startX = e.clientX;
    const startW = sideChatWidth;
    let latest = startW;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    const onMove = (mv: MouseEvent) => {
      latest = Math.max(240, Math.min(640, startW + (mv.clientX - startX)));
      setSideChatWidth(latest);
    };
    const cleanup = () => {
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', onUp);
      sideChatResizeCleanupRef.current = null;
    };
    const onUp = () => {
      cleanup();
      localStorage.setItem('sa.tools.chatW', String(Math.round(latest)));
    };
    sideChatResizeCleanupRef.current = cleanup;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('blur', onUp);
  };

  // Active Tool Canvas state
  const [draft, setDraft] = useState<AgentToolDef>({ ...BLANK_TOOL, id: `custom-${Date.now()}` });
  const [paramsJson, setParamsJson] = useState<string>(
    JSON.stringify(BLANK_TOOL.parameters, null, 2)
  );
  const [paramsError, setParamsError] = useState<string>('');
  const [savedFlash, setSavedFlash] = useState(false);

  // Prompt-to-Tool One-Shot + Side-by-Side Chat state
  const [oneShotPrompt, setOneShotPrompt] = useState('');
  const [generating, setGenerating] = useState(false);
  const [chatInput, setChatInput] = useState('');
  const [builderChat, setBuilderChat] = useState<
    { role: 'user' | 'assistant'; content: string; generatedTool?: Partial<AgentToolDef> }[]
  >([
    {
      role: 'assistant',
      content:
        'Describe any tool you want to build or edit! I will output clean tool schema + JS handler code directly into the Tool Canvas on the right.',
    },
  ]);

  // Live Test Runner state
  const [testArgsJson, setTestArgsJson] = useState('{\n  "query": "hello"\n}');
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    output: string;
    durationMs: number;
  } | null>(null);
  const [testing, setTesting] = useState(false);

  const filteredTools = useMemo(() => {
    const q = toolSearch.trim().toLowerCase();
    return tools.filter((t) => {
      const catOk = categoryFilter === 'all' || t.category === categoryFilter;
      const searchOk =
        !q ||
        t.name.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q) ||
        t.category.toLowerCase().includes(q);
      return catOk && searchOk;
    });
  }, [tools, categoryFilter, toolSearch]);

  const loadToolIntoCanvas = (tool: AgentToolDef) => {
    setDraft({
      ...tool,
      code:
        tool.code ||
        `// Built-in tool "${tool.name}" preview — save as a custom copy to modify.\nreturn { info: "Cloned from ${tool.name}", args };`,
    });
    setParamsJson(JSON.stringify(tool.parameters, null, 2));
    setParamsError('');
    const sampleArgs: Record<string, unknown> = {};
    for (const [k, prop] of Object.entries(tool.parameters.properties || {})) {
      sampleArgs[k] = prop.default ?? (prop.type === 'number' ? 1 : prop.type === 'boolean' ? true : 'sample');
    }
    setTestArgsJson(JSON.stringify(sampleArgs, null, 2));
    setTestResult(null);
    setView('canvas');
  };

  const applyGeneratedToCanvas = (gen: Partial<AgentToolDef>) => {
    const nextParams = gen.parameters || draft.parameters;
    setDraft((prev) => ({
      ...prev,
      id: prev.builtin ? `custom-${Date.now()}` : prev.id || `custom-${Date.now()}`,
      builtin: false,
      category: 'custom',
      name: gen.name || prev.name,
      description: gen.description || prev.description,
      defaultPolicy: gen.defaultPolicy || prev.defaultPolicy,
      parameters: nextParams,
      code: gen.code || prev.code,
    }));
    setParamsJson(JSON.stringify(nextParams, null, 2));
    setParamsError('');
    const sampleArgs: Record<string, unknown> = {};
    for (const [k, prop] of Object.entries(nextParams.properties || {})) {
      sampleArgs[k] = prop.default ?? (prop.type === 'number' ? 5 : prop.type === 'boolean' ? true : 'example');
    }
    setTestArgsJson(JSON.stringify(sampleArgs, null, 2));
  };

  const handleOneShotGenerate = async () => {
    if (!oneShotPrompt.trim() || generating) return;
    setGenerating(true);
    setView('canvas');
    try {
      const res = await api.generateTool({ prompt: oneShotPrompt.trim() });
      const generated = res.tool;
      if (generated) {
        applyGeneratedToCanvas(generated);
        setBuilderChat((prev) => [
          ...prev,
          { role: 'user', content: oneShotPrompt.trim() },
          {
            role: 'assistant',
            content: `Generated tool "${generated.name}" and loaded it into the Tool Canvas! Test it or save it to activate.`,
            generatedTool: generated,
          },
        ]);
        setOneShotPrompt('');
      } else {
        setBuilderChat((prev) => [
          ...prev,
          { role: 'user', content: oneShotPrompt.trim() },
          { role: 'assistant', content: res.error || res.rawReply },
        ]);
      }
    } catch (err) {
      setBuilderChat((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: `Generation failed: ${err instanceof Error ? err.message : String(err)}`,
        },
      ]);
    } finally {
      setGenerating(false);
    }
  };

  const handleBuilderChatSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatInput.trim() || generating) return;
    const msg = chatInput.trim();
    setChatInput('');
    const historyForModel = builderChat.map((m) => ({ role: m.role, content: m.content }));
    setBuilderChat((prev) => [...prev, { role: 'user', content: msg }]);
    setGenerating(true);
    try {
      const res = await api.generateTool({
        prompt: msg,
        existingTool: draft,
        chatHistory: historyForModel,
      });
      if (res.tool) {
        applyGeneratedToCanvas(res.tool);
        setBuilderChat((prev) => [
          ...prev,
          {
            role: 'assistant',
            content: `Updated "${res.tool!.name}" directly in the canvas. You can run a live test or keep iterating!`,
            generatedTool: res.tool,
          },
        ]);
      } else {
        setBuilderChat((prev) => [
          ...prev,
          { role: 'assistant', content: res.error || res.rawReply },
        ]);
      }
    } catch (err) {
      setBuilderChat((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: `Error: ${err instanceof Error ? err.message : String(err)}`,
        },
      ]);
    } finally {
      setGenerating(false);
    }
  };

  /** Parses the schema textarea; returns null (and shows the error) when it is unusable. */
  const parseParams = (): ToolParameterSchema | null => {
    try {
      const parsed = JSON.parse(paramsJson) as ToolParameterSchema;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setParamsError('Schema must be a JSON object.');
        return null;
      }
      if (parsed.type !== 'object') {
        setParamsError('Top-level "type" must be "object".');
        return null;
      }
      setParamsError('');
      return { ...parsed, properties: parsed.properties || {} };
    } catch (err) {
      setParamsError(err instanceof Error ? err.message : 'Invalid JSON schema');
      return null;
    }
  };

  const handleSaveTool = async () => {
    setSaveError('');
    const name = draft.name.trim();
    if (!TOOL_NAME_RE.test(name)) {
      setSaveError('Tool name must be snake_case: lowercase letters, digits and _, 2-64 chars.');
      return;
    }
    const newId = draft.builtin || !draft.id ? `custom-${Date.now()}` : draft.id;
    const clash = tools.find((t) => t.name === name && t.id !== newId);
    if (clash) {
      setSaveError(
        `"${name}" is already used by ${clash.builtin ? 'a built-in' : 'another'} tool. Pick a different name.`
      );
      return;
    }
    const parsedParams = parseParams();
    if (!parsedParams) return;
    const toSave: AgentToolDef = {
      ...draft,
      name,
      id: newId,
      builtin: false,
      category: 'custom',
      parameters: parsedParams,
    };
    setSaving(true);
    try {
      await api.saveCustomTool(toSave);
      setDraft(toSave);
      await refreshTools();
      setSavedFlash(true);
      setTimeout(() => setSavedFlash(false), 1800);
    } catch (err) {
      setSaveError(`Save failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleRunTest = async () => {
    let parsedArgs: Record<string, unknown> = {};
    try {
      parsedArgs = JSON.parse(testArgsJson) as Record<string, unknown>;
    } catch (err) {
      setTestResult({
        ok: false,
        output: `Invalid test JSON: ${err instanceof Error ? err.message : String(err)}`,
        durationMs: 0,
      });
      return;
    }
    // Test exactly what is on screen, including unsaved schema edits.
    const parsedParams = parseParams();
    if (!parsedParams) return;
    setTesting(true);
    try {
      const res = await api.testCustomTool({ ...draft, parameters: parsedParams }, parsedArgs);
      setTestResult(res);
    } catch (err) {
      setTestResult({
        ok: false,
        output: `Test run failed: ${err instanceof Error ? err.message : String(err)}`,
        durationMs: 0,
      });
    } finally {
      setTesting(false);
    }
  };

  const handleToggleBuiltin = async (t: AgentToolDef) => {
    setSuiteError('');
    setTogglingTool(t.id);
    try {
      if (t.builtin) {
        await api.setBuiltinEnabled(t.name, !t.enabled);
      } else if (t.category === 'custom') {
        await api.saveCustomTool({ ...t, enabled: !t.enabled });
      }
      await refreshTools();
    } catch (err) {
      setSuiteError(`Could not toggle ${t.name}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setTogglingTool(null);
    }
  };

  const handleDeleteCustom = async (t: AgentToolDef) => {
    setSuiteError('');
    try {
      await api.deleteCustomTool(t.id);
      await refreshTools();
    } catch (err) {
      setSuiteError(`Could not delete ${t.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <div className="@container flex-1 min-h-0 flex flex-col bg-[#0e131e] overflow-hidden">
      {/* Tool Studio Top Bar */}
      <div className="p-2.5 border-b border-slate-800/80 bg-[#101624] space-y-2 shrink-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1 bg-slate-900 p-0.5 rounded-lg border border-slate-800">
            <button
              aria-pressed={view === 'suite'}
              onClick={() => setView('suite')}
              className={`px-2.5 py-1 rounded-md text-xs font-medium flex items-center gap-1.5 transition ${
                view === 'suite'
                  ? 'bg-amber-500/20 text-amber-200 border border-amber-500/35'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <Wrench className="w-3.5 h-3.5" />
              Tool Suite ({tools.length})
            </button>
            <button
              aria-pressed={view === 'canvas'}
              onClick={() => setView('canvas')}
              className={`px-2.5 py-1 rounded-md text-xs font-medium flex items-center gap-1.5 transition ${
                view === 'canvas'
                  ? 'bg-indigo-500/20 text-indigo-200 border border-indigo-500/35'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <Code2 className="w-3.5 h-3.5" />
              Tool Canvas & Creator
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            {view === 'canvas' && (
              <button
                aria-pressed={showSideChat}
                onClick={() => setShowSideChat((v) => !v)}
                className={`px-2.5 py-1 rounded-lg text-xs border flex items-center gap-1.5 transition ${
                  showSideChat
                    ? 'bg-indigo-600/20 text-indigo-200 border-indigo-500/40'
                    : 'bg-slate-800 text-slate-300 border-slate-700'
                }`}
              >
                <MessageSquare className="w-3.5 h-3.5" />
                Side-by-Side Chat
              </button>
            )}
            <button
              onClick={() => {
                setDraft({ ...BLANK_TOOL, id: `custom-${Date.now()}` });
                setParamsJson(JSON.stringify(BLANK_TOOL.parameters, null, 2));
                setParamsError('');
                setSaveError('');
                setTestResult(null);
                setView('canvas');
              }}
              className="px-2.5 py-1 rounded-lg bg-amber-600/90 hover:bg-amber-500 text-white text-xs font-medium flex items-center gap-1 transition"
            >
              <Plus className="w-3.5 h-3.5" />
              New Tool
            </button>
          </div>
        </div>

        {/* One-Shot Prompt-to-Tool Bar */}
        <div className="flex gap-2">
          <div className="relative flex-1">
            <Wand2 className="w-3.5 h-3.5 text-amber-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              value={oneShotPrompt}
              onChange={(e) => setOneShotPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) void handleOneShotGenerate();
              }}
              aria-label="Describe a tool to generate"
              placeholder="Prompt-to-Tool: Describe a tool (e.g. 'Fetch weather for any city using open-meteo API')..."
              className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-[#0b0f18] border border-slate-800 focus:border-amber-500/70 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none"
            />
          </div>
            <button
              onClick={() => void handleOneShotGenerate()}
              disabled={generating || !oneShotPrompt.trim()}
              className="px-3 py-1.5 rounded-lg bg-zinc-200 hover:bg-white disabled:opacity-40 text-zinc-950 text-xs font-semibold flex items-center gap-1.5 shrink-0 transition"
            >
            {generating ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Sparkles className="w-3.5 h-3.5" />
            )}
            Generate to Canvas
          </button>
        </div>
      </div>

      {/* View 1: Built-in + Custom + MCP Tool Suite */}
      {view === 'suite' ? (
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          <div className="px-3 py-2 border-b border-slate-800/60 flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div className="flex flex-wrap items-center gap-1">
              {['all', 'filesystem', 'shell', 'web', 'graph', 'system', 'memory', 'custom', 'mcp'].map(
                (cat) => (
                  <button
                    key={cat}
                    aria-pressed={categoryFilter === cat}
                    onClick={() => setCategoryFilter(cat)}
                    className={`px-2 py-0.5 rounded-md text-[11px] capitalize transition ${
                      categoryFilter === cat
                        ? 'bg-zinc-200 text-zinc-950 font-medium'
                        : 'bg-zinc-900 text-zinc-400 border border-zinc-800 hover:text-zinc-200'
                    }`}
                  >
                    {cat}
                  </button>
                )
              )}
            </div>
            <div className="flex items-center gap-2">
              <span
                className="text-[10px] font-mono px-2 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/30 text-emerald-300"
                title="Deferred Tool Schema Compression keeps only ~8-12 active schemas in context and hydrates the rest via tool_search"
              >
                Deferred Compression Active
              </span>
              <input
                value={toolSearch}
                onChange={(e) => setToolSearch(e.target.value)}
                placeholder="Filter tools..."
                aria-label="Filter tools"
                className="w-36 px-2 py-0.5 rounded-md bg-[#0b0f18] border border-zinc-800 text-[11px] text-zinc-200 placeholder:text-zinc-500 focus:outline-none focus:border-zinc-600"
              />
            </div>
          </div>

          {suiteError && (
            <div
              role="alert"
              className="mx-3 mt-2 px-3 py-1.5 rounded-lg bg-rose-500/10 border border-rose-500/35 text-[11px] text-rose-200"
            >
              {suiteError}
            </div>
          )}
          <div className="flex-1 min-h-0 overflow-y-auto p-3 grid grid-cols-1 @3xl:grid-cols-2 gap-2.5 content-start">
            {filteredTools.length === 0 && (
              <div className="@3xl:col-span-2 rounded-xl border border-dashed border-slate-700 p-5 text-center text-xs text-slate-400">
                {tools.length === 0 ? 'Loading tools...' : 'No tools match this filter.'}
                {tools.length > 0 && (
                  <button
                    onClick={() => {
                      setCategoryFilter('all');
                      setToolSearch('');
                    }}
                    className="ml-2 underline text-slate-300 hover:text-white"
                  >
                    Show all tools
                  </button>
                )}
              </div>
            )}
            {filteredTools.map((t) => (
              <div
                key={t.id}
                className={`rounded-xl p-3 border transition flex flex-col justify-between gap-2 ${
                  t.enabled
                    ? 'bg-[#121826] border-slate-800 hover:border-slate-700'
                    : 'bg-[#0c1019] border-slate-800/50 opacity-60'
                }`}
              >
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className="font-mono text-xs font-semibold text-amber-300 truncate"
                        title={t.name}
                      >
                        {t.name}
                      </span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 uppercase">
                        {t.category}
                      </span>
                    </div>
                    <label
                      className={`flex items-center gap-1.5 text-[11px] shrink-0 ${
                        !t.builtin && t.category !== 'custom'
                          ? 'cursor-not-allowed opacity-60'
                          : 'cursor-pointer'
                      }`}
                      title={
                        !t.builtin && t.category !== 'custom'
                          ? 'MCP tools are turned on/off by connecting or disconnecting their server'
                          : undefined
                      }
                    >
                      <input
                        type="checkbox"
                        checked={t.enabled}
                        // MCP tools have no per-tool toggle; the checkbox used to silently do nothing.
                        disabled={(!t.builtin && t.category !== 'custom') || togglingTool === t.id}
                        onChange={() => void handleToggleBuiltin(t)}
                        aria-label={`Enable ${t.name}`}
                        className="accent-amber-400"
                      />
                      <span className="text-slate-400">{t.enabled ? 'On' : 'Off'}</span>
                    </label>
                  </div>
                  <p className="text-xs text-slate-400 leading-relaxed">{t.description}</p>
                </div>

                <div className="flex items-center justify-between pt-1.5 border-t border-slate-800/60 text-[11px]">
                  <span className="text-slate-500 truncate min-w-0">
                    Params: {Object.keys(t.parameters.properties || {}).join(', ') || 'none'}
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      onClick={() => loadToolIntoCanvas(t)}
                      className="px-2 py-0.5 rounded bg-slate-800 hover:bg-indigo-600 text-slate-200 text-[11px] transition"
                    >
                      {t.builtin ? 'Inspect / Fork' : 'Edit in Canvas'}
                    </button>
                    {!t.builtin && t.category === 'custom' && (
                      <button
                        onClick={() => confirm(`del:${t.id}`, () => void handleDeleteCustom(t))}
                        aria-label={
                          pendingConfirm === `del:${t.id}` ? `Confirm delete ${t.name}` : `Delete ${t.name}`
                        }
                        title={pendingConfirm === `del:${t.id}` ? 'Click again to delete' : 'Delete custom tool'}
                        className={`rounded transition flex items-center gap-1 text-[10px] ${
                          pendingConfirm === `del:${t.id}`
                            ? 'px-1.5 py-1 bg-rose-600 text-white'
                            : 'p-1 bg-slate-800 hover:bg-rose-500/20 text-slate-400 hover:text-rose-300'
                        }`}
                      >
                        <Trash2 className="w-3 h-3" />
                        {pendingConfirm === `del:${t.id}` && 'Delete?'}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : (
        /* View 2: Side-by-Side Model Chat + Live Tool Canvas (Resizable Divider!) */
        <div className="flex-1 min-h-0 flex flex-col @3xl:flex-row overflow-hidden">
          {showSideChat && (
            <>
              <div
                // Width only applies in the side-by-side layout; when stacked in a narrow
                // panel the chat spans the full width instead of a fixed pixel column.
                style={{ '--tools-chat-w': `${sideChatWidth}px` } as React.CSSProperties}
                className="w-full @3xl:w-[var(--tools-chat-w)] max-h-[45%] @3xl:max-h-none shrink-0 min-h-[200px] @3xl:min-h-0 border-b @3xl:border-b-0 border-slate-800/90 flex flex-col bg-[#0c111b]"
              >
              <div className="px-3 py-2 border-b border-slate-800 text-xs font-medium text-indigo-300 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5" />
                Tool Builder Chat (live syncs to canvas)
              </div>
              <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-2.5 text-xs">
                {builderChat.map((m, idx) => (
                  <div
                    key={idx}
                    className={`rounded-xl p-2.5 ${
                      m.role === 'user'
                        ? 'bg-indigo-600/80 text-white ml-6'
                        : 'bg-[#141c2c] border border-slate-800 text-slate-200 mr-4'
                    }`}
                  >
                    <div className="whitespace-pre-wrap leading-relaxed">{m.content}</div>
                    {m.generatedTool && (
                      <button
                        onClick={() => applyGeneratedToCanvas(m.generatedTool!)}
                        className="mt-2 px-2 py-0.5 rounded bg-amber-500/20 text-amber-200 border border-amber-500/35 text-[10px] hover:bg-amber-500/30 transition"
                      >
                        Re-apply to Canvas
                      </button>
                    )}
                  </div>
                ))}
                {generating && (
                  <div className="flex items-center gap-2 text-amber-300 text-xs px-1">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    Generating tool code with Ollama...
                  </div>
                )}
              </div>
              <form
                onSubmit={handleBuilderChatSend}
                className="p-2 border-t border-slate-800 flex gap-1.5"
              >
                <input
                  value={chatInput}
                  aria-label="Message the tool builder"
                  onChange={(e) => setChatInput(e.target.value)}
                  placeholder="Iterate on tool (e.g. 'add a timeout & JSON error handling')..."
                  className="flex-1 px-2.5 py-1.5 rounded-lg bg-[#080b10] border border-slate-700 text-xs text-slate-100 focus:outline-none focus:border-indigo-500"
                />
                <button
                  type="submit"
                  disabled={generating || !chatInput.trim()}
                  aria-label="Send to tool builder"
                  title="Send"
                  className="p-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white"
                >
                  <Send className="w-3.5 h-3.5" />
                </button>
              </form>
            </div>
              <div
                onMouseDown={startSideChatResize}
                className="hidden @3xl:block w-1.5 cursor-col-resize bg-slate-800/80 hover:bg-[var(--sa-accent)]/70 transition shrink-0"
                title="Drag to resize Tool Builder Chat"
              />
            </>
          )}

          {/* Live Tool Canvas Editor + Test Runner */}
          <div className="flex-1 min-h-0 flex flex-col overflow-y-auto p-3 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-amber-300 flex items-center gap-1.5">
                <Code2 className="w-4 h-4" />
                Tool Canvas
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => void handleRunTest()}
                  disabled={testing}
                  className="px-2.5 py-1 rounded-lg bg-emerald-600/85 hover:bg-emerald-500 disabled:opacity-60 disabled:cursor-wait text-white text-xs font-medium flex items-center gap-1 transition"
                >
                  {testing ? <Loader2 className="w-3 h-3 animate-spin" /> : <Play className="w-3 h-3 fill-current" />}
                  Test Tool
                </button>
                <button
                  onClick={() => void handleSaveTool()}
                  disabled={saving}
                  className="px-3 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white text-xs font-semibold flex items-center gap-1 transition"
                >
                  {saving ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : savedFlash ? (
                    <Check className="w-3.5 h-3.5" />
                  ) : (
                    <Save className="w-3.5 h-3.5" />
                  )}
                  {savedFlash ? 'Saved!' : 'Save to Agent'}
                </button>
              </div>
            </div>
            {saveError && (
              <div
                role="alert"
                className="px-3 py-1.5 rounded-lg bg-rose-500/10 border border-rose-500/35 text-[11px] text-rose-200"
              >
                {saveError}
              </div>
            )}
            {draft.builtin && (
              <div className="text-[11px] text-slate-400">
                Built-in tools can&apos;t be edited in place. Rename it and save to create your own
                custom copy.
              </div>
            )}

            <div className="grid grid-cols-1 @2xl:grid-cols-3 gap-2 text-xs">
              <label className="space-y-1">
                <span className="text-slate-400">Tool Name (snake_case)</span>
                <input
                  value={draft.name}
                  onChange={(e) => {
                    setDraft({ ...draft, name: e.target.value });
                    setSaveError('');
                  }}
                  spellCheck={false}
                  aria-invalid={!TOOL_NAME_RE.test(draft.name.trim()) ? true : undefined}
                  className={`w-full px-2.5 py-1.5 rounded-lg bg-[#090d16] border font-mono text-amber-300 ${
                    !TOOL_NAME_RE.test(draft.name.trim()) ? 'border-rose-500/70' : 'border-slate-700'
                  }`}
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-400">Permission Tier</span>
                <select
                  value={draft.defaultPolicy}
                  onChange={(e) =>
                    setDraft({ ...draft, defaultPolicy: e.target.value as PermissionPolicy })
                  }
                  className="w-full px-2.5 py-1.5 rounded-lg bg-[#090d16] border border-slate-700 text-slate-100"
                >
                  <option value="allow">Allow Automatically</option>
                  <option value="ask">Ask Approval</option>
                  <option value="deny">Disabled / Deny</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-slate-400">Description</span>
                <input
                  value={draft.description}
                  onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                  className="w-full px-2.5 py-1.5 rounded-lg bg-[#090d16] border border-slate-700 text-slate-100"
                />
              </label>
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-400">JavaScript Handler Body — `async (args, ctx) =&gt; {'{ ... }'}`</span>
                <span className="text-[10px] text-slate-500">
                  ctx: fetch, readFile, writeFile, listDir, queryGraph, addMemory, log
                </span>
              </div>
              <textarea
                rows={9}
                aria-label="JavaScript handler body"
                value={draft.code || ''}
                onChange={(e) => setDraft({ ...draft, code: e.target.value })}
                spellCheck={false}
                className="w-full p-3 rounded-xl bg-[#070a10] border border-slate-800 focus:border-indigo-500 font-mono text-xs text-emerald-200 leading-relaxed focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-1 @2xl:grid-cols-2 gap-3">
              <div className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-400">Parameters JSON Schema</span>
                  {paramsError && (
                    <span
                      role="alert"
                      className="text-rose-400 text-[10px] truncate min-w-0"
                      title={paramsError}
                    >
                      {paramsError}
                    </span>
                  )}
                </div>
                <textarea
                  rows={6}
                  value={paramsJson}
                  aria-label="Parameters JSON schema"
                  onChange={(e) => {
                    setParamsJson(e.target.value);
                    if (paramsError) setParamsError('');
                  }}
                  spellCheck={false}
                  className="w-full p-2.5 rounded-xl bg-[#070a10] border border-slate-800 font-mono text-[11px] text-indigo-200 focus:outline-none"
                />
              </div>

              <div className="space-y-1">
                <span className="text-xs text-slate-400">Live Test Input JSON</span>
                <textarea
                  rows={6}
                  aria-label="Live test input JSON"
                  value={testArgsJson}
                  onChange={(e) => setTestArgsJson(e.target.value)}
                  spellCheck={false}
                  className="w-full p-2.5 rounded-xl bg-[#070a10] border border-slate-800 font-mono text-[11px] text-cyan-200 focus:outline-none"
                />
              </div>
            </div>

            {testResult && (
              <div
                className={`rounded-xl p-3 border text-xs font-mono ${
                  testResult.ok
                    ? 'bg-emerald-950/25 border-emerald-500/35 text-emerald-200'
                    : 'bg-rose-950/25 border-rose-500/35 text-rose-200'
                }`}
              >
                <div className="flex items-center justify-between text-[11px] mb-1 font-sans">
                  <span className="font-semibold">
                    {testResult.ok ? 'Test Passed' : 'Test Failed'}
                  </span>
                  <span className="opacity-75">{testResult.durationMs}ms</span>
                </div>
                <pre className="whitespace-pre-wrap break-all max-h-40 overflow-y-auto m-0">
                  {testResult.output}
                </pre>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
