# Otto Architecture

Otto (`Otto Desktop` · `Otto Chat` · `Otto Code` · `Otto CLI`) is a local-first Electron + React + Rust desktop application (strict `contextIsolation: true`, `nodeIntegration: false`) purpose-built as an agent harness for local **Ollama** models (0.5B–35B, engineered from 8 GB VRAM upward).

## 1. Process & Module Topology

| Layer | Location | Responsibility |
| --- | --- | --- |
| **Shared Contracts** | `shared/types.ts`, `shared/defaults.ts`, `shared/models.ts`, `shared/goal.ts`, `shared/turnChanges.ts` | Strongly typed IPC payloads, 56+ built-in deferred tool definitions, 17 GitHub MCP templates, VRAM model catalog, `/goal` loop state machine, and turn-change diff types. |
| **Main Process** | `electron/main.ts`, `electron/preload.ts`, `electron/updater.ts` | Window lifecycle, detachable always-on-top panel windows, global `Ctrl+Shift+Space` Voice HUD, safe filesystem boundaries (`isInsideWorkspace`), GitHub release auto-updater, and typed IPC handlers. |
| **Agent Core** | `electron/agentRunner.ts`, `electron/agentFinishGate.ts`, `electron/agentToolBatch.ts`, `electron/promiseNudge.ts`, `electron/rabbitManager.ts`, `electron/agentBoards.ts` | Lead Otto turn loop, **Stride** dynamic mode routing (`instinct`, `plan`, `ask`, `sprint`), parallel read-only tool batching, self-verifying Finish Gate, stuck-step escalation, and **Ottobots** subagent orchestration (with git worktrees, sibling file-ownership guards, and message boards). |
| **Local-Model Harness** | `electron/codebaseIndex.ts`, `electron/memoryEngine.ts`, `electron/graphify.ts`, `electron/toolSchemaRouter.ts`, `electron/horizonLedger.ts`, `electron/reflexionEngine.ts`, `electron/astPrefetch.ts`, `electron/toolOutputCompressor.ts`, `electron/webRuntimeCheck.ts`, `electron/traceRecorder.ts` | PageRank RepoMap, hybrid BM25 + semantic embeddings, 4-Tier Memory, Deferred Tool Schema Compression, KV-cache–friendly chunked compaction, Horizon Ledger, auto-distilled Reflexion Playbook, AST import prefetch, headless web runtime verification, log compression, and secret-scrubbed QLoRA trace capture. |
| **Rust Native Helper** | `native/otto-helper/` (`build/otto-helper.exe`), `electron/nativeHelper.ts` | Standalone zero-dependency Windows binary accelerating multi-threaded workspace search, fast symbol/file indexing, window enumeration/capture, and Win32 OS input/window controls. |
| **Tool & Safety Runtime** | `electron/toolEngine.ts`, `electron/safety.ts`, `electron/mcpManager.ts`, `electron/checkpointEngine.ts`, `electron/diagnosticsEngine.ts` | 56+ built-in tools, indentation-preserving fuzzy `edit_file`, stdio/HTTP MCP server bridge, `ask_user_question` Promise bridge, pre-edit undo checkpoints, and TypeScript/JavaScript/Python/Cargo compiler diagnostics. |
| **Code IDE UI** | `src/components/CodeMirrorCanvas.tsx`, `src/panels/CodeIdeView.tsx`, `src/components/TurnChangesCard.tsx` | Single persistent `EditorView` + 24-tab LRU `EditorState` cache, syntax highlighting, GPU `<canvas>` minimap, sticky breadcrumbs + enclosing symbol, fuzzy `Ctrl+P` Quick Open, `Ctrl+G` Go-to-Line, local Ollama FIM ghost text, inline diff preview, and live AI awareness overlays. |
| **Companion UI** | `src/panels/ChatPanel.tsx`, `src/components/AskUserQuestionCard.tsx`, `src/components/SettingsModal.tsx`, `src/components/DocsModal.tsx` | Situational Emerald/Magma/Cyan dotted auras, real-time thinking traces, click-to-lightbox inline images/SVG charts, universal drag-resizable splitters, 6 CSS-variable themes (default Cyberpunk), Settings + GitHub MCP Hub, and in-app Field Manual (`F1`). |

## 2. How Deferred Tool Schema Compression Saves 6,000+ Tokens/Turn

Sending 56+ full JSON tool definitions to an 8K–16K local Ollama model consumes half the context window before the user says a word. `electron/toolSchemaRouter.ts` solves this in 3 tiers:

1. **Core Tier (Always Active)**: Essential file read/search, `ask_user_question`, and `tool_search`.
2. **Intent-Routed Tier (Dynamic)**: Regex + BM25 scoring promotes only the top matching domain tools (git, diagnostics, UI controls, timers, charts, maps, Ottobots, MCP) up to a strict cap (`<= 12` active tools on 8K context).
3. **Mid-Turn Hydration**: A compact 1-line catalog lists remaining deferred tools by name; calling `tool_search` (or naming a deferred tool when needed) hydrates matching schemas live on the very next turn step.

## 3. Finish Gate & Self-Verification

Before Otto is allowed to conclude a coding or multi-step turn, `electron/agentFinishGate.ts` checks:
- **Compiler & Syntax Diagnostics**: Flags unresolved TypeScript, JavaScript (`node --check`), Python, or Cargo errors introduced by edits.
- **Web Runtime Verification**: `electron/webRuntimeCheck.ts` checks edited HTML/JS web apps for broken ES module `<script>` tags, missing assets, blank renders, and uncaught runtime errors.
- **Process & Test Hygiene**: Nudges Otto if a launched process crashed without recovery, remained open when asked to close, or if edited code has unrun tests.

## 4. Consumer GPU Resource Coordination (8 GB VRAM+)

- **CPU-Pinned Embeddings**: `qwen3-embedding:0.6b` runs with `num_gpu: 0` when `pinEmbeddingsToCpu` is enabled, keeping VRAM dedicated to your primary chat/coding model without eviction thrashing.
- **KV-Cache Prefix Stability**: Static instructions, playbook rules, and RepoMap are placed ahead of dynamic turns, and `compactTurnMessagesIfNeeded()` keeps `messages` strictly append-only until high-water usage (`72%`), then compacts in one chunky pass so Ollama reuses its KV cache.
- **Graceful OOM & Stall Recovery**: If Ollama returns a VRAM/runner error or stalls mid-stream, Otto unloads the wedged runner and retries once at a smaller context window.
- **Per-Workspace Isolation**: Tabs, active files, checkpoints, and Reflexion playbooks are keyed per workspace path inside `~/.simpleagent/` (kept for backward compatibility with existing user data).
