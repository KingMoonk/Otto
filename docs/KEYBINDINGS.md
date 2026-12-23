# Otto Keyboard Shortcuts & Slash Commands

## Global Shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl + Shift + Space` | Toggle floating real-time Voice Companion HUD (Whisper/Speech → Ollama → TTS) |
| `Ctrl + K` | Open Global Command Palette |
| `Ctrl + ,` | Open Settings |
| `Ctrl + Shift + M` | Toggle between Chat Mode and Code IDE Mode |
| `F1` | Open In-App Field Manual & Architecture Guide |

## Code IDE Shortcuts

| Shortcut | Action |
| --- | --- |
| `Shift + Space` | Open / minimize Otto Floating Assistant Bubble |
| `Ctrl + P` | Fuzzy Quick Open any file in the workspace |
| `Ctrl + G` | Go to exact line number |
| `Ctrl + D` | Select next occurrence (Multi-cursor editing) |
| `Alt + Click` | Place multiple cursors / rectangular selection |
| `Ctrl + S` | Save active file & refresh RepoMap + diagnostics |
| `Ctrl + F` | Find & Replace in active file |
| `Ctrl + =` / `Ctrl + -` / `Ctrl + 0` | Increase, decrease, or reset editor font size (13px) |
| `Tab` | Accept inline Ollama FIM ghost-text completion (when visible) |
| `Esc` | Dismiss ghost text, modals, or minimize the Assistant Bubble |

## Chat & Ottobots Shortcuts

| Shortcut | Action |
| --- | --- |
| `Enter` | Send message (or steer Otto if a turn is currently running) |
| `Shift + Enter` | Insert newline in message box |
| `Ctrl + Enter` | Immediately delegate the prompt to a new Ottobot subagent |
| `Ctrl + V` | Paste clipboard screenshots/images directly for multimodal models |
| `@` | Pin workspace files, git diff, or compiler problems into context |

## Slash Commands

Type `/` in Chat, Code, or CLI for suggestions (`Tab` completes). `/help` lists them in the app. Anything that isn't a command (like a pasted `/usr/bin` path) is sent to the agent as written.

| Command | Effect | Works in |
| --- | --- | --- |
| `/goal <task\|status\|stop\|resume>` | Run an autonomous multi-turn goal until verified done or blocked | Chat, Code, CLI |
| `/new` | Start a new chat (also `/newchat`) | Chat, Code, CLI |
| `/clear` | Clear this chat or shell output (also `/cls`) | Chat, Code, Shell |
| `/stop` | Stop the running turn | Chat, Code |
| `/btw [question]` | Side chat that stays out of this thread | Chat, Code |
| `/tasks` | Show the agent's latest task list (also `/todo`, `/todos`) | Chat, Code |
| `/undo` | Restore files from before the last agent edit (also `/rewind`) | Chat, Code, CLI |
| `/export` | Copy this chat to the clipboard as Markdown | Chat, Code |
| `/context` | Show what fills the context window | Chat, Code, CLI |
| `/compact [what to keep]` | Summarize older messages now (optionally say what to keep) | Chat, Code, CLI |
| `/autocompact [on\|off\|10-70%]` | Toggle auto-compaction or set its history budget | Chat, Code |
| `/thinking [on\|off]` | Turn model thinking on or off (also `/think`) | Chat, Code, CLI |
| `/memory` | Show core memory and how many memories are saved | Chat, Code |
| `/plan [request]` | Plan mode: read-only, ends with an actionable plan to approve | Chat, Code, CLI |
| `/ask [question]` | Ask mode: read-only grounded answers | Chat, Code, CLI |
| `/sprint [request]` | Sprint mode: edits files and runs tools | Chat, Code, CLI |
| `/instinct [request]` | Instinct mode: picks Plan, Ask, or Sprint per message | Chat, Code, CLI |
| `/init` | Have Otto write an `AGENTS.md` guide for this project | Chat, Code |
| `/spider <moves>` | Choreograph the desk spider (`jetpack`, `tazer`, `laser`, `breach`, `backflip`, `roll`, `groom`, `show`) | Chat, Code |
| `/companion [name\|on\|off]` | Pick who keeps you company: Otto's spider or one of fifteen animals (`fox`, `owl`, `dragon`, ...) | Chat, Code |
| `/model [name]` | Show or switch the active Ollama model | Chat, Code, Shell, CLI |
| `/ctx <4k\|8k\|16k\|32k>` | Set the context window size | Chat, Code, Shell, CLI |
| `/pull <model>` | Download an Ollama model | Chat, Code, Shell |
| `/status` | Model, context, mode, safety, and workspace at a glance | Chat, Code, Shell |
| `/safety [strict\|balanced\|autonomous\|status]` | Show or switch the safety preset | Chat, Code, Shell, CLI |
| `/allow <tool\|command\|path>` | Always allow a tool, shell command prefix, or path | Chat, Code, Shell |
| `/deny <tool\|command\|path>` | Always block a tool, shell command pattern, or path | Chat, Code, Shell |
| `/sandbox [on\|off]` | Keep file writes inside the workspace | Chat, Code, Shell |
| `/mode <chat\|code>` | Switch between Chat and Code | Chat, Code |
| `/graph <rebuild\|stats\|search q>` | Rebuild or query the project knowledge graph | Chat, Code, Shell |
| `/mcp` | List MCP servers | Chat, Code, Shell |
| `/voice [hud]` | Voice status, or toggle the Voice HUD | Chat, Code, Shell |
| `/settings` | Open Settings | Chat, Code |
| `/help` | List slash commands (also `/?`) | Chat, Code, Shell, CLI |
