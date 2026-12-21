import test from 'node:test';
import assert from 'node:assert/strict';
import { createServerOptions } from '../src/server.mjs';
import { createCliOptions } from '../src/cli.mjs';

test('server and cli return default port 3000', () => {
  assert.equal(createServerOptions({}).port, 3000);
  assert.equal(createCliOptions({}).port, 3000);
});
