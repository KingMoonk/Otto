import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { runPluginPipeline } from '../src/pipeline/engine.mjs';
import { runIngest } from '../src/stages/ingestStage.mjs';
import { runEnrich } from '../src/stages/enrichStage.mjs';
import { runExport } from '../src/stages/exportStage.mjs';

test('sorts by priority stably, short-circuits on null, and isolates errors when continueOnError is true', async () => {
  const plugins = [
    { name: 'last', priority: 10, run: (e) => ({ ...e, steps: [...e.steps, 'last'] }) },
    { name: 'firstB', priority: 1, run: () => { throw new Error('boom'); } },
    { name: 'firstA', priority: 0, run: (e) => ({ ...e, steps: [...e.steps, 'firstA'] }) },
  ];
  const res = await runEnrich(plugins, { steps: [] }, { continueOnError: true });
  assert.deepEqual(res.ran, ['firstA', 'firstB', 'last']);
  assert.deepEqual(res.event.steps, ['firstA', 'last']);
  assert.equal(res.errors.length, 1);
  assert.equal(res.errors[0].plugin, 'firstB');
  assert.equal(res.droppedBy, null);

  await assert.rejects(() => runExport(plugins, { steps: [] }, { continueOnError: false }), /boom/);

  const dropRes = await runIngest(
    [
      { name: 'dropper', priority: 1, run: () => null },
      { name: 'after', priority: 2, run: (e) => e },
    ],
    { ok: true }
  );
  assert.equal(dropRes.event, null);
  assert.equal(dropRes.droppedBy, 'dropper');
  assert.deepEqual(dropRes.ran, ['dropper']);

  for (const f of ['src/stages/ingestStage.mjs', 'src/stages/enrichStage.mjs', 'src/stages/exportStage.mjs']) {
    assert.match(fs.readFileSync(f, 'utf8'), /engine\.mjs/);
  }
  assert.equal(typeof runPluginPipeline, 'function');
});
