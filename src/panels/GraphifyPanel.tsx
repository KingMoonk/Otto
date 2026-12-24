import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Brain,
  Cpu,
  Network,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { GraphNode, GraphNodeType } from '../../shared/types';
import { useApp } from '../context/AppContext';
import { getApi } from '../lib/ipc';
import { useConfirmClick } from '../components/dialogHelpers';

const NODE_COLORS: Record<GraphNodeType, string> = {
  file: '#38bdf8',
  symbol: '#a78bfa',
  memory: '#f472b6',
  concept: '#34d399',
  tool: '#fbbf24',
  entity: '#fb7185',
};

export const GraphifyPanel: React.FC = () => {
  const { config, updateConfig, graph, rebuildGraph } = useApp();
  const api = getApi();

  const [indexing, setIndexing] = useState(false);
  const [indexError, setIndexError] = useState('');
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<GraphNodeType | 'all'>('all');
  // Track the selection by id and resolve it against the live graph, so the inspector
  // reflects re-indexes / agent edits and clears itself when the node disappears.
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [memSaving, setMemSaving] = useState(false);
  const [memError, setMemError] = useState('');
  const [ragBusy, setRagBusy] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const { pending: pendingConfirm, confirm } = useConfirmClick();
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [draggingPan, setDraggingPan] = useState<{ sx: number; sy: number; px: number; py: number } | null>(
    null
  );

  // Add Memory form
  const [memLabel, setMemLabel] = useState('');
  const [memSummary, setMemSummary] = useState('');
  const [memRelated, setMemRelated] = useState('');

  // Live GraphRAG Tester + Resizable Right Inspector
  const [ragQuery, setRagQuery] = useState('');
  const [ragPreview, setRagPreview] = useState('');
  const [inspectorWidth, setInspectorWidth] = useState<number>(() => {
    const saved = Number(localStorage.getItem('sa.graph.inspectorW'));
    return saved >= 220 && saved <= 560 ? saved : 320;
  });

  const inspectorResizeCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    return () => {
      inspectorResizeCleanupRef.current?.();
      inspectorResizeCleanupRef.current = null;
    };
  }, []);

  const startInspectorResize = (e: React.MouseEvent) => {
    e.preventDefault();
    inspectorResizeCleanupRef.current?.();
    const startX = e.clientX;
    const startW = inspectorWidth;
    let latest = startW;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    const onMove = (mv: MouseEvent) => {
      latest = Math.max(220, Math.min(560, startW + (startX - mv.clientX)));
      setInspectorWidth(latest);
    };
    const cleanup = () => {
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', onUp);
      inspectorResizeCleanupRef.current = null;
    };
    const onUp = () => {
      cleanup();
      localStorage.setItem('sa.graph.inspectorW', String(Math.round(latest)));
    };
    inspectorResizeCleanupRef.current = cleanup;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('blur', onUp);
  };

  const visibleNodes = useMemo(() => {
    const q = search.trim().toLowerCase();
    return graph.nodes.filter((n) => {
      if (typeFilter !== 'all' && n.type !== typeFilter) return false;
      if (!q) return true;
      return (
        n.label.toLowerCase().includes(q) ||
        n.summary.toLowerCase().includes(q) ||
        n.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [graph.nodes, search, typeFilter]);

  const visibleIdSet = useMemo(() => new Set(visibleNodes.map((n) => n.id)), [visibleNodes]);
  const nodeById = useMemo(() => new Map(graph.nodes.map((n) => [n.id, n])), [graph.nodes]);
  const selectedNode: GraphNode | null = selectedId ? nodeById.get(selectedId) ?? null : null;
  const setSelectedNode = (node: GraphNode | null) => setSelectedId(node?.id ?? null);
  const selectedLinks = useMemo(() => {
    if (!selectedId) return [] as GraphNode[];
    const out: GraphNode[] = [];
    for (const e of graph.edges) {
      const otherId = e.source === selectedId ? e.target : e.target === selectedId ? e.source : null;
      const other = otherId ? nodeById.get(otherId) : undefined;
      if (other && !out.includes(other)) out.push(other);
      if (out.length >= 12) break;
    }
    return out;
  }, [graph.edges, nodeById, selectedId]);

  const visibleEdges = useMemo(
    () => graph.edges.filter((e) => visibleIdSet.has(e.source) && visibleIdSet.has(e.target)),
    [graph.edges, visibleIdSet]
  );

  const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

  const handleReindex = async () => {
    if (indexing) return;
    setIndexing(true);
    setIndexError('');
    try {
      await rebuildGraph();
    } catch (err) {
      setIndexError(`Indexing failed: ${errText(err)}`);
    } finally {
      setIndexing(false);
    }
  };

  const handleAddMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!memLabel.trim() || !memSummary.trim()) {
      setMemError('A title and a summary are both required.');
      return;
    }
    setMemSaving(true);
    setMemError('');
    try {
      const res = await api.addGraphMemory({
        label: memLabel.trim(),
        summary: memSummary.trim(),
        relatedTo: memRelated.trim() || undefined,
      });
      setSelectedNode(res.node);
      setMemLabel('');
      setMemSummary('');
      setMemRelated('');
    } catch (err) {
      setMemError(`Could not save memory: ${errText(err)}`);
    } finally {
      setMemSaving(false);
    }
  };

  const handleTestRag = async () => {
    if (!ragQuery.trim() || ragBusy) return;
    setRagBusy(true);
    try {
      const res = (await api.queryGraph(ragQuery.trim(), config?.intelligence.graphTopK || 6)) as {
        contextBlock: string;
      };
      setRagPreview(res.contextBlock || 'No matching subgraph found.');
    } catch (err) {
      setRagPreview(`Retrieval failed: ${errText(err)}`);
    } finally {
      setRagBusy(false);
    }
  };

  const handleDeleteNode = async (id: string) => {
    setDeleteError('');
    try {
      await api.deleteGraphNode(id);
      if (selectedId === id) setSelectedId(null);
    } catch (err) {
      setDeleteError(`Delete failed: ${errText(err)}`);
    }
  };

  return (
    <div className="@container flex-1 min-h-0 flex flex-col bg-[#0d121d] overflow-hidden">
      {/* Header & 8GB Intelligence Modulators Quick Strip */}
      <div className="p-2.5 border-b border-slate-800/80 bg-[#101624] space-y-2 shrink-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Network className="w-4 h-4 text-fuchsia-400" />
            <h2 className="text-sm font-semibold text-white">Graphify</h2>
            <span className="text-[11px] text-slate-400">
              {graph.nodes.length} nodes • {graph.edges.length} edges
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              onClick={() => void handleReindex()}
              disabled={indexing}
              title="Scan the workspace and rebuild the knowledge graph"
              className="px-2.5 py-1 rounded-lg bg-fuchsia-600/90 hover:bg-fuchsia-500 disabled:opacity-60 disabled:cursor-wait text-white text-xs font-medium flex items-center gap-1.5 transition"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${indexing ? 'animate-spin' : ''}`} />
              {indexing ? 'Indexing...' : 'Graphify Workspace'}
            </button>
            <button
              onClick={() => setZoom((z) => Math.min(2.2, Number((z + 0.15).toFixed(2))))}
              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300"
              title="Zoom in"
              aria-label="Zoom in"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => setZoom((z) => Math.max(0.45, Number((z - 0.15).toFixed(2))))}
              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300"
              title="Zoom out"
              aria-label="Zoom out"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => {
                setZoom(1);
                setPan({ x: 0, y: 0 });
              }}
              disabled={zoom === 1 && pan.x === 0 && pan.y === 0}
              className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-300 text-[11px]"
              title="Reset zoom and pan"
            >
              Reset view
            </button>
          </div>
        </div>

        {/* 8GB VRAM Local Intelligence Modulator Toggles */}
        {config && (
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="text-slate-500 flex items-center gap-1 mr-1">
              <Brain className="w-3 h-3 text-fuchsia-400" />
              8GB IQ Boosters:
            </span>
            {[
              { key: 'graphRagEnabled', label: 'GraphRAG Injection' },
              { key: 'planActVerify', label: 'Plan-Act-Verify' },
              { key: 'jsonToolRepair', label: 'Tool JSON Repair' },
              { key: 'autoContextCompress', label: '8GB Context Guard' },
              { key: 'dualModelRouting', label: 'Dual-Model Split' },
            ].map((item) => {
              const active = Boolean(
                config.intelligence[item.key as keyof typeof config.intelligence]
              );
              return (
                <button
                  key={item.key}
                  aria-pressed={active}
                  onClick={() =>
                    void updateConfig((c) => ({
                      ...c,
                      intelligence: {
                        ...c.intelligence,
                        [item.key]: !active,
                      },
                    }))
                  }
                  className={`px-2 py-0.5 rounded-full border transition ${
                    active
                      ? 'bg-fuchsia-500/20 text-fuchsia-200 border-fuchsia-500/40'
                      : 'bg-slate-900 text-slate-500 border-slate-800 hover:text-slate-300'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </div>
        )}

        {/* Filter & Search Bar */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[160px]">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search nodes, symbols, memories..."
              aria-label="Search graph nodes"
              className="w-full pl-8 pr-3 py-1 rounded-lg bg-[#090d16] border border-slate-800 text-xs text-slate-200 focus:outline-none focus:border-fuchsia-500"
            />
          </div>
          <div className="flex flex-wrap gap-1">
            {(['all', 'file', 'symbol', 'memory', 'concept'] as const).map((t) => (
              <button
                key={t}
                aria-pressed={typeFilter === t}
                onClick={() => setTypeFilter(t)}
                className={`px-2 py-1 rounded-md text-[11px] capitalize transition ${
                  typeFilter === t
                    ? 'bg-fuchsia-600 text-white'
                    : 'bg-slate-800/80 text-slate-400 hover:text-white'
                }`}
              >
                {t}
              </button>
            ))}
          </div>
        </div>
        {indexError && (
          <div role="alert" className="text-[11px] text-rose-300">
            {indexError}
          </div>
        )}
      </div>

      {/* Graph Canvas + Side Inspector */}
      <div className="flex-1 min-h-0 flex flex-col @3xl:flex-row overflow-y-auto @3xl:overflow-hidden">
        {/* Interactive SVG Graph */}
        <div
          className="flex-1 min-h-[240px] relative bg-[#080b12] overflow-hidden cursor-grab active:cursor-grabbing select-none"
          onMouseDown={(e) => {
            if (e.button !== 0) return;
            setDraggingPan({ sx: e.clientX, sy: e.clientY, px: pan.x, py: pan.y });
          }}
          onWheel={(e) => {
            // Ctrl/Cmd + wheel zooms (plain wheel is left for page scrolling).
            if (!e.ctrlKey && !e.metaKey) return;
            setZoom((z) =>
              Math.min(2.2, Math.max(0.45, Number((z * (e.deltaY < 0 ? 1.1 : 0.9)).toFixed(2))))
            );
          }}
          onMouseMove={(e) => {
            if (!draggingPan) return;
            setPan({
              x: draggingPan.px + (e.clientX - draggingPan.sx),
              y: draggingPan.py + (e.clientY - draggingPan.sy),
            });
          }}
          onMouseUp={() => setDraggingPan(null)}
          onMouseLeave={() => setDraggingPan(null)}
        >
          <svg className="w-full h-full">
            <defs>
              <pattern id="graphify-dot-grid" width="28" height="28" patternUnits="userSpaceOnUse">
                <circle cx="1" cy="1" r="1" fill="rgba(148,163,184,0.12)" />
              </pattern>
            </defs>
            <rect width="100%" height="100%" fill="url(#graphify-dot-grid)" />

            <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
              {/* Edges */}
              {visibleEdges.map((edge) => {
                const s = nodeById.get(edge.source);
                const t = nodeById.get(edge.target);
                if (!s || !t) return null;
                const highlight =
                  selectedNode && (selectedNode.id === s.id || selectedNode.id === t.id);
                return (
                  <line
                    key={edge.id}
                    x1={s.x ?? 200}
                    y1={s.y ?? 200}
                    x2={t.x ?? 260}
                    y2={t.y ?? 260}
                    stroke={highlight ? '#e879f9' : 'rgba(148,163,184,0.22)'}
                    strokeWidth={highlight ? 2 : 1}
                  />
                );
              })}

              {/* Nodes */}
              {visibleNodes.map((node) => {
                const cx = node.x ?? 220;
                const cy = node.y ?? 220;
                const color = NODE_COLORS[node.type] || '#818cf8';
                const isSel = selectedNode?.id === node.id;
                const radius = node.type === 'memory' ? 9 : node.type === 'file' ? 7.5 : 5.5;
                return (
                  <g
                    key={node.id}
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedNode(node);
                    }}
                    className="cursor-pointer"
                  >
                    {isSel && (
                      <circle cx={cx} cy={cy} r={radius + 6} fill="none" stroke={color} strokeWidth={2} opacity={0.7} />
                    )}
                    <circle cx={cx} cy={cy} r={radius} fill={color} opacity={0.9} />
                    <text
                      x={cx + radius + 4}
                      y={cy + 3.5}
                      fontSize="10"
                      fill={isSel ? '#ffffff' : '#cbd5e1'}
                      fontFamily="Inter, sans-serif"
                    >
                      {node.label.length > 26 ? `${node.label.slice(0, 25)}…` : node.label}
                      <title>{node.label}</title>
                    </text>
                  </g>
                );
              })}
            </g>
          </svg>

          {/* Empty / no-match states */}
          {graph.nodes.length === 0 ? (
            <div className="absolute inset-0 flex items-center justify-center p-6 pointer-events-none">
              <div className="max-w-xs text-center space-y-2 pointer-events-auto">
                <Network className="w-6 h-6 mx-auto text-fuchsia-400/70" />
                <div className="text-xs text-slate-300 font-medium">The graph is empty</div>
                <div className="text-[11px] text-slate-500">
                  Click &quot;Graphify Workspace&quot; to index your files, or add a memory yourself.
                </div>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleReindex();
                  }}
                  onMouseDown={(e) => e.stopPropagation()}
                  disabled={indexing}
                  className="px-3 py-1 rounded-lg bg-fuchsia-600/90 hover:bg-fuchsia-500 disabled:opacity-60 text-white text-xs font-medium"
                >
                  {indexing ? 'Indexing...' : 'Graphify Workspace'}
                </button>
              </div>
            </div>
          ) : visibleNodes.length === 0 ? (
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
              <div className="text-[11px] text-slate-400 bg-[#0d121d]/90 border border-slate-800 rounded-lg px-3 py-2 pointer-events-auto">
                No nodes match.{' '}
                <button
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSearch('');
                    setTypeFilter('all');
                  }}
                  className="underline text-slate-200 hover:text-white"
                >
                  Clear filters
                </button>
              </div>
            </div>
          ) : null}

          {/* Legend */}
          <div className="absolute bottom-2 left-2 flex items-center gap-2.5 px-2.5 py-1 rounded-lg bg-[#0d121d]/90 border border-slate-800 text-[10px]">
            {(['file', 'symbol', 'memory', 'concept'] as GraphNodeType[]).map((t) => (
              <span key={t} className="flex items-center gap-1 text-slate-300 capitalize">
                <span
                  className="w-2 h-2 rounded-full"
                  style={{ backgroundColor: NODE_COLORS[t] }}
                />
                {t}
              </span>
            ))}
          </div>
        </div>

        {/* Resizable Drag Divider + Right Inspector */}
        <div
          onMouseDown={startInspectorResize}
          aria-hidden="true"
          className="hidden @3xl:block w-1.5 cursor-col-resize bg-slate-800/80 hover:bg-[var(--sa-accent)]/70 transition shrink-0"
          title="Drag horizontally to resize Graphify Inspector"
        />
        <div
          // Width only applies side by side; stacked in a narrow panel it spans full width.
          style={{ '--graph-inspector-w': `${inspectorWidth}px` } as React.CSSProperties}
          className="w-full @3xl:w-[var(--graph-inspector-w)] max-h-[50%] @3xl:max-h-none shrink-0 border-t @3xl:border-t-0 border-slate-800 bg-[#101624] overflow-y-auto p-3 space-y-3"
        >
          {selectedNode ? (
            <div className="rounded-xl bg-[#0b101b] border border-slate-800 p-3 space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <span
                    className="text-[10px] uppercase font-semibold px-1.5 py-0.5 rounded"
                    style={{
                      backgroundColor: `${NODE_COLORS[selectedNode.type]}22`,
                      color: NODE_COLORS[selectedNode.type],
                    }}
                  >
                    {selectedNode.type}
                  </span>
                  <h3 className="text-sm font-semibold text-white mt-1 break-all">
                    {selectedNode.label}
                  </h3>
                </div>
                <button
                  onClick={() =>
                    confirm(`node:${selectedNode.id}`, () => void handleDeleteNode(selectedNode.id))
                  }
                  className={`rounded flex items-center gap-1 text-[10px] shrink-0 ${
                    pendingConfirm === `node:${selectedNode.id}`
                      ? 'px-1.5 py-1 bg-rose-600 text-white'
                      : 'p-1 hover:bg-rose-500/20 text-slate-400 hover:text-rose-300'
                  }`}
                  title={
                    pendingConfirm === `node:${selectedNode.id}`
                      ? 'Click again to delete this node'
                      : 'Delete node'
                  }
                  aria-label={
                    pendingConfirm === `node:${selectedNode.id}`
                      ? `Confirm delete ${selectedNode.label}`
                      : `Delete ${selectedNode.label}`
                  }
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  {pendingConfirm === `node:${selectedNode.id}` && 'Delete?'}
                </button>
              </div>
              {deleteError && (
                <div role="alert" className="text-[11px] text-rose-300">
                  {deleteError}
                </div>
              )}
              {selectedNode.path && (
                <div className="font-mono text-[11px] text-sky-300 break-all">{selectedNode.path}</div>
              )}
              <p className="text-xs text-slate-300 leading-relaxed">{selectedNode.summary}</p>
              {selectedLinks.length > 0 && (
                <div className="space-y-1">
                  <div className="text-[10px] uppercase tracking-wider text-slate-500">
                    Connected to
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {selectedLinks.map((n) => (
                      <button
                        key={n.id}
                        onClick={() => setSelectedId(n.id)}
                        className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800/80 hover:bg-slate-700 text-slate-300 max-w-full truncate"
                        title={n.label}
                      >
                        {n.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <div className="flex flex-wrap gap-1">
                {selectedNode.tags.map((t) => (
                  <span
                    key={t}
                    className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-400"
                  >
                    #{t}
                  </span>
                ))}
              </div>
            </div>
          ) : (
            <div className="rounded-xl bg-[#0b101b] border border-slate-800/70 p-3 text-xs text-slate-400">
              Click any node in the graph to inspect its summary, file path, and connections.
            </div>
          )}

          {/* Add Persistent Memory Node */}
          <form
            onSubmit={handleAddMemory}
            className="rounded-xl bg-[#0b101b] border border-slate-800 p-3 space-y-2"
          >
            <div className="text-xs font-semibold text-fuchsia-300 flex items-center gap-1.5">
              <Plus className="w-3.5 h-3.5" />
              Add Persistent Memory
            </div>
            <input
              value={memLabel}
              aria-label="Memory title"
              onChange={(e) => {
                setMemLabel(e.target.value);
                setMemError('');
              }}
              placeholder="Title (e.g. Local GPU Memory Rule)"
              className="w-full px-2.5 py-1.5 rounded-lg bg-[#080b12] border border-slate-700 text-xs text-slate-100"
            />
            <textarea
              rows={2}
              value={memSummary}
              aria-label="Memory summary"
              onChange={(e) => {
                setMemSummary(e.target.value);
                setMemError('');
              }}
              placeholder="Fact, architecture note, or preference to keep in agent recall..."
              className="w-full px-2.5 py-1.5 rounded-lg bg-[#080b12] border border-slate-700 text-xs text-slate-100 resize-none"
            />
            <input
              value={memRelated}
              aria-label="Link memory to file or node (optional)"
              onChange={(e) => setMemRelated(e.target.value)}
              placeholder="Link to file/node (optional)"
              className="w-full px-2.5 py-1.5 rounded-lg bg-[#080b12] border border-slate-700 text-xs text-slate-100"
            />
            {memError && (
              <div role="alert" className="text-[11px] text-rose-300">
                {memError}
              </div>
            )}
            <button
              type="submit"
              disabled={memSaving || !memLabel.trim() || !memSummary.trim()}
              className="w-full py-1.5 rounded-lg bg-fuchsia-600/85 hover:bg-fuchsia-500 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-medium transition"
            >
              {memSaving ? 'Saving...' : 'Save to Graphify'}
            </button>
          </form>

          {/* Live GraphRAG Context Preview */}
          <div className="rounded-xl bg-[#0b101b] border border-slate-800 p-3 space-y-2">
            <div className="text-xs font-semibold text-indigo-300 flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5" />
              Test GraphRAG Retrieval
            </div>
            <div className="flex gap-1.5">
              <input
                value={ragQuery}
                onChange={(e) => setRagQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) void handleTestRag();
                }}
                placeholder="Ask a test query..."
                aria-label="GraphRAG test query"
                className="flex-1 px-2.5 py-1 rounded-lg bg-[#080b12] border border-slate-700 text-xs text-slate-100"
              />
              <button
                onClick={() => void handleTestRag()}
                disabled={ragBusy || !ragQuery.trim()}
                className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white text-xs"
              >
                {ragBusy ? 'Testing...' : 'Test'}
              </button>
            </div>
            {ragPreview && (
              <pre className="text-[10px] font-mono text-slate-300 bg-black/40 rounded-lg p-2 max-h-40 overflow-y-auto whitespace-pre-wrap">
                {ragPreview}
              </pre>
            )}
          </div>

          <div className="text-[10px] text-slate-500 flex items-center gap-1.5">
            <Cpu className="w-3 h-3" />
            <span>GraphRAG feeds crisp 2-hop subgraphs so 7B/8B models stay sharp inside 8GB VRAM.</span>
          </div>
        </div>
      </div>
    </div>
  );
};
