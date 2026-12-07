/*
 * Billing API.
 *
 * Public (no sign-in; verified by signature):
 *   POST /api/billing/webhook/<provider>         provider webhooks (see webhooks.js)
 *
 * Signed-in brand users (the brand is always the session's workspace, never from the request):
 *   GET  /api/billing                            plan, status, usage, features, payments (owner/admin)
 *   POST /api/billing/checkout {plan, cycle}     owner: start a hosted checkout → { url }
 *   POST /api/billing/cancel {atPeriodEnd}       owner
 *   POST /api/billing/resume                     owner
 *   POST /api/billing/sync                       owner/admin: re-read the subscription from the provider
 *   GET  /api/billing/receipt/<paymentId>        owner/admin: short-lived receipt link
 *   POST /api/billing/contact {message}          Enterprise / sales enquiry (recorded in the audit log)
 *   POST /api/billing/demo/<action>              DEMO only (designated accounts): simulated billing
 *
 * Platform admins:
 *   GET  /api/admin/billing                      provider status, checklist, environment (no secret values)
 *   POST /api/admin/billing/verify               a real API call to the provider
 *   GET|PUT|DELETE /api/admin/billing/plans      the plan catalogue (DELETE = back to provisional defaults)
 *   GET  /api/admin/billing/events?status=       webhook log;  POST /api/admin/billing/events/<id>/retry
 *   POST /api/admin/billing/reconcile {ns?}      re-read subscriptions from the provider
 *   GET  /api/admin/billing/brands?q=            find a brand;  PUT|DELETE /api/admin/billing/overrides[/<ns>]
 */
import { sql } from "./db.js";
import { billingConfig } from "./config.js";
import { getPlans, resetPlans, savePlans, planByKey } from "./plans.js";
import { activeProvider, PROVIDERS } from "./providers/index.js";
import { allObservations, clearOverride, effectivePlan, listOverrides, realMode, setOverride } from "./entitlements.js";
import { billingState, canView, cancelSubscription, demoAction, resumeSubscription, startCheckout, syncSubscription } from "./service.js";
import { eventCounts, handleWebhook, lastEvent, readRaw, recentEvents, retryEvent } from "./webhooks.js";
import { isPlatformAdmin } from "../kreo.js";
import * as audit from "../audit.js";

const err = (status, message, code) => Object.assign(new Error(message), { status, code });
const q = {
  payment: sql.prepare("SELECT * FROM billing_payments WHERE id = ? AND ns = ?"),
  toReconcile: sql.prepare("SELECT DISTINCT ns FROM billing_subscriptions WHERE mode = ? AND (status IN ('trialing','active','past_due','incomplete') OR updated_at > ?)"),
  brands: sql.prepare("SELECT id AS ns, brand, email FROM users WHERE workspace_id IS NULL AND (brand LIKE ? OR email LIKE ? OR id = ?) ORDER BY brand LIMIT 20"),
  brandOf: sql.prepare("SELECT brand FROM users WHERE id = ? AND workspace_id IS NULL"),
  subCounts: sql.prepare("SELECT mode, status, COUNT(*) AS n FROM billing_subscriptions GROUP BY mode, status"),
};

/** Public webhook endpoint. Answers before sign-in; reads the raw body itself. */
export async function billingWebhookRoute({ req, p, m }) {
  const providerId = p.slice("/api/billing/webhook/".length);
  if (m !== "POST" || !/^[a-z]+$/.test(providerId)) throw err(404, "Not found.", "not_found");
  const raw = await readRaw(req);
  return handleWebhook(providerId, raw, req.headers);
}

/** Signed-in brand routes. */
export async function billingRoute({ p, m, user, readJson }) {
  const ns = user.workspace;
  if (p === "/api/billing" && m === "GET") return billingState(user);
  if (p === "/api/billing/checkout" && m === "POST") return startCheckout(user, await readJson());
  if (p === "/api/billing/cancel" && m === "POST") return cancelSubscription(user, await readJson());
  if (p === "/api/billing/resume" && m === "POST") return resumeSubscription(user);
  if (p === "/api/billing/sync" && m === "POST") {
    if (!canView(user)) throw err(403, "Ask the workspace owner.", "forbidden");
    return syncSubscription(ns, user);
  }
  if (p.startsWith("/api/billing/receipt/") && m === "GET") {
    if (!canView(user)) throw err(403, "Ask the workspace owner.", "forbidden");
    const pay = q.payment.get(p.slice("/api/billing/receipt/".length), ns);
    if (!pay || pay.mode === "demo") throw err(404, "No receipt for that payment.", "not_found");
    const provider = PROVIDERS[pay.provider];
    if (!provider?.receipt || !pay.external_payment_id) throw err(404, "No receipt for that payment.", "not_found");
    const r = await provider.receipt(pay.external_payment_id);
    if (!r) throw err(404, "The provider didn’t return a receipt.", "not_found");
    return r;
  }
  if (p === "/api/billing/contact" && m === "POST") {
    const { message, plan } = await readJson();
    const text = String(message || "").trim().slice(0, 1000);
    audit.log(ns, audit.actorOf(user), { category: "billing", action: "billing.contact", label: planByKey(plan)?.name || "Enterprise", summary: `Asked about ${planByKey(plan)?.name || "Enterprise"}${text ? `: ${text}` : ""}` });
    return { ok: true, email: process.env.BILLING_SALES_EMAIL || null };
  }
  if (p.startsWith("/api/billing/demo/") && m === "POST") return demoAction(user, p.slice("/api/billing/demo/".length), await readJson());
  throw err(404, "Not found.", "not_found");
}

/* ---------- platform admin ---------- */
function checklist(cfg, provider, st, webhookUrl) {
  const d = st?.details || {};
  return [
    { key: "provider", label: "BILLING_PROVIDER=whop is set on the backend", done: cfg.provider === "whop" },
    { key: "account", label: "Whop account created (sandbox.whop.com for testing, whop.com for live)", done: Boolean(d.accountId) },
    { key: "apiKey", label: "WHOP_API_KEY (Account API key) is set", done: Boolean(d.apiKey) },
    { key: "accountId", label: "WHOP_ACCOUNT_ID (biz_…) is set", done: Boolean(d.accountId) },
    { key: "product", label: "A KREO product exists in Whop (WHOP_PRODUCT_ID, optional)", done: Boolean(d.productId) },
    { key: "variants", label: "A renewal variant per paid plan and cycle (WHOP_VARIANT_<PLAN>_<CYCLE>)", done: Boolean(d.variants?.length && d.variants.every((v) => v.set)), partial: Boolean(d.variants?.some((v) => v.set)) },
    { key: "webhook", label: `Webhook created in Whop pointing at ${webhookUrl}, API version v1, events: membership.activated, membership.updated, payment.succeeded, payment.failed, refund.created, refund.updated`, done: Boolean(d.webhookSecret) },
    { key: "secret", label: "WHOP_WEBHOOK_SECRET (ws_…) is set", done: Boolean(d.webhookSecret) },
    { key: "appUrl", label: "APP_URL is the public frontend address (checkout return link)", done: /^https:\/\//.test(cfg.appUrl) },
    { key: "verify", label: "Verify connection passes (real API call)", done: null },
    { key: "test", label: "A sandbox test purchase (card 4242 4242 4242 4242) activated a plan via webhook", done: Boolean(provider && lastEvent("whop")?.status === "processed") },
    { key: "enforce", label: "Management approved prices and limits before BILLING_ENFORCEMENT=enforce", done: cfg.enforcement === "enforce" ? true : null },
  ];
}

export async function adminBillingRoute({ p, m, user, url, readJson, origin }) {
  if (!isPlatformAdmin(user)) throw err(403, "Only KREO platform admins can manage payment integrations.", "forbidden");
  const me = audit.actorOf(user);
  const note = (action, label, summary) => audit.log(user.workspace, me, { category: "billing", action, label, summary });
  const cfg = billingConfig();

  if (p === "/api/admin/billing" && m === "GET") {
    const provider = activeProvider();
    const whopStatus = PROVIDERS.whop.status();
    const webhookUrl = `${(process.env.PUBLIC_API_URL || origin || "").replace(/\/+$/, "")}/api/billing/webhook/whop`;
    return {
      config: { provider: cfg.provider, enforcement: cfg.enforcement, planStep: cfg.planStep, demo: cfg.demo, demoAccounts: cfg.demoAccounts.length, graceDays: cfg.graceDays, appUrl: cfg.appUrl || null, mode: realMode() },
      providers: {
        whop: { ...whopStatus, active: cfg.provider === "whop", lastEvent: lastEvent("whop"), webhookUrl },
        stripe: { ...PROVIDERS.stripe.status(), active: false },
      },
      checklist: checklist(cfg, provider, whopStatus, webhookUrl),
      events: eventCounts(),
      subscriptions: q.subCounts.all(),
      overrides: listOverrides().map((o) => ({ ...o, brand: q.brandOf.get(o.ns)?.brand || null })),
      observations: allObservations().map((o) => ({ ...o, brand: q.brandOf.get(o.ns)?.brand || null })),
      plans: getPlans(),
    };
  }
  if (p === "/api/admin/billing/verify" && m === "POST") {
    const provider = PROVIDERS[(await readJson()).provider || cfg.provider];
    if (!provider?.implemented) return { ok: false, message: "No implemented provider is selected." };
    if (!provider.status().details.apiKey) return { ok: false, message: "WHOP_API_KEY isn’t set, so there’s nothing to verify." };
    try {
      const r = await provider.verify();
      note("billing.verify", provider.label, r.ok ? `Verified the ${provider.label} connection` : `${provider.label} verification failed: ${r.message}`);
      return r;
    } catch (e) {
      note("billing.verify", provider.label, `${provider.label} verification failed: ${e.message}`);
      return { ok: false, message: e.message };
    }
  }
  if (p === "/api/admin/billing/plans") {
    if (m === "GET") return getPlans();
    if (m === "PUT") {
      try { savePlans((await readJson()).plans, user.email); } catch (e) { throw err(422, e.message, "bad_plans"); }
      note("billing.plans", "Plans", "Changed the plan catalogue");
      return getPlans();
    }
    if (m === "DELETE") { resetPlans(); note("billing.plans", "Plans", "Reset the plan catalogue to the provisional defaults"); return getPlans(); }
  }
  if (p === "/api/admin/billing/events" && m === "GET") return { events: recentEvents(url.searchParams.get("status") || "", Number(url.searchParams.get("limit")) || 50) };
  const retry = p.match(/^\/api\/admin\/billing\/events\/([\w-]+)\/retry$/);
  if (retry && m === "POST") {
    try { return { ok: true, ...(await retryEvent(retry[1])) }; } catch (e) { if (e.status === 404) throw e; return { ok: false, message: e.message }; }
  }
  if (p === "/api/admin/billing/reconcile" && m === "POST") {
    const { ns } = await readJson();
    const list = ns ? [ns] : q.toReconcile.all(realMode(), new Date(Date.now() - 45 * 86_400_000).toISOString()).map((r) => r.ns);
    const results = [];
    for (const n of list.slice(0, 200)) {
      try { results.push({ ns: n, ...(await syncSubscription(n, user)) }); } catch (e) { results.push({ ns: n, ok: false, message: e.message }); }
    }
    note("billing.reconcile", "Reconcile", `Re-read ${results.length} subscription(s) from the provider`);
    return { results };
  }
  if (p === "/api/admin/billing/brands" && m === "GET") {
    const s = String(url.searchParams.get("q") || "").trim();
    if (s.length < 2) return { brands: [] };
    return { brands: q.brands.all(`%${s}%`, `%${s}%`, s).map((b) => ({ ...b, plan: effectivePlan(b.ns).plan.key })) };
  }
  if (p === "/api/admin/billing/overrides" && m === "PUT") {
    const { ns, plan, reason, until } = await readJson();
    if (!q.brandOf.get(String(ns || ""))) throw err(404, "That brand doesn’t exist.", "not_found");
    if (!planByKey(plan)) throw err(422, "Pick a plan from the catalogue.", "unknown_plan");
    const why = String(reason || "").trim().slice(0, 200);
    if (!why) throw err(422, "Give a reason: it goes in the audit log.", "reason_required");
    const end = until ? new Date(until) : null;
    if (end && !Number.isFinite(end.getTime())) throw err(422, "That end date isn’t valid.", "bad_date");
    setOverride(ns, plan, why, user.email, end ? end.toISOString() : null);
    const summary = `Platform admin set the plan to ${planByKey(plan).name}${end ? ` until ${end.toISOString().slice(0, 10)}` : ""}: ${why}`;
    audit.log(ns, me, { category: "billing", action: "billing.override", label: planByKey(plan).name, summary });
    note("billing.override", q.brandOf.get(ns).brand, summary);
    return { ok: true };
  }
  const ov = p.match(/^\/api\/admin\/billing\/overrides\/([\w-]+)$/);
  if (ov && m === "DELETE") {
    clearOverride(ov[1]);
    audit.log(ov[1], me, { category: "billing", action: "billing.override_clear", label: "Override", summary: "Platform admin removed the plan override" });
    return { ok: true };
  }
  throw err(404, "Not found.", "not_found");
}

/** Every 6 hours, re-read live subscriptions from the provider (missed or disabled webhooks). */
export function startBillingReconcile() {
  const tick = async () => {
    const provider = activeProvider();
    if (!provider || !provider.status().configured) return;
    const since = new Date(Date.now() - 45 * 86_400_000).toISOString();
    for (const { ns } of q.toReconcile.all(realMode(), since)) {
      try { await syncSubscription(ns, null); } catch (e) { console.error("[billing reconcile]", ns, e.message); }
    }
  };
  setInterval(() => tick().catch(() => {}), 6 * 3_600_000).unref();
}

