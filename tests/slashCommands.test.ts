import { describe, expect, it } from 'vitest';
import { findSlash, parseAutoCompactArg, parseSlash, slashHelpText, slashSuggestions, SLASH_COMMANDS } from '../shared/slashCommands';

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
});
