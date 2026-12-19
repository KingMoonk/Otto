import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HierarchicalMemoryEngine as MemoryEngine } from '../electron/memoryEngine';
import { createDefaultConfig } from '../shared/defaults';
import type { ChatMessage } from '../shared/types';
import type { OllamaClient } from '../electron/ollama';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-mem-'));
  const streamChat = vi.fn(async () => ({ content: '- summary bullet' }));
  const ollama = { streamChat, embed: vi.fn(async () => null) } as unknown as OllamaClient;
  const config = createDefaultConfig(path.join(dir, 'ws'));
  config.intelligence.embedModel = '';
  return { mem: new MemoryEngine(dir, ollama), config, streamChat };
}

const msgs = (n: number): ChatMessage[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `m${i}`,
    role: i % 2 ? 'assistant' : 'user',
    content: `message ${i} `.repeat(60),
    timestamp: i,
  })) as ChatMessage[];

describe('per-chat compaction', () => {
  it('summarizes once, then only new overflow, and keeps chats apart', async () => {
    const { mem, config, streamChat } = setup();
    const history = msgs(12);
    const first = await mem.compactHistoryIfNeeded({ config, history, historyTokenBudget: 300, sessionId: 'A' });
    expect(first.compactedNow).toBeGreaterThan(0);
    expect(streamChat).toHaveBeenCalledTimes(1);

    // Same history again: nothing new to summarize, so no model call.
    const again = await mem.compactHistoryIfNeeded({ config, history, historyTokenBudget: 300, sessionId: 'A' });
    expect(again.compactedNow).toBe(0);
    expect(streamChat).toHaveBeenCalledTimes(1);
    expect(again.keptMessages[0].id).toBe(first.keptMessages[0].id);

    expect(mem.formatCoreMemoryBlock(config.workspacePath, 'A').text).toContain('summary bullet');
    expect(mem.formatCoreMemoryBlock(config.workspacePath, 'B').text).not.toContain('summary bullet');
  });
});

describe('episodic recall', () => {
  it('needs a real topic match', async () => {
    const { mem, config } = setup();
    await mem.addEpisode(config, { title: 'Fixed login token refresh', summary: 'auth.ts refresh race', importance: 9 });
    expect((await mem.recallEpisodes(config, 'add a sleep in the index loop')).episodes).toHaveLength(0);
    expect((await mem.recallEpisodes(config, 'the login token expires too early')).episodes).toHaveLength(1);
  });
});
