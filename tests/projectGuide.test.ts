import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildNestedGuides, buildRootGuide } from '../electron/projectGuide';

describe('project guides', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-guide-'));
  fs.writeFileSync(path.join(ws, 'AGENTS.md'), '# Project\n\nRun `npm test` before finishing.\n<!-- hidden -->\n- Use tabs\n');
  fs.mkdirSync(path.join(ws, 'server', 'api'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'server', 'AGENTS.md'), 'Server code uses Fastify.');

  it('includes the whole root guide, not just bullets', () => {
    const g = buildRootGuide(ws, 800);
    expect(g.text).toContain('Run `npm test` before finishing.');
    expect(g.text).toContain('- Use tabs');
    expect(g.text).not.toContain('hidden');
  });

  it('prefers OTTO.md over AGENTS.md', () => {
    fs.writeFileSync(path.join(ws, 'OTTO.md'), 'Otto-specific notes.');
    expect(buildRootGuide(ws, 800).text).toContain('Otto-specific notes.');
    fs.rmSync(path.join(ws, 'OTTO.md'));
  });

  it('adds folder guides on the way to the active file only', () => {
    expect(buildNestedGuides(ws, 'server/api/routes.ts', 400).text).toContain('Fastify');
    expect(buildNestedGuides(ws, 'client/app.ts', 400).text).toBe('');
  });

  it('truncates long guides', () => {
    const big = path.join(ws, 'big');
    fs.mkdirSync(big);
    fs.writeFileSync(path.join(big, 'AGENTS.md'), 'rule line here\n'.repeat(2000));
    expect(buildNestedGuides(ws, 'big/x.ts', 200).text).toContain('guide truncated');
  });
});
