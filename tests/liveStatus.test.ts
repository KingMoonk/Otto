import { describe, expect, it } from 'vitest';
import { describeToolStatus, formatElapsed, quietHint, shortModelName } from '../shared/liveStatus';

describe('live status in plain words', () => {
  it('shortens long model ids', () => {
    expect(shortModelName('hf.co/Jackrong/Qwen3.5-9B-Claude-4.6-Opus-Reasoning-Distilled-GGUF:Q4_K_M')).toBe('Qwen3.5-9B-Claude-4.6-Opus-Reasoning-Distilled');
    expect(shortModelName('qwen3.5:9b')).toBe('qwen3.5:9b');
  });

  it('says what a tool is doing', () => {
    expect(describeToolStatus('write_file', { path: 'src/tip.js' })).toBe('Writing tip.js');
    expect(describeToolStatus('run_shell', { command: 'node test_tip.mjs' })).toBe('Running `node test_tip.mjs`');
    expect(describeToolStatus('wait_for_ottobots')).toBe('Waiting for the Ottobots to report back');
    expect(describeToolStatus('some_new_tool')).toBe('Running some new tool');
  });

  it('explains long silences, and formats time', () => {
    expect(quietHint(5, false)).toBe('');
    expect(quietHint(30, false)).toMatch(/reading the conversation/);
    expect(quietHint(200, false)).toMatch(/retries on its own/);
    expect(quietHint(30, true)).toBe('');
    expect(formatElapsed(42)).toBe('42s');
    expect(formatElapsed(125)).toBe('2m 05s');
  });
});
