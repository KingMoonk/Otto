# Otto Architecture

Otto (`Otto Desktop` · `Otto Chat` · `Otto Code` · `Otto CLI`) is a two-process Electron desktop application (strict `contextIsolation: true`, `nodeIntegration: false`) purpose-built to amplify local **Ollama** models (0.5B–35B, optimized for 8GB VRAM + 32GB RAM) across conversational companion work and high-velocity local software engineering.

## 1. Process & Module Topology

| Layer | Location | Responsibility |
| --- | --- | --- |
| **Shared Contracts** | `shared/types.ts`, `shared/defaults.ts`, `shared/models.ts` | Strongly typed IPC payloads, 56+ built-in deferred tool definitions, 17 GitHub MCP templates, and the 46-model VRAM catalog. |
| **Main Process** | `electron/main.ts`, `electron/preload.ts` | Window lifecycle, detachable always-on-top panel windows, global `Ctrl+Shift+Space` Voice HUD, safe filesystem boundaries (`isInsideWorkspace`), and typed IPC handlers. |
| **Agent Core** | `electron/agentRunner.ts`, `electron/rabbitManager.ts` | Lead **Jack Rabbit** turn loop, **Stride** dynamic mode routing (`instinct`, `plan`, `ask`, `sprint`), KV-cache stable prefix construction, stuck-step MoE escalation, and **Rabbits** subagent orchestration. |
| **Hyper-Harness v2.0** | `electron/codebaseIndex.ts`, `electron/memoryEngine.ts`, `electron/graphify.ts`, `electron/toolSchemaRouter.ts`, `electron/reflexionEngine.ts`, `electron/astPrefetch.ts`, `electron/toolOutputCompressor.ts`, `electron/traceRecorder.ts` | PageRank RepoMap, hybrid BM25 + semantic embeddings, 4-Tier Meta-Memory, Deferred Tool Schema Compression, auto-distilled Reflexion Playbook, AST import prefetch, log compression, and secret-scrubbed QLoRA trace capture. |
| **Tool & Safety Runtime** | `electron/toolEngine.ts`, `electron/safety.ts`, `electron/mcpManager.ts`, `electron/checkpointEngine.ts`, `electron/diagnosticsEngine.ts` | 56+ built-in tools, stdio/HTTP MCP server bridge, `ask_user_question` Promise bridge, pre-edit undo checkpoints, and TypeScript/Python/Cargo compiler diagnostics. |
| **Zed-Fast Code UI** | `src/components/CodeMirrorCanvas.tsx`, `src/panels/CodeIdeView.tsx` | Single persistent `EditorView` + 24-tab LRU `EditorState` cache, Carbon-Zed syntax highlighting, GPU `<canvas>` minimap, sticky breadcrumbs + enclosing symbol, fuzzy `Ctrl+P` Quick Open, `Ctrl+G` Go-to-Line, local Ollama FIM ghost text, and live AI awareness overlays. |
| **Reactive Companion UI** | `src/panels/ChatPanel.tsx`, `src/components/AskUserQuestionCard.tsx`, `src/components/SettingsModal.tsx`, `src/components/DocsModal.tsx` | Situational Magma/Emerald dotted auras, real-time thinking traces, click-to-lightbox inline images/SVG charts, universal drag-resizable splitters, 6 CSS-variable themes (default Cyberpunk), Orca-style Settings, and in-app Field Manual (`F1`). |

## 2. How Deferred Tool Schema Compression Saves ~6,000+ Tokens/Turn

Sending 56+ full JSON tool definitions to an 8K–16K local Ollama model consumes half the context window before the user says a word. SimpleAgent's `electron/toolSchemaRouter.ts` solves this in 3 tiers:

1. **Core Tier (Always Active)**: Essential file read/search, `ask_user_question`, and `tool_search`.
2. **Intent-Routed Tier (Dynamic)**: Regex + BM25 scoring promotes only the top matching domain tools (git, diagnostics, UI controls, timers, charts, maps, Ottobots, MCP) up to a strict cap (`<= 12` active tools on 8K context).
3. **Mid-Turn Hydration**: A tiny 1-line catalog lists remaining deferred tools by name; if Jack calls `tool_search`, the matching schemas hydrate live on the very next turn step.

## 3. 8GB VRAM + 32GB RAM Resource Coordination

- **CPU-Pinned Embeddings**: `qwen3-embedding:0.6b` runs with `num_gpu: 0` when `pinEmbeddingsToCpu` is enabled, keeping the RTX 4060's 8GB VRAM dedicated to your primary chat/coding model without eviction thrashing.
- **KV-Cache Prefix Stability**: Static instructions, playbook rules, and RepoMap are placed before dynamic turns so Ollama reuses KV cache across follow-up messages.
- **Per-Workspace Isolation**: Tabs, active files, Shift+Space transcripts, checkpoints, and Reflexion playbooks are keyed per workspace path inside `~/.simpleagent/`.
