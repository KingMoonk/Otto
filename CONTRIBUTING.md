# Contributing to Otto

Thanks for your interest in contributing to **Otto**! Whether you are fixing a local-model edge case, adding a deterministic harness eval, improving the Code IDE, or reporting a bug, contributions are warmly welcomed.

## Getting Started

**Prerequisites:** Node.js 20+, [Ollama](https://ollama.com), and optionally [Rust (`cargo`)](https://rustup.rs) if modifying `native/otto-helper/`.

```bash
git clone https://github.com/KingMoonk/Otto.git
cd Otto
npm install
npm run build
npm start
```

For hot-reload development:

```bash
npm run dev
```

## Project Layout

- `electron/` — Electron main process, agent loop (`agentRunner.ts`), harness engines (`horizonLedger.ts`, `promiseNudge.ts`, `agentFinishGate.ts`, `toolSchemaRouter.ts`, `codebaseIndex.ts`, `memoryEngine.ts`), and MCP/tool runtime.
- `src/` — React 19 + Tailwind CSS renderer (Chat, CodeMirror 6 IDE, Settings, Themes, Voice HUD).
- `shared/` — Shared TypeScript contracts, default tools, model catalog, and `/goal` state machine.
- `native/otto-helper/` — Optional standalone Rust helper binary for fast workspace search, symbol indexing, and Windows OS controls.
- `tests/` — Vitest unit, integration, and deterministic multi-step agent loop eval suites.

## Before Opening a Pull Request

1. **Run the verification suite**:
   ```bash
   npm run typecheck
   npm test
   npm run build
   ```
   *(If you touched `native/otto-helper/`, also run `npm run build:native` on Windows.)*
2. **Add a deterministic test for harness changes**: If you fix a local-model failure mode (tool call repair, promise nudging, diagnostics, finish gate, context compaction), add a regression test in `tests/agentLoopEval.test.ts` or the relevant unit test file.
3. **Keep Electron packaging clean**: Never import `devDependencies` statically inside `electron/` runtime code — `electron-builder` only bundles `dependencies` into `app.asar`.
4. **No personal paths or secrets**: Use generic placeholders like `C:\Users\<user>\...` or `%USERPROFILE%\...` in docs, comments, and fixtures.
5. **Preserve local user data compatibility**: Existing persisted state lives under `~/.simpleagent/`.

## Good First Contributions

- Deterministic eval scenarios in `tests/agentLoopEval.test.ts` for new Ollama model families.
- Tool argument repair rules or language diagnostic support in `electron/diagnosticsEngine.ts`.
- Additional verified open-source MCP server templates in `shared/defaults.ts`.
- macOS / Linux packaging and native helper enhancements.
