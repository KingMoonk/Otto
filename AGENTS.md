---
description: Workspace rules for Otto (local Ollama desktop companion, Code IDE & CLI)
---

# Otto Workspace Rules

## Post-Update Build & Relaunch
- After completing any bundle of updates, always verify with `npm run typecheck`, `npm test`, and `npm run build` before finishing.
- Stop any running `Otto.exe` / `SimpleAgent.exe` instance cleanly, then relaunch the latest version (`release\win-unpacked\Otto.exe` via `explorer.exe`, or `npm start` if unpacked `.exe` was not rebuilt) so the user immediately sees the latest changes without leaving lingering background daemon tasks.
- Always merge/push finished work cleanly to `origin/master`.

## Privacy & Public Docs
- Never include personal Windows usernames in `README.md`, `docs/`, scripts, or comments. Always use `C:\Users\<user>\...` or `%USERPROFILE%\...`.

## Product Naming & Brand Consistency
- Master brand: **Otto** (`Otto` · `Chat` · `Code` · `Terminal` / `Otto Desktop` / `Otto CLI`).
- Dynamic routing modes: **Stride** (`Instinct | Plan | Ask | Sprint`). Keep product and feature naming original with zero competitor trademark overlap.
- Keep persisted user data backward-compatible with `~/.simpleagent`.

## Windows & Electron Packaging Guardrails
- Never import `devDependencies` (such as `typescript`) statically inside `electron/` runtime code — `electron-builder` only packages `dependencies` into `app.asar`.
- Before running `npx electron-builder --win --config electron-builder.json`, kill all running `Otto*` / `SimpleAgent*` processes, wait 2–3 seconds for GPU DLL handles to release, and set `$env:CSC_IDENTITY_AUTO_DISCOVERY = "false"`.
- Use Windows PowerShell 5.1 syntax (`;`, checking `$LASTEXITCODE`) rather than bash `&&`/`||` chaining.
