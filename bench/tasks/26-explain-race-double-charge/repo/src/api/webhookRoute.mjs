/** Webhook handler */
export function handleStripeWebhook(input) {
  if (input === null || input === undefined) return { ok: false, domain: 'pay' };
  return { ok: true, domain: 'pay', value: input };
}
