/*
 * DEMO billing: simulated, local, no network and no card details. Everything it creates is stored
 * with mode = 'demo', which entitlements never read, so demo activity grants nothing real.
 * It exists so the pricing page, checkout flow and billing dashboard can be shown before any
 * provider credentials exist. Every record it makes says DEMO.
 *
 * Only available when BILLING_DEMO=on, and only to platform admins or BILLING_DEMO_ACCOUNTS.
 */
import { randomUUID } from "node:crypto";

const addMonths = (iso, n) => { const d = new Date(iso); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString(); };
export const periodEnd = (start, cycle) => addMonths(start, cycle === "yearly" ? 12 : 1);

export const demo = {
  id: "demo",
  label: "Demo (simulated)",
  /** A simulated subscription state for a completed demo checkout. */
  activate({ ns, plan, cycle, trial }) {
    const start = new Date().toISOString();
    const end = trial && plan.trialDays ? new Date(Date.now() + plan.trialDays * 86_400_000).toISOString() : periodEnd(start, cycle);
    return {
      ns, mode: "demo", provider: "demo", plan_key: plan.key, cycle, status: trial && plan.trialDays ? "trialing" : "active",
      cancel_at_period_end: 0, current_period_start: start, current_period_end: end, canceled_at: null, ended_at: null,
      amount_cents: cycle === "yearly" ? plan.yearly : plan.monthly, currency: "usd",
      external_customer_id: "demo_cus_" + ns.slice(0, 8), external_subscription_id: "demo_mem_" + randomUUID(), external_plan_id: `demo_${plan.key}_${cycle}`,
      external_status: "demo", manage_url: null, source_updated_at: start,
    };
  },
  /** A simulated payment row (clearly labelled DEMO, no receipt link to a real provider). */
  payment({ ns, sub, status, reason }) {
    const at = new Date().toISOString();
    return {
      ns, mode: "demo", provider: "demo", subscription_id: sub.id, status, amount_cents: sub.amount_cents || 0, currency: sub.currency,
      plan_key: sub.plan_key, cycle: sub.cycle, description: `DEMO · ${sub.plan_key} (${sub.cycle})`,
      receipt_url: null, failure_reason: status === "failed" ? reason || "DEMO: card declined (simulated)" : null,
      external_payment_id: "demo_pay_" + randomUUID(), external_status: "demo", paid_at: status === "paid" ? at : null, created_at: at,
    };
  },
};
