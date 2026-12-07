/*
 * What a brand's plan allows, and the check features call before doing something limited.
 *
 * Effective plan, in order:
 *   1. a platform admin's override (until its end date, if any)
 *   2. the brand's entitled subscription in this deployment's REAL mode (live, or sandbox on a test
 *      deployment). past_due keeps the plan for BILLING_GRACE_DAYS after the period end.
 *   3. the Free plan
 * Demo subscriptions are never read here: demo activity never grants anything.
 *
 * Enforcement (BILLING_ENFORCEMENT):
 *   off      checks always pass, nothing recorded
 *   observe  checks always pass; what WOULD have been blocked is recorded (default)
 *   enforce  over-limit actions are refused with an upgrade prompt (only after management approves)
 * Nothing is ever deleted on downgrade or expiry: limits only stop NEW usage.
 */
import { sql } from "./db.js";
import { billingConfig } from "./config.js";
import { freePlan, getPlans, LIMITS, planByKey, FEATURES } from "./plans.js";
import { entitledSubscription } from "./subscriptions.js";
import { period, usageOf } from "./usage.js";

const now = () => new Date().toISOString();
const q = {
  override: sql.prepare("SELECT * FROM billing_overrides WHERE ns = ?"),
  setOverride: sql.prepare("INSERT INTO billing_overrides (ns, plan_key, reason, by, until, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (ns) DO UPDATE SET plan_key = excluded.plan_key, reason = excluded.reason, by = excluded.by, until = excluded.until, created_at = excluded.created_at"),
  clearOverride: sql.prepare("DELETE FROM billing_overrides WHERE ns = ?"),
  overrides: sql.prepare("SELECT * FROM billing_overrides ORDER BY created_at DESC LIMIT 200"),
  observe: sql.prepare("INSERT INTO billing_observations (ns, period, key, plan_key, count, last_at) VALUES (?, ?, ?, ?, 1, ?) ON CONFLICT (ns, period, key) DO UPDATE SET count = count + 1, plan_key = excluded.plan_key, last_at = excluded.last_at"),
  observations: sql.prepare("SELECT * FROM billing_observations WHERE ns = ? AND period = ?"),
  allObservations: sql.prepare("SELECT ns, key, plan_key, count, last_at FROM billing_observations WHERE period = ? ORDER BY count DESC LIMIT 200"),
};

/** The mode whose subscriptions grant real access on this deployment. */
export function realMode() {
  // Whop defaults to its sandbox; only WHOP_ENVIRONMENT=production makes subscriptions "live".
  const env = String(process.env.WHOP_ENVIRONMENT || "").toLowerCase();
  return billingConfig().provider === "whop" && env !== "production" ? "sandbox" : "live";
}

export function activeOverride(ns) {
  const o = q.override.get(ns);
  if (!o) return null;
  if (o.until && o.until < now()) return null;
  return o;
}
export const setOverride = (ns, planKey, reason, by, until = null) => q.setOverride.run(ns, planKey, reason, by, until, now());
export const clearOverride = (ns) => q.clearOverride.run(ns);
export const listOverrides = () => q.overrides.all();

/** Whether a past-due subscription is still inside its grace period. */
function inGrace(sub) {
  if (sub.status !== "past_due") return true;
  const end = Date.parse(sub.current_period_end || sub.updated_at);
  if (!Number.isFinite(end)) return true;
  return Date.now() < end + billingConfig().graceDays * 86_400_000;
}

/** `{ plan, source: 'override'|'subscription'|'free', subscription?, override?, grace? }` */
export function effectivePlan(ns) {
  const o = activeOverride(ns);
  if (o) {
    const plan = planByKey(o.plan_key);
    if (plan) return { plan, source: "override", override: o };
  }
  const sub = entitledSubscription(ns, realMode());
  if (sub && inGrace(sub)) {
    const plan = planByKey(sub.plan_key);
    if (plan) return { plan, source: "subscription", subscription: sub, grace: sub.status === "past_due" };
  }
  return { plan: freePlan(), source: "free" };
}

/** Usage against the effective plan's limits: `[{ key, label, per, used, limit, over }]`. */
export function usageReport(ns) {
  const { plan } = effectivePlan(ns);
  const used = usageOf(ns);
  return LIMITS.map(([key, label, per]) => {
    const limit = plan.limits[key] ?? null;
    return { key, label, per, used: used[key] ?? 0, limit, over: limit !== null && (used[key] ?? 0) > limit };
  });
}

export const featureList = (plan) => FEATURES.map(([key, label]) => ({ key, label, included: Boolean(plan.features[key]) }));

/** Would adding `add` more of `key` stay within the plan? Pure check: never blocks, never records. */
export function check(ns, key, add = 1) {
  const { plan } = effectivePlan(ns);
  const isFeature = FEATURES.some(([k]) => k === key);
  if (isFeature) return { allowed: Boolean(plan.features[key]), plan: plan.key, feature: true };
  const limit = plan.limits[key];
  if (limit === undefined || limit === null) return { allowed: true, plan: plan.key, limit: null };
  const used = usageOf(ns)[key] ?? 0;
  return { allowed: used + add <= limit, plan: plan.key, limit, used };
}

/**
 * Call before a limited action. Off/observe: never throws (observe records what would have been
 * blocked). Enforce: throws 402 plan_limit with a message pointing at the pricing page.
 * Never throws for its own errors: a billing bug must not break the feature it guards.
 */
export function guard(ns, key, add = 1) {
  if (!ns) return;
  let r;
  const mode = billingConfig().enforcement;
  if (mode === "off") return;
  try { r = check(ns, key, add); } catch (e) { console.error("[billing guard]", e.message); return; }
  if (r.allowed) return;
  if (mode === "observe") {
    try { q.observe.run(ns, period(), key, r.plan, now()); } catch { /* observation is best effort */ }
    return;
  }
  const label = (LIMITS.find(([k]) => k === key) || FEATURES.find(([k]) => k === key) || [key, key])[1];
  const plan = planByKey(r.plan)?.name || r.plan;
  const msg = r.feature
    ? `${label} isn’t included in the ${plan} plan. Upgrade in Settings → Plan & billing.`
    : `Your ${plan} plan allows ${r.limit} ${label.toLowerCase()}${LIMITS.find(([k]) => k === key)?.[2] === "month" ? " a month" : ""}. Upgrade in Settings → Plan & billing to add more.`;
  throw Object.assign(new Error(msg), { status: 402, code: "plan_limit", field: key });
}

export const observations = (ns) => q.observations.all(ns, period());
export const allObservations = () => q.allObservations.all(period());
export { getPlans };
