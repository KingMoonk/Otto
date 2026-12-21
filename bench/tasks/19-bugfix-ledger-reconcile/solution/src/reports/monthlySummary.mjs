export function buildMonthlySummary(transactions, yearMonth) {
  let credits = 0;
  let debits = 0;
  let count = 0;
  for (const tx of transactions) {
    if (tx.status === 'voided') continue;
    if (!String(tx.date || '').startsWith(yearMonth)) continue;
    count += 1;
    if (tx.type === 'credit') credits += tx.amountCents;
    else debits += tx.amountCents;
  }
  return { yearMonth, count, credits, debits, net: credits - debits };
}
