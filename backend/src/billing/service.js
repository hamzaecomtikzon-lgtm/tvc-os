/*
 * The billing service: what the routes call. Provider-independent; the provider only creates
 * checkouts, changes memberships and reports state, which this module stores via subscriptions.js.
 *
 * Rules kept here:
 *   - Only the brand Owner starts checkouts or changes the subscription. Admins can view billing.
 *   - Returning from a checkout page never activates anything: access changes only when a verified
 *     webhook (or an admin reconcile that reads the provider's API) reports the membership.
 *   - Demo actions write mode='demo' records only, and are limited to designated accounts.
 *   - Nothing here deletes a brand's data.
 */
import { randomUUID } from "node:crypto";
import { sql } from "./db.js";
import { billingConfig, ENTITLED } from "./config.js";
import { getPlans, planByKey } from "./plans.js";
import { activeProvider, PROVIDERS } from "./providers/index.js";
import { demo, periodEnd } from "./providers/demo.js";
import { clearMode, currentSubscription, entitledSubscription, payments, subscription, subscriptionByExternal, upsertPayment, upsertSubscription } from "./subscriptions.js";
import { effectivePlan, featureList, realMode, usageReport } from "./entitlements.js";
import { isPlatformAdmin } from "../kreo.js";
import * as audit from "../audit.js";

const now = () => new Date().toISOString();
const err = (status, message, code) => Object.assign(new Error(message), { status, code });
const q = {
  checkoutInsert: sql.prepare("INSERT INTO billing_checkouts (id, ns, mode, provider, plan_key, cycle, status, external_checkout_id, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)"),
  checkoutSetExternal: sql.prepare("UPDATE billing_checkouts SET external_checkout_id = ? WHERE id = ?"),
  checkout: sql.prepare("SELECT * FROM billing_checkouts WHERE id = ?"),
  checkoutByExternal: sql.prepare("SELECT * FROM billing_checkouts WHERE provider = ? AND external_checkout_id = ?"),
  checkoutDone: sql.prepare("UPDATE billing_checkouts SET status = 'completed', completed_at = ? WHERE id = ? AND status = 'open'"),
  openCheckouts: sql.prepare("SELECT * FROM billing_checkouts WHERE ns = ? AND mode = ? AND status = 'open' ORDER BY created_at DESC LIMIT 5"),
};

/* ---------- who may do what ---------- */
export const canManage = (user) => user.role === "Owner";
export const canView = (user) => user.role === "Owner" || user.role === "Admin";
export function demoAllowed(user) {
  const cfg = billingConfig();
  if (!cfg.demo) return false;
  return isPlatformAdmin(user) || cfg.demoAccounts.includes(String(user.email || "").toLowerCase());
}
const needOwner = (user) => { if (!canManage(user)) throw err(403, "Only the workspace owner can change the plan or payment details.", "forbidden"); };
const needDemo = (user) => { if (!demoAllowed(user)) throw err(403, "Demo billing isn’t available for this account.", "demo_forbidden"); };

const record = (ns, user, action, label, summary, details) =>
  audit.log(ns, user ? audit.actorOf(user) : audit.SYSTEM, { category: "billing", action, label, summary, details });

/* ---------- what the browser sees (no secrets, no raw provider payloads) ---------- */
const subView = (s) => s && {
  id: s.id, mode: s.mode, provider: s.provider, plan: s.plan_key, cycle: s.cycle, status: s.status,
  cancelAtPeriodEnd: Boolean(s.cancel_at_period_end), periodStart: s.current_period_start, periodEnd: s.current_period_end,
  canceledAt: s.canceled_at, endedAt: s.ended_at, amountCents: s.amount_cents, currency: s.currency, manageUrl: s.manage_url, updatedAt: s.updated_at,
};
const payView = (p) => ({
  id: p.id, mode: p.mode, provider: p.provider, status: p.status, amountCents: p.amount_cents, refundedCents: p.refunded_cents, currency: p.currency,
  plan: p.plan_key, cycle: p.cycle, description: p.description, receiptUrl: p.receipt_url, failureReason: p.failure_reason, paidAt: p.paid_at, createdAt: p.created_at,
});

/** Everything the billing page and pricing page need for this user's brand. */
export function billingState(user) {
  const ns = user.workspace;
  const cfg = billingConfig();
  const provider = activeProvider();
  const mode = realMode();
  const eff = effectivePlan(ns);
  const view = canView(user);
  const out = {
    plans: getPlans().plans, provisional: !getPlans().custom,
    provider: provider ? { id: provider.id, label: provider.label, ready: provider.status().configured, environment: provider.status().environment } : null,
    mode, enforcement: cfg.enforcement, planStep: cfg.planStep,
    effective: { plan: eff.plan.key, name: eff.plan.name, source: eff.source, grace: Boolean(eff.grace), overrideUntil: eff.override?.until || null },
    subscription: subView(currentSubscription(ns, mode)),
    features: featureList(eff.plan),
    usage: usageReport(ns),
    canManage: canManage(user), canView: view,
    payments: view ? payments(ns, mode).map(payView) : [],
    pendingCheckout: view ? Boolean(q.openCheckouts.all(ns, mode).find((c) => Date.now() - Date.parse(c.created_at) < 3_600_000)) : false,
    demo: null,
  };
  if (demoAllowed(user)) {
    out.demo = { subscription: subView(currentSubscription(ns, "demo")), payments: payments(ns, "demo").map(payView) };
  }
  return out;
}

/* ---------- real provider actions ---------- */
function checkoutPlan(planKey, cycle) {
  const plan = planByKey(planKey);
  if (!plan) throw err(404, "That plan doesn’t exist.", "unknown_plan");
  if (plan.contact) throw err(409, "Enterprise is arranged with our team: use Contact sales.", "contact_sales");
  if (plan.key === "free") throw err(409, "The Free plan needs no checkout. To move to Free, cancel the current plan.", "free_plan");
  if (!["monthly", "yearly"].includes(cycle)) throw err(400, "Pick monthly or yearly.", "bad_cycle");
  return plan;
}

/** Start a hosted checkout. Returns { url }. Never activates anything: the webhook does. */
export async function startCheckout(user, { plan: planKey, cycle }) {
  needOwner(user);
  const plan = checkoutPlan(planKey, cycle);
  const provider = activeProvider();
  if (!provider) throw err(409, "Payments aren’t switched on yet. Your workspace keeps working on its current plan.", "no_provider");
  if (!provider.status().configured) throw err(409, "Payments aren’t fully set up yet. A platform admin needs to finish the payment settings.", "provider_not_configured");
  const ns = user.workspace;
  const mode = realMode();
  const cur = entitledSubscription(ns, mode);
  if (cur && cur.plan_key === plan.key && cur.cycle === cycle && !cur.cancel_at_period_end) throw err(409, "You’re already on this plan.", "same_plan");
  const id = "chk_" + randomUUID();
  q.checkoutInsert.run(id, ns, mode, provider.id, plan.key, cycle, null, user.email || user.id, now());
  // Whop appends its own query parameters, so the return link carries no #hash; the app opens the pricing page from ?billing=return.
  const returnUrl = `${billingConfig().appUrl || ""}/?billing=return&checkout=${id}`;
  const r = await provider.createCheckout({ checkout: { id, ns }, plan, cycle, user, returnUrl, replacing: cur });
  if (r.externalCheckoutId) q.checkoutSetExternal.run(r.externalCheckoutId, id);
  record(ns, user, "billing.checkout", plan.name, `Started checkout for ${plan.name} (${cycle})`, { plan: plan.key, cycle, checkout: id });
  return { url: r.url, checkout: id };
}

export async function cancelSubscription(user, { atPeriodEnd = true } = {}) {
  needOwner(user);
  const ns = user.workspace;
  const sub = entitledSubscription(ns, realMode());
  if (!sub) throw err(404, "There’s no paid subscription to cancel.", "no_subscription");
  const provider = PROVIDERS[sub.provider];
  if (!provider?.implemented) throw err(409, "This subscription’s payment provider isn’t available.", "provider_unavailable");
  const state = await provider.cancel(sub, { atPeriodEnd: atPeriodEnd !== false });
  if (state) upsertSubscription({ ...state, ns, mode: sub.mode, provider: sub.provider, id: sub.id });
  record(ns, user, "billing.cancel", sub.plan_key, atPeriodEnd !== false ? "Cancelled the plan at the end of the billing period" : "Cancelled the plan now");
  return { ok: true };
}

export async function resumeSubscription(user) {
  needOwner(user);
  const ns = user.workspace;
  const sub = entitledSubscription(ns, realMode());
  if (!sub || !sub.cancel_at_period_end) throw err(404, "There’s no cancelled plan to resume.", "nothing_to_resume");
  const provider = PROVIDERS[sub.provider];
  if (!provider?.implemented) throw err(409, "This subscription’s payment provider isn’t available.", "provider_unavailable");
  const state = await provider.resume(sub);
  if (state) upsertSubscription({ ...state, ns, mode: sub.mode, provider: sub.provider, id: sub.id });
  record(ns, user, "billing.resume", sub.plan_key, "Resumed the plan");
  return { ok: true };
}

/** Re-read the brand's subscription from the provider (owner/admin "refresh", admin reconcile). */
export async function syncSubscription(ns, user) {
  const sub = currentSubscription(ns, realMode());
  if (!sub) return { ok: true, changed: false };
  const provider = PROVIDERS[sub.provider];
  if (!provider?.implemented || !provider.status().configured) return { ok: false, changed: false, message: "The payment provider isn’t configured." };
  const state = await provider.fetchSubscription(sub);
  if (!state) return { ok: true, changed: false };
  const r = upsertSubscription({ ...state, ns, mode: sub.mode, provider: sub.provider, id: sub.id });
  if (r.changed) record(ns, user, "billing.sync", sub.plan_key, `Subscription refreshed from ${provider.label}: ${r.sub.status}`);
  return { ok: true, changed: r.changed };
}

/* ---------- applying provider events (webhooks) ---------- */
/**
 * Apply one normalized provider event. Returns { status: 'processed'|'ignored'|'unmatched', ns }.
 * The brand is found from KREO's own records (the external subscription id, or the checkout id KREO
 * put in the checkout's metadata), never from anything the browser said.
 */
export async function applyEvent(provider, n) {
  if (n.ignore) return { status: "ignored", reason: n.ignore };
  const mode = n.mode || realMode();
  let ns = null;
  let checkout = null;
  const extSub = n.subscription?.external_subscription_id || n.payment?.external_subscription_id;
  const known = extSub ? subscriptionByExternal(provider.id, extSub) : null;
  if (known) ns = known.ns;
  if (n.ref?.checkoutId) {
    checkout = q.checkout.get(n.ref.checkoutId) || null;
    if (checkout && checkout.provider !== provider.id) checkout = null;
  }
  if (!checkout && n.ref?.externalCheckoutId) checkout = q.checkoutByExternal.get(provider.id, n.ref.externalCheckoutId) || null;
  if (!ns && checkout) ns = checkout.ns;
  // The metadata's brand must agree with KREO's checkout record; a mismatch is never applied.
  if (checkout && n.ref?.ns && n.ref.ns !== checkout.ns) return { status: "unmatched", reason: "brand_mismatch" };
  if (known && checkout && known.ns !== checkout.ns) return { status: "unmatched", reason: "brand_mismatch" };
  if (!ns) return { status: "unmatched", reason: "unknown_brand" };

  let sub = known;
  if (n.subscription) {
    const s = { ...n.subscription, ns, mode, provider: provider.id };
    if (!s.plan_key) s.plan_key = known?.plan_key || checkout?.plan_key || null;
    if (!s.cycle) s.cycle = known?.cycle || checkout?.cycle || null;
    if (!s.plan_key) return { status: "unmatched", ns, reason: "unknown_plan" };
    const before = entitledSubscription(ns, mode);
    const r = upsertSubscription(s);
    sub = r.sub;
    if (checkout) q.checkoutDone.run(now(), checkout.id);
    if (r.changed && !r.stale) {
      const plan = planByKey(sub.plan_key);
      record(ns, null, "billing.subscription", plan?.name || sub.plan_key, `${provider.label}: subscription ${sub.status}${sub.cancel_at_period_end ? " (cancels at period end)" : ""}`, { plan: sub.plan_key, cycle: sub.cycle, status: sub.status });
    }
    // An upgrade or downgrade bought as a new membership: cancel the replaced one at the provider.
    if (before && before.id !== sub.id && ENTITLED.includes(sub.status)) {
      const old = subscription(before.id);
      if (old?.status === "replaced" && old.external_subscription_id) {
        try { await provider.cancel(old, { atPeriodEnd: false, replaced: true }); } catch (e) {
          record(ns, null, "billing.replace_failed", old.plan_key, `Couldn’t cancel the replaced ${provider.label} membership automatically: ${e.message}. Cancel it in ${provider.label}.`);
        }
      }
    }
  }
  if (n.payment) {
    const r = upsertPayment({ ...n.payment, ns, mode, provider: provider.id, subscription_id: sub?.id ?? null, plan_key: n.payment.plan_key || sub?.plan_key, cycle: n.payment.cycle || sub?.cycle });
    if (r.changed) {
      const amt = ((r.payment.amount_cents || 0) / 100).toFixed(2);
      record(ns, null, "billing.payment", r.payment.status, `${provider.label}: payment ${r.payment.status} (${amt} ${String(r.payment.currency).toUpperCase()})`);
    }
    if (checkout) q.checkoutDone.run(now(), checkout.id);
  }
  return { status: "processed", ns };
}

/* ---------- DEMO (simulated; mode='demo'; grants nothing) ---------- */
export function demoAction(user, action, body = {}) {
  needDemo(user);
  const ns = user.workspace;
  const cur = currentSubscription(ns, "demo");
  const live = cur && ENTITLED.includes(cur.status) ? cur : null;
  const label = (k) => planByKey(k)?.name || k;
  const note = (summary) => record(ns, user, "billing.demo", "DEMO", `DEMO · ${summary}`);

  switch (action) {
    case "checkout": {
      // Simulated checkout: no card details are asked for or stored. outcome 'fail' simulates a decline.
      const plan = checkoutPlan(body.plan, body.cycle);
      if (body.outcome === "fail") {
        const fake = { id: null, amount_cents: body.cycle === "yearly" ? plan.yearly : plan.monthly, currency: "usd", plan_key: plan.key, cycle: body.cycle };
        upsertPayment(demo.payment({ ns, sub: fake, status: "failed" }));
        note(`Simulated a declined checkout for ${plan.name}`);
        return { ok: false, message: "DEMO: the simulated payment was declined. Nothing was charged." };
      }
      const state = demo.activate({ ns, plan, cycle: body.cycle, trial: Boolean(body.trial) && !live });
      const { sub } = upsertSubscription(state);
      if (sub.status === "active") upsertPayment(demo.payment({ ns, sub, status: "paid" }));
      note(`${live ? (live.plan_key === plan.key ? "Changed billing cycle" : "Changed plan") + ` from ${label(live.plan_key)} to` : "Activated"} ${plan.name} (${body.cycle})${sub.status === "trialing" ? " with a trial" : ""}`);
      return { ok: true };
    }
    case "cancel": {
      if (!live) throw err(404, "There’s no demo subscription to cancel.", "no_subscription");
      if (body.now) upsertSubscription({ ...live, status: "canceled", canceled_at: now(), ended_at: now(), source_updated_at: now() });
      else upsertSubscription({ ...live, cancel_at_period_end: 1, canceled_at: now(), source_updated_at: now() });
      note(body.now ? "Cancelled immediately" : "Cancelled at the end of the period");
      return { ok: true };
    }
    case "resume": {
      if (!live?.cancel_at_period_end) throw err(404, "There’s no cancelled demo plan to resume.", "nothing_to_resume");
      upsertSubscription({ ...live, cancel_at_period_end: 0, canceled_at: null, source_updated_at: now() });
      note("Resumed the plan");
      return { ok: true };
    }
    case "renew": {
      if (!live) throw err(404, "There’s no demo subscription to renew.", "no_subscription");
      const start = live.current_period_end || now();
      const { sub } = upsertSubscription({ ...live, status: "active", current_period_start: start, current_period_end: periodEnd(start, live.cycle), source_updated_at: now() });
      upsertPayment(demo.payment({ ns, sub, status: "paid" }));
      note("Simulated a renewal payment");
      return { ok: true };
    }
    case "fail_payment": {
      if (!live) throw err(404, "There’s no demo subscription.", "no_subscription");
      const { sub } = upsertSubscription({ ...live, status: "past_due", source_updated_at: now() });
      upsertPayment(demo.payment({ ns, sub, status: "failed" }));
      note("Simulated a failed renewal (past due, grace period)");
      return { ok: true };
    }
    case "refund": {
      const last = payments(ns, "demo").find((p) => p.status === "paid");
      if (!last) throw err(404, "There’s no demo payment to refund.", "no_payment");
      upsertPayment({ ...last, status: "refunded", refunded_cents: last.amount_cents });
      note("Simulated a refund");
      return { ok: true };
    }
    case "expire": {
      if (!live) throw err(404, "There’s no demo subscription.", "no_subscription");
      upsertSubscription({ ...live, status: "expired", ended_at: now(), source_updated_at: now() });
      note("Simulated the subscription expiring");
      return { ok: true };
    }
    case "reset": {
      clearMode(ns, "demo");
      note("Cleared the demo billing data");
      return { ok: true };
    }
    default:
      throw err(404, "Unknown demo action.", "not_found");
  }
}
