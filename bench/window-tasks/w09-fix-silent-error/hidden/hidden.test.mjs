import assert from 'node:assert/strict';
import test from 'node:test';

const { openApp } = await import(process.env.BENCH_DRIVER);

const texts = async (app) => (await app.controls()).map((c) => c.name);
const MESSAGE = 'Age must be a whole number';

test('a wrong age is explained and adds nobody', async () => {
  const app = await openApp(process.cwd());
  try {
    for (const age of ['abc', '12.7']) {
      await app.use(['fill "Name" Kim', `fill "Age" ${age}`, 'click "Add"']);
      await app.eventually(async () => assert.ok((await texts(app)).some((t) => t.includes(MESSAGE)), `no message for "${age}"`));
      assert.ok(!(await texts(app)).some((t) => t.startsWith('Kim')), `"${age}" was added`);
    }
    await app.use(['fill "Name" Kim', 'fill "Age" 31', 'click "Add"']);
    await app.eventually(async () => {
      const now = await texts(app);
      assert.ok(now.includes('Kim (31)'), 'a right age was not added');
      assert.ok(!now.some((t) => t.includes(MESSAGE)), 'the message stayed');
    });
  } finally {
    await app.close();
  }
});

test('an empty age is explained', async () => {
  const app = await openApp(process.cwd());
  try {
    await app.use(['fill "Name" Kim', 'click "Add"']);
    await app.eventually(async () => assert.ok((await texts(app)).some((t) => t.includes(MESSAGE))));
  } finally {
    await app.close();
  }
});
