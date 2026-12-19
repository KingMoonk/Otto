import fs from 'node:fs';
import path from 'node:path';
import type { AgentConfig } from '../shared/types';
import { loadAgentDefs } from './agentDefs';
import type { HooksEngine } from './hooksEngine';
import type { AppStore } from './store';

export type MainSlashResult = { handled: boolean; output: string; action?: string; payload?: Record<string, unknown> };

/**
 * `/agents` and `/hooks`, shared by the app (chat, code, shell panel) and the terminal CLI.
 * Returns null when the input is neither command.
 */
export function createMainSlash(deps: {
  store: AppStore;
  hooksEngine: HooksEngine;
  onConfigChanged?: (cfg: AgentConfig) => void;
  /** The workspace to use (the CLI runs in its own folder); default: the app's. */
  workspace?: () => string;
}): { agents: (input: string) => MainSlashResult | null; hooks: (input: string) => MainSlashResult | null } {
  const { store, hooksEngine } = deps;
  const broadcast = (_channel: 'sync:config', cfg: AgentConfig) => deps.onConfigChanged?.(cfg);
  /** `/agents`: list Ottobot definition files. */
  function handleAgentsSlash(input: string): { handled: boolean; output: string; action?: string; payload?: Record<string, unknown> } | null {
    if (!/^\/agents\b/i.test(input.trim())) return null;
    const cfg = store.getConfig();
    const defs = loadAgentDefs((deps.workspace?.() ?? cfg.workspacePath), store.dataDir);
    const where = `Project: ${path.join((deps.workspace?.() ?? cfg.workspacePath) || '<workspace>', '.otto', 'agents')}\\<name>.md   Yours: ${path.join(store.dataDir, 'agents')}\\<name>.md`;
    if (defs.length === 0) {
      return {
        handled: true,
        output: `No agent definitions yet.\n${where}\n\nExample file:\n---\nname: test-runner\ndescription: Runs the tests and reports failures\ntools: read_file, search_files, run_shell, run_tests\nmode: agent\nmaxSteps: 8\n---\nRun the test suite. Report only failures, each with file:line.`,
      };
    }
    return {
      handled: true,
      output: [
        ...defs.map((d) => `${d.name} (${d.scope})${d.model ? ` [${d.model}]` : ''}: ${d.description}${d.tools.length ? `\n    tools: ${d.tools.join(', ')}` : ''}`),
        '',
        where,
        'Ask Otto to "use the <name> agent", or it picks one when the task fits.',
      ].join('\n'),
    };
  }

  /** `/hooks [list|trust|untrust|init]`: show, trust or scaffold this project's hook file. */
  function handleHooksSlash(input: string): { handled: boolean; output: string; action?: string; payload?: Record<string, unknown> } | null {
    const m = input.trim().match(/^\/hooks(?:\s+(\w+))?/i);
    if (!m) return null;
    const sub = (m[1] || 'list').toLowerCase();
    const cfg = store.getConfig();
    const ws = (deps.workspace?.() ?? cfg.workspacePath);
    const trusted = { ...(cfg.trustedHooks || {}) };
    const projectFile = hooksEngine.projectFile(ws);
    const key = path.resolve(projectFile).toLowerCase();
    if (sub === 'init') {
      if (fs.existsSync(projectFile)) return { handled: true, output: `${projectFile} already exists.` };
      fs.mkdirSync(path.dirname(projectFile), { recursive: true });
      fs.writeFileSync(
        projectFile,
        JSON.stringify(
          {
            hooks: {
              PostToolUse: [],
              PreToolUse: [],
              UserPromptSubmit: [],
              Stop: [],
            },
            examples: {
              PostToolUse: [{ matcher: 'write_file|edit_file', command: 'npx prettier --write "$OTTO_FILE"' }],
              Stop: [{ command: 'npm test --silent', timeout: 120 }],
              PreToolUse: [{ matcher: 'run_shell', command: 'node .otto/check-shell.js' }],
            },
          },
          null,
          2
        ) + '\n'
      );
      return { handled: true, output: `Created ${projectFile}. Move entries from "examples" into "hooks", then run /hooks trust.` };
    }
    const sources = hooksEngine.sources(ws, trusted);
    const proj = sources.find((s) => s.scope === 'project');
    if (sub === 'trust') {
      if (!proj) return { handled: true, output: `No project hooks at ${projectFile}. /hooks init creates one.` };
      if (proj.error) return { handled: true, output: proj.error };
      trusted[key] = proj.hash;
      const next = store.saveConfig({ ...cfg, trustedHooks: trusted });
      broadcast('sync:config', next);
      return { handled: true, output: `Trusted ${projectFile}. If the file changes, Otto stops running it until you trust it again.` };
    }
    if (sub === 'untrust') {
      delete trusted[key];
      const next = store.saveConfig({ ...cfg, trustedHooks: trusted });
      broadcast('sync:config', next);
      return { handled: true, output: `Project hooks in ${projectFile} will not run.` };
    }
    if (sources.length === 0) {
      return {
        handled: true,
        output: `No hooks yet. Your own hooks go in ${hooksEngine.userFile()}, project hooks in ${projectFile} (/hooks init makes a starter file).`,
      };
    }
    const lines: string[] = [];
    for (const s of sources) {
      lines.push(`${s.scope === 'user' ? 'Your hooks' : 'Project hooks'}: ${s.file}${s.scope === 'project' ? (s.trusted ? ' (trusted)' : ' (NOT trusted: run /hooks trust to enable)') : ''}`);
      if (s.error) lines.push(`  ${s.error}`);
      for (const [ev, list] of Object.entries(s.hooks)) {
        for (const h of list || []) lines.push(`  ${ev}${h.matcher ? ` [${h.matcher}]` : ''}: ${h.command}`);
      }
    }
    return { handled: true, output: lines.join('\n') };
  }

  return { agents: handleAgentsSlash, hooks: handleHooksSlash };
}
