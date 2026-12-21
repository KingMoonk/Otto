import test from 'node:test';
import assert from 'node:assert/strict';
import { runIngest } from '../src/stages/ingestStage.mjs';

test('runs a single ingest plugin', async () => {
  const res = await runIngest([{ name: 'tag', run: (e) => ({ ...e, tagged: true }) }], { id: 1 });
  assert.equal(res.event.tagged, true);
});
