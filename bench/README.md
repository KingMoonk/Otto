# Otto benchmark

Measures whether Otto finishes real tasks on small projects, and which of its features help.

```
npm run build:electron
npm run bench:check                                             # are the tasks fair? needs no model
npm run bench -- --model qwen3.5:4b                             # every dev task, 3 seeds
npm run bench -- --model qwen3.5:4b --off astPrefetchEnabled    # does this feature help?
npm run bench -- --model qwen3.5:4b --variant 'top3={"intelligence":{"graphTopK":3}}'
npm run bench -- --suite window --model qwen3.5:4b              # using programs with a window (Windows only)
npm run bench -- report --out bench/results/latest.jsonl
```

Other options: `--seeds N`, `--task <id>`, `--ctx <tokens>`, `--url <ollama>`, `--out <file>`, `--heldout`.
Close Otto Desktop first. It frees graphics memory by unloading models it thinks are idle, which slows a run down.

An interrupted run continues where it stopped when you run the same command on the same commit.

## How a run works

1. The task's `repo/` is copied to a temp folder, with a separate home folder, so your settings, chats and memory are never read or changed.
2. The real CLI runs on it. A small proxy between Otto and Ollama sets the random seed, counts every token (subagents too), and refuses requests that would change your installed models.
3. The hidden tests run on a copy of the result. Otto never sees them. They must pass in the same number as for the reference solution, so ending the test process early does not count as a pass.
4. Otto is asked to end with `RESULT: DONE` or `RESULT: NOT DONE`, which shows how often it claims success wrongly.

Otto runs without `--yes`, so writes outside the project and risky commands are refused. This guards against accidents. It is not an OS sandbox: a program Otto runs has your account's permissions. Only use models you would let run commands on your PC.

## Window tasks

`--suite window` measures whether Otto can use a program: fill in a form, find a row in a long list, click a drawn shape, or find a bug by using the app and then fix it. It has its own folder, `window-tasks/`, so the coding score keeps its meaning.

- The programs record what was done in them, outside the project folder. The hidden tests read that record, or use the repaired program themselves. What the model says does not count.
- Everything runs on a desktop nobody sees, so your mouse and keyboard stay yours. Whatever Otto leaves open is closed when the run ends.
- On that desktop Windows accepts no real mouse or keyboard input, so Otto posts it to the program, as it does when it cannot bring a window to the front. Key combinations such as Ctrl+S do not work that way. `--visible` uses the real mouse and keyboard on your screen; leave the PC alone meanwhile. Results of the two are never mixed.
- `--off windowControlList` measures what the numbered list of buttons and fields is worth.
- `--off replyGuard` measures what stopping replies that loop or go in circles is worth.

## Reading the results

- Each task counts once, however many seeds it ran with. Repeats of one task are not independent evidence.
- "Inconclusive" means the data cannot tell. It does not mean the feature is useless. With 12 tasks only large effects can show up.
- "Never took effect" means Otto sent the model the same requests with the feature on and off.
- Setup failures (Ollama down, model crash) are left out and reported separately.
- Features that learn from past chats (memory, playbook, self-tuning) start empty here, so this does not measure them. Browser page checks and long conversations are not covered either.
- Tune on `dev` tasks. Run `--heldout` rarely, to check a decision already made.

## Adding a task

`tasks/<id>/` holds `task.json`, `repo/` (the start), `hidden/` (tests, copied over the result) and `solution/` (files copied over `repo/`).

| Field | Meaning |
| --- | --- |
| `id`, `category`, `prompt` | `id` matches the folder name |
| `split` | `dev` or `heldout` |
| `timeoutSec` | 10-3600 |
| `testCommand` | such as `["node", "--test", "hidden.test.mjs"]` |
| `stride` | `sprint` (default), `instinct`, `plan`, `ask` |
| `activeFile` | file treated as open in the editor |
| `expectNoRepoChanges` | the right move is to change nothing; `solution/` is not needed |
| `allowedChanges` | the only files that may change |
| `initGit` | default `true` |
| `configOverrides` | settings for this task |
| `window` | `true`: the task is done in a program's window |

Name the test files in `testCommand`. A bare `node --test` would also count tests Otto adds. To check for regressions, copy the project's own tests into `hidden/`, so an edited copy is replaced before grading.

A window task (in `window-tasks/`) that changes no files has a `reference.mjs` instead of `solution/`: a script that does the task in the window, without a model. Its programs are Windows Forms scripts for the PowerShell that comes with Windows. They write to the file in `APP_LOG`, and take what they show from `APP_SEED`, so that the answer is not in the source.

State everything the hidden tests check in the prompt. Tasks must work offline, without installs, on Windows, macOS and Linux.
