import assert from 'node:assert/strict';
import test from 'node:test';

const { openApp } = await import(process.env.BENCH_DRIVER);

const total = async (app) => (await app.controls()).map((c) => c.name).find((n) => n.startsWith('Total:'));

test('the total follows every field', async () => {
  const app = await openApp(process.cwd());
  try {
    assert.equal(await total(app), 'Total: 12.50');
    await app.use(['fill "Quantity" 4']);
    assert.equal(await total(app), 'Total: 50.00');
    await app.use(['click "Gift wrap (+3.00)"']);
    assert.equal(await total(app), 'Total: 53.00');
    await app.use(['fill "Quantity" 2', 'click "Express delivery (+8.00)"']);
    assert.equal(await total(app), 'Total: 36.00');
  } finally {
    await app.close();
  }
});
