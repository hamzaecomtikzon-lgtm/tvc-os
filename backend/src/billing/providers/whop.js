/*
 * Whop, through its current REST API (/api/v1, docs read 2026-12-07, API version date pinned below).
 *
 * Whop terms → KREO terms:
 *   Account (biz_)      the KREO seller account on Whop
 *   Product (prod_)     "KREO" (one product)
 *   Variant (plan_)     one price: e.g. Growth monthly. Monthly and yearly are two variants.
 *   Membership (mem_)   a brand's subscription
 *   Payment (pay_)      a charge (first purchase, renewal, failed renewal, refund state)
 *
 * Environment (backend only; NEVER sent to the browser):
 *   WHOP_ENVIRONMENT        sandbox (default) | production. Sandbox and production have separate keys,
 *                           products, variants and webhooks.
 *   WHOP_API_KEY            Account API key (Dashboard → Developer → Account API Keys)
 *   WHOP_ACCOUNT_ID         biz_… (GET /accounts/me shows it)
 *   WHOP_WEBHOOK_SECRET     ws_… returned once when the webhook is created
 *   WHOP_PRODUCT_ID         prod_… (shown in the admin checklist; optional)
 *   WHOP_VARIANT_<PLAN>_<CYCLE>  plan_… per KREO plan and cycle, e.g. WHOP_VARIANT_GROWTH_YEARLY
 *   WHOP_API_VERSION_DATE   optional pin (default below)
 *   WHOP_API_BASE_URL       optional override (tests); otherwise chosen from WHOP_ENVIRONMENT
 *
 * What Whop does NOT offer (so KREO does it itself):
 *   - no API to move a membership to another variant (upgrade/downgrade) and no proration: KREO
 *     opens a new checkout for the new plan; when its membership activates, the old one is cancelled.
 *   - no receipt URL on payments: a short-lived PDF link is generated on request (generate_pdf).
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { getPlans } from "../plans.js";

const env = (k) => String(process.env[k] ?? "").trim();
const VERSION_DATE = () => env("WHOP_API_VERSION_DATE") || "2026-11-04-1";
export const whopEnvironment = () => (env("WHOP_ENVIRONMENT").toLowerCase() === "production" ? "production" : "sandbox");
const base = () => env("WHOP_API_BASE_URL").replace(/\/+$/, "") || (whopEnvironment() === "production" ? "https://api.whop.com/api/v1" : "https://sandbox-api.whop.com/api/v1");
const httpErr = (status, message, code) => Object.assign(new Error(message), { status, code });

/** Variant env var name for a plan and cycle, e.g. WHOP_VARIANT_GROWTH_MONTHLY. */
export const variantVar = (planKey, cycle) => `WHOP_VARIANT_${planKey.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_${cycle.toUpperCase()}`;
export const variantFor = (planKey, cycle) => env(variantVar(planKey, cycle)) || null;
/** Which KREO plan and cycle a Whop variant id is, from the environment. */
function planOfVariant(variantId) {
  if (!variantId) return null;
  for (const p of getPlans().plans) for (const cycle of ["monthly", "yearly"]) if (variantFor(p.key, cycle) === variantId) return { plan_key: p.key, cycle };
  return null;
}

async function api(method, path, body, { idempotencyKey } = {}) {
  const key = env("WHOP_API_KEY");
  if (!key) throw httpErr(409, "Whop isn’t configured.", "provider_not_configured");
  const headers = { Authorization: `Bearer ${key}`, "Api-Version-Date": VERSION_DATE(), Accept: "application/json" };
  if (body) headers["Content-Type"] = "application/json";
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  let res;
  try {
    res = await fetch(base() + path, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15_000) });
  } catch (e) {
    throw httpErr(502, `Couldn’t reach Whop (${e.name === "TimeoutError" ? "timed out" : e.message}).`, "provider_unreachable");
  }
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON error page */ }
  if (!res.ok) {
    const msg = json?.error?.message || json?.message || `HTTP ${res.status}`;
    const code = res.status === 401 || res.status === 403 ? "provider_auth" : res.status === 429 ? "provider_rate_limited" : "provider_error";
    // Whop's own message is passed on (it never contains our key); 5xx/429 are temporary.
    throw httpErr(res.status >= 500 || res.status === 429 ? 502 : 409, `Whop: ${msg}`, code);
  }
  return json;
}

/* ---------- normalizing Whop objects into KREO's states ---------- */
const cents = (m) => {
  if (m === null || m === undefined) return null;
  const v = typeof m === "object" ? m.amount : m;
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
};
const STATUS = { trialing: "trialing", active: "active", past_due: "past_due", unresolved: "past_due", canceling: "active", canceled: "canceled", expired: "expired", completed: "expired", scheduled: "incomplete", drafted: "incomplete" };

/** A Whop Membership → KREO subscription state (plan comes from the variant mapping). */
export function membershipState(m) {
  const mapped = planOfVariant(m.variant_id);
  const days = Number(m.billing_period_days);
  return {
    plan_key: mapped?.plan_key || null,
    cycle: mapped?.cycle || (Number.isFinite(days) && days > 0 ? (days >= 300 ? "yearly" : "monthly") : null),
    status: STATUS[m.status] || "incomplete",
    cancel_at_period_end: m.cancel_at_period_end || m.status === "canceling" ? 1 : 0,
    current_period_start: m.current_period_start || null, current_period_end: m.current_period_end || null,
    canceled_at: m.canceled_at || null, ended_at: ["canceled", "expired", "completed"].includes(m.status) ? m.canceled_at || m.updated_at || null : null,
    amount_cents: cents(m.renewal_price) ?? cents(m.initial_price), currency: (typeof m.renewal_price === "object" && m.renewal_price?.currency) || "usd",
    external_customer_id: m.user_id || null, external_subscription_id: m.id, external_plan_id: m.variant_id || null, external_status: m.status || null,
    manage_url: m.manage_url || null, source_updated_at: m.updated_at || null,
  };
}

/** A Whop Payment → KREO payment state. */
export function paymentState(p) {
  const sub = String(p.substatus || "");
  const refunded = cents(p.refunded_amount) || 0;
  const total = cents(p.total) ?? cents(p.subtotal) ?? 0;
  let status = "pending";
  if (sub === "refunded" || sub === "auto_refunded" || (refunded && refunded >= total)) status = "refunded";
  else if (sub === "partially_refunded" || refunded > 0) status = "partially_refunded";
  else if (p.status === "paid" || sub === "succeeded") status = "paid";
  else if (["failed", "canceled", "blocked", "uncollectible", "past_due"].includes(sub) || ["void", "uncollectible"].includes(p.status)) status = "failed";
  const mapped = planOfVariant(p.variant_id);
  return {
    status, amount_cents: total, refunded_cents: refunded, currency: p.currency || (typeof p.total === "object" && p.total?.currency) || "usd",
    plan_key: mapped?.plan_key || null, cycle: mapped?.cycle || null,
    description: p.billing_reason === "subscription_cycle" ? "Renewal" : p.billing_reason === "subscription_create" ? "First payment" : p.billing_reason || "Payment",
    receipt_url: null, failure_reason: status === "failed" ? p.failure_message || p.decline_code || "Payment failed" : null,
    external_payment_id: p.id, external_status: [p.status, p.substatus].filter(Boolean).join("/"), external_subscription_id: p.membership_id || null,
    paid_at: p.paid_at || null, created_at: p.created_at || null,
  };
}

const refOf = (meta) => (meta && (meta.kreo_checkout || meta.kreo_ns) ? { checkoutId: meta.kreo_checkout || null, ns: meta.kreo_ns || null } : null);

/* ---------- webhook signature (Standard Webhooks, as Whop documents it) ---------- */
const TOLERANCE_S = 5 * 60;
/** HMAC key bytes: Whop says the key is the ws_… secret as given. A Standard Webhooks whsec_<base64> secret is also accepted. */
const keyBytes = (secret) => (secret.startsWith("whsec_") ? Buffer.from(secret.slice(6), "base64") : Buffer.from(secret, "utf8"));
export function verifySignature(raw, headers, secret, nowS = Math.floor(Date.now() / 1000)) {
  const id = headers["webhook-id"];
  const ts = headers["webhook-timestamp"];
  const sig = headers["webhook-signature"];
  if (!id || !ts || !sig) throw httpErr(401, "Missing webhook signature headers.", "bad_signature");
  const t = Number(ts);
  if (!Number.isFinite(t) || Math.abs(nowS - t) > TOLERANCE_S) throw httpErr(401, "Webhook timestamp is too old or in the future.", "bad_signature");
  const expected = createHmac("sha256", keyBytes(secret)).update(`${id}.${ts}.`).update(raw).digest();
  // The header may hold several space-separated "v1,<base64>" signatures (key rotation).
  const ok = String(sig).split(" ").some((part) => {
    const [v, b64] = part.split(",");
    if (v !== "v1" || !b64) return false;
    const got = Buffer.from(b64, "base64");
    return got.length === expected.length && timingSafeEqual(got, expected);
  });
  if (!ok) throw httpErr(401, "Webhook signature doesn’t match.", "bad_signature");
  return id;
}

/* ---------- the provider ---------- */
const REQUIRED = ["WHOP_API_KEY", "WHOP_ACCOUNT_ID", "WHOP_WEBHOOK_SECRET"];

export const whop = {
  id: "whop",
  label: "Whop",
  implemented: true,

  /** Which settings are present (never their values). */
  status() {
    const plans = getPlans().plans.filter((p) => !p.contact && p.key !== "free");
    const variants = plans.flatMap((p) => ["monthly", "yearly"].map((c) => ({ plan: p.key, cycle: c, env: variantVar(p.key, c), set: Boolean(variantFor(p.key, c)) })));
    const missing = REQUIRED.filter((k) => !env(k));
    if (!variants.some((v) => v.set)) missing.push("WHOP_VARIANT_<PLAN>_<CYCLE> (at least one)");
    const secret = env("WHOP_WEBHOOK_SECRET");
    return {
      configured: missing.length === 0,
      missing,
      environment: whopEnvironment(),
      details: {
        apiKey: Boolean(env("WHOP_API_KEY")),
        accountId: env("WHOP_ACCOUNT_ID") || null, // an id, not a secret
        productId: env("WHOP_PRODUCT_ID") || null,
        webhookSecret: Boolean(secret),
        webhookSecretFormat: !secret ? null : secret.startsWith("ws_") || secret.startsWith("whsec_") ? "ok" : "unexpected",
        apiVersionDate: VERSION_DATE(),
        baseUrlOverridden: Boolean(env("WHOP_API_BASE_URL")),
        variants,
      },
    };
  },

  /** A real API call: the key works, belongs to WHOP_ACCOUNT_ID, and each configured variant exists. */
  async verify() {
    const me = await api("GET", "/accounts/me");
    const want = env("WHOP_ACCOUNT_ID");
    if (want && me?.id && me.id !== want) return { ok: false, message: `The API key belongs to ${me.id}, not WHOP_ACCOUNT_ID (${want}).` };
    const checks = [];
    for (const v of this.status().details.variants.filter((x) => x.set)) {
      try {
        const variant = await api("GET", `/variants/${encodeURIComponent(variantFor(v.plan, v.cycle))}`);
        const renew = variant?.billing_type ? variant.billing_type === "renewal" : true;
        checks.push({ ...v, ok: renew, title: variant?.title || null, billingPeriod: variant?.billing_period ?? null, note: renew ? null : "This variant isn’t a renewal (subscription) variant." });
      } catch (e) { checks.push({ ...v, ok: false, note: e.message }); }
    }
    const ok = checks.every((c) => c.ok);
    return { ok, message: ok ? `Connected to Whop ${whopEnvironment()} as ${me?.business_name || me?.id || "your account"}.` : "Connected, but some variants have problems.", details: { accountId: me?.id || null, name: me?.business_name || null, variants: checks } };
  },

  async createCheckout({ checkout, plan, cycle, returnUrl }) {
    const variantId = variantFor(plan.key, cycle);
    if (!variantId) throw httpErr(409, `The ${plan.name} ${cycle} plan isn’t set up in Whop yet.`, "variant_missing");
    const body = {
      account_id: env("WHOP_ACCOUNT_ID"), variant_id: variantId,
      // Copied by Whop onto the payment and membership, so the webhook can be matched to this brand.
      metadata: { kreo_checkout: checkout.id, kreo_ns: checkout.ns, kreo_plan: plan.key, kreo_cycle: cycle },
    };
    if (/^https:\/\//.test(returnUrl)) body.redirect_url = returnUrl; // Whop needs a public URL; skipped in local dev
    const r = await api("POST", "/checkout_configurations", body, { idempotencyKey: checkout.id });
    if (!r?.purchase_url) throw httpErr(502, "Whop didn’t return a checkout link.", "provider_error");
    return { url: r.purchase_url, externalCheckoutId: r.id || null };
  },

  async cancel(sub, { atPeriodEnd }) {
    const m = await api("POST", `/memberships/${encodeURIComponent(sub.external_subscription_id)}/cancel`, { cancel_at_period_end: Boolean(atPeriodEnd) }, { idempotencyKey: `cancel_${sub.id}_${atPeriodEnd ? "end" : "now"}` });
    return m?.id ? membershipState(m) : null;
  },

  async resume(sub) {
    const m = await api("PATCH", `/memberships/${encodeURIComponent(sub.external_subscription_id)}`, { cancel_at_period_end: false });
    return m?.id ? membershipState(m) : null;
  },

  async fetchSubscription(sub) {
    const m = await api("GET", `/memberships/${encodeURIComponent(sub.external_subscription_id)}`);
    return m?.id ? membershipState(m) : null;
  },

  /** A short-lived receipt PDF link for one payment. */
  async receipt(externalPaymentId) {
    const r = await api("POST", `/payments/${encodeURIComponent(externalPaymentId)}/generate_pdf`, {});
    return r?.url ? { url: r.url, expiresAt: r.expires_at || null } : null;
  },

  verifyWebhook(raw, headers) {
    const secret = env("WHOP_WEBHOOK_SECRET");
    if (!secret) throw httpErr(503, "Whop webhooks aren’t configured.", "provider_not_configured");
    const id = verifySignature(raw, headers, secret);
    let body;
    try { body = JSON.parse(raw.toString("utf8")); } catch { throw httpErr(400, "Invalid JSON.", "bad_payload"); }
    const acct = body.account_id || body.company_id;
    const want = env("WHOP_ACCOUNT_ID");
    if (want && acct && acct !== want) throw httpErr(400, "This event is for another Whop account.", "wrong_account");
    return { id: body.id || id, type: String(body.type || "unknown"), data: body.data || {}, timestamp: body.timestamp || null };
  },

  /**
   * Turn a verified event into KREO states. For payment and refund events the membership is read
   * from the API too (the docs' advice: order isn't guaranteed, so read current state).
   */
  async normalize(e) {
    const t = e.type;
    if (t.startsWith("membership.")) {
      if (t === "membership.trial_ending_soon") return { ignore: "notice only" };
      return { subscription: membershipState(e.data), ref: refOf(e.data.metadata) };
    }
    if (t.startsWith("payment.") || t.startsWith("refund.")) {
      let p = e.data;
      if (t.startsWith("refund.")) {
        if (!e.data.payment_id) return { ignore: "refund without payment" };
        if (e.data.status && e.data.status !== "succeeded") return { ignore: `refund ${e.data.status}` };
        p = await api("GET", `/payments/${encodeURIComponent(e.data.payment_id)}`);
      }
      if (["payment.created", "payment.requires_action", "payment.authorized"].includes(t) && !p.membership_id) return { ignore: "not a subscription payment" };
      const payment = paymentState(p);
      let subscription;
      if (p.membership_id && env("WHOP_API_KEY")) {
        const m = await api("GET", `/memberships/${encodeURIComponent(p.membership_id)}`);
        if (m?.id) subscription = membershipState(m);
      }
      return { payment, subscription, ref: refOf(p.metadata) || refOf(subscription && e.data?.metadata) };
    }
    return { ignore: `event ${t} isn’t used` };
  },
};
