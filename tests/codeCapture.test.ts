import { describe, expect, it } from 'vitest';
import { captureCodeBlocks, cleanPath, isCreateIntent, nameFromPrompt } from '../electron/codeCapture';

const PY = Array.from({ length: 12 }, (_, i) => `x${i} = ${i}`).join('\n');
const none = () => false;
const opts = (userPrompt: string, exists: (p: string) => boolean = none) => ({
  userPrompt,
  intentCreate: isCreateIntent(userPrompt),
  exists,
});

describe('code capture', () => {
  it('saves a path-labelled fence (info string, label line, first-line comment)', () => {
    for (const reply of [
      `Here you go:\n\n\`\`\`python sand.py\n${PY}\n\`\`\`\nRun it with python.`,
      `**sand.py**\n\`\`\`python\n${PY}\n\`\`\``,
      `File: sand.py\n\`\`\`python\n${PY}\n\`\`\``,
      `\`\`\`python\n# sand.py\n${PY}\n\`\`\``,
      `\`\`\`py path=sand.py\n${PY}\n\`\`\``,
    ]) {
      const r = captureCodeBlocks(reply, opts('explain loops'));
      expect(r.calls).toHaveLength(1);
      expect(r.calls[0]).toMatchObject({ name: 'write_file', arguments: { path: 'sand.py' } });
      expect(r.text).toContain('saved to `sand.py`');
      expect(r.text).not.toContain('x11 = 11');
    }
  });

  it('names a large unlabelled program from a build request, without overwriting', () => {
    const reply = `Sure!\n\`\`\`python\n${PY}\n\`\`\`\n\nInstall pygame:\n\`\`\`bash\npip install pygame\n\`\`\``;
    const r = captureCodeBlocks(reply, opts('make a falling sand simulation in python', (p) => p === 'falling_sand_simulation.py'));
    expect(r.calls).toEqual([
      { name: 'write_file', arguments: { path: 'falling_sand_simulation-2.py', content: `${PY}\n` } },
    ]);
    expect(r.text).toContain('pip install pygame'); // commands stay in chat
  });

  it('leaves code alone when the user only wanted to see it', () => {
    const reply = `\`\`\`python\n${PY}\n\`\`\``;
    const r = captureCodeBlocks(reply, opts('show me an example of a loop in python'));
    expect(r.calls).toHaveLength(0);
    expect(r.uncaptured).toBe(1);
    expect(captureCodeBlocks('```python\nprint(1)\n```', opts('make a script')).calls).toHaveLength(0); // short snippet
  });

  it('splits a web page into index.html / style.css / script.js', () => {
    const html = Array.from({ length: 9 }, (_, i) => `<div id="d${i}"></div>`).join('\n');
    const css = Array.from({ length: 9 }, (_, i) => `.c${i} { color: red; }`).join('\n');
    const js = Array.from({ length: 9 }, (_, i) => `const v${i} = ${i};`).join('\n');
    const r = captureCodeBlocks(`\`\`\`html\n${html}\n\`\`\`\n\`\`\`css\n${css}\n\`\`\`\n\`\`\`javascript\n${js}\n\`\`\``, opts('build a todo app'));
    expect(r.calls.map((c) => c.arguments.path)).toEqual(['index.html', 'style.css', 'script.js']);
  });

  it('turns SEARCH/REPLACE blocks into edits, including several in a row', () => {
    const reply = [
      'Fixing the bug:',
      'src/math.ts',
      '```ts',
      '<<<<<<< SEARCH',
      '  return a - b;',
      '=======',
      '  return a + b;',
      '>>>>>>> REPLACE',
      '<<<<<<< SEARCH',
      '// old',
      '=======',
      '// new',
      '>>>>>>> REPLACE',
      '```',
      'Done.',
    ].join('\n');
    const r = captureCodeBlocks(reply, opts('fix the add bug', (p) => p === 'src/math.ts'));
    expect(r.calls).toEqual([
      { name: 'edit_file', arguments: { path: 'src/math.ts', target: '  return a - b;', replacement: '  return a + b;' } },
      { name: 'edit_file', arguments: { path: 'src/math.ts', target: '// old', replacement: '// new' } },
    ]);
    expect(r.text).toBe('Fixing the bug:\n_(edited `src/math.ts`)_\nDone.');
  });

  it('handles a path line inside the fence and pair mode', () => {
    const reply = '```python\napp.py\n<<<<<<< SEARCH\nx = 1\n=======\nx = 2\n>>>>>>> REPLACE\n```';
    const r = captureCodeBlocks(reply, { ...opts('change x'), pairMode: true });
    expect(r.calls[0]).toMatchObject({ name: 'propose_edit', arguments: { path: 'app.py', target: 'x = 1', replacement: 'x = 2' } });
  });

  it('only accepts safe relative paths and sensible names', () => {
    expect(cleanPath('../etc/passwd')).toBeNull();
    expect(cleanPath('C:/x.py')).toBeNull();
    expect(cleanPath('v1.2')).toBeNull();
    expect(cleanPath('`src/a.ts`:')).toBe('src/a.ts');
    expect(nameFromPrompt('Create a snake game in JavaScript please', 'javascript')).toBe('snake-game.js');
    expect(nameFromPrompt('make it', 'html')).toBe('index.html');
    expect(isCreateIntent('make a falling sand simulation in python')).toBe(true);
    expect(isCreateIntent('explain this function')).toBe(false);
    expect(isCreateIntent('show me the code in chat')).toBe(false);
  });
});

describe('code capture: names and repeats', () => {
  it('reads a file name mentioned in the lead-in sentence', () => {
    const r = captureCodeBlocks(`Here's the complete \`snake.py\` file:\n\n\`\`\`python\n${PY}\n\`\`\``, opts('make snake'));
    expect(r.calls[0].arguments.path).toBe('snake.py');
  });

  it('names from the first clause of the request', () => {
    expect(nameFromPrompt('Create a small snake game in python with pygame. Do not call tools.', 'python')).toBe('snake_game.py');
    expect(nameFromPrompt('build a particle system using three.js', 'javascript')).toBe('particle-system.js');
  });

  it('updates the same file when the model rewrites the program later in the turn, and skips identical writes', () => {
    const turnFiles = new Map<string, string>();
    const disk = new Map<string, string>();
    const o = { ...opts('make a snake game in python'), turnFiles, exists: (p: string) => disk.has(p), read: (p: string) => disk.get(p) };
    const first = captureCodeBlocks(`\`\`\`python\n${PY}\n\`\`\``, o);
    expect(first.calls[0].arguments.path).toBe('snake_game.py');
    disk.set('snake_game.py', String(first.calls[0].arguments.content));
    const again = captureCodeBlocks(`\`\`\`python\n${PY}\n\`\`\``, o);
    expect(again.calls).toHaveLength(0);
    expect(again.text).toContain('same as `snake_game.py`');
    const changed = captureCodeBlocks(`\`\`\`python\n${PY}\ny = 2\n\`\`\``, o);
    expect(changed.calls[0].arguments.path).toBe('snake_game.py');
  });
});

describe('code capture safety', () => {
  it('never overwrites a file with a short excerpt of it', () => {
    const full = Array.from({ length: 40 }, (_, i) => `line_${i} = ${i}`).join('\n') + '\n';
    const disk = new Map([['game.py', full]]);
    const o = { ...opts('make a game in python'), exists: (p: string) => disk.has(p), read: (p: string) => disk.get(p) };
    const excerpt = Array.from({ length: 10 }, (_, i) => `line_${i} = ${i}`).join('\n');
    expect(captureCodeBlocks(`The key part of \`game.py\`:\n\`\`\`python game.py\n${excerpt}\n\`\`\``, o).calls).toHaveLength(0);
    const turnFiles = new Map([['py', 'game.py']]);
    const r = captureCodeBlocks(`\`\`\`python\n${excerpt}\n\`\`\``, { ...o, turnFiles });
    expect(r.calls).toHaveLength(0);
    expect(r.text).toContain('line_9'); // excerpt stays visible in chat
  });
});
