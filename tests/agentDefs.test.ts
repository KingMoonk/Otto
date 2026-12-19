import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseAgentDef, loadAgentDefs } from '../electron/agentDefs';

describe('agent definition files', () => {
  it('parses frontmatter and body', () => {
    const d = parseAgentDef(
      '---\nname: Test Runner\ndescription: Runs tests\ntools: [read_file, "run_shell"]\nmode: guide\nmaxSteps: 50 # capped\n---\nRun the tests.\n',
      'x.md',
      'project',
    )!;
    expect(d.name).toBe('test-runner');
    expect(d.tools).toEqual(['read_file', 'run_shell']);
    expect(d.mode).toBe('guide');
    expect(d.maxSteps).toBe(20);
    expect(d.prompt).toBe('Run the tests.');
  });

  it('falls back to the file name with no frontmatter', () => {
    const d = parseAgentDef('Review the UI.', '/a/ui-reviewer.md', 'user')!;
    expect(d.name).toBe('ui-reviewer');
    expect(d.description).toBe('Review the UI.');
    expect(d.tools).toEqual([]);
  });

  it('project definitions win over personal ones', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-agents-'));
    const ws = path.join(root, 'ws');
    const data = path.join(root, 'data');
    fs.mkdirSync(path.join(ws, '.otto', 'agents'), { recursive: true });
    fs.mkdirSync(path.join(data, 'agents'), { recursive: true });
    fs.writeFileSync(path.join(data, 'agents', 'helper.md'), '---\ndescription: mine\n---\nA');
    fs.writeFileSync(path.join(data, 'agents', 'other.md'), 'B');
    fs.writeFileSync(path.join(ws, '.otto', 'agents', 'helper.md'), '---\ndescription: project\n---\nC');
    const defs = loadAgentDefs(ws, data);
    expect(defs.map((d) => d.name)).toEqual(['helper', 'other']);
    expect(defs[0].description).toBe('project');
    expect(defs[0].scope).toBe('project');
    fs.rmSync(root, { recursive: true, force: true });
  });
});
