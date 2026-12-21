export function computeAccountBalance(transactions, accountId) {
  let balance = 0;
  for (const tx of transactions) {
    if (tx.accountId !== accountId) continue;
    balance += tx.type === 'credit' ? tx.amountCents : -tx.amountCents;
  }
  return balance;
}
