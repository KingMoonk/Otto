/** Carries out a task's reference.mjs: `node reference.mjs <file>`, in the task's folder. */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { openApp } from './drive.mjs';

const { default: solve } = await import(pathToFileURL(path.resolve(process.argv[2])));
const app = await openApp(process.cwd());
try {
  await solve(app);
} finally {
  await app.close();
}
