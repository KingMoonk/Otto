import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Otto's own window code, without a model: used by reference solutions and hidden tests. */
const require = createRequire(import.meta.url);
const load = (file) => require(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'dist-electron', 'electron', file));

export async function openApp(dir, command = 'powershell -NoProfile -ExecutionPolicy Bypass -File app.ps1') {
  const { ProcessManager, pickWindow } = load('processManager.js');
  const { readControls } = load('windowControls.js');
  const { parseInputActions, resolveNumbers, sendWindowInput } = load('windowInput.js');
  const pm = new ProcessManager();
  const rec = pm.start(command, dir);
  const window = async (title = '') => {
    for (let i = 0; i < 60; i++) {
      const win = pickWindow(await pm.windowsOf(rec.id), title);
      if (win) return win;
      if (rec.exitCode !== null) throw new Error(`the program ended (${rec.exitCode}): ${rec.output}`);
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(`no window ${title ? `called "${title}"` : ''} opened: ${rec.output}`);
  };
  const app = {
    async controls(title) {
      const win = await window(title);
      return readControls(win.pid, win.hwnd);
    },
    /** Every step must arrive. */
    async use(actions, title) {
      const win = await window(title);
      const { actions: steps, problems } = parseInputActions(actions);
      const unknown = resolveNumbers(steps, []);
      if (problems.length || unknown) throw new Error(problems.join('; ') || unknown.problem);
      const sent = await sendWindowInput(win.pid, steps, win.hwnd);
      if (!sent.ok || sent.done < steps.length) throw new Error(`after ${sent.done} of ${steps.length} steps: ${sent.why}\n${rec.output}`);
      await new Promise((r) => setTimeout(r, 300));
      return sent;
    },
    /** Repeats `check` until it stops throwing: a slow PC may still be busy with the last step. */
    async eventually(check, tries = 12) {
      for (let left = tries; ; left--) {
        try {
          return await check();
        } catch (err) {
          if (left === 0) throw err;
          await new Promise((r) => setTimeout(r, 250));
        }
      }
    },
    /** The first line the program recorded. It may not be there yet, or be locked while it is written. */
    firstRecord() {
      return app.eventually(() => JSON.parse(fs.readFileSync(process.env.APP_LOG, 'utf8').split('\n')[0]), 80);
    },
    async close() {
      pm.stopAll();
      await pm.settle(rec.id, 3000);
    },
  };
  await window();
  return app;
}
