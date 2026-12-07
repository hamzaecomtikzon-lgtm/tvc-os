/*
 * Stripe: PLANNED, not implemented. Present so the admin panel can show it and so the interface is
 * ready. Setting BILLING_PROVIDER=stripe does nothing until this module is written; billing then
 * behaves as if no provider were set (Free plan, no checkout).
 *
 * To implement (see docs/billing.md, "Stripe roadmap"):
 *   status/verify       STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, STRIPE_PRICE_<PLAN>_<CYCLE>
 *   createCheckout      Checkout Session (mode=subscription), client_reference_id = checkout.id, metadata.ns
 *   cancel/resume       subscriptions.update cancel_at_period_end
 *   verifyWebhook       Stripe-Signature (t=…, v1=HMAC-SHA256 of "t.raw")
 *   normalize           customer.subscription.*, invoice.paid / invoice.payment_failed, charge.refunded
 */
const notYet = async () => { throw Object.assign(new Error("Stripe isn’t available yet."), { status: 501, code: "provider_planned" }); };

export const stripe = {
  id: "stripe",
  label: "Stripe",
  implemented: false,
  status: () => ({ configured: false, planned: true, missing: [], environment: null, details: {} }),
  verify: async () => ({ ok: false, message: "Stripe is planned and not implemented yet." }),
  createCheckout: notYet, cancel: notYet, resume: notYet, fetchSubscription: notYet,
  verifyWebhook: () => { throw Object.assign(new Error("Stripe webhooks aren’t enabled."), { status: 404, code: "provider_planned" }); },
  normalize: () => ({ ignore: "planned" }),
};
