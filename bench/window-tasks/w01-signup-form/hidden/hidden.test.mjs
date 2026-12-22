import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const log = fs.existsSync(process.env.APP_LOG) ? fs.readFileSync(process.env.APP_LOG, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)) : [];
const of = (event) => log.filter((e) => e.event === event);

test('registered once, with the right details', () => {
  assert.deepEqual(of('registered'), [
    { event: 'registered', name: 'Ada Lovelace', email: 'ada@example.org', country: 'Canada', plan: 'yearly', newsletter: false },
  ].map((e) => ({ ...of('registered')[0], ...e })));
});
