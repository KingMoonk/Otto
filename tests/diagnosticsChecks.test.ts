import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DiagnosticsEngine } from '../electron/diagnosticsEngine';

describe('per-file diagnostics', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-diag-'));

  it('flags a broken JSON file by its relative path', async () => {
    fs.writeFileSync(path.join(dir, 'data.json'), '{\n  "a": 1,\n  "b": \n}');
    const d = await new DiagnosticsEngine().runWorkspaceCheck(dir, 'data.json');
    expect(d[0]).toMatchObject({ relativePath: 'data.json', code: 'JSONParseError', severity: 'error' });
  });

  it('flags a JavaScript syntax error with node --check', async () => {
    fs.writeFileSync(path.join(dir, 'app.js'), 'const x = 1;\nfunction (\n');
    const d = await new DiagnosticsEngine().runWorkspaceCheck(dir, 'app.js');
    expect(d[0]).toMatchObject({ relativePath: 'app.js', code: 'SyntaxError', line: 2 });
  });

  it('passes clean files', async () => {
    fs.writeFileSync(path.join(dir, 'ok.js'), 'module.exports = 1;\n');
    expect(await new DiagnosticsEngine().runWorkspaceCheck(dir, 'ok.js')).toEqual([]);
  });
});
