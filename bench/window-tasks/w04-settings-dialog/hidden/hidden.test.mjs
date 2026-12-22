import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const log = fs.existsSync(process.env.APP_LOG) ? fs.readFileSync(process.env.APP_LOG, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)) : [];
const of = (event) => log.filter((e) => e.event === event);

test('the settings that were last confirmed are right', () => {
  const last = of('settings').at(-1);
  assert.ok(last, 'the settings were never confirmed');
  assert.equal(last.autosave, true);
  assert.equal(last.minutes, 10);
  assert.equal(last.spellcheck, true);
});
