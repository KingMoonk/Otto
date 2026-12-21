import test from 'node:test';
import assert from 'node:assert/strict';
import { computeAccountBalance } from '../src/ledger/balanceCalculator.mjs';
import { buildMonthlySummary } from '../src/reports/monthlySummary.mjs';

test('excludes voided transactions in both balance calculator and monthly summary', () => {
  const txs = [
    { accountId: 'a1', date: '2026-06-01', type: 'credit', amountCents: 5000, status: 'posted' },
    { accountId: 'a1', date: '2026-06-02', type: 'debit', amountCents: 1200, status: 'voided' },
    { accountId: 'a1', date: '2026-06-03', type: 'credit', amountCents: 9999, status: 'voided' },
    { accountId: 'a1', date: '2026-06-04', type: 'debit', amountCents: 500, status: 'pending' },
    { accountId: 'a2', date: '2026-06-05', type: 'credit', amountCents: 2000, status: 'posted' },
  ];
  assert.equal(computeAccountBalance(txs, 'a1'), 4500);
  assert.deepEqual(buildMonthlySummary(txs, '2026-06'), {
    yearMonth: '2026-06',
    count: 3,
    credits: 7000,
    debits: 500,
    net: 6500,
  });
});
