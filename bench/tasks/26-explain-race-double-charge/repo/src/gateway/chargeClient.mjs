let charges = 0;
export async function chargeCard(amountCents) {
  await new Promise((r) => setTimeout(r, 15));
  charges += 1;
  return { chargeId: `ch_${charges}`, amountCents };
}
export function getChargeCount() {
  return charges;
}
