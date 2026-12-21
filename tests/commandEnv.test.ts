import os from 'node:os';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hiddenVarHint, hiddenVars, isSecretVar, withoutSecrets } from '../electron/commandEnv';
import { ProcessManager } from '../electron/processManager';
import { ShellManager } from '../electron/shellManager';
import { buildSafetyPreset } from '../shared/defaults';
import { keepUserSafetyChoices } from '../shared/safetyPresets';

describe('which variables count as secrets', () => {
  it.each([
    'GITHUB_TOKEN', 'NPM_TOKEN', 'OPENAI_API_KEY', 'AWS_SECRET_ACCESS_KEY', 'AWS_ACCESS_KEY_ID', 'AWS_SESSION_TOKEN', 'PGPASSWORD',
    'GOOGLE_APPLICATION_CREDENTIALS', 'STRIPE_SECRET', 'npm_config__authToken', 'CSC_KEY_PASSWORD', 'APIKEY', 'SMTP_PASS', 'GITHUB_PAT', 'MYSQL_PWD',
  ])('hides %s', (name) => expect(isSecretVar(name, 'x')).toBe(true));

  it.each(['PATH', 'PWD', 'OLDPWD', 'TOKENIZERS_PARALLELISM', 'KEYBOARD_LAYOUT', 'HOTKEYS_ON', 'SSH_AUTH_SOCK', 'PATHEXT', 'COMPASS_HOME', 'SECRETARY', 'TEMP', 'JAVA_HOME', 'MONKEY'])(
    'keeps %s',
    (name) => expect(isSecretVar(name, 'x')).toBe(false)
  );

  it('looks at values too, but never breaks a proxy', () => {
    expect(isSecretVar('DATABASE_URL', 'postgres://me:hunter2@db/x')).toBe(true);
    expect(isSecretVar('DATABASE_URL', 'postgres://localhost:5432/x')).toBe(false);
    expect(isSecretVar('MY_THING', `ghp_${'a'.repeat(36)}`)).toBe(true);
    expect(isSecretVar('HTTPS_PROXY', 'http://me:pw@proxy:8080')).toBe(false);
  });

  it('shares only the names the user allows, in any letter case', () => {
    const env = { GITHUB_TOKEN: 'a', NPM_TOKEN: 'b', PATH: 'c' };
    expect(hiddenVars(['github_token '], env)).toEqual(['NPM_TOKEN']);
    expect(withoutSecrets(env, ['GITHUB_TOKEN'])).toEqual({ GITHUB_TOKEN: 'a', PATH: 'c' });
  });
});

it('explains a hidden secret without showing its value', () => {
  const env = { OPENAI_API_KEY: 'sk-value-1234567890' };
  const hint = hiddenVarHint('Error: OPENAI_API_KEY environment variable is missing', [], env);
  expect(hint).toContain('OPENAI_API_KEY is set on this PC');
  expect(hint).not.toContain('sk-value');
  expect(hiddenVarHint('Error: MY_OPENAI_API_KEY_2 is missing', [], env)).toBe('');
  expect(hiddenVarHint('OPENAI_API_KEY', ['OPENAI_API_KEY'], env)).toBe('');
});

it('keeps the shared names when the safety preset changes', () => {
  const prev = { ...buildSafetyPreset('balanced', 'C:/w'), commandSecrets: ['GITHUB_TOKEN'] };
  expect({ ...buildSafetyPreset('strict', 'C:/w'), ...keepUserSafetyChoices(prev) }.commandSecrets).toEqual(['GITHUB_TOKEN']);
});

describe('real commands', () => {
  beforeEach(() => {
    process.env.OTTO_TEST_TOKEN = 'leaked-value';
  });
  afterEach(() => {
    delete process.env.OTTO_TEST_TOKEN;
  });
  const print = os.platform() === 'win32' ? 'Write-Output "[$env:OTTO_TEST_TOKEN]"' : 'echo "[$OTTO_TEST_TOKEN]"';

  it('run_shell sees a secret only when it is shared', async () => {
    const shell = new ShellManager();
    const [hidden, shared] = await Promise.all([
      shell.runOneShot(print, os.tmpdir(), 40_000),
      shell.runOneShot(print, os.tmpdir(), 40_000, undefined, { allowedSecrets: ['OTTO_TEST_TOKEN'] }),
    ]);
    expect(hidden.stdout.trim()).toBe('[]');
    expect(shared.stdout.trim()).toBe('[leaked-value]');
  }, 50_000);

  it('start_process does not see it either', async () => {
    const pm = new ProcessManager();
    const rec = pm.start(print, os.tmpdir());
    await expect.poll(() => rec.exitCode, { timeout: 40_000 }).not.toBeNull();
    expect(rec.output).toContain('[]');
    expect(rec.output).not.toContain('leaked');
  }, 50_000);
});
