import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HooksEngine } from '../electron/hooksEngine';

function setup(projectHooks: object, userHooks?: object) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-hooks-'));
  const data = path.join(root, 'data');
  const ws = path.join(root, 'ws');
  fs.mkdirSync(path.join(ws, '.otto'), { recursive: true });
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(path.join(ws, '.otto', 'hooks.json'), JSON.stringify(projectHooks));
  if (userHooks) fs.writeFileSync(path.join(data, 'hooks.json'), JSON.stringify(userHooks));
  const engine = new HooksEngine(data);
  const src = engine.sources(ws).find((s) => s.scope === 'project')!;
  const trusted = { [path.resolve(src.file).toLowerCase()]: src.hash };
  return { engine, ws, trusted };
}

const node = (code: string) => `node -e "${code}"`;

describe('hooks', () => {
  it('does not run untrusted project hooks', async () => {
    const { engine, ws } = setup({ hooks: { PreToolUse: [{ command: node('process.exit(2)') }] } });
    expect(await engine.run('PreToolUse', { tool: 'write_file' }, ws)).toEqual({ context: undefined });
  });

  it('blocks on exit 2 with the stderr reason, honouring the matcher', async () => {
    const { engine, ws, trusted } = setup({
      hooks: { PreToolUse: [{ matcher: 'run_shell', command: node("console.error('no rm please');process.exit(2)") }] },
    });
    expect((await engine.run('PreToolUse', { tool: 'write_file' }, ws, trusted)).block).toBeUndefined();
    expect((await engine.run('PreToolUse', { tool: 'run_shell' }, ws, trusted)).block).toBe('no rm please');
  });

  it('passes stdout back as context and the event on stdin', async () => {
    const { engine, ws, trusted } = setup({
      hooks: {
        PostToolUse: [
          { command: node("let d='';process.stdin.on('data',c=>d+=c).on('end',()=>console.log('saw '+JSON.parse(d).tool+' '+process.env.OTTO_EVENT))") },
        ],
      },
    });
    const out = await engine.run('PostToolUse', { tool: 'edit_file', args: { path: 'a.ts' } }, ws, trusted);
    expect(out.context).toBe('saw edit_file PostToolUse');
  });

  it('stops trusting a project file once it changes', () => {
    const { engine, ws, trusted } = setup({ hooks: { Stop: [{ command: 'echo hi' }] } });
    expect(engine.has('Stop', ws, trusted)).toBe(true);
    fs.writeFileSync(path.join(ws, '.otto', 'hooks.json'), JSON.stringify({ hooks: { Stop: [{ command: 'echo changed' }] } }));
    expect(engine.has('Stop', ws, trusted)).toBe(false);
  });

  it('fails closed when a PreToolUse hook crashes, while PostToolUse errors stay non-blocking', async () => {
    const { engine, ws, trusted } = setup({
      hooks: {
        PreToolUse: [{ matcher: 'run_shell', command: node("console.error('hook crashed');process.exit(1)") }],
        PostToolUse: [{ matcher: 'edit_file', command: node("console.error('formatter failed');process.exit(1)") }],
      },
    });
    const pre = await engine.run('PreToolUse', { tool: 'run_shell' }, ws, trusted);
    expect(pre.block).toContain('fail-closed');
    expect(pre.block).toContain('hook crashed');
    const post = await engine.run('PostToolUse', { tool: 'edit_file' }, ws, trusted);
    expect(post.block).toBeUndefined();
  });
});
