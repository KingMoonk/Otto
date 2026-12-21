import { describe, expect, it } from 'vitest';
import { findSlash, parseAutoCompactArg, parseSlash, slashHelpText, slashSuggestions, SLASH_COMMANDS } from '../shared/slashCommands';
import { runSlash } from '../shared/slashRunner';

describe('slash command registry', () => {
  it('parses names, aliases and arguments', () => {
    expect(parseSlash('/compact keep the API notes')).toMatchObject({ name: 'compact', args: 'keep the API notes' });
    expect(findSlash('/think on', 'chat')?.def.name).toBe('thinking');
    expect(findSlash('/rewind', 'code')?.def.name).toBe('undo');
  });

  it('leaves unknown slashes and paths for the agent', () => {
    expect(findSlash('/usr/bin/python3 crashed', 'chat')).toBeNull();
    expect(findSlash('/frobnicate', 'chat')).toBeNull();
    // /new is a chat command, not a shell one
    expect(findSlash('/new', 'shell')).toBeNull();
  });

  it('suggests by prefix, scoped', () => {
    const names = slashSuggestions('/co', 'chat').map((c) => c.name);
    expect(names).toEqual(expect.arrayContaining(['compact', 'context']));
    expect(slashSuggestions('/compact now', 'chat')).toEqual([]);
  });

  it('has unique names and lists every command in help', () => {
    const all = SLASH_COMMANDS.flatMap((c) => [c.name, ...(c.aliases || [])]);
    expect(new Set(all).size).toBe(all.length);
    const help = slashHelpText('chat');
    for (const c of SLASH_COMMANDS.filter((x) => x.scopes.includes('chat'))) expect(help).toContain(`/${c.name}`);
  });

  it('parses /autocompact', () => {
    expect(parseAutoCompactArg('off')).toEqual({ enabled: false });
    expect(parseAutoCompactArg('40%')).toEqual({ enabled: true, percent: 40 });
    expect(parseAutoCompactArg('95').error).toBeTruthy();
  });

  it('reports active tools, guides, graph nodes, and KV prefix status in /context', async () => {
    const res = await runSlash('/context', {
      scope: 'chat',
      api: {} as never,
      config: null,
      updateConfig: async () => {},
      sessionId: 's1',
      messages: [],
      lastBudget: {
        system: 400,
        coreMemory: 120,
        repoMap: 0,
        activeFile: 0,
        retrievedMemory: 80,
        history: 200,
        tools: 300,
        total: 1100,
        maxBudget: 8192,
        compactedTurns: 0,
        activeToolCount: 3,
        deferredToolCount: 12,
        activeToolNames: ['read_file', 'edit_file', 'search_files'],
        deniedToolCount: 1,
        loadedGuides: ['AGENTS.md'],
        graphNodes: ['AgentRunner'],
        effectiveStride: 'sprint',
        kvCacheStablePrefix: true,
        repoMapSkippedForSmallModel: true,
      },
      memoryState: null,
      checkpoints: [],
      newChat: () => {},
      clearChat: () => {},
      stop: () => {},
      send: () => {},
      setViewMode: () => {},
      openSettings: () => {},
      restoreCheckpoint: async () => ({ ok: true, restoredPaths: [] }),
    });
    expect(res.handled).toBe(true);
    expect(res.output).toContain('Active: read_file, edit_file, search_files');
    expect(res.output).toContain('1 denied/hidden');
    expect(res.output).toContain('Guides: AGENTS.md');
    expect(res.output).toContain('Graph nodes: AgentRunner');
    expect(res.output).toContain('KV prefix cache: stable');
    expect(res.output).toContain('RepoMap skipped');
  });
});
