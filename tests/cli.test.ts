import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseCliArgs, parseMentions, terminalRows } from '../electron/cli';
import { findSlash, SLASH_COMMANDS } from '../shared/slashCommands';

describe('otto CLI arguments', () => {
  it('reads options and joins the rest into the prompt', () => {
    const a = parseCliArgs(['-p', '-m', 'qwen3:4b', '--stride', 'plan', 'fix', 'the', 'bug']);
    expect(a).toMatchObject({ print: true, model: 'qwen3:4b', stride: 'plan', prompt: 'fix the bug' });
  });
  it('handles resume with and without an id, and bad options', () => {
    expect(parseCliArgs(['-c']).resume).toBe(true);
    expect(parseCliArgs(['--resume', 'session-123']).resume).toBe('session-123');
    expect(parseCliArgs(['--resume', '-y']).resume).toBe(true);
    expect(parseCliArgs(['--stride', 'fast']).error).toContain('--stride');
    expect(parseCliArgs(['--nope']).error).toContain('Unknown option');
  });
});

describe('@mentions', () => {
  it('attaches files and images inside the folder, and reports missing paths', () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-cli-'));
    fs.writeFileSync(path.join(ws, 'a.ts'), 'export const a = 1;');
    fs.writeFileSync(path.join(ws, 'shot.png'), Buffer.from([137, 80, 78, 71]));
    const r = parseMentions('look at @a.ts and @shot.png, also @missing.ts and @someone', ws);
    expect(r.attachments.map((x) => x.name)).toEqual(['a.ts']);
    expect(r.attachments[0].content).toContain('export const a');
    expect(r.images.map((x) => x.mimeType)).toEqual(['image/png']);
    expect(r.missing).toEqual(['missing.ts']);
  });
});

describe('terminal erase math', () => {
  it('counts wrapped rows and ignores color codes', () => {
    expect(terminalRows('abc', 80)).toBe(1);
    expect(terminalRows('abc\n', 80)).toBe(2);
    expect(terminalRows(`${'x'.repeat(100)}\nend`, 80)).toBe(3);
    expect(terminalRows('\x1b[2mdim\x1b[0m', 80)).toBe(1);
  });
});

describe('slash commands in the CLI', () => {
  it('offers the chat commands but not the ones that need the app window', () => {
    expect(findSlash('/thinking off', 'cli')).toBeTruthy();
    expect(findSlash('/model', 'cli')).toBeTruthy();
    expect(findSlash('/spider laser', 'cli')).toBeNull();
    expect(findSlash('/settings', 'cli')).toBeNull();
    // Shared scope arrays must not leak 'cli' into the app-only commands.
    expect(SLASH_COMMANDS.find((c) => c.name === 'spider')!.scopes).not.toContain('cli');
    expect(SLASH_COMMANDS.find((c) => c.name === 'spider')!.scopes).toContain('chat');
  });
});
