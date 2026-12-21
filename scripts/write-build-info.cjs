'use strict';

/**
 * Stamps dist-electron/build-info.json at build time so packaged Otto builds know
 * which GitHub commit and branch they were built from (no personal paths or usernames).
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const outPath = path.join(root, 'dist-electron', 'build-info.json');

function git(args) {
  try {
    return execFileSync('git', args, { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
      .toString('utf8')
      .trim();
  } catch {
    return '';
  }
}

function parseRepo(remoteUrl) {
  const m = /github\.com[:/]([^/]+\/[^/.]+?)(?:\.git)?$/i.exec(remoteUrl || '');
  return m ? m[1] : 'KingMoonk/otto';
}

function detectDefaultBranch() {
  const sym = git(['symbolic-ref', 'refs/remotes/origin/HEAD']);
  const m = /refs\/remotes\/origin\/(.+)$/.exec(sym);
  if (m && m[1]) return m[1];
  return 'master';
}

const commit = git(['rev-parse', 'HEAD']);
const shortCommit = commit ? commit.slice(0, 7) : '';
const commitDate = git(['log', '-1', '--format=%cI']);
const commitMessage = git(['log', '-1', '--format=%s']);
const repo = parseRepo(git(['remote', 'get-url', 'origin']));
const branch = detectDefaultBranch();

const info = {
  commit,
  shortCommit,
  commitDate,
  commitMessage,
  repo,
  branch,
  builtAt: new Date().toISOString(),
};

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(info, null, 2) + '\n', 'utf8');
