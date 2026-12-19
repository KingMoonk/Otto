import { describe, expect, it } from 'vitest';
import { BUILTIN_TOOLS } from '../shared/defaults';
import { buildCompressedToolBundle } from '../electron/toolSchemaRouter';

const active = (userPrompt: string, numCtx = 8192) =>
  buildCompressedToolBundle({ allTools: BUILTIN_TOOLS, userPrompt, copilotMode: 'agent', numCtx }).activeTools.map((t) => t.name);

describe('tool routing ignores everyday coding words', () => {
  it.each([
    'add a sleep between retries in fetcher.py',
    'add a model field to the user schema',
    'fix the fire particle effect in the web page',
    'pause the game loop when the tab is hidden',
    'build a map of user ids to sessions',
    'inspect the context object and roll back on error',
  ])('%s', (prompt) => {
    const names = active(prompt);
    expect(names.some((n) => n.startsWith('windows_'))).toBe(false);
    expect(names.some((n) => n.startsWith('app_'))).toBe(false);
    expect(names).not.toContain('spider_choreograph');
    expect(names).not.toContain('map_geocode');
    expect(names).toContain('write_file');
  });

  it('still loads explicit requests', () => {
    expect(active('put my computer to sleep')).toContain('windows_power_control');
    expect(active('switch the model to qwen3:8b')).toContain('app_set_model');
    expect(active('make the spider do a backflip')).toContain('spider_choreograph');
  });

  it('leaves room for routed tools at 4k context', () => {
    expect(active('run the tests and show git diff', 4096).length).toBeGreaterThan(8);
  });
});

describe('risky shell commands', () => {
  it('match the always-ask list', async () => {
    const { RISKY_SHELL_PATTERNS } = await import('../electron/safety');
    const risky = (c: string) => RISKY_SHELL_PATTERNS.some((r) => r.re.test(c));
    for (const c of ['git push --force origin main', 'git push -f', 'git reset --hard HEAD~1', 'git clean -fdx', 'rm -rf build', 'Remove-Item dist -Recurse -Force', 'npm publish']) {
      expect(risky(c)).toBe(true);
    }
    for (const c of ['git push origin main', 'git status', 'rm notes.txt', 'npm run build', 'git checkout -b feature']) {
      expect(risky(c)).toBe(false);
    }
  });
});
