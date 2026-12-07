/*
 * KREO's own subscription and payment records, independent of any provider. Providers hand in a
 * normalized state (see providers/README in providers/index.js) and this module stores it:
 * idempotently (same external id → same row), ignoring stale updates (older source timestamp than
 * the one stored), and keeping at most one entitled subscription per brand and mode.
 */
import { randomUUID } from "node:crypto";
import { sql } from "./db.js";
import { ENTITLED } from "./config.js";

const now = () => new Date().toISOString();
const q = {
  byId: sql.prepare("SELECT * FROM billing_subscriptions WHERE id = ?"),
  byExternal: sql.prepare("SELECT * FROM billing_subscriptions WHERE provider = ? AND external_subscription_id = ?"),
  current: sql.prepare(`SELECT * FROM billing_subscriptions WHERE ns = ? AND mode = ? ORDER BY CASE WHEN status IN ('trialing','active','past_due') THEN 0 ELSE 1 END, updated_at DESC LIMIT 1`),
  entitled: sql.prepare(`SELECT * FROM billing_subscriptions WHERE ns = ? AND mode = ? AND status IN ('trialing','active','past_due') LIMIT 1`),
  history: sql.prepare("SELECT * FROM billing_subscriptions WHERE ns = ? AND mode = ? ORDER BY created_at DESC LIMIT 20"),
  insert: sql.prepare(`INSERT INTO billing_subscriptions (id, ns, mode, provider, plan_key, cycle, status, cancel_at_period_end, current_period_start, current_period_end,
    canceled_at, ended_at, amount_cents, currency, external_customer_id, external_subscription_id, external_plan_id, external_status, manage_url, source_updated_at, created_at, updated_at)
    VALUES (@id, @ns, @mode, @provider, @plan_key, @cycle, @status, @cancel_at_period_end, @current_period_start, @current_period_end,
    @canceled_at, @ended_at, @amount_cents, @currency, @external_customer_id, @external_subscription_id, @external_plan_id, @external_status, @manage_url, @source_updated_at, @created_at, @updated_at)`),
  update: sql.prepare(`UPDATE billing_subscriptions SET plan_key = @plan_key, cycle = @cycle, status = @status, cancel_at_period_end = @cancel_at_period_end,
    current_period_start = @current_period_start, current_period_end = @current_period_end, canceled_at = @canceled_at, ended_at = @ended_at,
    amount_cents = @amount_cents, currency = @currency, external_customer_id = @external_customer_id, external_plan_id = @external_plan_id,
    external_status = @external_status, manage_url = @manage_url, source_updated_at = @source_updated_at, updated_at = @updated_at WHERE id = @id`),
  supersede: sql.prepare(`UPDATE billing_subscriptions SET status = 'replaced', ended_at = ?, updated_at = ? WHERE ns = ? AND mode = ? AND id != ? AND status IN ('trialing','active','past_due')`),
  payByExternal: sql.prepare("SELECT * FROM billing_payments WHERE provider = ? AND external_payment_id = ?"),
  payInsert: sql.prepare(`INSERT INTO billing_payments (id, ns, mode, provider, subscription_id, status, amount_cents, refunded_cents, currency, plan_key, cycle, description, receipt_url, failure_reason, external_payment_id, external_status, paid_at, created_at, updated_at)
    VALUES (@id, @ns, @mode, @provider, @subscription_id, @status, @amount_cents, @refunded_cents, @currency, @plan_key, @cycle, @description, @receipt_url, @failure_reason, @external_payment_id, @external_status, @paid_at, @created_at, @updated_at)`),
  payUpdate: sql.prepare(`UPDATE billing_payments SET status = @status, amount_cents = @amount_cents, refunded_cents = @refunded_cents, receipt_url = @receipt_url, failure_reason = @failure_reason,
    external_status = @external_status, paid_at = @paid_at, subscription_id = COALESCE(@subscription_id, subscription_id), updated_at = @updated_at WHERE id = @id`),
  payments: sql.prepare("SELECT * FROM billing_payments WHERE ns = ? AND mode = ? ORDER BY created_at DESC LIMIT ?"),
  clearMode: [sql.prepare("DELETE FROM billing_subscriptions WHERE ns = ? AND mode = ?"), sql.prepare("DELETE FROM billing_payments WHERE ns = ? AND mode = ?"), sql.prepare("DELETE FROM billing_checkouts WHERE ns = ? AND mode = ?")],
};

// The UPDATEs take the whole row object; node:sqlite would otherwise refuse the columns they don't set.
q.update.setAllowUnknownNamedParameters(true);
q.payUpdate.setAllowUnknownNamedParameters(true);

export const subscription = (id) => q.byId.get(id) || null;
export const subscriptionByExternal = (provider, extId) => (extId ? q.byExternal.get(provider, extId) || null : null);
/** The brand's subscription to show: the entitled one, else the most recent. */
export const currentSubscription = (ns, mode) => q.current.get(ns, mode) || null;
export const entitledSubscription = (ns, mode) => q.entitled.get(ns, mode) || null;
export const subscriptionHistory = (ns, mode) => q.history.all(ns, mode);
export const payments = (ns, mode, limit = 50) => q.payments.all(ns, mode, limit);

const tx = (fn) => {
  sql.exec("BEGIN IMMEDIATE");
  try { const r = fn(); sql.exec("COMMIT"); return r; } catch (e) { sql.exec("ROLLBACK"); throw e; }
};

/**
 * Store a subscription state. `s`: { ns, mode, provider, plan_key, cycle, status, cancel_at_period_end,
 * current_period_start, current_period_end, canceled_at, ended_at, amount_cents, currency, external_*,
 * manage_url, source_updated_at, id? }. Returns { sub, changed, stale }.
 */
export function upsertSubscription(s) {
  return tx(() => {
    const prev = s.id ? q.byId.get(s.id) : s.external_subscription_id ? q.byExternal.get(s.provider, s.external_subscription_id) : null;
    if (prev && prev.ns !== s.ns) throw Object.assign(new Error("This subscription belongs to another brand."), { status: 409, code: "ns_mismatch" });
    // Out-of-order delivery: an update older than what we hold never rolls a subscription back.
    if (prev?.source_updated_at && s.source_updated_at && s.source_updated_at < prev.source_updated_at) return { sub: prev, changed: false, stale: true };
    const row = {
      id: prev?.id || s.id || "sub_" + randomUUID(), ns: s.ns, mode: s.mode, provider: s.provider,
      plan_key: s.plan_key ?? prev?.plan_key, cycle: s.cycle ?? prev?.cycle ?? "monthly", status: s.status ?? prev?.status ?? "incomplete",
      cancel_at_period_end: (s.cancel_at_period_end ?? prev?.cancel_at_period_end) ? 1 : 0,
      current_period_start: s.current_period_start ?? prev?.current_period_start ?? null, current_period_end: s.current_period_end ?? prev?.current_period_end ?? null,
      canceled_at: s.canceled_at ?? prev?.canceled_at ?? null, ended_at: s.ended_at ?? prev?.ended_at ?? null,
      amount_cents: s.amount_cents ?? prev?.amount_cents ?? null, currency: s.currency || prev?.currency || "usd",
      external_customer_id: s.external_customer_id ?? prev?.external_customer_id ?? null, external_subscription_id: s.external_subscription_id ?? prev?.external_subscription_id ?? null,
      external_plan_id: s.external_plan_id ?? prev?.external_plan_id ?? null, external_status: s.external_status ?? prev?.external_status ?? null,
      manage_url: s.manage_url ?? prev?.manage_url ?? null, source_updated_at: s.source_updated_at ?? prev?.source_updated_at ?? null,
      created_at: prev?.created_at || now(), updated_at: now(),
    };
    // A membership KREO replaced (upgrade/downgrade) never grants access again, even if a late event says active.
    if (prev?.status === "replaced" && ENTITLED.includes(row.status)) row.status = "replaced";
    if (!row.plan_key) throw Object.assign(new Error("Unknown plan for this subscription."), { status: 422, code: "unknown_plan" });
    // A newly entitled subscription (an upgrade bought as a new membership) replaces the old one.
    if (ENTITLED.includes(row.status)) q.supersede.run(now(), now(), row.ns, row.mode, row.id);
    if (prev) q.update.run(row); else q.insert.run(row);
    const changed = !prev || ["plan_key", "cycle", "status", "cancel_at_period_end", "current_period_end"].some((k) => prev[k] !== row[k]);
    return { sub: q.byId.get(row.id), prev, changed, stale: false };
  });
}

/** Store a payment, once per external id. Returns { payment, created, changed }. */
export function upsertPayment(p) {
  const prev = p.external_payment_id ? q.payByExternal.get(p.provider, p.external_payment_id) : null;
  if (prev && prev.ns !== p.ns) throw Object.assign(new Error("This payment belongs to another brand."), { status: 409, code: "ns_mismatch" });
  const row = {
    id: prev?.id || "pay_" + randomUUID(), ns: p.ns, mode: p.mode, provider: p.provider, subscription_id: p.subscription_id ?? prev?.subscription_id ?? null,
    status: p.status, amount_cents: p.amount_cents ?? prev?.amount_cents ?? 0, refunded_cents: p.refunded_cents ?? prev?.refunded_cents ?? 0, currency: p.currency || prev?.currency || "usd",
    plan_key: p.plan_key ?? prev?.plan_key ?? null, cycle: p.cycle ?? prev?.cycle ?? null, description: p.description ?? prev?.description ?? null,
    receipt_url: p.receipt_url ?? prev?.receipt_url ?? null, failure_reason: p.failure_reason ?? null,
    external_payment_id: p.external_payment_id ?? null, external_status: p.external_status ?? null,
    paid_at: p.paid_at ?? prev?.paid_at ?? null, created_at: prev?.created_at || p.created_at || now(), updated_at: now(),
  };
  if (prev) {
    // A refund never turns back into "paid" because an older "payment succeeded" event arrives late.
    if (["refunded", "partially_refunded"].includes(prev.status) && row.status === "paid") return { payment: prev, created: false, changed: false };
    q.payUpdate.run(row);
    return { payment: q.payByExternal.get(p.provider, p.external_payment_id), created: false, changed: prev.status !== row.status || prev.refunded_cents !== row.refunded_cents };
  }
  q.payInsert.run(row);
  return { payment: row, created: true, changed: true };
}

/** Remove a brand's records of one mode (used only to reset DEMO data). */
export function clearMode(ns, mode) {
  if (mode !== "demo") throw new Error("Only demo billing data can be reset.");
  tx(() => { for (const s of q.clearMode) s.run(ns, mode); });
}
