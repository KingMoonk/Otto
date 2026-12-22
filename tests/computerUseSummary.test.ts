import { describe, expect, it } from 'vitest';
import { isComputerUseTool, parseComputerUseResult } from '../src/lib/computerUseSummary';
import { toolFamily, toolSubject } from '../shared/agentChain';

describe('computerUseSummary parser', () => {
  it('parses partial interact_process stops, NOT done steps, and numbered UIA controls', () => {
    const raw = [
      'Sent 1 of 3 action(s) to "Mini Electron Fill Test", then stopped: text box "ReadOnly" is read-only.',
      'NOT done: "fill #2 (ReadOnly) nope", "click #3". Look at the screenshot, then send what is still needed.',
      'Process p1 (pid 1234): running for 5s',
      'Command: electron app',
      'Open windows: "Mini Electron Fill Test" (electron.exe)',
      'Output (last lines):',
      'NOTE_VAL:hello otto',
      'Controls in "Mini Electron Fill Test" (interact_process can click them by number, e.g. "click #1"):',
      '#1 text box "Note" = "hello otto" (focused)',
      '#2 text box "ReadOnly" = "fixed"',
      '#3 button "Increment"',
      '#4 button "Locked" (disabled, out of view, scrolled to when clicked)',
      'Texts: #5 "Status", #6 "Ready"',
      'Other text on the page: "Clicks: 0", "Heading Two"',
      '(12 more not listed)',
    ].join('\n');

    const res = parseComputerUseResult('interact_process', raw);
    expect(res).not.toBeNull();
    expect(res!.outcome).toBe('partial');
    expect(res!.stepsDone).toBe(1);
    expect(res!.stepsTotal).toBe(3);
    expect(res!.windowTitle).toBe('Mini Electron Fill Test');
    expect(res!.stopReason).toBe('text box "ReadOnly" is read-only');
    expect(res!.notDone).toEqual(['fill #2 (ReadOnly) nope', 'click #3']);
    expect(res!.badge).toEqual({ text: '1/3 · stopped', tone: 'amber' });
    expect(res!.processOutput).toBe('NOTE_VAL:hello otto');
    expect(res!.controls).toHaveLength(4);
    expect(res!.controls[0]).toEqual({
      num: 1,
      role: 'text box',
      name: 'Note',
      value: 'hello otto',
      states: ['focused'],
    });
    expect(res!.controls[3]).toEqual({
      num: 4,
      role: 'button',
      name: 'Locked',
      states: ['disabled', 'out of view'],
    });
    expect(res!.texts).toEqual([
      { num: 5, text: 'Status' },
      { num: 6, text: 'Ready' },
    ]);
    expect(res!.pageTexts).toEqual(['Clicks: 0', 'Heading Two']);
    expect(res!.moreControlsCount).toBe(12);
  });

  it('parses successful interact_process with new dialog and background input notice', () => {
    const raw = [
      'Sent 2 action(s) to "Editor".',
      'Windows did not allow bringing the window to the front, so the input was posted to it in the background. Some programs ignore that: no reaction does not prove a bug.',
      'A new window opened: "Save As" (shown in the screenshot). To use it, pass window="Save As".',
    ].join('\n');

    const res = parseComputerUseResult('interact_process', raw);
    expect(res).not.toBeNull();
    expect(res!.outcome).toBe('ok');
    expect(res!.badge).toEqual({ text: '2/2 steps', tone: 'emerald' });
    expect(res!.postedInBackground).toBe(true);
    expect(res!.newWindowOpened).toBe('Save As');
  });

  it('parses blocked interact_process and failed/succeeded take_screenshot', () => {
    const blocked = parseComputerUseResult('interact_process', 'Nothing was sent: no open window is called "Missing".');
    expect(blocked!.outcome).toBe('blocked');
    expect(blocked!.badge).toEqual({ text: 'not sent', tone: 'rose' });
    expect(blocked!.stopReason).toContain('no open window');

    const shotOk = parseComputerUseResult(
      'take_screenshot',
      'Captured screen 1 of 2 (screen=1 to 2 picks another), 1280x720 pixels, attached as an image.'
    );
    expect(shotOk!.outcome).toBe('ok');
    expect(shotOk!.screenshotDimensions).toBe('1280×720');
    expect(shotOk!.badge).toEqual({ text: '1280×720', tone: 'cyan' });

    const shotErr = parseComputerUseResult(
      'take_screenshot',
      'There is no screen 99: this PC has 1 (numbered from 1, left to right).'
    );
    expect(shotErr!.outcome).toBe('blocked');
    expect(shotErr!.badge).toEqual({ text: 'failed', tone: 'rose' });
  });

  it('recognizes JS page errors and exited processes in check_process', () => {
    const raw = [
      'Process p2 (pid 99): running for 2s',
      'Command: node server.js',
      'Output (last lines):',
      'Page console: Uncaught SyntaxError: Unexpected token export',
      "The page's JavaScript failed: Uncaught SyntaxError: Unexpected token export. Code after that error never ran.",
    ].join('\n');

    const res = parseComputerUseResult('check_process', raw);
    expect(res!.outcome).toBe('partial');
    expect(res!.pageError).toBe('Uncaught SyntaxError: Unexpected token export');
    expect(res!.badge).toEqual({ text: 'JS error', tone: 'amber' });
    expect(isComputerUseTool('read_file')).toBe(false);
    expect(parseComputerUseResult('read_file', 'hello')).toBeNull();
  });

  it('formats computer-use tool families and subjects cleanly in shared/agentChain', () => {
    expect(toolFamily('take_screenshot')).toBe('app');
    expect(toolSubject({ name: 'take_screenshot', arguments: { screen: 2 } })).toBe('screen 2');
    expect(toolSubject({ name: 'take_screenshot', arguments: {} })).toBe('screen');
    expect(
      toolSubject({
        name: 'interact_process',
        arguments: { id: 'p1', actions: ['click #1', 'fill #2 hello', 'key ctrl+s', 'wait 200'], window: 'Note' },
      })
    ).toBe('click #1 · fill #2 hello · key ctrl+s (+1) [Note]');
    expect(toolSubject({ name: 'check_process', arguments: { id: 'p1', window: 'App', screenshot: true } })).toBe(
      'p1 · "App" · screenshot'
    );
  });
});
