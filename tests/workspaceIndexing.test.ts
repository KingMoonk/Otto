import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CodebaseIndexEngine } from '../electron/codebaseIndex';
import { GraphifyEngine } from '../electron/graphify';
import { listWorkspaceFiles } from '../electron/listFiles';
import { AppStore } from '../electron/store';
import { watchWorkspace, type WorkspaceChanges, type WorkspaceWatcher } from '../electron/workspaceWatcher';
import { runInPieces } from '../electron/yielding';

let base: string;
let ws: string;
const at = (...p: string[]) => path.join(ws, ...p);
const write = (rel: string, text: string) => {
  fs.mkdirSync(path.dirname(at(rel)), { recursive: true });
  fs.writeFileSync(at(rel), text);
};
beforeEach(() => {
  base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'otto-index-')));
  ws = path.join(base, 'project');
  write('src/a.ts', "import { helperB } from './b';\nexport function useAlpha() { return helperB(); }\n");
  write('src/b.ts', 'export function helperB() { return 1; }\n');
  write('docs/guide.md', '# Guide to alpha\n\nHow to use it.\n');
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe('reading a project in the background', () => {
  it('gives the same index as reading it in one go', async () => {
    const [inOneGo, background] = [new CodebaseIndexEngine(), new CodebaseIndexEngine()];
    const a = inOneGo.indexWorkspace(ws);
    const b = await background.indexWorkspaceInBackground(ws);
    expect(a.totalFiles).toBe(3);
    expect({ ...b, indexedAt: 0 }).toEqual({ ...a, indexedAt: 0 });
    expect(background.buildRepoMap({ focusQuery: 'alpha' }).text).toBe(inOneGo.buildRepoMap({ focusQuery: 'alpha' }).text);
  });

  it('gives the same graph, and keeps a memory added meanwhile', async () => {
    const [one, two] = ['s1', 's2'].map((d) => new GraphifyEngine(new AppStore(path.join(base, d))));
    const a = one.indexWorkspace(ws);
    const running = two.indexWorkspaceInBackground(ws);
    const { node } = two.addMemoryNode({ label: 'Likes tabs', summary: 'x' });
    const b = await running;
    expect(b!.nodes.map((n) => n.id).filter((id) => id !== node.id).sort()).toEqual(a.nodes.map((n) => n.id).filter((id) => !id.startsWith('mem:')).sort());
    expect(b!.nodes.map((n) => n.id)).toContain(node.id);
    expect(two.getGraph().nodes.map((n) => n.id)).toContain(node.id);
  });

  it('includes a file that changed while the project was being read', async () => {
    const index = new CodebaseIndexEngine();
    const running = index.indexWorkspaceInBackground(ws);
    write('src/late.ts', 'export function arrivedLate() {}\n');
    await index.applyChanges([at('src', 'late.ts')]);
    await running;
    expect(index.buildRepoMap({ focusQuery: 'late' }).text).toContain('arrivedLate');
  });

  it('never answers from the previous project, and the last project opened wins', async () => {
    const other = path.join(base, 'other');
    fs.mkdirSync(other);
    fs.writeFileSync(path.join(other, 'z.ts'), 'export function onlyInOther() {}\n');
    const index = new CodebaseIndexEngine();
    index.indexWorkspace(ws);
    const first = index.indexWorkspaceInBackground(other);
    expect(index.buildRepoMap({}).text).not.toContain('useAlpha');
    const back = index.indexWorkspaceInBackground(ws);
    await index.ready();
    expect(index.buildRepoMap({}).text).toContain('useAlpha');
    await Promise.all([first, back]);
    expect(index.getStats()).toMatchObject({ workspacePath: ws, totalFiles: 3 });
  });

  it('takes out a deleted folder and links to it', async () => {
    const index = new CodebaseIndexEngine();
    index.indexWorkspace(ws);
    fs.rmSync(at('src'), { recursive: true });
    expect((await index.applyChanges([at('src')]))?.totalFiles).toBe(1);
    expect(await index.applyChanges([at('src'), at('nothing.bin')])).toBeNull();
  });

  it('lets other work run in between', async () => {
    let served = 0;
    const timer = setInterval(() => served++, 1);
    const done = await runInPieces((function* () {
      const end = performance.now() + 150;
      while (performance.now() < end) yield;
      return 'done';
    })());
    clearInterval(timer);
    expect(done).toBe('done');
    expect(served).toBeGreaterThan(3);
  });
});

it('lists files with folders first, down to the wanted depth, without packages', async () => {
  write('readme.md', 'x');
  write('node_modules/x/index.js', 'x');
  write('src/deep/er/c.ts', 'x');
  const list = await listWorkspaceFiles(ws, ws, 1);
  expect(list.map((f) => f.name)).toEqual(['docs', 'src', 'readme.md']);
  expect(list[1].children?.map((f) => f.relativePath)).toEqual(['src/deep', 'src/a.ts', 'src/b.ts']);
  expect(list[1].children?.[0].children).toBeUndefined();
  expect(await listWorkspaceFiles(at('gone'), ws, 3)).toEqual([]);
});

describe('watching a project', () => {
  let watcher: WorkspaceWatcher;
  let seen: WorkspaceChanges[];
  const start = async () => {
    seen = [];
    watcher = watchWorkspace(ws, (c) => seen.push(c));
    // macOS and Linux need a moment, and macOS still reports what happened just before.
    await new Promise((r) => setTimeout(r, process.platform === 'win32' ? 50 : 1000));
    seen.length = 0;
  };
  afterEach(() => watcher.close());
  const files = () => seen.flatMap((c) => c.files);
  const removed = () => seen.flatMap((c) => c.removed);
  const soon = { timeout: 8000 };

  it('reports changed, new and deleted files, once each', async () => {
    await start();
    for (let i = 0; i < 5; i++) fs.appendFileSync(at('src', 'a.ts'), '// more\n');
    await expect.poll(files, soon).toEqual([at('src', 'a.ts')]);
    write('deep/er/new.ts', 'x');
    await expect.poll(files, soon).toContain(at('deep', 'er', 'new.ts'));
    expect(seen.some((c) => c.tree)).toBe(true);
    fs.rmSync(at('src', 'b.ts'));
    await expect.poll(removed, soon).toEqual([at('src', 'b.ts')]);
  }, 30_000);

  it('follows a folder that is moved in, and out again', async () => {
    fs.mkdirSync(path.join(base, 'lib', 'sub'), { recursive: true });
    fs.writeFileSync(path.join(base, 'lib', 'sub', 'c.ts'), 'x');
    await start();
    fs.renameSync(path.join(base, 'lib'), at('lib'));
    await expect.poll(files, soon).toContain(at('lib', 'sub', 'c.ts'));
    seen.length = 0;
    fs.renameSync(at('lib'), path.join(base, 'lib2'));
    await expect.poll(removed, soon).toContain(at('lib'));
  }, 30_000);

  it('stays quiet about build output and packages', async () => {
    await start();
    for (const d of ['node_modules/x', '.git', 'dist', '.godot/imported']) write(`${d}/f.js`, 'x');
    write('src/real.ts', 'x');
    await expect.poll(files, soon).toContain(at('src', 'real.ts'));
    await new Promise((r) => setTimeout(r, 500));
    expect(files()).toEqual([at('src', 'real.ts')]);
  }, 30_000);

  it('stops when the project folder is deleted, instead of spinning', async () => {
    await start();
    fs.rmSync(ws, { recursive: true, force: true, maxRetries: 5 });
    await new Promise((r) => setTimeout(r, 600));
    const before = process.cpuUsage();
    await new Promise((r) => setTimeout(r, 500));
    const used = process.cpuUsage(before);
    expect((used.user + used.system) / 1000).toBeLessThan(250);
    expect(fs.existsSync(ws)).toBe(false);
  }, 30_000);
});
