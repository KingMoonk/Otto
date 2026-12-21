import { describe, it, expect } from 'vitest';
import { translateChainForPowerShell } from '../electron/shellManager';
import { cleanPowerShellErrors, shellFailureHint, computeSnippetEdit, widenPartialLineMatch, findGenerationLoop, newlyDuplicatedDefinitions, packageScriptWarning, pngSize } from '../electron/toolEngine';
import { formatEnvBlock, parsePyLauncher } from '../electron/envProbe';
import { describeProcess, looksLikeGuiLaunch, signatureChange, cleanProcessOutput } from '../electron/processManager';

describe('PowerShell 5.1 chains', () => {
  it('rewrites && and || outside quotes', () => {
    expect(translateChainForPowerShell('cd app && npm install')).toBe('cd app; if ($?) { npm install }');
    expect(translateChainForPowerShell('a || b')).toBe('a; if (-not $?) { b }');
    expect(translateChainForPowerShell('echo "x && y"')).toBe('echo "x && y"');
    expect(translateChainForPowerShell("python -c 'a && b' && echo ok")).toBe("python -c 'a && b'; if ($?) { echo ok }");
    expect(translateChainForPowerShell('plain; command')).toBe('plain; command');
  });
});

describe('shell failure hints', () => {
  it('points pip build failures at pygame-ce and older Pythons', () => {
    const h = shellFailureHint('pip install pygame', 1, 'ERROR: No matching distribution found for pygame', 120);
    expect(h).toContain('pygame-ce');
  });
  it('tells a timed-out GUI launch to use start_process', () => {
    expect(shellFailureHint('python game.py', 124, '', 120)).toContain('start_process');
    expect(shellFailureHint('pip install torch', 124, '', 120)).toContain('timeoutSec');
  });
  it('is quiet on success', () => {
    expect(shellFailureHint('echo hi', 0, 'hi', 120)).toBe('');
  });
  it('reads PowerShell CLIXML errors', () => {
    const raw = '#< CLIXML\r\n<Objs Version="1.1.0.1"><S S="Error">The token \'&amp;&amp;\' is not valid._x000D__x000A_</S></Objs>';
    expect(cleanPowerShellErrors(raw)).toBe("The token '&&' is not valid.");
  });
});

describe('environment block', () => {
  it('lists the py launcher versions and the venv recipe', () => {
    expect(parsePyLauncher(' -V:3.14 *  C:\\Python314\\python.exe\n -V:3.13   C:\\x\\python.exe')).toEqual(['3.14', '3.13']);
    const text = formatEnvBlock({ platform: 'win32', shell: 'Windows PowerShell 5.1', defaultPython: '3.14.5', otherPythons: ['3.13'], node: 'v24.1.0' }, { processTools: true });
    expect(text).toContain('py -3.13');
    expect(text).toContain('.venv\\Scripts\\python.exe -m pip install');
    expect(text).toContain('start_process');
  });
});

describe('describeProcess', () => {
  it('reports running programs with windows, and crashes with a fix-it note', () => {
    const base = { id: 'p1', pid: 5, command: 'python app.py', cwd: '.', startedAt: Date.now() - 3000, output: 'hello' };
    expect(describeProcess({ ...base, exitCode: null }, [{ pid: 5, processName: 'python', title: 'Sand' }])).toContain('"Sand"');
    const crashed = describeProcess({ ...base, exitCode: 1, output: 'Traceback...\nNameError: x' }, []);
    expect(crashed).toContain('EXITED with code 1');
    expect(crashed).toContain('NameError');
    expect(crashed).toContain('crashed');
  });
});

import { buildCompressedToolBundle } from '../electron/toolSchemaRouter';
import { BUILTIN_TOOLS } from '../shared/defaults';
describe('process tool companions', () => {
  it('loads stop/check/interact whenever start_process is offered', () => {
    const names = buildCompressedToolBundle({
      allTools: BUILTIN_TOOLS,
      userPrompt:
        'Build an interactive falling sand simulation in Python with a GUI window. Put it in this folder, set up a venv, install what it needs, then launch it, check that the window opens and looks right, and close it.',
      copilotMode: 'chat',
      numCtx: 32768,
    }).ollamaSchemas.map((s) => s.function.name);
    for (const n of ['start_process', 'check_process', 'interact_process', 'stop_process']) expect(names).toContain(n);
  });
});

import { terminalHintFor } from '../electron/shellManager';
describe('terminal tips', () => {
  it('suggests pygame-ce once when pygame fails to build', () => {
    const shown = new Set<string>();
    const out = 'Collecting pygame\n  Getting requirements to build wheel did not run successfully.\nERROR: Failed to build \'pygame\'';
    expect(terminalHintFor(out, shown)).toContain('pygame-ce');
    expect(terminalHintFor(out, shown)).toBeNull();
  });
  it('explains blocked scripts and missing python', () => {
    expect(terminalHintFor('File Activate.ps1 cannot be loaded because running scripts is disabled on this system.', new Set())).toContain('.venv');
    expect(terminalHintFor("python : The term 'python' is not recognized as the name of a cmdlet", new Set())).toContain('py ');
    expect(terminalHintFor('all good', new Set())).toBeNull();
  });
});

import { makeGlobMatcher } from '../electron/globMatch';
import { withScriptInterpreter } from '../electron/processManager';
describe('search glob', () => {
  it('accepts the shapes models send', () => {
    expect(makeGlobMatcher('*.py')('typing_tester.py')).toBe(true);
    expect(makeGlobMatcher('*.py')('src/a.py')).toBe(true);
    expect(makeGlobMatcher('**/*.ts')('electron/x.ts')).toBe(true);
    expect(makeGlobMatcher('.py')('a/b.py')).toBe(true);
    expect(makeGlobMatcher('py')('b.py')).toBe(true);
    expect(makeGlobMatcher('*.{ts,tsx}')('src/App.tsx')).toBe(true);
    expect(makeGlobMatcher('src/*.ts')('electron/x.ts')).toBe(false);
    expect(makeGlobMatcher('main.py')('pkg/main.py')).toBe(true);
    expect(makeGlobMatcher('*.py')('a.pyc')).toBe(false);
  });
});
describe('withScriptInterpreter', () => {
  it('runs bare scripts through python, preferring the venv', () => {
    expect(withScriptInterpreter('.\\app.py', 'C:\\p', () => false)).toBe('python app.py');
    expect(withScriptInterpreter('game.py --fast', 'C:\\p', () => false)).toBe('python game.py --fast');
    expect(withScriptInterpreter('app.py', 'C:\\p', (p) => p.includes('.venv'))).toMatch(/^& ".*\.venv.*python\.exe" app\.py$/);
    expect(withScriptInterpreter('python app.py', 'C:\\p', () => true)).toBe('python app.py');
    expect(withScriptInterpreter('npm start', 'C:\\p', () => true)).toBe('npm start');
  });
});

import { mapForeignRootedPath, checkLeadingCd } from '../electron/pathMapping';
describe('mapForeignRootedPath', () => {
  const ws = 'C:\\Users\\u\\proj\\balls4';
  it('maps imagined Linux paths into the workspace', () => {
    expect(mapForeignRootedPath('/home/user/scratchpad/e2e/balls4/src/app.py', ws)).toBe('C:\\Users\\u\\proj\\balls4\\src\\app.py');
    expect(mapForeignRootedPath('/src/main.py', ws)).toBe('C:\\Users\\u\\proj\\balls4\\src\\main.py');
    expect(mapForeignRootedPath('/home/user/game.py', ws)).toBe('C:\\Users\\u\\proj\\balls4\\game.py');
  });
  it('leaves real Windows paths alone', () => {
    expect(mapForeignRootedPath('C:\\x\\y.py', ws)).toBeNull();
    expect(mapForeignRootedPath('src/a.py', ws)).toBeNull();
    expect(mapForeignRootedPath('\\\\server\\share\\a.py', ws)).toBeNull();
  });
});

import { translateForPowerShell } from '../electron/shellManager';
describe('translateForPowerShell', () => {
  it('rewrites common bash-isms outside quotes', () => {
    expect(translateForPowerShell('ls -la "C:\\x y" 2>/dev/null || echo none')).toBe('Get-ChildItem -Force "C:\\x y" 2>$null; if (-not $?) { echo none }');
    expect(translateForPowerShell('mkdir -p src/a && cd src')).toBe('New-Item -ItemType Directory -Force -Path src/a; if ($?) { cd src }');
    expect(translateForPowerShell('.venv/bin/python -m pip install pygame')).toBe('.venv\\Scripts\\python.exe -m pip install pygame');
    expect(translateForPowerShell('source .venv/bin/activate && python3 app.py')).toBe('.venv\\Scripts\\Activate.ps1; if ($?) { python app.py }');
    expect(translateForPowerShell('echo "ls -la 2>/dev/null"')).toBe('echo "ls -la 2>/dev/null"');
  });
  it('adds the call operator to a quoted program path', () => {
    expect(translateForPowerShell('"C:\\p\\.venv\\Scripts\\python.exe" "C:\\p\\app.py"')).toBe('& "C:\\p\\.venv\\Scripts\\python.exe" "C:\\p\\app.py"');
    expect(translateForPowerShell('"hello"')).toBe('"hello"');
  });
  it('evaluates mixed && and || chains left-associatively and preserves escaped quotes', () => {
    const mixed = translateForPowerShell('cmd1 && cmd2 || fallback');
    expect(mixed).toContain('$__otto_ok = $?');
    expect(mixed).toContain('if ($__otto_ok) { cmd2; $__otto_ok = $? }');
    expect(mixed).toContain('if (-not $__otto_ok) { fallback; $__otto_ok = $? }');
    expect(translateForPowerShell('echo "a `"ls -la`" b"')).toBe('echo "a `"ls -la`" b"');
  });
});

import { cleanProcessOutput } from '../electron/processManager';
describe('process output cleanup', () => {
  it('drops CLIXML markup and keeps the error text', () => {
    const raw = '#< CLIXML\npygame-ce 2.5.8\n<Objs Version="1.1.0.1" xmlns="x"><S S="Error">boom_x000D__x000A_</S></Objs>';
    expect(cleanProcessOutput(raw)).toBe('pygame-ce 2.5.8\nboom\n');
  });
  it('translates cmd-style dir flags', () => {
    expect(translateForPowerShell('cd x && dir /b')).toBe('cd x; if ($?) { Get-ChildItem -Name }');
  });
});

import { childEnv } from '../electron/shellManager';
describe('childEnv', () => {
  it('never passes ELECTRON_RUN_AS_NODE to launched programs', () => {
    process.env.ELECTRON_RUN_AS_NODE = '1';
    try {
      const env = childEnv({ A: 'b' });
      expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined();
      expect(env.A).toBe('b');
    } finally {
      delete process.env.ELECTRON_RUN_AS_NODE;
    }
  });
});

import { stripRepeatedWorkspacePrefix } from '../electron/pathMapping';
describe('stripRepeatedWorkspacePrefix', () => {
  const ws = 'C:\\t\\scratchpad\\ws\\c2';
  const none = () => false;
  it('drops a repeated tail of the workspace path', () => {
    expect(stripRepeatedWorkspacePrefix('ws/c2/bouncing_balls.py', ws, none)).toBe('bouncing_balls.py');
    expect(stripRepeatedWorkspacePrefix('c2/app.py', ws, none)).toBe('app.py');
    expect(stripRepeatedWorkspacePrefix('ws/c2/scratchpad/ws/c2/app.py', ws, none)).toBe('app.py');
  });
  it('keeps real subfolders and normal paths', () => {
    expect(stripRepeatedWorkspacePrefix('c2/__init__.py', ws, (p) => p.endsWith('c2\\c2'))).toBe(['c2', '__init__.py'].join(require('node:path').sep));
    expect(stripRepeatedWorkspacePrefix('src/app.py', ws, none)).toBe(['src', 'app.py'].join(require('node:path').sep));
  });
});

describe('edit_file partial-line targets', () => {
  it('does not duplicate the rest of a line the replacement already contains', () => {
    const cur = 'q = [\n    "first one.",\n    "The only limit is our doubts of today.",\n]\n';
    const r = computeSnippetEdit(cur, {
      target: '"The only limit is our doubts',
      replacement: '    "The only limit is our doubts of today.",',
    });
    expect('updated' in r && r.updated).toBe(cur);
  });
  it('leaves an ordinary mid-line edit alone', () => {
    const r = computeSnippetEdit('x = foo(1)\n', { target: 'foo', replacement: 'bar' });
    expect('updated' in r && r.updated).toBe('x = bar(1)\n');
    expect(widenPartialLineMatch('ab cd\n', 3, 5, 'zz')).toEqual({ start: 3, end: 5 });
  });
});

describe('run_shell GUI launch detection', () => {
  const files: Record<string, string> = {
    'C:/w/game.py': 'import random\nimport pygame\n',
    'C:/w/tool.py': 'import sys\nprint(1)\n',
    'C:/w/package.json': '{"devDependencies":{"electron":"^33.0.0"}}',
  };
  const norm = (p: string) => p.replace(/\\/g, '/');
  const exists = (p: string) => norm(p) in files;
  const read = (p: string) => {
    const v = files[norm(p)];
    if (v === undefined) throw new Error('nope');
    return v;
  };
  const gui = (c: string) => looksLikeGuiLaunch(c, 'C:/w', exists, read);
  it('routes window programs', () => {
    expect(gui('python game.py')).toBe(true);
    expect(gui('& ".venv\\Scripts\\python.exe" game.py')).toBe(true);
    expect(gui('py -3.13 game.py')).toBe(true);
    expect(gui('& "node_modules\\electron\\dist\\electron.exe" .')).toBe(true);
    expect(gui('npx electron .')).toBe(true);
    expect(gui('npm start')).toBe(true);
  });
  it('leaves scripts, checks and chains alone', () => {
    expect(gui('python tool.py')).toBe(false);
    expect(gui('python -m py_compile game.py')).toBe(false);
    expect(gui('python game.py --help')).toBe(false);
    expect(gui('python game.py > out.txt')).toBe(false);
    expect(gui('cd x && python game.py')).toBe(false);
    expect(gui('npm install')).toBe(false);
  });
});

describe('cmd null device', () => {
  it('turns >nul into $null', () => {
    expect(translateForPowerShell('dir x 2>nul')).toBe('dir x 2>$null');
    expect(translateForPowerShell('echo hi >nul')).toBe('echo hi >$null');
    expect(translateForPowerShell('echo null')).toBe('echo null');
  });
});

describe('write_file generation-loop guard', () => {
  it('flags a file that is mostly one repeated block', () => {
    const block = ['    "The only limit to our realization of tomorrow.",', '    "The best way to predict the future is to create it.",'];
    const looped = ['import tkinter as tk', 'SENTENCES = ['].concat(Array.from({ length: 200 }, (_, i) => block[i % 2]), [']']).join('\n');
    expect(findGenerationLoop(looped)?.count).toBe(100);
  });
  it('leaves normal code alone', () => {
    const normal = Array.from({ length: 300 }, (_, i) => (i % 5 === 0 ? '    },' : `    value_${i} = compute(${i})`)).join('\n');
    expect(findGenerationLoop(normal)).toBeNull();
  });
});

describe('edit_file duplicate definition warning', () => {
  it('spots a function nested into its own copy', () => {
    const before = "const x = 1;\nfunction createWindow() {\n  a();\n}\napp.whenReady().then(createWindow);\n";
    const after = "const x = 1;\nfunction createWindow() {\n  // load\nfunction createWindow() {\n  b();\n}\n}\napp.whenReady().then(createWindow);\n";
    expect(newlyDuplicatedDefinitions(before, after)).toEqual(['createWindow']);
  });
  it('ignores methods and unchanged repeats', () => {
    const before = 'class A:\n    def update(self):\n        pass\n';
    const after = before + 'class B:\n    def update(self):\n        pass\n';
    expect(newlyDuplicatedDefinitions(before, after)).toEqual([]);
  });
});

describe('hints for crashes seen in the e2e runs', () => {
  const crashed = (output: string) =>
    describeProcess({ id: 'p1', pid: 1, command: 'x', startedAt: Date.now(), exitCode: 1, output } as never, []);
  it('explains ttk colour options and pygame colours', () => {
    expect(crashed('_tkinter.TclError: unknown option "-background"')).toContain('ttk widgets');
    expect(crashed('ValueError: invalid color argument')).toContain('(r, g, b)');
  });
  it('spots a start script that calls itself', () => {
    const loop = Array.from({ length: 4 }, () => 'npm notice run pomodoro-timer@1.0.0 start').join('\n');
    expect(crashed(loop)).toContain('loops forever');
  });
  it('warns when package.json start runs npm start', () => {
    expect(packageScriptWarning('package.json', '{"scripts":{"start":"node node_modules/electron/install.js && npm start"}}')).toContain('loop forever');
    expect(packageScriptWarning('package.json', '{"scripts":{"start":"electron ."}}')).toBe('');
    expect(packageScriptWarning('main.js', 'npm start')).toBe('');
  });
});

describe('leading cd from the project folder', () => {
  const ws = 'C:\\ws\\f9';
  const none = () => false;
  it('drops a cd into the project folder itself', () => {
    expect(checkLeadingCd('cd f9; python -m venv .venv', ws, ws, none)).toEqual({ command: 'python -m venv .venv' });
    expect(checkLeadingCd('cd f9 && .venv\\Scripts\\pip install pygame-ce', ws, ws, none).command).toBe('.venv\\Scripts\\pip install pygame-ce');
  });
  it('refuses a cd that leaves the project', () => {
    expect(checkLeadingCd('cd ..; python -m venv .venv', ws, ws, none).error).toContain('leave the project folder');
    expect(checkLeadingCd('cd "C:\\other"; dir', ws, ws, none).error).toBeTruthy();
  });
  it('leaves cd into real subfolders alone', () => {
    expect(checkLeadingCd(`cd "${ws}"; dir`, ws, ws, none)).toEqual({ command: `cd "${ws}"; dir` });
    expect(checkLeadingCd('cd src; dir', ws, ws, () => true)).toEqual({ command: 'cd src; dir' });
  });
});

describe('signatureChange', () => {
  it('is 0 for an identical window and counts changed cells otherwise', () => {
    const a = 'ffffff'.repeat(4);
    expect(signatureChange(a, a)).toBe(0);
    expect(signatureChange(a, 'ffffff'.repeat(3) + '000000')).toBe(0.25);
    expect(signatureChange(a, 'fffffe'.repeat(4))).toBe(0);
    expect(signatureChange('', a)).toBe(-1);
  });
});

describe('pngSize', () => {
  it('reads width and height from a PNG header', () => {
    const head = Buffer.alloc(33);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head, 0);
    head.writeUInt32BE(13, 8);
    head.write('IHDR', 12, 'ascii');
    head.writeUInt32BE(500, 16);
    head.writeUInt32BE(700, 20);
    expect(pngSize(head.toString('base64'))).toEqual({ w: 500, h: 700 });
    expect(pngSize('nope')).toBeNull();
  });
});

describe('Electron page errors', () => {
  const raw = [
    '[2444:1219/095812.969:INFO:CONSOLE(528)] "Uncaught SyntaxError: Identifier \'task\' has already been declared", source: file:///C:/ws/pomo/index.html (528)',
    '[2444:1219/095813.006:INFO:CONSOLE(2)] "%cElectron Security Warning (Insecure Content-Security-Policy) font-weight: bold; This renderer process has either no Content Security',
    '  Policy set or a policy with "unsafe-eval" enabled.',
    'This warning will not show up',
    'once the app is packaged.", source: node:electron/js2c/renderer_init (2)',
    '[21832:1219/095742.443:ERROR:cache_util_win.cc(20)] Unable to move the cache: Access is denied. (0x5)',
  ].join('\n');
  it('keeps the page error readable and drops the noise', () => {
    expect(cleanProcessOutput(raw).trim()).toBe("Page console: Uncaught SyntaxError: Identifier 'task' has already been declared (index.html line 528)");
  });
  it('tells the agent the page script failed while the app still runs', () => {
    const text = describeProcess({ id: 'p1', pid: 1, command: 'npm start', startedAt: Date.now(), exitCode: null, output: raw } as never, [{ pid: 1, processName: 'electron', title: 'Pomodoro' }] as never);
    expect(text).toContain("The page's JavaScript failed: Uncaught SyntaxError");
  });
});

import { signatureDetailCells } from '../electron/processManager';
import { missingCwd } from '../electron/toolEngine';
describe('project path tails and missing folders', () => {
  const ws = 'C:\\Users\\u\\scratch\\ws\\g9';
  const none = () => false;
  it('treats the tail of the project path as the project itself', () => {
    expect(stripRepeatedWorkspacePrefix('scratch\\ws\\g9', ws, none)).toBe('.');
    expect(stripRepeatedWorkspacePrefix('ws/g9', ws, none)).toBe('.');
    expect(checkLeadingCd('cd scratch\\ws\\g9; .venv\\Scripts\\python.exe app.py', ws, ws, none)).toEqual({ command: '.venv\\Scripts\\python.exe app.py' });
    expect(stripRepeatedWorkspacePrefix('ws/g9', ws, () => true)).not.toBe('.');
  });
  it('explains a cwd that does not exist', () => {
    expect(missingCwd('scratch\\ws\\g9', ws)).toContain('does not exist');
  });
});

describe('signatureDetailCells', () => {
  const cell = (hex: string, n: number) => hex.repeat(n);
  it('sees a few lines of text on a flat background', () => {
    const black = cell('000000', 48 * 36);
    expect(signatureDetailCells(black)).toBe(0);
    const text = cell("202020", 48 * 5) + cell("000000", 48 + 5) + cell("606060", 12) + cell("000000", 48 * 30 - 17);
    expect(signatureDetailCells(text)).toBe(12);
  });
});

import { foldOldToolCallArgs } from '../electron/horizonLedger';
describe('foldOldToolCallArgs', () => {
  it('slims old write_file contents and old screenshots, keeping the newest', () => {
    const big = 'x'.repeat(5000);
    const msgs = [
      { role: 'system', content: 'sys' },
      { role: 'assistant', content: '', tool_calls: [{ function: { name: 'write_file', arguments: { path: 'a.py', content: big } } }] },
      { role: 'user', content: 'shot 1', images: ['AAAA'] },
      { role: 'assistant', content: '', tool_calls: [{ function: { name: 'write_file', arguments: { path: 'a.py', content: big } } }] },
      { role: 'user', content: 'shot 2', images: ['BBBB'] },
    ] as never;
    const { messages, folded } = foldOldToolCallArgs(msgs);
    expect(folded).toBe(2);
    const args1 = (messages[1].tool_calls![0].function.arguments as Record<string, string>);
    expect(args1.path).toBe('a.py');
    expect(args1.content).toContain('5000 chars');
    expect((messages[3].tool_calls![0].function.arguments as Record<string, string>).content).toBe(big);
    expect(messages[2].images).toBeUndefined();
    expect(messages[4].images).toEqual(['BBBB']);
  });
});

import { fullscreenWarning } from '../electron/toolEngine';
describe('fullscreenWarning', () => {
  it('flags full screen windows only', () => {
    expect(fullscreenWarning('screen = pygame.display.set_mode((800, 600), pygame.FULLSCREEN)')).toContain('full screen');
    expect(fullscreenWarning("root.attributes('-fullscreen', True)")).toContain('full screen');
    expect(fullscreenWarning('new BrowserWindow({ fullscreen: true })')).toContain('full screen');
    expect(fullscreenWarning('screen = pygame.display.set_mode((800, 600))')).toBe('');
  });
});

import { parseInputActions as parseActs } from '../electron/windowInput';
describe('mouse action aliases', () => {
  it('reads leftdown / move / leftup as a drag', () => {
    const r = parseActs(['leftdown 400 350', 'move 300 300', 'leftup']);
    expect(r.actions).toEqual([{ t: 'drag', x: 400, y: 350, x2: 300, y2: 300, right: false }]);
    expect(parseActs(['mouse_down 1 2', 'mouse_up 5 6']).actions[0]).toMatchObject({ t: 'drag', x2: 5 });
    expect(parseActs(['left_click 10 20']).actions[0]).toMatchObject({ t: 'click', x: 10, y: 20 });
  });
});

import { ottobotQuestionNote } from '../electron/toolEngine';
describe('ottobotQuestionNote', () => {
  it('spots an Ottobot asking the lead something', () => {
    expect(ottobotQuestionNote('Quill', 'rabbit-1', 'I need to know: which port should I use for config.json?')).toContain('Quill is asking YOU');
    expect(ottobotQuestionNote('Quill', 'rabbit-1', 'Please specify the port and I will write the file.')).toContain('send_agent_message(to="rabbit-1"');
    expect(ottobotQuestionNote('Cotton', 'rabbit-2', 'Created hello.py; it prints hello from the ottobot.')).toBe('');
  });
});
