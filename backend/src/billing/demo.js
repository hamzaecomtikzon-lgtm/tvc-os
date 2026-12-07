/*
 * DEMO billing engine. A simulated subscription lifecycle on the SAME billing tables as real billing,
 * with every row stored as mode = 'demo' (entitlements never read demo rows, so nothing real changes).
 *
 * Rules (one place, enforced on the server; the UI only mirrors `eligibility`):
 *   statuses   trialing → active ⇄ past_due → expired;  canceled = ended immediately;  expired = ended at
 *              period end, trial end or grace end.  cancel_at_period_end = scheduled cancellation.
 *   new / reactivation   checkout (card required, even for a trial). A trial is offered once per brand.
 *   upgrade              higher plan, or monthly → yearly: immediate, charged now minus a credit for
 *                        unused time (simulated proration); a new billing period starts today.
 *   downgrade            lower plan, or yearly → monthly: scheduled for the period end, no charge now.
 *   period end           (advance_period) renews and applies a scheduled change, converts a trial, or
 *                        ends a cancelled subscription. A failed charge → past_due with a grace period.
 *   past_due             retry the payment (with any card), or end the grace period → expired.
 *   refunds              full or partial, never more than what's left to refund on that payment.
 *   requests             every action carries a requestId; the same id never runs twice. Actions that
 *                        change the subscription can carry `version` (its updatedAt) to refuse stale screens.
 * Only the synthetic test cards below are accepted; no card number, CVC or real card data is ever stored.
 * Prices, taxes, promo codes and proration here are illustrative, not policies.
 */
import { randomUUID } from "node:crypto";
import { sql } from "./db.js";
import { billingConfig, ENTITLED } from "./config.js";
import { getPlans, planByKey } from "./plans.js";
import * as audit from "../audit.js";

const MODE = "demo";
const DAY = 86_400_000;
const now = () => new Date().toISOString();
const err = (status, message, code) => Object.assign(new Error(message), { status, code });

/* ---------- synthetic test cards (public test numbers; nothing else is accepted) ---------- */
export const TEST_CARDS = [
  { id: "visa_ok", number: "4242 4242 4242 4242", brand: "Visa", last4: "4242", scenario: "success", label: "Payment succeeds" },
  { id: "mc_ok", number: "5555 5555 5555 4444", brand: "Mastercard", last4: "4444", scenario: "success", label: "Payment succeeds (Mastercard)" },
  { id: "visa_3ds", number: "4000 0025 0000 3155", brand: "Visa", last4: "3155", scenario: "auth", label: "Requires authentication (3-D Secure)" },
  { id: "visa_decline", number: "4000 0000 0000 0002", brand: "Visa", last4: "0002", scenario: "declined", label: "Card declined" },
  { id: "visa_funds", number: "4000 0000 0000 9995", brand: "Visa", last4: "9995", scenario: "insufficient_funds", label: "Insufficient funds" },
  { id: "visa_expired", number: "4000 0000 0000 0069", brand: "Visa", last4: "0069", scenario: "expired_card", label: "Expired card" },
  { id: "visa_cvc", number: "4000 0000 0000 0127", brand: "Visa", last4: "0127", scenario: "incorrect_cvc", label: "Incorrect CVC" },
  { id: "visa_later", number: "4000 0000 0000 0341", brand: "Visa", last4: "0341", scenario: "fails_later", label: "Succeeds now, renewals fail" },
];
const FAILURES = {
  declined: "Your card was declined.",
  insufficient_funds: "Your card has insufficient funds.",
  expired_card: "Your card has expired.",
  incorrect_cvc: "Your card’s security code is incorrect.",
  auth_failed: "Authentication failed. The bank didn’t approve the payment.",
  fails_later: "Your card was declined.",
};
// Illustrative only (not a tax policy): rate by billing country.
export const DEMO_TAX = { GB: 20, DE: 19, FR: 20, NL: 21, ES: 21, IT: 22, IE: 23, CA: 5, AU: 10, IN: 18, AE: 5, SG: 9, US: 0, PK: 0 };
// Illustrative promo codes, applied to the first payment only.
export const DEMO_PROMOS = { DEMO10: { pct: 10, label: "DEMO10 · 10% off" }, LAUNCH20: { pct: 20, label: "LAUNCH20 · 20% off" } };

/* ---------- statements ---------- */
const SUB_COLS = ["id", "ns", "mode", "provider", "plan_key", "cycle", "status", "cancel_at_period_end", "current_period_start", "current_period_end", "canceled_at", "ended_at",
  "amount_cents", "currency", "external_customer_id", "external_subscription_id", "external_plan_id", "external_status", "manage_url", "source_updated_at", "created_at", "updated_at",
  "scheduled_plan_key", "scheduled_cycle", "trial_end", "grace_until", "payment_method_id", "end_reason"];
const PAY_COLS = ["id", "ns", "mode", "provider", "subscription_id", "status", "amount_cents", "refunded_cents", "currency", "plan_key", "cycle", "description", "receipt_url", "failure_reason",
  "external_payment_id", "external_status", "paid_at", "created_at", "updated_at", "kind", "invoice_number", "subtotal_cents", "discount_cents", "credit_cents", "tax_cents", "tax_rate",
  "promo_code", "method_label", "period_start", "period_end", "failure_code", "refunds"];
const ins = (t, cols) => sql.prepare(`INSERT INTO ${t} (${cols.join(", ")}) VALUES (${cols.map((c) => "@" + c).join(", ")})`);
const upd = (t, cols) => sql.prepare(`UPDATE ${t} SET ${cols.filter((c) => c !== "id").map((c) => `${c} = @${c}`).join(", ")} WHERE id = @id`);
const q = {
  subInsert: ins("billing_subscriptions", SUB_COLS), subUpdate: upd("billing_subscriptions", SUB_COLS),
  payInsert: ins("billing_payments", PAY_COLS), payUpdate: upd("billing_payments", PAY_COLS),
  entitled: sql.prepare("SELECT * FROM billing_subscriptions WHERE ns = ? AND mode = 'demo' AND status IN ('trialing','active','past_due') LIMIT 1"),
  latest: sql.prepare("SELECT * FROM billing_subscriptions WHERE ns = ? AND mode = 'demo' ORDER BY CASE WHEN status IN ('trialing','active','past_due') THEN 0 ELSE 1 END, updated_at DESC LIMIT 1"),
  anySub: sql.prepare("SELECT COUNT(*) AS n, SUM(CASE WHEN trial_end IS NOT NULL THEN 1 ELSE 0 END) AS trials FROM billing_subscriptions WHERE ns = ? AND mode = 'demo'"),
  subs: sql.prepare("SELECT * FROM billing_subscriptions WHERE ns = ? AND mode = 'demo' ORDER BY created_at DESC LIMIT 20"),
  pays: sql.prepare("SELECT * FROM billing_payments WHERE ns = ? AND mode = 'demo' ORDER BY created_at DESC, rowid DESC LIMIT 1000"),
  pay: sql.prepare("SELECT * FROM billing_payments WHERE id = ? AND ns = ? AND mode = 'demo'"),
  openInvoice: sql.prepare("SELECT * FROM billing_payments WHERE ns = ? AND mode = 'demo' AND subscription_id = ? AND status = 'failed' AND invoice_number IS NOT NULL ORDER BY created_at DESC LIMIT 1"),
  invoiceCount: sql.prepare("SELECT COUNT(DISTINCT invoice_number) AS n FROM billing_payments WHERE ns = ? AND mode = 'demo' AND invoice_number IS NOT NULL"),
  lastPaid: sql.prepare("SELECT * FROM billing_payments WHERE ns = ? AND mode = 'demo' AND subscription_id = ? AND status IN ('paid','partially_refunded') AND amount_cents > 0 ORDER BY created_at DESC LIMIT 1"),
  methods: sql.prepare("SELECT * FROM billing_payment_methods WHERE ns = ? AND mode = 'demo' ORDER BY is_default DESC, created_at"),
  method: sql.prepare("SELECT * FROM billing_payment_methods WHERE id = ? AND ns = ? AND mode = 'demo'"),
  methodInsert: sql.prepare("INSERT INTO billing_payment_methods (id, ns, mode, brand, last4, exp_month, exp_year, holder, scenario, is_default, created_at) VALUES (?, ?, 'demo', ?, ?, ?, ?, ?, ?, ?, ?)"),
  methodClearDefault: sql.prepare("UPDATE billing_payment_methods SET is_default = 0 WHERE ns = ? AND mode = 'demo'"),
  methodSetDefault: sql.prepare("UPDATE billing_payment_methods SET is_default = 1 WHERE id = ? AND ns = ? AND mode = 'demo'"),
  methodDelete: sql.prepare("DELETE FROM billing_payment_methods WHERE id = ? AND ns = ? AND mode = 'demo'"),
  profile: sql.prepare("SELECT data, updated_at FROM billing_profiles WHERE ns = ? AND mode = 'demo'"),
  profilePut: sql.prepare("INSERT INTO billing_profiles (ns, mode, data, updated_at) VALUES (?, 'demo', ?, ?) ON CONFLICT (ns, mode) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at"),
  reqGet: sql.prepare("SELECT result FROM billing_requests WHERE ns = ? AND key = ?"),
  reqPut: sql.prepare("INSERT OR IGNORE INTO billing_requests (ns, key, action, result, created_at) VALUES (?, ?, ?, ?, ?)"),
  reset: ["billing_subscriptions", "billing_payments", "billing_checkouts", "billing_payment_methods", "billing_profiles"].map((t) => sql.prepare(`DELETE FROM ${t} WHERE ns = ? AND mode = 'demo'`)),
  resetReq: sql.prepare("DELETE FROM billing_requests WHERE ns = ?"),
};
q.subUpdate.setAllowUnknownNamedParameters(true);
q.payUpdate.setAllowUnknownNamedParameters(true);

/* ---------- money and dates ---------- */
const addCycle = (iso, cycle, n = 1) => { const d = new Date(iso); d.setUTCMonth(d.getUTCMonth() + (cycle === "yearly" ? 12 : 1) * n); return d.toISOString(); };
const priceOf = (plan, cycle) => (cycle === "yearly" ? plan.yearly : plan.monthly) || 0;
const rankOf = (key) => getPlans().plans.findIndex((p) => p.key === key);
const perMonth = (plan, cycle) => priceOf(plan, cycle) / (cycle === "yearly" ? 12 : 1);
const profileOf = (ns) => { const r = q.profile.get(ns); try { return r ? { ...JSON.parse(r.data), updatedAt: r.updated_at } : null; } catch { return null; } };
const taxRate = (ns, country) => DEMO_TAX[String(country || profileOf(ns)?.country || "").toUpperCase()] ?? 0;

/** Unused value of the current period, in cents (simulated proration). */
function creditFor(sub) {
  if (!sub || sub.status !== "active") return 0;
  const plan = planByKey(sub.plan_key);
  if (!plan) return 0;
  const start = Date.parse(sub.current_period_start), end = Date.parse(sub.current_period_end);
  if (!(end > start)) return 0;
  const left = Math.min(1, Math.max(0, (end - Math.max(Date.now(), start)) / (end - start)));
  return Math.round(priceOf(plan, sub.cycle) * left);
}

/** Totals for a charge: subtotal − credit − discount, then tax on the rest. */
function totals(ns, { subtotal, credit = 0, promo, country }) {
  const p = promo ? DEMO_PROMOS[String(promo).toUpperCase()] : null;
  const afterCredit = Math.max(0, subtotal - credit);
  const discount = p ? Math.round(afterCredit * p.pct / 100) : 0;
  const rate = taxRate(ns, country);
  const taxable = afterCredit - discount;
  const tax = Math.round(taxable * rate / 100);
  return { subtotal, credit: Math.min(credit, subtotal), discount, promo: p ? String(promo).toUpperCase() : null, promoLabel: p?.label || null, taxRate: rate, tax, total: taxable + tax };
}

/** What a checkout for plan+cycle would do for this brand right now. Throws when it isn't allowed. */
function plan_(ns, { plan: key, cycle, trial, promo, country }) {
  const plan = planByKey(key);
  if (!plan) throw err(404, "That plan doesn’t exist.", "unknown_plan");
  if (plan.contact) throw err(409, "Enterprise is arranged with our team: use Contact sales.", "contact_sales");
  if (plan.key === "free") throw err(409, "Free needs no checkout. To move to Free, cancel the current plan.", "free_plan");
  if (!["monthly", "yearly"].includes(cycle)) throw err(400, "Pick monthly or yearly.", "bad_cycle");
  if (promo && !DEMO_PROMOS[String(promo).toUpperCase()]) throw err(422, "That promo code isn’t valid.", "bad_promo");
  const cur = q.entitled.get(ns);
  const counts = q.anySub.get(ns);
  const trialUsed = Boolean(counts.trials);
  const base = { plan, cycle, price: priceOf(plan, cycle) };
  if (!cur) {
    const kind = counts.n ? "reactivation" : "new";
    const withTrial = Boolean(trial) && plan.trialDays > 0 && !trialUsed;
    if (trial && !withTrial) throw err(409, trialUsed ? "This brand has already used its free trial." : "This plan has no trial.", "no_trial");
    const t = totals(ns, { subtotal: withTrial ? 0 : base.price, promo: withTrial ? null : promo, country });
    const start = now();
    const end = withTrial ? new Date(Date.now() + plan.trialDays * DAY).toISOString() : addCycle(start, cycle);
    return { ...base, kind, effective: "now", trial: withTrial ? { days: plan.trialDays, endsAt: end } : null, trialAvailable: plan.trialDays > 0 && !trialUsed, ...t, periodStart: start, periodEnd: end, renewsAt: end, recurring: totals(ns, { subtotal: base.price, country }).total };
  }
  if (cur.status === "past_due") throw err(409, "The last payment failed. Retry the payment before changing plan.", "past_due");
  const curPlan = planByKey(cur.plan_key);
  if (cur.plan_key === plan.key && cur.cycle === cycle) throw err(409, "You’re already on this plan.", "same_plan");
  const up = rankOf(plan.key) > rankOf(cur.plan_key) || (plan.key === cur.plan_key && cycle === "yearly") || (rankOf(plan.key) === rankOf(cur.plan_key) && perMonth(plan, cycle) > perMonth(curPlan, cur.cycle));
  if (!up) {
    // Downgrades and yearly → monthly wait for the period end; nothing is charged now.
    return { ...base, kind: plan.key === cur.plan_key ? "cycle_change" : "downgrade", effective: "period_end", startsAt: cur.current_period_end, ...totals(ns, { subtotal: 0, country }), recurring: totals(ns, { subtotal: base.price, country }).total, renewsAt: cur.current_period_end };
  }
  if (cur.status === "trialing") {
    // Upgrading during a trial switches the plan; the trial continues and nothing is charged yet.
    return { ...base, kind: plan.key === cur.plan_key ? "cycle_change" : "upgrade", effective: "now", trial: { days: 0, endsAt: cur.trial_end || cur.current_period_end }, ...totals(ns, { subtotal: 0, country }), periodStart: cur.current_period_start, periodEnd: cur.current_period_end, renewsAt: cur.current_period_end, recurring: totals(ns, { subtotal: base.price, country }).total };
  }
  const credit = creditFor(cur);
  const start = now();
  const end = addCycle(start, cycle);
  return { ...base, kind: plan.key === cur.plan_key ? "cycle_change" : "upgrade", effective: "now", ...totals(ns, { subtotal: base.price, credit, promo, country }), periodStart: start, periodEnd: end, renewsAt: end, recurring: totals(ns, { subtotal: base.price, country }).total };
}

/** Public quote for the checkout's order summary (the checkout itself recomputes it). */
export function demoQuote(ns, body) {
  const r = plan_(ns, body);
  const { plan, ...rest } = r;
  return { ...rest, plan: plan.key, planName: plan.name };
}

/* ---------- rows ---------- */
function writeSub(row, isNew) {
  const full = Object.fromEntries(SUB_COLS.map((c) => [c, row[c] ?? null]));
  full.updated_at = now();
  full.source_updated_at = full.updated_at;
  (isNew ? q.subInsert : q.subUpdate).run(full);
  return sql.prepare("SELECT * FROM billing_subscriptions WHERE id = ?").get(full.id);
}
const nextInvoice = (ns) => `KREO-DEMO-${String(q.invoiceCount.get(ns).n + 1).padStart(5, "0")}`;
function writePay(p) {
  const at = now();
  const row = Object.fromEntries(PAY_COLS.map((c) => [c, p[c] ?? null]));
  Object.assign(row, { id: "pay_" + randomUUID(), mode: MODE, provider: "demo", currency: "usd", refunded_cents: 0, discount_cents: p.discount_cents || 0, credit_cents: p.credit_cents || 0, tax_cents: p.tax_cents || 0,
    external_payment_id: "demo_ch_" + randomUUID().slice(0, 18), external_status: "demo", created_at: at, updated_at: at, paid_at: p.status === "paid" ? at : null, refunds: "[]" });
  q.payInsert.run(row);
  return row;
}
const methodLabel = (m) => (m ? `${m.brand} •••• ${m.last4}` : null);
const KIND_TEXT = { new: "New subscription", reactivation: "Reactivation", upgrade: "Upgrade", cycle_change: "Billing frequency change", renewal: "Renewal", trial_start: "Trial started", trial_conversion: "Trial converted", retry: "Payment retry" };

/** Run a (simulated) charge on a card scenario. Returns { ok, code?, message? }. */
function charge(scenario, { renewal, authResult } = {}) {
  if (scenario === "success") return { ok: true };
  if (scenario === "fails_later") return renewal ? { ok: false, code: "fails_later" } : { ok: true };
  if (scenario === "auth") {
    if (renewal) return { ok: false, code: "auth_failed", message: "The bank asked for authentication, which can’t happen on an automatic renewal." };
    if (!authResult) return { requiresAction: true };
    return authResult === "approve" ? { ok: true } : { ok: false, code: "auth_failed" };
  }
  return { ok: false, code: scenario };
}

/** The card to charge: a saved method (methodId) or a new synthetic card (cardId + holder + expiry). */
function cardFor(ns, body, { forAdd } = {}) {
  if (body.methodId) {
    const m = q.method.get(body.methodId, ns);
    if (!m) throw err(404, "That payment method doesn’t exist.", "no_method");
    return { method: m, scenario: m.scenario, isNew: false };
  }
  const card = TEST_CARDS.find((c) => c.id === body.cardId);
  if (!card) throw err(422, "Demo mode only accepts the listed test cards. Never enter a real card.", "test_cards_only");
  const holder = String(body.holder || "").trim().slice(0, 80);
  if (!holder) throw err(422, "Enter the cardholder name.", "holder_required");
  const m = Number(body.expMonth), y = Number(body.expYear);
  const exp = new Date(Date.UTC(y < 100 ? 2000 + y : y, m, 1));
  if (!(m >= 1 && m <= 12) || !(exp.getTime() > Date.now())) throw err(422, "Enter a future expiry date.", "bad_expiry");
  if (forAdd && !["success", "auth", "fails_later"].includes(card.scenario)) return { card, holder, expMonth: m, expYear: exp.getUTCFullYear(), scenario: card.scenario, isNew: true, rejected: true };
  return { card, holder, expMonth: m, expYear: exp.getUTCFullYear(), scenario: card.scenario, isNew: true };
}
function saveMethod(ns, c, makeDefault) {
  const id = "pm_demo_" + randomUUID().slice(0, 12);
  const first = !q.methods.all(ns).length;
  if (makeDefault || first) q.methodClearDefault.run(ns);
  q.methodInsert.run(id, ns, c.card.brand, c.card.last4, c.expMonth, c.expYear, c.holder, c.card.scenario, makeDefault || first ? 1 : 0, now());
  return q.method.get(id, ns);
}
const defaultMethod = (ns) => q.methods.all(ns).find((m) => m.is_default) || null;
const failMessage = (r) => r.message || FAILURES[r.code] || "The payment failed.";

/* ---------- eligibility: what can be done right now (mirrors the checks in each action) ---------- */
export function eligibility(ns) {
  const sub = q.entitled.get(ns);
  const methods = q.methods.all(ns);
  const paid = q.pays.all(ns).filter((p) => ["paid", "partially_refunded"].includes(p.status) && p.amount_cents > p.refunded_cents);
  const no = (reason) => ({ allowed: false, reason });
  const yes = { allowed: true };
  const st = sub?.status;
  return {
    checkout: st === "past_due" ? no("Retry the failed payment first.") : yes,
    scheduleChange: !sub ? no("There’s no subscription.") : st === "past_due" ? no("Retry the failed payment first.") : sub.cancel_at_period_end ? no("Resume the subscription first.") : yes,
    cancelScheduledChange: sub?.scheduled_plan_key ? yes : no("No plan change is scheduled."),
    cancelAtPeriodEnd: !sub ? no("There’s no subscription.") : st === "past_due" ? no("A past-due subscription can only be cancelled immediately.") : sub.cancel_at_period_end ? no("Cancellation is already scheduled.") : yes,
    cancelNow: sub ? yes : no("There’s no subscription."),
    resume: sub?.cancel_at_period_end ? yes : no(sub ? "The subscription isn’t scheduled to cancel." : "There’s no subscription."),
    advancePeriod: !sub ? no("There’s no subscription.") : st === "past_due" ? no("Retry the payment or end the grace period.") : yes,
    failRenewal: !sub ? no("There’s no subscription.") : st !== "active" ? no(st === "trialing" ? "Use “Advance to period end” with a failing card to end a trial unpaid." : "Only an active subscription can renew.") : sub.cancel_at_period_end ? no("A cancelled subscription doesn’t renew.") : !defaultMethod(ns) ? no("Add a payment method first.") : yes,
    retryPayment: st === "past_due" ? yes : no("There’s no failed payment to retry."),
    endGrace: st === "past_due" ? yes : no("Only a past-due subscription has a grace period."),
    refund: paid.length ? yes : no("There’s no payment left to refund."),
    removeMethod: methods.length ? yes : no("No saved payment methods."),
    reset: yes,
  };
}

/* ---------- the view ---------- */
const subView = (s) => !s ? null : {
  id: s.id, reference: "SUB-" + s.id.slice(4, 12).toUpperCase(), mode: s.mode, provider: s.provider, plan: s.plan_key, planName: planByKey(s.plan_key)?.name || s.plan_key, cycle: s.cycle, status: s.status,
  cancelAtPeriodEnd: Boolean(s.cancel_at_period_end), periodStart: s.current_period_start, periodEnd: s.current_period_end, canceledAt: s.canceled_at, endedAt: s.ended_at, endReason: s.end_reason,
  amountCents: s.amount_cents, currency: s.currency, trialEnd: s.trial_end, graceUntil: s.grace_until, scheduledPlan: s.scheduled_plan_key, scheduledPlanName: s.scheduled_plan_key ? planByKey(s.scheduled_plan_key)?.name : null,
  scheduledCycle: s.scheduled_cycle, paymentMethodId: s.payment_method_id, createdAt: s.created_at, updatedAt: s.updated_at,
};
export const payView = (p) => {
  const collected = ["paid", "partially_refunded", "refunded"].includes(p.status) ? p.amount_cents : 0;
  let refunds = [];
  try { refunds = JSON.parse(p.refunds || "[]"); } catch { /* none */ }
  return {
    id: p.id, reference: p.external_payment_id, invoiceNumber: p.invoice_number, mode: p.mode, provider: p.provider, kind: p.kind, kindLabel: KIND_TEXT[p.kind] || p.description || "Payment",
    status: p.status, plan: p.plan_key, planName: planByKey(p.plan_key)?.name || p.plan_key, cycle: p.cycle, description: p.description,
    subtotalCents: p.subtotal_cents ?? p.amount_cents, discountCents: p.discount_cents || 0, creditCents: p.credit_cents || 0, taxCents: p.tax_cents || 0, taxRate: p.tax_rate, promoCode: p.promo_code,
    amountCents: p.amount_cents, collectedCents: collected, refundedCents: p.refunded_cents || 0, netCents: collected - (p.refunded_cents || 0), currency: p.currency,
    method: p.method_label, periodStart: p.period_start, periodEnd: p.period_end, failureCode: p.failure_code, failureReason: p.failure_reason, receiptUrl: p.receipt_url,
    refunds, paidAt: p.paid_at, createdAt: p.created_at, subscriptionId: p.subscription_id,
  };
};
const methodView = (m) => ({ id: m.id, brand: m.brand, last4: m.last4, expMonth: m.exp_month, expYear: m.exp_year, holder: m.holder, isDefault: Boolean(m.is_default), scenario: m.scenario, label: TEST_CARDS.find((c) => c.last4 === m.last4)?.label || null });

export function demoState(ns) {
  const cur = q.latest.get(ns);
  const live = cur && ENTITLED.includes(cur.status) ? cur : null;
  let upcoming = null;
  if (live && !live.cancel_at_period_end && live.status !== "past_due") {
    const plan = planByKey(live.scheduled_plan_key || live.plan_key);
    const cycle = live.scheduled_cycle || live.cycle;
    if (plan) upcoming = { date: live.current_period_end, plan: plan.key, planName: plan.name, cycle, ...totals(ns, { subtotal: priceOf(plan, cycle) }) };
  }
  let due = null;
  if (live?.status === "past_due") { const inv = q.openInvoice.get(ns, live.id); if (inv) due = { invoiceNumber: inv.invoice_number, amountCents: inv.amount_cents, graceUntil: live.grace_until }; }
  const pays = q.pays.all(ns).map(payView);
  const sum = (f) => pays.reduce((a, p) => a + f(p), 0);
  const counts = q.anySub.get(ns);
  return {
    subscription: subView(cur), history: q.subs.all(ns).map(subView), payments: pays,
    totals: { collectedCents: sum((p) => p.collectedCents), refundedCents: sum((p) => p.refundedCents), netCents: sum((p) => p.netCents), failedCount: pays.filter((p) => p.status === "failed").length },
    upcoming, due, methods: q.methods.all(ns).map(methodView), profile: profileOf(ns), eligibility: eligibility(ns), trialUsed: Boolean(counts.trials),
    cards: TEST_CARDS, promos: Object.entries(DEMO_PROMOS).map(([code, p]) => ({ code, label: p.label })), taxRates: DEMO_TAX, graceDays: billingConfig().graceDays,
  };
}

/* ---------- actions ---------- */
const tx = (fn) => { sql.exec("BEGIN IMMEDIATE"); try { const r = fn(); sql.exec("COMMIT"); return r; } catch (e) { sql.exec("ROLLBACK"); throw e; } };
const need = (e, key) => { if (!e[key].allowed) throw err(409, e[key].reason, "not_allowed"); };

function newSubRow(ns, q_, method) {
  const id = "sub_" + randomUUID();
  return {
    id, ns, mode: MODE, provider: "demo", plan_key: q_.plan.key, cycle: q_.cycle, status: q_.trial ? "trialing" : "active", cancel_at_period_end: 0,
    current_period_start: q_.periodStart, current_period_end: q_.periodEnd, amount_cents: q_.price, currency: "usd",
    external_customer_id: "demo_cus_" + ns.slice(0, 8), external_subscription_id: "demo_sub_" + randomUUID().slice(0, 18), external_plan_id: `demo_${q_.plan.key}_${q_.cycle}`, external_status: "demo",
    created_at: now(), trial_end: q_.trial ? q_.periodEnd : null, payment_method_id: method?.id || null,
  };
}

const ACTIONS = {
  quote: (ns, b) => demoQuote(ns, b),

  checkout(ns, b) {
    const qt = plan_(ns, b);
    if (qt.effective !== "now") throw err(409, "Downgrades take effect at the end of the billing period: schedule the change instead.", "use_schedule");
    const card = cardFor(ns, b);
    const needsCharge = qt.total > 0;
    // Even with nothing to pay now (trial, upgrade during a trial), the card is checked like a $0 authorization.
    const r = charge(card.scenario, { authResult: b.authResult });
    if (r.requiresAction) return { requiresAction: true, message: "Your bank wants to confirm this payment." };
    const cur = q.entitled.get(ns);
    const label = card.isNew ? `${card.card.brand} •••• ${card.card.last4}` : methodLabel(card.method);
    if (!r.ok) {
      // A failed checkout issues no invoice and changes no subscription; the attempt is listed as failed.
      writePay({ ns, subscription_id: cur?.id || null, status: "failed", amount_cents: qt.total, subtotal_cents: qt.subtotal, discount_cents: qt.discount, credit_cents: qt.credit, tax_cents: qt.tax, tax_rate: qt.taxRate,
        promo_code: qt.promo, plan_key: qt.plan.key, cycle: qt.cycle, kind: qt.kind, description: `${KIND_TEXT[qt.kind]} · ${qt.plan.name} (${qt.cycle})`, method_label: label, failure_code: r.code, failure_reason: failMessage(r) });
      return { ok: false, code: r.code, message: failMessage(r) };
    }
    if (b.profile) saveProfile(ns, b.profile);
    const method = card.isNew ? saveMethod(ns, card, b.makeDefault !== false) : card.method;
    let sub;
    if (!cur) {
      sub = writeSub(newSubRow(ns, qt, method), true);
    } else {
      sub = writeSub({ ...cur, plan_key: qt.plan.key, cycle: qt.cycle, amount_cents: qt.price, cancel_at_period_end: 0, canceled_at: null, scheduled_plan_key: null, scheduled_cycle: null,
        payment_method_id: method.id, ...(cur.status === "trialing" ? {} : { status: "active", current_period_start: qt.periodStart, current_period_end: qt.periodEnd }) }, false);
    }
    const kind = qt.trial && !cur ? "trial_start" : qt.kind;
    let payment = null;
    if (needsCharge || kind === "trial_start" || kind === "new" || kind === "reactivation") {
      payment = writePay({ ns, subscription_id: sub.id, status: "paid", amount_cents: qt.total, subtotal_cents: qt.subtotal, discount_cents: qt.discount, credit_cents: qt.credit, tax_cents: qt.tax, tax_rate: qt.taxRate,
        promo_code: qt.promo, plan_key: qt.plan.key, cycle: qt.cycle, kind, invoice_number: nextInvoice(ns), description: `${KIND_TEXT[kind]} · ${qt.plan.name} (${qt.cycle})`, method_label: methodLabel(method),
        period_start: sub.current_period_start, period_end: sub.current_period_end });
    }
    return { ok: true, kind, subscription: subView(sub), payment: payment && payView(payment), message: kind === "trial_start" ? `Your ${qt.plan.trialDays}-day ${qt.plan.name} trial has started.` : `You’re now on ${qt.plan.name} (${qt.cycle}).` };
  },

  scheduleChange(ns, b, e) {
    need(e, "scheduleChange");
    const qt = plan_(ns, b);
    if (qt.effective !== "period_end") throw err(409, "That’s an upgrade: it takes effect now through checkout.", "use_checkout");
    const cur = q.entitled.get(ns);
    const sub = writeSub({ ...cur, scheduled_plan_key: qt.plan.key, scheduled_cycle: qt.cycle }, false);
    return { ok: true, subscription: subView(sub), message: `${qt.plan.name} (${qt.cycle}) starts on ${new Date(cur.current_period_end).toDateString().slice(4)}.` };
  },

  cancelScheduledChange(ns, b, e) {
    need(e, "cancelScheduledChange");
    const sub = writeSub({ ...q.entitled.get(ns), scheduled_plan_key: null, scheduled_cycle: null }, false);
    return { ok: true, subscription: subView(sub), message: "The scheduled plan change was cancelled." };
  },

  cancel(ns, b, e) {
    const cur = q.entitled.get(ns);
    if (b.when === "now") {
      need(e, "cancelNow");
      let refund = null;
      if (b.refund === "prorated") {
        const last = q.lastPaid.get(ns, cur.id);
        const amount = last ? Math.min(last.amount_cents - last.refunded_cents, creditFor(cur) ? Math.round(creditFor(cur) * last.amount_cents / Math.max(1, priceOf(planByKey(cur.plan_key), cur.cycle))) : 0) : 0;
        if (amount > 0) refund = refundPayment(ns, last, amount, "Prorated refund on cancellation");
      }
      const sub = writeSub({ ...cur, status: "canceled", cancel_at_period_end: 0, canceled_at: now(), ended_at: now(), scheduled_plan_key: null, scheduled_cycle: null, end_reason: "canceled", grace_until: null }, false);
      return { ok: true, subscription: subView(sub), refund, message: "The subscription was cancelled immediately." + (refund ? ` ${money(refund.amount)} refunded.` : "") };
    }
    need(e, "cancelAtPeriodEnd");
    const sub = writeSub({ ...cur, cancel_at_period_end: 1, canceled_at: now(), scheduled_plan_key: null, scheduled_cycle: null }, false);
    return { ok: true, subscription: subView(sub), message: `Cancellation scheduled: access continues until ${new Date(cur.current_period_end).toDateString().slice(4)}.` };
  },

  resume(ns, b, e) {
    need(e, "resume");
    const sub = writeSub({ ...q.entitled.get(ns), cancel_at_period_end: 0, canceled_at: null }, false);
    return { ok: true, subscription: subView(sub), message: "The subscription will renew as usual." };
  },

  /** The simulated clock reaches the end of the period. */
  advancePeriod(ns, b, e) {
    need(e, "advancePeriod");
    return periodEnd(ns, q.entitled.get(ns), { forceFail: false });
  },
  failRenewal(ns, b, e) {
    need(e, "failRenewal");
    return periodEnd(ns, q.entitled.get(ns), { forceFail: true });
  },

  retryPayment(ns, b, e) {
    need(e, "retryPayment");
    const cur = q.entitled.get(ns);
    const inv = q.openInvoice.get(ns, cur.id);
    if (!inv) throw err(409, "There’s no failed invoice to retry.", "not_allowed");
    const card = b.methodId || b.cardId ? cardFor(ns, b) : (() => { const m = defaultMethod(ns); if (!m) throw err(409, "Add a payment method first.", "no_method"); return { method: m, scenario: m.scenario, isNew: false }; })();
    const r = charge(card.scenario, { authResult: b.authResult });
    if (r.requiresAction) return { requiresAction: true, message: "Your bank wants to confirm this payment." };
    const label = card.isNew ? `${card.card.brand} •••• ${card.card.last4}` : methodLabel(card.method);
    const base = { ns, subscription_id: cur.id, amount_cents: inv.amount_cents, subtotal_cents: inv.subtotal_cents, discount_cents: inv.discount_cents, credit_cents: inv.credit_cents, tax_cents: inv.tax_cents, tax_rate: inv.tax_rate,
      plan_key: inv.plan_key, cycle: inv.cycle, kind: "retry", invoice_number: inv.invoice_number, description: `Payment retry · ${inv.invoice_number}`, method_label: label, period_start: inv.period_start, period_end: inv.period_end };
    if (!r.ok) {
      writePay({ ...base, status: "failed", failure_code: r.code, failure_reason: failMessage(r) });
      return { ok: false, code: r.code, message: failMessage(r) };
    }
    const method = card.isNew ? saveMethod(ns, card, true) : card.method;
    const pay = writePay({ ...base, status: "paid", method_label: methodLabel(method) });
    const sub = writeSub({ ...cur, status: "active", grace_until: null, payment_method_id: method.id, current_period_start: inv.period_start || cur.current_period_start, current_period_end: inv.period_end || cur.current_period_end }, false);
    return { ok: true, subscription: subView(sub), payment: payView(pay), message: `Payment of ${money(inv.amount_cents)} succeeded. The subscription is active again.` };
  },

  endGrace(ns, b, e) {
    need(e, "endGrace");
    const sub = writeSub({ ...q.entitled.get(ns), status: "expired", ended_at: now(), grace_until: null, scheduled_plan_key: null, scheduled_cycle: null, end_reason: "unpaid" }, false);
    return { ok: true, subscription: subView(sub), message: "The grace period ended without payment. The subscription expired; the brand is on Free." };
  },

  refund(ns, b) {
    const p = q.pay.get(String(b.paymentId || ""), ns);
    if (!p) throw err(404, "That payment doesn’t exist.", "not_found");
    if (!["paid", "partially_refunded"].includes(p.status)) throw err(409, p.status === "refunded" ? "This payment is already fully refunded." : "Only a successful payment can be refunded.", "not_allowed");
    const left = p.amount_cents - p.refunded_cents;
    const amount = b.amountCents === undefined || b.amountCents === null ? left : Number(b.amountCents);
    if (!Number.isInteger(amount) || amount <= 0) throw err(422, "Enter a refund amount above zero.", "bad_amount");
    if (amount > left) throw err(422, `At most ${money(left)} can still be refunded.`, "bad_amount");
    const r = refundPayment(ns, p, amount, String(b.reason || "").slice(0, 200) || "Requested by customer");
    return { ok: true, refund: r, message: `${money(amount)} refunded${amount === left ? " in full" : ""}.` };
  },

  addMethod(ns, b) {
    const c = cardFor(ns, b, { forAdd: true });
    if (c.rejected) return { ok: false, code: c.scenario, message: FAILURES[c.scenario] || "The card was declined." };
    if (c.scenario === "auth" && !b.authResult) return { requiresAction: true, message: "Your bank wants to confirm this card." };
    if (c.scenario === "auth" && b.authResult !== "approve") return { ok: false, code: "auth_failed", message: FAILURES.auth_failed };
    const m = saveMethod(ns, c, Boolean(b.makeDefault));
    return { ok: true, method: methodView(m), message: `${c.card.brand} •••• ${c.card.last4} added.` };
  },
  setDefaultMethod(ns, b) {
    const m = q.method.get(String(b.methodId || ""), ns);
    if (!m) throw err(404, "That payment method doesn’t exist.", "no_method");
    q.methodClearDefault.run(ns); q.methodSetDefault.run(m.id, ns);
    const cur = q.entitled.get(ns);
    if (cur) writeSub({ ...cur, payment_method_id: m.id }, false);
    return { ok: true, message: `${methodLabel(m)} is now the default.` };
  },
  removeMethod(ns, b) {
    const m = q.method.get(String(b.methodId || ""), ns);
    if (!m) throw err(404, "That payment method doesn’t exist.", "no_method");
    const all = q.methods.all(ns);
    const cur = q.entitled.get(ns);
    if (cur && !cur.cancel_at_period_end && all.length === 1) throw err(409, "This is the only payment method for an active subscription. Add another card first.", "not_allowed");
    q.methodDelete.run(m.id, ns);
    if (m.is_default) { const next = q.methods.all(ns)[0]; if (next) q.methodSetDefault.run(next.id, ns); }
    return { ok: true, message: `${methodLabel(m)} removed.` };
  },
  saveProfile(ns, b) { return { ok: true, profile: saveProfile(ns, b.profile || b), message: "Billing profile saved." }; },

  reset(ns) {
    for (const s of q.reset) s.run(ns);
    q.resetReq.run(ns);
    return { ok: true, message: "Demo billing data cleared." };
  },
};

function money(c) { return "$" + (c / 100).toFixed(2); }

function refundPayment(ns, p, amount, reason) {
  let list = [];
  try { list = JSON.parse(p.refunds || "[]"); } catch { /* none */ }
  const ref = { id: "re_demo_" + randomUUID().slice(0, 12), amount, reason, at: now() };
  list.push(ref);
  const refunded = p.refunded_cents + amount;
  q.payUpdate.run({ ...p, refunded_cents: refunded, status: refunded >= p.amount_cents ? "refunded" : "partially_refunded", refunds: JSON.stringify(list), updated_at: now() });
  return { ...ref, paymentId: p.id, invoiceNumber: p.invoice_number };
}

const PROFILE_KEYS = ["name", "email", "company", "line1", "line2", "city", "state", "postal", "country", "taxId"];
function saveProfile(ns, input) {
  const p = Object.fromEntries(PROFILE_KEYS.map((k) => [k, String(input?.[k] ?? "").trim().slice(0, 120)]));
  if (!p.name) throw err(422, "Enter the billing name.", "bad_profile");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email)) throw err(422, "Enter a valid billing email.", "bad_profile");
  if (!/^[A-Z]{2}$/.test(p.country.toUpperCase())) throw err(422, "Pick the billing country.", "bad_profile");
  p.country = p.country.toUpperCase();
  q.profilePut.run(ns, JSON.stringify(p), now());
  return profileOf(ns);
}

/** Period end for an entitled subscription: trial conversion, renewal (with a scheduled change), or expiry. */
function periodEnd(ns, cur, { forceFail }) {
  const end = cur.current_period_end;
  if (cur.cancel_at_period_end) {
    const sub = writeSub({ ...cur, status: "expired", cancel_at_period_end: 0, ended_at: end, end_reason: cur.status === "trialing" ? "trial_canceled" : "canceled" }, false);
    return { ok: true, subscription: subView(sub), message: `The subscription ended on ${new Date(end).toDateString().slice(4)}. The brand is on Free.` };
  }
  const plan = planByKey(cur.scheduled_plan_key || cur.plan_key);
  const cycle = cur.scheduled_cycle || cur.cycle;
  const method = q.method.get(cur.payment_method_id || "", ns) || defaultMethod(ns);
  const t = totals(ns, { subtotal: priceOf(plan, cycle) });
  const kind = cur.status === "trialing" ? "trial_conversion" : "renewal";
  const nextEnd = addCycle(end, cycle);
  const r = forceFail ? { ok: false, code: "declined" } : method ? charge(method.scenario, { renewal: true }) : { ok: false, code: "no_method", message: "No payment method on file." };
  const base = { ns, subscription_id: cur.id, amount_cents: t.total, subtotal_cents: t.subtotal, tax_cents: t.tax, tax_rate: t.taxRate, plan_key: plan.key, cycle, kind,
    invoice_number: nextInvoice(ns), description: `${KIND_TEXT[kind]} · ${plan.name} (${cycle})`, method_label: methodLabel(method), period_start: end, period_end: nextEnd };
  const changed = Boolean(cur.scheduled_plan_key);
  if (!r.ok) {
    writePay({ ...base, status: "failed", failure_code: r.code, failure_reason: failMessage(r) });
    const grace = new Date(Date.parse(end) + billingConfig().graceDays * DAY).toISOString();
    const sub = writeSub({ ...cur, status: "past_due", plan_key: plan.key, cycle, amount_cents: priceOf(plan, cycle), scheduled_plan_key: null, scheduled_cycle: null, grace_until: grace }, false);
    return { ok: false, subscription: subView(sub), code: r.code, message: `The ${kind === "renewal" ? "renewal" : "first"} payment failed (${failMessage(r)}). The plan stays on during the grace period until ${new Date(grace).toDateString().slice(4)}.` };
  }
  const pay = writePay({ ...base, status: "paid" });
  const sub = writeSub({ ...cur, status: "active", plan_key: plan.key, cycle, amount_cents: priceOf(plan, cycle), current_period_start: end, current_period_end: nextEnd, scheduled_plan_key: null, scheduled_cycle: null, grace_until: null }, false);
  return { ok: true, subscription: subView(sub), payment: payView(pay), message: `${kind === "renewal" ? "Renewed" : "Trial converted"}${changed ? ` to ${plan.name} (${cycle})` : ""}: ${money(t.total)} charged.` };
}

const MUTATING = new Set(Object.keys(ACTIONS).filter((k) => k !== "quote"));
const SUB_ACTIONS = new Set(["checkout", "scheduleChange", "cancelScheduledChange", "cancel", "resume", "advancePeriod", "failRenewal", "retryPayment", "endGrace"]);

/**
 * Run a demo action for this brand. Synchronous and inside one transaction, so two requests can't
 * interleave. A repeated requestId returns the first result without running again.
 */
export function demoRun(user, action, body = {}) {
  const ns = user.workspace;
  const fn = Object.hasOwn(ACTIONS, action) ? ACTIONS[action] : null;
  if (!fn) throw err(404, "Unknown demo action.", "not_found");
  if (!MUTATING.has(action)) return fn(ns, body);
  const key = String(body.requestId || "").slice(0, 80);
  if (!key) throw err(400, "Missing request id.", "request_id_required");
  return tx(() => {
    const seen = q.reqGet.get(ns, key);
    if (seen) return { ...JSON.parse(seen.result), duplicate: true };
    if (SUB_ACTIONS.has(action) && body.version !== undefined) {
      const cur = q.latest.get(ns);
      if ((cur?.updated_at || null) !== (body.version || null)) throw err(409, "This subscription changed (maybe in another tab). The page has been refreshed: check and try again.", "stale");
    }
    const result = fn(ns, body, eligibility(ns));
    if (!result.requiresAction) q.reqPut.run(ns, key, action, JSON.stringify(result), now());
    if (result.ok !== undefined) audit.log(ns, audit.actorOf(user), { category: "billing", action: "billing.demo", label: "DEMO", summary: `DEMO · ${result.message || action}${result.ok === false ? " (failed)" : ""}` });
    return result;
  });
}
