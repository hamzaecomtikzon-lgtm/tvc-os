/*
 * Payment providers behind one interface, so KREO's billing never depends on a provider's API.
 *
 * A provider module exports an object with:
 *   id, label                         "whop", "Whop"
 *   implemented                       false for planned providers (Stripe)
 *   status()                          { configured, missing: [names], environment, details } — env presence only, no network
 *   verify()                          async: a real API call proving the credentials work → { ok, message, details }
 *   createCheckout({ checkout, plan, cycle, user, returnUrl })
 *                                     async → { url, externalCheckoutId }   (hosted checkout page)
 *   cancel(sub, { atPeriodEnd })      async → normalized subscription state (or null: wait for the webhook)
 *   resume(sub)                       async → normalized subscription state (or null)
 *   fetchSubscription(sub)            async → normalized subscription state, for reconciliation
 *   verifyWebhook(raw, headers)       → { id, type, data } or throws 401 when the signature is wrong
 *   normalize(event)                  → { subscription?: state, payment?: state, ref?: { ns, checkoutId }, ignore?: reason }
 *
 * A normalized subscription state has KREO's own fields (status, cycle, period dates, amounts) and
 * the provider's ids and raw status in external_* fields. See subscriptions.js upsertSubscription.
 */
import { billingConfig } from "../config.js";
import { whop } from "./whop.js";
import { stripe } from "./stripe.js";

export const PROVIDERS = { whop, stripe };

/** The configured real provider, or null when billing has no provider (the default). */
export function activeProvider() {
  const id = billingConfig().provider;
  const p = PROVIDERS[id];
  return p && p.implemented ? p : null;
}
