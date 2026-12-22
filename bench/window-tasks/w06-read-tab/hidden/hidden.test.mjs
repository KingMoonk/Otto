import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const log = fs.existsSync(process.env.APP_LOG) ? fs.readFileSync(process.env.APP_LOG, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)) : [];
const of = (event) => log.filter((e) => e.event === event);

test('the answer is the number the window showed', () => {
  assert.ok(of('storage').length, 'the storage tab was never opened');
  assert.equal(fs.readFileSync('answer.txt', 'utf8').trim(), String(of('storage')[0].free));
});
