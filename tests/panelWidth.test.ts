import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const dir = path.join(__dirname, '..', 'src', 'panels');
/** These can be docked at any width, so `md:` and the like, which ask for the width of the window, say nothing about them. */
const docked = ['Graphify', 'Models', 'Permissions', 'Shell', 'Tools', 'Training', 'Voice'];

describe('panels that can be docked', () => {
  it.each(docked)('%s is laid out by its own width, not by that of the window', (name) => {
    const code = fs.readFileSync(path.join(dir, `${name}Panel.tsx`), 'utf8');
    expect(code.match(/(?<![\w@-])(?:sm|md|lg|xl|2xl):(?:grid|col|flex|w|min-w|max-w)-[^\s"'`]*/g) ?? []).toEqual([]);
    if (/@\w+:/.test(code)) expect(code).toContain('@container');
  });
});
