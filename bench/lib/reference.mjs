/** Carries out a task's reference.mjs: `node reference.mjs <file>`, in the task's folder. */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { openApp } from './drive.mjs';

const { default: solve } = await import(pathToFileURL(path.resolve(process.argv[2])));
const app = await openApp(process.cwd());
try {
  await solve(app);
  // A slow PC may still be busy with the last step: wait until nothing more is recorded.
  const recorded = () => (fs.existsSync(process.env.APP_LOG) ? fs.statSync(process.env.APP_LOG).size : 0);
  let size = recorded();
  for (let same = 0, left = 40; left > 0 && (size === 0 || same < 5); left--) {
    await new Promise((r) => setTimeout(r, 200));
    same = recorded() === size ? same + 1 : 0;
    size = recorded();
  }
} finally {
  await app.close();
}
