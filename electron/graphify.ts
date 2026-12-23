import fs from 'node:fs';
import path from 'node:path';
import type { GraphEdge, GraphNode, KnowledgeGraph } from '../shared/types';
import { AppStore } from './store';
import { scrubSecretsForTraining } from './traceRecorder';
import { runNativeIndex, runNativeIndexSync, type NativeIndexedFile } from './nativeHelper';
import { runAtOnce, runInPieces } from './yielding';

const IGNORE_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'dist-electron',
  'build',
  '.next',
  '__pycache__',
  '.venv',
  'venv',
  'target',
  '.idea',
  '.vscode',
]);

const CODE_EXTS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.rs',
  '.go',
  '.md',
  '.json',
  '.yaml',
  '.yml',
  '.toml',
  '.sql',
  '.html',
  '.css',
]);

const GRAPH_STOPWORDS = new Set(
  (
    'the and for with that this from into your you are can how what why when where which then than them they its it is be to of in on at by an or as do does did not but all any some make please just about want need use using get set new add ' +
    'page list open close web app file files folder dir directory task tasks todo work works working save saved small tiny simple create build write delete deleted remove added ticked check browser run test code text line lines show help start stop update change changes fix read look here there also only have been will would should could off out back like'
  ).split(' ')
);

function tokenize(text: string): string[] {
  const raw = text
    .toLowerCase()
    .replace(/[^a-z0-9_./-]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);
  const out: string[] = [];
  for (const tok of raw) {
    out.push(tok);
    if (/[-_./]/.test(tok)) {
      for (const part of tok.split(/[-_./]+/)) {
        if (part.length >= 2) out.push(part);
      }
    }
  }
  return out;
}

/** Query words worth matching on (no stopwords, 3+ chars). */
function queryTokens(text: string): string[] {
  return [...new Set(tokenize(text).filter((t) => t.length >= 3 && !GRAPH_STOPWORDS.has(t)))];
}

export function workspaceKey(p: string | undefined): string {
  return (p || '').replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase();
}

/** It also counts types the graph skips (.java, .cs, .cpp...), so ask for more than the 220 kept. */
const SCAN_LIMITS = { maxFiles: 900, maxBytes: 180_000 };

export class GraphifyEngine {
  constructor(private store: AppStore) {}

  getGraph(): KnowledgeGraph {
    return this.store.getGraph();
  }

  /**
   * Scans the workspace and builds a compact semantic knowledge graph of files,
   * exported symbols, imports, markdown topics, and preserves user/agent episodic memories!
   */
  indexWorkspace(workspacePath: string): KnowledgeGraph {
    this.rebuilds++;
    return this.merge(workspacePath, runAtOnce(this.read(workspacePath, runNativeIndexSync)));
  }

  private rebuilds = 0;

  /** The same while the app stays responsive. Null when a later call took over. */
  async indexWorkspaceInBackground(workspacePath: string): Promise<KnowledgeGraph | null> {
    const mine = ++this.rebuilds;
    const stale = () => mine !== this.rebuilds;
    const native = workspacePath && fs.existsSync(workspacePath) ? await runNativeIndex(workspacePath, SCAN_LIMITS) : null;
    if (stale()) return null;
    const found = await runInPieces(this.read(workspacePath, () => native), stale);
    return found && !stale() ? this.merge(workspacePath, found) : null;
  }

  private *read(
    workspacePath: string,
    scan: (root: string, limits: typeof SCAN_LIMITS) => NativeIndexedFile[] | null
  ): Generator<void, { nodesMap: Map<string, GraphNode>; edgesMap: Map<string, GraphEdge>; now: number }> {
    const nodesMap = new Map<string, GraphNode>();
    const edgesMap = new Map<string, GraphEdge>();

    const filePaths: string[] = [];
    const walk = (dir: string, depth: number) => {
      if (depth > 5 || filePaths.length >= 220) return;
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (entry.name.startsWith('.') && entry.name !== '.env.example') continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!IGNORE_DIRS.has(entry.name)) walk(full, depth + 1);
        } else if (entry.isFile()) {
          const ext = path.extname(entry.name).toLowerCase();
          if (CODE_EXTS.has(ext)) filePaths.push(full);
        }
      }
    };

    if (workspacePath && fs.existsSync(workspacePath)) {
      // Multi-threaded Rust file discovery when bundled `otto-helper` is available; JS walker fallback otherwise.
      const nativeIndexed = scan(workspacePath, SCAN_LIMITS);
      if (nativeIndexed) {
        for (const nf of nativeIndexed) {
          if (filePaths.length >= 220) break;
          const base = path.basename(nf.relativePath);
          if (base.startsWith('.') && base !== '.env.example') continue;
          const ext = path.extname(base).toLowerCase();
          if (CODE_EXTS.has(ext)) {
            filePaths.push(path.join(workspacePath, nf.relativePath));
          }
        }
      } else {
        walk(workspacePath, 0);
      }
    }

    const now = Date.now();
    const relToNodeId = new Map<string, string>();
    const parsedFiles: {
      nodeId: string;
      relPath: string;
      content: string;
    }[] = [];

    for (const absPath of filePaths) {
      yield;
      let content = '';
      try {
        const stat = fs.statSync(absPath);
        if (stat.size > 180_000) continue;
        content = fs.readFileSync(absPath, 'utf8');
      } catch {
        continue;
      }

      const relPath = path.relative(workspacePath, absPath).replace(/\\/g, '/');
      const nodeId = `file:${relPath}`;
      relToNodeId.set(relPath, nodeId);

      // Extract first doc comment or heading for crisp summary
      const firstLines = content
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('import ') && !l.startsWith('from '))
        .slice(0, 3)
        .join(' ')
        .slice(0, 180);

      const ext = path.extname(relPath).replace('.', '');
      const dirTag = path.dirname(relPath).split('/')[0] || 'root';

      nodesMap.set(nodeId, {
        id: nodeId,
        label: path.basename(relPath),
        type: 'file',
        // File heads (config/.json/.env.example) can contain keys; graph context is injected into prompts
        summary: scrubSecretsForTraining(firstLines) || `Source file (${relPath})`,
        path: relPath,
        tags: Array.from(new Set([ext, dirTag, ...tokenize(relPath).slice(0, 5)])),
        weight: 2,
        createdAt: now,
        updatedAt: now,
      });

      parsedFiles.push({ nodeId, relPath, content });
    }

    // Extract symbols & import edges
    for (const file of parsedFiles) {
      yield;
      // 1. Exported functions / classes / interfaces / python defs
      // Markdown headings only count in .md files: in .py/.yaml/.toml/.sh `# ...` is a comment, and
      // previously every top-of-file comment became a bogus "symbol" node.
      const isMarkdown = file.relPath.toLowerCase().endsWith('.md');
      const symbolRegex = isMarkdown
        ? /(?:^#{1,2}\s+([^\r\n]{3,60}))/gm
        : /(?:export\s+(?:async\s+)?(?:function|class|interface|type|const)\s+([A-Za-z_][A-Za-z0-9_]*))|(?:^(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*))|(?:^class\s+([A-Za-z_][A-Za-z0-9_]*))/gm;
      let match: RegExpExecArray | null;
      let symCount = 0;
      while ((match = symbolRegex.exec(file.content)) !== null && symCount < 8) {
        const symName = (match[1] || match[2] || match[3] || '').trim();
        if (!symName || symName.length < 3) continue;
        symCount++;
        const symId = `sym:${file.relPath}:${symName}`;
        nodesMap.set(symId, {
          id: symId,
          label: symName,
          type: 'symbol',
          summary: `Defined in ${file.relPath}`,
          path: file.relPath,
          tags: Array.from(new Set([symName.toLowerCase(), path.basename(file.relPath).toLowerCase()])),
          weight: 1,
          createdAt: now,
          updatedAt: now,
        });
        const edgeId = `e:${file.nodeId}->${symId}`;
        edgesMap.set(edgeId, {
          id: edgeId,
          source: file.nodeId,
          target: symId,
          relation: 'defines',
          weight: 1,
        });
      }

      // 2. Relative imports
      const importRegex = /(?:from|import)\s+['"](\.[^'"]+)['"]/g;
      let imp: RegExpExecArray | null;
      while ((imp = importRegex.exec(file.content)) !== null) {
        const spec = imp[1];
        const baseDir = path.dirname(file.relPath);
        const rawTarget = path.posix.normalize(path.posix.join(baseDir, spec));
        const candidates = [
          rawTarget,
          `${rawTarget}.ts`,
          `${rawTarget}.tsx`,
          `${rawTarget}.js`,
          `${rawTarget}.jsx`,
          `${rawTarget}/index.ts`,
          `${rawTarget}/index.tsx`,
        ];
        const matched = candidates.find((c) => relToNodeId.has(c));
        if (matched) {
          const targetId = relToNodeId.get(matched)!;
          if (targetId !== file.nodeId) {
            const edgeId = `e:${file.nodeId}->${targetId}`;
            edgesMap.set(edgeId, {
              id: edgeId,
              source: file.nodeId,
              target: targetId,
              relation: 'imports',
              weight: 2,
            });
            const tgt = nodesMap.get(targetId);
            if (tgt) tgt.weight += 0.5;
          }
        }
      }
    }

    return { nodesMap, edgesMap, now };
  }

  /** Joins what was read with memories and learned links, which may have grown in the meantime. */
  private merge(workspacePath: string, found: { nodesMap: Map<string, GraphNode>; edgesMap: Map<string, GraphEdge>; now: number }): KnowledgeGraph {
    const existing = this.store.getGraph();
    // Preserve episodic memory & concept nodes across workspace re-indexes
    const preservedNodes = existing.nodes.filter(
      (n) => n.type === 'memory' || n.type === 'concept' || n.type === 'entity'
    );
    const preservedNodeIds = new Set(preservedNodes.map((n) => n.id));
    const preservedEdges = existing.edges.filter(
      (e) => preservedNodeIds.has(e.source) || preservedNodeIds.has(e.target)
    );
    const nodesMap = new Map<string, GraphNode>([...preservedNodes.map((n) => [n.id, n] as const), ...found.nodesMap]);
    const edgesMap = new Map<string, GraphEdge>([...preservedEdges.map((e) => [e.id, e] as const), ...found.edgesMap]);

    // Assign deterministic circular-clustered coordinates for clean initial visualization
    const allNodes = Array.from(nodesMap.values());
    const typeGroups: Record<string, GraphNode[]> = {};
    for (const n of allNodes) {
      if (!typeGroups[n.type]) typeGroups[n.type] = [];
      typeGroups[n.type].push(n);
    }
    const groupKeys = Object.keys(typeGroups);
    groupKeys.forEach((gk, gIdx) => {
      const angleBase = (gIdx / Math.max(1, groupKeys.length)) * Math.PI * 2;
      const cx = 420 + Math.cos(angleBase) * 190;
      const cy = 280 + Math.sin(angleBase) * 150;
      const items = typeGroups[gk];
      items.forEach((node, i) => {
        if (node.x !== undefined && node.y !== undefined) return;
        const r = 45 + Math.sqrt(i + 1) * 32;
        const a = i * 2.39996; // golden angle spiral
        node.x = Math.round(cx + Math.cos(a) * r);
        node.y = Math.round(cy + Math.sin(a) * r);
      });
    });

    // Re-attach learned co_edit edges whose files still exist (they were silently wiped on every
    // re-index), then drop any edge pointing at a node that no longer exists (e.g. a memory node's
    // `remembers` link to a deleted file) so retrieval/visualization never sees dangling ids.
    for (const e of existing.edges) {
      if (e.relation === 'co_edit' && nodesMap.has(e.source) && nodesMap.has(e.target) && !edgesMap.has(e.id)) {
        edgesMap.set(e.id, e);
      }
    }
    const liveEdges = Array.from(edgesMap.values()).filter(
      (e) => nodesMap.has(e.source) && nodesMap.has(e.target)
    );

    const graph: KnowledgeGraph = {
      workspacePath,
      indexedAt: found.now,
      nodes: allNodes,
      edges: liveEdges,
    };

    return this.store.saveGraph(graph);
  }

  addMemoryNode(params: {
    label: string;
    summary: string;
    tags?: string[];
    type?: GraphNode['type'];
    relatedTo?: string;
    workspace?: string;
  }): { node: GraphNode; graph: KnowledgeGraph } {
    const graph = this.store.getGraph();
    const now = Date.now();
    // Memory nodes persist and are re-injected as GraphRAG context: redact pasted secrets
    const label = scrubSecretsForTraining(params.label || '').trim();
    const summary = scrubSecretsForTraining(params.summary || '').trim();
    const slug = label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .slice(0, 40);
    const id = `mem:${slug}-${now.toString(36)}`;
    const node: GraphNode = {
      id,
      label,
      type: params.type || 'memory',
      summary,
      tags: Array.from(
        new Set([...(params.tags || []), ...tokenize(`${label} ${summary}`).slice(0, 8)])
      ),
      weight: 3,
      ...(params.workspace ? { workspace: workspaceKey(params.workspace) } : {}),
      x: 320 + Math.round((Math.random() - 0.5) * 240),
      y: 240 + Math.round((Math.random() - 0.5) * 180),
      createdAt: now,
      updatedAt: now,
    };

    graph.nodes.push(node);

    // Link to related node by label/path or tag overlap
    if (params.relatedTo) {
      const needle = params.relatedTo.toLowerCase();
      const target = graph.nodes.find(
        (n) =>
          n.id !== node.id &&
          (n.label.toLowerCase().includes(needle) || (n.path && n.path.toLowerCase().includes(needle)))
      );
      if (target) {
        graph.edges.push({
          id: `e:${node.id}->${target.id}`,
          source: node.id,
          target: target.id,
          relation: 'remembers',
          weight: 2,
        });
      }
    } else {
      // Auto-link to top 2 tag-overlapping nodes for richer GraphRAG recall
      const nodeTags = new Set(node.tags);
      const scored = graph.nodes
        .filter((n) => n.id !== node.id)
        .map((n) => ({
          n,
          overlap: n.tags.filter((t) => nodeTags.has(t)).length,
        }))
        .filter((x) => x.overlap >= 2)
        .sort((a, b) => b.overlap - a.overlap)
        .slice(0, 2);

      for (const hit of scored) {
        graph.edges.push({
          id: `e:${node.id}->${hit.n.id}`,
          source: node.id,
          target: hit.n.id,
          relation: 'relates_to',
          weight: 1,
        });
      }
    }

    const saved = this.store.saveGraph(graph);
    return { node, graph: saved };
  }

  deleteNode(nodeId: string): KnowledgeGraph {
    const graph = this.store.getGraph();
    graph.nodes = graph.nodes.filter((n) => n.id !== nodeId);
    graph.edges = graph.edges.filter((e) => e.source !== nodeId && e.target !== nodeId);
    return this.store.saveGraph(graph);
  }

  /**
   * GraphRAG Retriever: Finds top-K matching seed nodes and expands 1-hop neighbors
   * to construct a high-signal, token-efficient context packet for 8GB-VRAM Ollama models.
   */
  retrieveContext(
    query: string,
    topK = 6,
    workspace?: string
  ): {
    nodes: GraphNode[];
    edges: GraphEdge[];
    contextBlock: string;
  } {
    const graph = this.store.getGraph();
    if (graph.nodes.length === 0) {
      return { nodes: [], edges: [], contextBlock: '' };
    }

    // Nothing to match on means nothing relevant to inject (no "top memories" fallback).
    const qTokens = queryTokens(query);
    if (qTokens.length === 0) return { nodes: [], edges: [], contextBlock: '' };
    const ws = workspace ? workspaceKey(workspace) : '';
    const graphWs = workspaceKey(graph.workspacePath);
    const sameWorkspaceGraph = !ws || !graphWs || graphWs === ws;

    const isNodeInWorkspace = (node: GraphNode): boolean => {
      if (!ws) return true;
      if (node.type === 'file' || node.type === 'symbol') {
        // File & symbol nodes belong strictly to graph.workspacePath — never leak files from another project!
        return sameWorkspaceGraph;
      }
      // Memory / concept / entity nodes must match the active workspace (or be untagged legacy memories gated below)
      return !node.workspace || node.workspace === ws;
    };

    const scored = graph.nodes
      .filter(isNodeInWorkspace)
      .map((node) => {
        const label = node.label.toLowerCase();
        const labelTokens = new Set(tokenize(node.label));
        const pathTokens = new Set(tokenize(node.path || ''));
        const tagTokens = new Set(node.tags.map((t) => t.toLowerCase()));
        const summaryTokens = new Set(tokenize(node.summary));
        let score = 0;
        let hits = 0;
        let strongHits = 0;
        let exactMatch = false;

        for (const tok of qTokens) {
          let hit = true;
          if (label === tok) {
            score += 9;
            strongHits += 1;
            exactMatch = true;
          } else if (labelTokens.has(tok)) {
            score += 4.5;
            if (tok.length >= 5) strongHits += 1;
          } else if (pathTokens.has(tok)) {
            score += 3.5;
            if (tok.length >= 5) strongHits += 1;
          } else if (tagTokens.has(tok)) {
            score += 2.2;
          } else if (summaryTokens.has(tok)) {
            score += 1.0;
          } else {
            hit = false;
          }
          if (hit) hits += 1;
        }

        // Strict relevance gate so generic single-word overlaps never pollute a new task with unrelated files:
        // - Exact filename/symbol label match passes immediately
        // - Otherwise require >= 2 distinct matched tokens (score >= 5.5), OR for narrow 1-2 token technical
        //   queries, a single specific (>=6 char) label/path token match (strongHits >= 1 && score >= 4.5).
        const specificShortQuery = qTokens.length <= 2 && strongHits >= 1 && score >= 4.5;
        const multiTokenMatch = hits >= 2 && score >= 5.5;
        if (!exactMatch && !multiTokenMatch && !specificShortQuery) {
          score = 0;
        }
        // Untagged legacy memories need >= 2 distinct matches since they may come from any workspace.
        if (node.type === 'memory' && !node.workspace && hits < 2) score = 0;
        if (node.type === 'memory' && score > 0) score *= 1.25;
        const rank = score > 0 ? score + Math.min(1.5, node.weight * 0.15) : 0;
        return { node, score, rank };
      });

    const seeds = scored
      .filter((s) => s.score >= 4.5)
      .sort((a, b) => b.rank - a.rank)
      .slice(0, topK)
      .map((s) => s.node);

    if (seeds.length === 0) {
      return { nodes: [], edges: [], contextBlock: '' };
    }

    const selectedIds = new Set(seeds.map((s) => s.id));
    // Only expand high-signal structural links (imports / co_edit / remembers) within the same workspace
    const relatedEdges = graph.edges.filter(
      (e) =>
        (e.relation === 'imports' || e.relation === 'co_edit' || e.relation === 'remembers') &&
        (selectedIds.has(e.source) || selectedIds.has(e.target))
    );

    const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
    const expanded: GraphNode[] = [...seeds];
    for (const edge of relatedEdges.slice(0, topK * 2)) {
      const otherId = selectedIds.has(edge.source) ? edge.target : edge.source;
      if (!selectedIds.has(otherId) && expanded.length < topK) {
        const other = nodeById.get(otherId);
        if (other && isNodeInWorkspace(other)) {
          selectedIds.add(otherId);
          expanded.push(other);
        }
      }
    }

    const finalEdges = relatedEdges.filter((e) => selectedIds.has(e.source) && selectedIds.has(e.target));
    return {
      nodes: expanded,
      edges: finalEdges.slice(0, 10),
      contextBlock: this.formatContextBlock(expanded, finalEdges.slice(0, 10)),
    };
  }

  /**
   * Reinforces Graphify with RSI-learned `co_edit` relationships between files
   * that are repeatedly edited or inspected together in real turns.
   */
  mergeCoEditEdges(coEdits: { fileA: string; fileB: string; weight: number }[]): KnowledgeGraph {
    const graph = this.store.getGraph();
    if (!coEdits.length || graph.nodes.length === 0) return graph;
    const nodeByRel = new Map<string, GraphNode>();
    for (const n of graph.nodes) {
      if (n.type === 'file' && n.path) {
        nodeByRel.set(n.path.replace(/\\/g, '/').toLowerCase(), n);
      }
    }

    let changed = false;
    const edges = [...graph.edges];
    for (const ce of coEdits) {
      const nA = nodeByRel.get(ce.fileA.replace(/\\/g, '/').toLowerCase());
      const nB = nodeByRel.get(ce.fileB.replace(/\\/g, '/').toLowerCase());
      if (!nA || !nB || nA.id === nB.id) continue;
      const edgeId = `coedit:${nA.id}:${nB.id}`;
      const existing = edges.find(
        (e) =>
          e.relation === 'co_edit' &&
          ((e.source === nA.id && e.target === nB.id) || (e.source === nB.id && e.target === nA.id))
      );
      if (existing) {
        existing.weight = Math.min(10, Number(ce.weight.toFixed(2)));
        changed = true;
      } else {
        edges.push({
          id: edgeId,
          source: nA.id,
          target: nB.id,
          relation: 'co_edit',
          weight: Math.min(10, Number(ce.weight.toFixed(2))),
        });
        changed = true;
      }
    }

    if (changed) {
      const next: KnowledgeGraph = { ...graph, edges };
      this.store.saveGraph(next);
      return next;
    }
    return graph;
  }

  private formatContextBlock(nodes: GraphNode[], edges: GraphEdge[]): string {
    if (nodes.length === 0) return '';
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const lines: string[] = [
      '[GRAPHIFY KNOWLEDGE CONTEXT — Use these verified local facts & symbols]',
    ];
    for (const n of nodes) {
      lines.push(
        `- (${n.type}) ${n.label}${n.path ? ` [${n.path}]` : ''}: ${n.summary.slice(0, 160)}`
      );
    }
    if (edges.length > 0) {
      lines.push('Relationships:');
      for (const e of edges) {
        const s = byId.get(e.source)?.label || e.source;
        const t = byId.get(e.target)?.label || e.target;
        lines.push(`  • ${s} --${e.relation}--> ${t}`);
      }
    }
    return lines.join('\n');
  }
}
