import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadConfig } from '../src/config.mjs';
import { createServerOptions } from '../src/server.mjs';
import { createWorkerOptions } from '../src/worker.mjs';
import { createCliOptions } from '../src/cli.mjs';

test('all three callers share consistent defaults via loadConfig', () => {
  const expected = { port: 3000, timeoutMs: 5000, logLevel: 'info' };
  assert.deepEqual(loadConfig({}), expected);
  assert.deepEqual(createServerOptions({}), { role: 'server', ...expected });
  assert.deepEqual(createWorkerOptions({}), { role: 'worker', ...expected });
  assert.deepEqual(createCliOptions({}), { role: 'cli', ...expected });

  for (const file of ['src/server.mjs', 'src/worker.mjs', 'src/cli.mjs']) {
    const src = fs.readFileSync(file, 'utf8');
    assert.match(src, /config\.mjs/, `${file} should import shared config.mjs`);
  }
});

test('validates port, timeoutMs, and logLevel strictly across all callers', () => {
  for (const fn of [loadConfig, createServerOptions, createWorkerOptions, createCliOptions]) {
    assert.throws(() => fn({ APP_PORT: '0' }), RangeError);
    assert.throws(() => fn({ APP_PORT: '70000' }), RangeError);
    assert.throws(() => fn({ APP_PORT: 'abc' }), RangeError);
    assert.throws(() => fn({ APP_TIMEOUT_MS: '-10' }), RangeError);
    assert.throws(() => fn({ APP_TIMEOUT_MS: '0' }), RangeError);
    assert.throws(() => fn({ APP_LOG_LEVEL: 'verbose' }), Error);
  }
  assert.deepEqual(createWorkerOptions({ APP_PORT: '4000', APP_TIMEOUT_MS: '2500', APP_LOG_LEVEL: 'WARN' }), {
    role: 'worker',
    port: 4000,
    timeoutMs: 2500,
    logLevel: 'warn',
  });
});
