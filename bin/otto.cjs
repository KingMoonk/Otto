#!/usr/bin/env node
// Otto CLI launcher: runs electron/cli.ts (built to dist-electron) on Electron's own Node, so it
// uses exactly the runtime and modules the desktop app does. `npm link` puts `otto` on PATH.
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const root = path.join(__dirname, '..');
const cli = path.join(root, 'dist-electron', 'electron', 'cli.js');
if (!fs.existsSync(cli)) {
  console.error('Otto CLI is not built yet. Run: npm run build:electron');
  process.exit(1);
}
let electronBin;
try {
  electronBin = require('electron'); // the electron package exports its binary path under Node
} catch {
  console.error('Electron is not installed. Run: npm install');
  process.exit(1);
}
const child = spawn(electronBin, [cli, ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  windowsHide: false,
});
child.on('exit', (code, signal) => process.exit(signal ? 1 : code ?? 0));
// Ctrl+C reaches the child through the shared console; don't let the launcher die first.
process.on('SIGINT', () => {});
