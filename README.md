# Otto — Your Local-First AI Workspace

> **One brand. Simple surfaces: `Otto` · `Chat` · `Code` · `Terminal`.**
> Engineered for local GPUs (8GB VRAM + 32GB RAM) so 4B–9B Ollama models perform like frontier coding & companion systems — 100% private, blazing fast, and agent-native.

| Experience | Name | Description |
| --- | --- | --- |
| **Main App** | **Otto** | Your local AI workspace (`Otto Desktop`) |
| **Chat** | **Otto Chat** | Talk to Otto — Stride modes, voice, vision, live thinking & inline charts |
| **Coding IDE** | **Otto Code** | Build with Otto — Zed-fast CodeMirror 6 engine, RepoMap, live edits & 1-click undo |
| **Terminal / Shell** | **Otto CLI** | Embedded ANSI terminal + `/commands` + safety controls |
| **Roaming Companion** | **Otto Spider** | Silver-metal 8-legged android-alien ragdoll spider with web-shooting, text climbing, blue volumetric fire & fast 0.8B/1B mini-chat |

---

## Architecture Overview

```mermaid
flowchart LR
  User["User (Chat, Code IDE, Ctrl+Space Voice)"] --> UI["React 19 + Theme Engine (Cyberpunk / Obsidian / Magma / Matrix / Nordic / Synthwave)"]
  UI --> IPC["Electron Context-Isolated IPC Bridge"]
  IPC --> Runner["AgentRunner — Jack Rabbit (Stride: Instinct / Plan / Ask / Sprint)"]
  Runner --> Harness["Hyper-Harness v2.0"]
  subgraph Harness
    RM["PageRank RepoMap + Hybrid BM25/Vector Index"]
    Mem["4-Tier Meta-Memory + Graphify"]
    Comp["Deferred Tool Schema Compression (56+ Tools -> <=12/turn)"]
    Rx["Reflexion Playbook + AST Prefetch + KV-Cache Stability"]
  end
  Runner --> Ottobots["Ottobots Subagent Orchestrator"]
  Runner --> Tools["ToolEngine + 17 GitHub MCP Hub Servers"]
  Runner --> Ollama["Local Ollama Runtime (0.5B–35B + qwen3-embedding:0.6b)"]
```

---

## Key Capabilities

### 1. Jack Rabbit & Dynamic **Stride** Modes (`Instinct | Plan | Ask | Sprint`)
- **Instinct (Default)**: Dynamically senses prompt intent on every turn — routing quick lookups to **Ask**, architectural discussions to **Plan**, and concrete edits/actions to **Sprint**.
- **Plan**: Read-only architectural blueprint mode with live **Magma-Flow Flames Dotted Aura** during reasoning and native **Ask User Question** cards for ambiguous choices.
- **Ask**: Fast conversational Q&A grounded in `file:line` citations without modifying files.
- **Sprint**: Autonomous multi-step execution with live file streaming, terminal diagnostics, charts, timers, and Ottobots subagents.
- **Seamless Handoff**: Click **`Continue in Code →`** in Chat (or ask Jack directly) to transfer context straight into Code Mode's `Shift+Space` bubble.

### 2. Zed-Inspired Ultra-Fast Code Environment
- **Zero-Teardown Tab Caching**: A single persistent GPU-composited CodeMirror 6 view backed by a 24-tab LRU `EditorState` pool — switching tabs takes **<1ms** while preserving undo/redo trees, folds, scroll position, and Lezer AST syntax trees.
- **Bespoke Carbon-Zed Syntax Palette**: High-contrast ligature-enabled highlighting with multi-cursor (`Ctrl+D`, `Alt+Click`), auto-closing brackets, sticky **Breadcrumbs + Active Enclosing Symbol**, fuzzy **Quick Open (`Ctrl+P`)**, **Go-to-Line (`Ctrl+G`)**, font zoom (`Ctrl+=`/`-`/`0`), and a 60fps **GPU Canvas Minimap**.
- **Real-Time Live Edit Streaming & Situational Auras**: Follow Jack across files as edits stream line-by-line with an **Emerald Dotted Awareness Aura** (reading/editing) or **Magma-Flow Dotted Aura** (thinking/planning), plus automatic **1-click Undo Checkpoints** and local **Ollama FIM (`Tab`)** ghost-text autocomplete.

### 3. Hyper-Harness v2.0 (Modulating 8GB VRAM Local Intelligence)
- **Deferred Tool Schema Compression**: Ships **56+ built-in tools** while dynamically injecting only **8–12 intent-matched schemas** per turn (saving 6,000+ context tokens), with on-demand mid-turn hydration via `tool_search`.
- **PageRank RepoMap + Hybrid Semantic/BM25 Code Search**: Compresses repositories into ~800-token reference-ranked skeletons with local `qwen3-embedding:0.6b` vectors pinned to System RAM.
- **Reflexion Auto-Playbook & AST Prefetch**: Automatically distills lessons from compiler/test errors and user rules, prefetches imported TypeScript/JavaScript signatures before edits, compresses noisy logs, and stabilizes KV-cache prefixes.
- **Ottobots Subagents**: Disciplined subagent orchestration with always-visible top-right roster, instant thread takeover in main Chat, media passing, and mid-task side-steering (`Ctrl+Enter`).
- **Local QLoRA Fine-Tuning Kit**: Thumbs-up good replies to build a secret-scrubbed JSONL dataset ready for 1-time RTX 4060 Unsloth QLoRA fine-tuning in [`scripts/finetune-jack/`](scripts/finetune-jack/README.md).

### 4. Agent-Native Controls, 56+ Tools & 1-Click GitHub MCP Hub
- **Ask User Question**: Native interactive multi-option / custom-input question cards in both Chat and Code modes.
- **Agent-Native UI Tools**: Ask Jack to switch Chat/Code mode, change themes, swap models/context size, open files/panels, set live OS countdown timers, plot inline SVG charts, geocode maps, or capture screenshots.
- **1-Click GitHub MCP Marketplace (`Ctrl+,` → GitHub MCP Hub)**: 17 pre-configured open-source MCP servers including **Blender 3D**, **Playwright Browser**, **Context7 Live Docs**, **Desktop Commander**, **Windows Desktop MCP**, **OpenStreetMap**, **Serena Semantic Code**, **MarkItDown**, **Word DOCX**, **Mermaid**, **Repomix**, and **DuckDuckGo Search**.
- **Orca-Style Settings & 6 Themes**: Default **Cyberpunk** aesthetic plus **Obsidian**, **Magma**, **Matrix**, **Nordic**, and **Synthwave**, with universal drag-to-resize dividers and detachable always-on-top windows.

---

## Quick Start

```powershell
cd C:\Users\<user>\Code\SimpleAgent
npm start
```

### First-Time Setup (Fresh Clone)

```powershell
git clone https://github.com/KingMoonk/SimpleAgent.git
cd SimpleAgent
npm install

# If npm 12+ skips postinstall hooks, install native binaries once:
node node_modules/esbuild/install.js
node node_modules/electron/install.js

npm run build
npm start
```

### Development, Verification & Packaging

```powershell
# Hot-reload Vite + Electron dev mode
npm run dev

# Typecheck both renderer & Electron main + run Vitest suite
npm run typecheck
npm test

# Package standalone Windows installer & portable .exe into release/
$env:CSC_IDENTITY_AUTO_DISCOVERY = "false"
npm run dist:win

# Package a macOS DMG for the current Mac architecture
npm run dist:mac

# Or cross-build a specific macOS architecture (macOS host required)
npm run dist:mac:arm64
npm run dist:mac:x64
```

### Otto CLI (terminal)
The same agent as the app (tools, memory, Ottobots, message boards, safety rules and slash commands) in any terminal. It works in the folder you run it from, and its chats show up in the app's Sessions tab.

```powershell
npm run build:electron   # once, and after pulling changes
npm link                 # puts `otto` on your PATH (or run: npm run cli -- <args>)

otto                          # interactive chat in this folder
otto "fix the failing test"   # start with a first message
otto -p "summarize README.md" # answer once and exit; also reads piped stdin
otto -c                       # continue the last chat in this folder
otto --help                   # all options (-m model, -s plan|ask|sprint, -y, -C dir)
```

In the chat: typing while Otto works steers the running turn; `@path` attaches a file or image; Ctrl+C stops the turn (twice exits); `/help` lists the slash commands (`/clear`, `/new`, `/thinking`, `/context`, `/compact`, `/model`, `/plan`, `/sessions`, `/resume` …). Tools that ask for approval prompt inline (`y` / `a` always / `n`); `-y` allows them for scripted runs. The installed app ships `resources\otto.cmd`: add that folder to PATH to use `otto` without a dev checkout.

### Ollama & Windows Junction Notes
- SimpleAgent checks Ollama on startup and can auto-start `ollama serve` for you.
- If `%USERPROFILE%\.ollama` is a directory junction/symlink to another drive (e.g., `D:\Moved\Users\<you>\.ollama`), set `OLLAMA_MODELS` to the real path; SimpleAgent also resolves junctions automatically via `fs.realpathSync`.

---

## Documentation
- **[Architecture Deep Dive](docs/ARCHITECTURE.md)** — Hyper-Harness pipeline, IPC channels, 4-Tier Memory, and Deferred Tool Compression.
- **[Keyboard Shortcuts & Slash Commands](docs/KEYBINDINGS.md)** — Full hotkey reference (also available in-app via **`F1`** or the **`?`** button in the Titlebar).
- **[RTX 4060 Unsloth QLoRA Fine-Tuning Kit](scripts/finetune-jack/README.md)** — Optional local adapter training from your 👍 traces.
