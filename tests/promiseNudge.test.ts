import { describe, expect, it } from 'vitest';
import { buildPromiseNudge, endsNamingOwnTool, endsWithUnkeptPromise } from '../electron/promiseNudge';

describe('endsWithUnkeptPromise', () => {
  it('catches a preamble that never acted', () => {
    expect(
      endsWithUnkeptPromise(
        "I'll build a falling sand simulation with the requested features. Let me create the program, set up the environment, and launch it for verification."
      )
    ).toBe(true);
    expect(endsWithUnkeptPromise('Files are written. Now I will launch it:')).toBe(true);
  });
  it('leaves real answers and questions alone', () => {
    expect(endsWithUnkeptPromise('The app launched and the window looks right. I closed it.')).toBe(false);
    expect(endsWithUnkeptPromise('Should I use pygame or tkinter?')).toBe(false);
    expect(endsWithUnkeptPromise('Done. Let me know if you want more materials.')).toBe(false);
    expect(endsWithUnkeptPromise('Done. If you like, I can add fire next.')).toBe(false);
    expect(endsWithUnkeptPromise('')).toBe(false);
  });
  it('names the tools in the nudge', () => {
    expect(buildPromiseNudge(['write_file', 'run_shell'])).toContain('write_file, run_shell');
  });
});

import { nextLaunchState, relaunchExample } from '../electron/promiseNudge';
describe('nextLaunchState', () => {
  it('follows crashes, relaunches and stops', () => {
    let s = nextLaunchState('none', 'start_process', 'Process p1 (pid 4): EXITED with code 1 after 10s');
    expect(s).toBe('crashed');
    s = nextLaunchState(s, 'edit_file', 'ok');
    expect(s).toBe('crashed');
    s = nextLaunchState(s, 'start_process', 'Process p2 (pid 9): running for 6s');
    expect(s).toBe('running');
    expect(nextLaunchState(s, 'stop_process', 'Stopped p2')).toBe('stopped');
    expect(nextLaunchState('crashed', 'stop_process', 'Stopped')).toBe('crashed');
  });
  it('treats "I need to restart" as unfinished', () => {
    expect(endsWithUnkeptPromise('Fixed it. Now I need to start the process again to verify it works.')).toBe(true);
  });
});

import { looksLikeLostToolCall } from '../electron/promiseNudge';
describe('looksLikeLostToolCall', () => {
  it('flags long silent generations only', () => {
    expect(looksLikeLostToolCall({ content: '', thinking: 'x'.repeat(800), toolCalls: [], evalCount: 3500 })).toBe(true);
    expect(looksLikeLostToolCall({ content: '', thinking: 'x'.repeat(800), toolCalls: [], evalCount: 200 })).toBe(false);
    expect(looksLikeLostToolCall({ content: 'Let me write it.', thinking: 'x'.repeat(250), toolCalls: [], evalCount: 2866 })).toBe(true);
    expect(looksLikeLostToolCall({ content: 'x'.repeat(3000), thinking: '', toolCalls: [], evalCount: 900 })).toBe(false);
    expect(looksLikeLostToolCall({ content: '', thinking: '', toolCalls: [{}], evalCount: 3500 })).toBe(false);
  });
});

import { closeUnbalancedJson, extractFallbackToolCallsRobust } from '../electron/toolCallRepair';
describe('dropped tool call repair', () => {
  it('closes a write_file call missing its last brace', () => {
    const raw =
      '<tool_call>\n{"name": "write_file", "arguments": {"path": "a.py", "content": "print(\\"hi\\")\\n", "description": "x"}\n</tool_call>';
    const calls = extractFallbackToolCallsRobust(raw, new Set(['write_file']));
    expect(calls).toHaveLength(1);
    expect(calls[0].arguments.content).toBe('print("hi")\n');
  });
  it('recovers a call cut off before its closing tag', () => {
    const raw = 'Writing it.\n<tool_call>\n{"name": "write_file", "arguments": {"path": "b.py", "content": "x = 1\\n"';
    const calls = extractFallbackToolCallsRobust(raw, new Set(['write_file']));
    expect(calls[0]?.arguments.path).toBe('b.py');
  });
  it('balances brackets outside strings only', () => {
    expect(closeUnbalancedJson('{"a": "}{", "b": [1')).toBe('{"a": "}{", "b": [1]}');
  });
});

import { salvageToolCalls } from '../electron/toolCallRepair';
describe('salvageToolCalls', () => {
  const spec = [{ name: 'write_file', params: ['path', 'content'], required: ['path', 'content'] }];
  it('handles Python triple quotes with half-escaped content', () => {
    const raw = [
      '<tool_call>',
      '{"name": "write_file", "arguments": {"path": "a.py", "content": """',
      'NAMES = {1: \\"Sand\\"}',
      'def main():\\n    print(\\"hi\\")\\n\\nmain()\\n"""}}',
      '</tool_call>',
    ].join('\n');
    const [call] = salvageToolCalls(raw, spec);
    expect(call.arguments.path).toBe('a.py');
    expect(call.arguments.content).toBe('NAMES = {1: "Sand"}\ndef main():\n    print("hi")\n\nmain()\n');
  });
  it('handles a stray </arguments> closer and unescaped inner quotes', () => {
    const raw = '<tool_call>\n{"name": "write_file", "arguments": {"path": "b.py", "content": "x = "a"\\nprint(x)\\n"}</arguments>}\n</tool_call>';
    const [call] = salvageToolCalls(raw, spec);
    expect(call.arguments.content).toBe('x = "a"\nprint(x)\n');
  });
  it('skips calls missing required params', () => {
    expect(salvageToolCalls('<tool_call>{"name": "write_file", "arguments": {"path": "c.py"}}', spec)).toEqual([]);
  });
});

import { asksPermissionToProceed, isDirectBuildRequest } from '../electron/promiseNudge';
describe('permission-to-proceed', () => {
  it('spots asking leave for what was asked', () => {
    expect(asksPermissionToProceed('Plan:\n1. venv\n2. code\n\nWould you like me to proceed with creating the environment and code now?')).toBe(true);
    expect(asksPermissionToProceed('Shall I go ahead and build it?')).toBe(true);
    expect(asksPermissionToProceed('Do you want pygame or tkinter?')).toBe(false);
    expect(asksPermissionToProceed('Done. The window opened.')).toBe(false);
  });
  it('knows a direct request from a question', () => {
    expect(isDirectBuildRequest('Build an interactive physics sandbox in Python')).toBe(true);
    expect(isDirectBuildRequest('How should I build a physics sandbox?')).toBe(false);
  });
});

describe('stop_process on a program that already died', () => {
  it('counts a non-zero exit as a crash', () => {
    expect(nextLaunchState('running', 'stop_process', 'p1 had already exited (code 1).')).toBe('crashed');
    expect(nextLaunchState('running', 'stop_process', 'p1 had already exited (code 0).')).toBe('exited');
    expect(nextLaunchState('running', 'stop_process', 'Stopped p1 (npm start).')).toBe('stopped');
  });
});

describe('relaunchExample', () => {
  it('names the last launch command when the model keeps promising a restart', () => {
    expect(relaunchExample('Let me restart the app and see if it works now.', 'npm start')).toBe('start_process {"command": "npm start"}');
    expect(relaunchExample('Let me read the file first.', 'npm start')).toBeUndefined();
    expect(relaunchExample('Let me restart the app.', null)).toBeUndefined();
  });
});

describe('dangling step headings', () => {
  it('catches a plan that stops at "Step 1:" with no tool call', () => {
    const s = `Let me start with these actions.\n\nI'll execute this multi-step task systematically.\n\n**Step 1: Create the "build" message board**\n\n`;
    expect(endsWithUnkeptPromise(s)).toBe(true);
  });
  it('leaves a finished answer with a heading alone', () => {
    expect(endsWithUnkeptPromise('The board has two posts.\n\n**Summary**')).toBe(false);
  });
});

describe('endsNamingOwnTool', () => {
  it('catches a reply whose last words name its own next tool call', () => {
    expect(endsNamingOwnTool("I should wait for Tess's actual results by calling wait_for_ottobots to see what it reported.", ['wait_for_ottobots', 'read_file'])).toBe(true);
  });
  it('ignores tools it does not have and plain answers', () => {
    expect(endsNamingOwnTool('The file prints blocks ok.', ['read_file'])).toBe(false);
    expect(endsNamingOwnTool('You could call some_other_tool later.', ['read_file'])).toBe(false);
  });
});

describe('isHeadingOnly', () => {
  it('flags a bare title as an empty answer', async () => {
    const { isHeadingOnly } = await import('../electron/promiseNudge');
    expect(isHeadingOnly('## Posting Rust Fact to #build 🦀')).toBe(true);
    expect(isHeadingOnly('**Step 1: Read the board**')).toBe(true);
    expect(isHeadingOnly('## Rust fact\n\nRust was started by Graydon Hoare in 2006.')).toBe(false);
    expect(isHeadingOnly('Rust was started in 2006.')).toBe(false);
  });
});

describe('announced action with a colon', () => {
  it('counts "Now spawning Pip:" as an unkept promise', () => {
    expect(endsWithUnkeptPromise('**Current Ottobots:** 0\n\nNow spawning Pip in the background:')).toBe(true);
    expect(endsWithUnkeptPromise('Sending the message to Pip:')).toBe(true);
    expect(endsWithUnkeptPromise('Here is what Pip replied:\n\nPONG')).toBe(false);
  });
});

describe('memory & conversational confirmations do not false-trigger promise nudges', () => {
  it('allows future-preference commitments and completed memory confirmations', () => {
    expect(
      endsWithUnkeptPromise(
        "Got it! I've saved your preference. From now on, I'll open the YouTube home page whenever you ask me to open YouTube."
      )
    ).toBe(false);
    expect(endsWithUnkeptPromise("Saved! I'll remember to go straight to the YouTube homepage.")).toBe(false);
    expect(endsWithUnkeptPromise("I've updated your preferences and will keep that in mind going forward.")).toBe(false);
    expect(endsWithUnkeptPromise("I've saved that to your memory. Let me summarize: open YouTube homepage.")).toBe(false);
  });

  it('ignores past-tense reporting of a tool already used', () => {
    expect(
      endsNamingOwnTool("I've saved your YouTube preference to core memory using memory_update_core.", [
        'memory_update_core',
        'read_file',
      ])
    ).toBe(false);
    expect(endsNamingOwnTool('I verified the suite by running run_tests and all checks passed.', ['run_tests'])).toBe(false);
  });

  it('gives an escape hatch when tools already succeeded in the turn', () => {
    const nudge = buildPromiseNudge(['memory_update_core'], undefined, true);
    expect(nudge).toContain('do NOT call another tool');
  });
});
