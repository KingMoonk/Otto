import test from 'node:test';
import assert from 'node:assert/strict';
import { computeAccountBalance } from '../src/ledger/balanceCalculator.mjs';
import { buildMonthlySummary } from '../src/reports/monthlySummary.mjs';

test('computes posted balance and monthly summary', () => {
  const txs = [
    { accountId: 'a1', date: '2026-05-01', type: 'credit', amountCents: 1000, status: 'posted' },
    { accountId: 'a1', date: '2026-05-02', type: 'debit', amountCents: 300, status: 'posted' },
  ];
  assert.equal(computeAccountBalance(txs, 'a1'), 700);
  assert.equal(buildMonthlySummary(txs, '2026-05').net, 700);
});
