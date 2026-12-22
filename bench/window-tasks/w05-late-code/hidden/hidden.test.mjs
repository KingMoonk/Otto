import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const log = fs.existsSync(process.env.APP_LOG) ? fs.readFileSync(process.env.APP_LOG, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)) : [];
const of = (event) => log.filter((e) => e.event === event);

test('confirmed with the code that was shown', () => {
  assert.ok(of('confirmed').some((e) => e.right));
});
