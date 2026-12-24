<div align="center">
  <img src="build/icon-mac.png" width="84" height="84" alt="Otto logo" />
  <h1>Otto</h1>
  <p><strong>The open-source agent harness, desktop workspace, Code IDE, and CLI engineered to make local Ollama models genuinely reliable.</strong></p>

  <p>
    <a href="https://github.com/KingMoonk/otto/actions/workflows/ci.yml"><img src="https://github.com/KingMoonk/otto/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
    <a href="https://github.com/KingMoonk/otto/releases/latest"><img src="https://img.shields.io/github/v/release/KingMoonk/otto?color=10b981&label=release" alt="Latest Release" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-3b82f6.svg" alt="MIT License" /></a>
    <img src="https://img.shields.io/badge/runtime-Ollama%20(100%25%20local)-059669" alt="100% Local Ollama" />
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS-1f2937" alt="Windows and macOS" />
  </p>

  <p>
    <a href="#why-otto">Why Otto</a> •
    <a href="#quick-start">Quick Start</a> •
    <a href="#how-the-harness-works">How the Harness Works</a> •
    <a href="#one-harness-four-surfaces">Surfaces</a> •
    <a href="#otto-cli">CLI</a> •
    <a href="#recommended-local-models">Models</a> •
    <a href="#contributing">Contributing</a>
  </p>
</div>

---

## Why Otto?

Local models running on **Ollama** (4B–35B) are private, fast, and free — until you drop them into an agent harness designed for frontier cloud APIs.

Cloud harnesses dump 50+ full JSON tool schemas into every turn, expect pixel-perfect diffs on the first try, never verify the code they write, and leave smaller models looping or dumping raw code blocks into chat.

**Otto is built from the ground up as a local-first agent harness.** Every part of its runtime is engineered around how local Ollama models actually behave on consumer hardware (starting at **8 GB VRAM**):

| Where Local Models Usually Fail | How Otto's Harness Solves It |
| --- | --- |
| **Context bloat** from 50+ tool schemas | **Deferred Tool Schema Compression + ≤4B Compact Schemas** ships 56+ tools while injecting only 8–12 intent-matched schemas per turn (saving 6,000+ tokens) and automatically trimming schemas for 2B–4B models. |
| **Raw code dumps & malformed JSON tool calls** | **Code-in-Chat Capture + Tool Call Repair** salvages broken JSON/quotes, normalizes parameter aliases, and turns leaked code blocks into real file writes. |
| **Fragile search-and-replace edits** | **Indentation-preserving fuzzy `edit_file`** + AST import prefetch + automatic `startLine` disambiguation dramatically cut edit retries. |
| **Broken builds declared "done"** | **Finish Gate & Self-Verification** runs post-edit compiler/syntax diagnostics, checks test freshness, and verifies edited web pages in a headless browser before Otto can finish. |
| **KV-cache eviction & slow multi-step turns** | **Append-only KV-cache prefix stability** with chunked high-water compaction keeps Ollama reusing its prompt cache across steps instead of re-prefilling from scratch. |
| **VRAM thrashing & passive idle GPU use** | **Adaptive Idle Unload + Typing Pre-Warm** automatically frees GPU VRAM/RAM when idle (or faster in the background) and silently preloads your active model the moment you start typing, alongside CPU-pinned embeddings and OOM context fallback. |
| **Slow Node.js file search & OS automation** | **Native Rust helper (`otto-helper`)** accelerates multi-threaded workspace search, symbol indexing, window capture, and desktop controls without PowerShell overhead. |

---

## Quick Start

### Option 1 — Download the Desktop App (Recommended)

Grab the latest prebuilt release from **[GitHub Releases](https://github.com/KingMoonk/otto/releases/latest)**:

- **Windows**: `Otto-Setup-1.1.0.exe` (per-user installer, **no admin/UAC prompt required**) or `Otto-1.1.0.exe` (portable)
- **macOS**: `Otto-1.1.0-arm64.dmg` (Apple Silicon) or `Otto-1.1.0-x64.dmg` (Intel)

Install [Ollama](https://ollama.com) if you haven't already — Otto detects Ollama on startup, can start `ollama serve` automatically, recommends starter models that fit your VRAM, and includes a built-in updater against GitHub releases.

### Option 2 — Run from Source

**Prerequisites:** Node.js 20+, [Ollama](https://ollama.com), and optionally [Rust](https://rustup.rs) (to rebuild `native/otto-helper` on Windows).

```powershell
git clone https://github.com/KingMoonk/otto.git
cd otto
npm install

# If npm skips postinstall hooks on your machine, run once:
node node_modules/esbuild/install.js
node node_modules/electron/install.js

npm run build
npm start
```

---

## How the Harness Works

```mermaid
flowchart LR
  User["User (Chat · Code IDE · CLI · Voice)"] --> UI["React 19 + CodeMirror 6 + Theme Engine"]
  UI --> IPC["Context-Isolated Electron IPC"]
  IPC --> Runner["AgentRunner (Stride: Instinct / Plan / Ask / Sprint)"]

  subgraph Harness["Local-First Agent Harness"]
    Router["Deferred Tool Compression (56+ -> <=12/turn)"]
    Index["PageRank RepoMap + Hybrid BM25/Vector Index"]
    Memory["4-Tier Memory + Knowledge Graph + Reflexion Playbook"]
    Gate["Finish Gate (Diagnostics · Tests · Web Runtime Check)"]
    Compact["KV-Cache Stable Chunked Compaction"]
  end

  Runner --> Harness
  Runner --> Bots["Ottobots Subagents (Worktrees · Ownership Guards · Boards)"]
  Runner --> Tools["ToolEngine + Rust otto-helper + 17 MCP Servers"]
  Runner --> Ollama["Local Ollama Runtime (0.5B-35B)"]
```

### Core Harness Capabilities

- **Dynamic Stride Modes (`Instinct | Plan | Ask | Sprint`)**:
  - **Instinct (Default)**: Automatically routes each prompt to **Ask** (read-only Q&A), **Plan** (read-only blueprint + interactive question cards), or **Sprint** (autonomous edits, tests, and tools).
  - **Seamless Handoff**: Click **`Continue in Code →`** to carry chat context straight into the Code IDE's floating `Shift+Space` assistant.
- **Autonomous `/goal` Loops & Dead-End-Free Turns**:
  - Give Otto a multi-turn objective with `/goal <task>` (in Chat, Code, or CLI) and it works turn-by-turn until verified complete (`GOAL: DONE`) or explicitly blocked.
  - One-click **Continue** and automatic progress continuation prevent awkward mid-task stops.
- **Ottobots Multi-Agent Orchestration**:
  - Spawn specialized subagents with isolated git worktrees, sibling file-ownership guards (so parallel agents never overwrite each other's files), shared message boards, live per-agent status, and mid-turn steering (`Ctrl+Enter`).
- **4-Tier Memory, Graphify & Reflexion Playbook**:
  - Combines core memory, episodic recall, semantic search, and a repository knowledge graph (`Graphify`), plus an automatic **Reflexion Playbook** that distills recurring compiler/test lessons per workspace.
  - Includes an optional secret-scrubbed **QLoRA Fine-Tuning Kit** ([`scripts/finetune-jack/`](scripts/finetune-jack/README.md)) so 👍-rated sessions can train a custom local adapter.
- **Per-Chat Work Areas & True Git Worktrees**:
  - Every new chat automatically starts in an isolated scratch subfolder inside `otto_worktrees/` (in `%USERPROFILE%\Otto` for the installed app; with automatic empty-folder pruning and 1-click **Promote to project…**).
  - Switch to any recent repo/folder directly or click **`+ Branch`** to spin up an isolated Git worktree (`otto/<chat>`) with 1-click merge-back or discard.
- **107-Model 2026 Hub & Model Comparison (Preview)**:
  - Browse 107 live-verified Ollama & Hugging Face models (0.5B–35B, including 2B–9B coding, reasoning, vision, abliterated, Heretic, and uncensored variants) with capability/family/VRAM filters.
  - Compare up to 4 installed models head-to-head in **Models → Compare** (switch it on in Settings → Preview features, or use CLI `npm run eval:models`) with automatic VRAM unloading between runs, live tok/s & TTFT scorecards, and RSI winner routing.
- **Inline Diffs, Checkpoints & 1-Click Undo**:
  - Every task concludes with a **Turn Changes** card showing created/modified files, expandable inline diffs, and instant checkpoint rollback (`/undo`).

---

## One Harness, Four Surfaces

| Surface | What It Is | Highlights |
| --- | --- | --- |
| **Otto Desktop** | Main local-first AI workspace | 6 themes (Cyberpunk, Obsidian, Magma, Matrix, Nordic, Synthwave), a companion on your chat box (Otto's robot spider or one of 15 animals with matching colours, `/companion fox`), resizable panes, detachable always-on-top windows, built-in GitHub updater |
| **Otto Chat** | Conversational & multimodal agent | Stride routing, live thinking traces, inline SVG charts & image lightbox, interactive Ask-User cards, clipboard screenshot paste |
| **Otto Code** | Ultra-fast CodeMirror 6 IDE | Single persistent editor with 24-tab `<1ms` LRU cache, GPU canvas minimap, `Ctrl+P` Quick Open, `Ctrl+G` Go-to-Line, live streamed edits, local Ollama FIM (`Tab`) autocomplete |
| **Otto CLI** | Full agent in your terminal | Shares the exact same tools, memory, Ottobots, safety presets, and session history as the desktop app |

Plus:
- **1-Click MCP Servers (`Ctrl+,`)**: 17 pre-configured open-source MCP servers (Playwright, Blender 3D, Context7 Docs, Serena Semantic Code, Desktop Commander, MarkItDown, Repomix, Mermaid, OpenStreetMap, DuckDuckGo, and more).
- **Local Voice Companion (`Ctrl+Shift+Space`)**: Floating voice HUD with local Faster-Whisper / OS speech recognition and streaming TTS.
- **Live Multiplayer Co-Editing**: Optional LAN/Tailscale collaborative editing powered by Yjs with guest-safe tool routing and review mode.
- **Otto Spider**: An optional interactive desk companion with resource-aware calming when models are active.
- **Animal companions**: Fifteen animals can take the spider's place. The dividers between panels are solid for all of them, and each has its own way through: the snake unzips it, the wolf howls it to pieces, the dragon melts it, the panda eats it. `/spider breach` sends yours next door.

---

## Otto CLI

Use the full Otto harness from any terminal — chats automatically appear in the desktop app's Sessions panel.

```powershell
npm run build:electron   # once after cloning or pulling
npm link                 # installs `otto` on your PATH (or use: npm run cli -- <args>)

otto                          # interactive agent session in the current folder
otto "fix the failing test"   # start directly with a task
otto -p "summarize README.md" # one-shot mode (also reads piped stdin)
otto -c                       # resume the last chat in this folder
otto -s plan "design auth"    # run in Plan, Ask, or Sprint mode
otto --help                   # full flags (-m model, -s mode, -y auto-approve, -C dir)
```

While Otto is running, type directly to steer the active turn, attach files/images with `@path`, use `/help` for slash commands (`/goal`, `/plan`, `/undo`, `/compact`, `/model`, `/ctx`, `/safety`), or press `Ctrl+C` to stop a turn. On Windows, the installed app also bundles `resources\otto.cmd` so you can add it to `PATH` without a dev checkout.

---

## Recommended Local Models

Otto works with any Ollama chat model (0.5B–35B+). Good starting points by hardware tier:

| Hardware Tier | Recommended Models | Suggested Context |
| --- | --- | --- |
| **8 GB VRAM** (e.g. RTX 4060 / 3070) | `qwen3.5:9b`, `qwen2.5-coder:7b`, `lfm2.5:8b` | `16k` – `32k` |
| **12–16 GB VRAM** (e.g. RTX 4070 Ti / 4080) | `qwen3:14b`, `gemma4:12b`, `qwen2.5-coder:14b` | `32k` |
| **24 GB+ VRAM / Apple Silicon (32 GB+)** | `qwen3:30b-a3b`, `qwen2.5-coder:32b` | `32k` – `64k` |
| **Optional Embeddings (CPU-pinned)** | `qwen3-embedding:0.6b` | Auto (`num_gpu: 0`) |

---

## Privacy & Safety

- **100% Local by Default**: No accounts, no API keys required, and no telemetry. Your code, chats, memories, and traces stay on your machine (stored in `~/.simpleagent/`).
- **Three Plain Safety Presets**: Choose **Ask me first**, **Ask only for risky things**, or **Just do it**, plus per-tool/command allow & deny lists (`/allow`, `/deny`) and workspace write sandboxing (`/sandbox on`).
- **Secrets Stay Private**: API keys and passwords in your environment are hidden from the commands Otto runs. Share single names under Permissions.
- **Locked Commands (experimental, off by default)**: Windows, macOS or Linux (with the `bubblewrap` package) itself stops Otto's commands from changing anything outside your project folder, or its `.git`. They can still read files and use the internet. Files that a tool such as pnpm hard-links into the project from a shared store are not protected.
- **Always Reversible**: Every agent file edit records a pre-edit checkpoint you can revert with one click or `/undo`.

---

## Development & Packaging

```powershell
# Hot-reload Vite + Electron dev mode
npm run dev

# Typecheck (renderer + Electron main) and run the 460+ test Vitest suite
npm run typecheck
npm test

# Rebuild the optional Rust native helper (Windows, requires cargo)
npm run build:native

# Package Windows NSIS installer + portable .exe into release/
$env:CSC_IDENTITY_AUTO_DISCOVERY = "false"
npm run dist:win

# Package macOS DMG (on macOS host)
npm run dist:mac
```

### Ollama & Windows Symlink / Junction Note
If `%USERPROFILE%\.ollama` is a directory junction or symlink to another drive, set `OLLAMA_MODELS` to the target directory — Otto also resolves junctions automatically via `fs.realpathSync`.

---

## Documentation

- **[Architecture Deep Dive](docs/ARCHITECTURE.md)** — Harness pipeline, module map, deferred tool compression, KV-cache management, and Rust native helper.
- **[Keyboard Shortcuts & Slash Commands](docs/KEYBINDINGS.md)** — Complete hotkey and `/command` reference (also available in-app via `F1`).
- **[Local QLoRA Fine-Tuning Kit](scripts/finetune-jack/README.md)** — Optional local adapter training from 👍-rated sessions.

---

## Contributing

Contributions, bug reports, harness evals, and model compatibility notes are very welcome!

- Read **[CONTRIBUTING.md](CONTRIBUTING.md)** for setup, testing guidelines, and PR expectations.
- Open a **[Bug Report](https://github.com/KingMoonk/otto/issues/new?template=bug_report.md)** or **[Feature Request](https://github.com/KingMoonk/otto/issues/new?template=feature_request.md)**.
- If Otto makes your local Ollama workflow better, consider giving the repo a ⭐ to help others discover it.

## License

Otto is open-source software licensed under the **[MIT License](LICENSE)**.
