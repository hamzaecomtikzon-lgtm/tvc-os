/*
 * Billing tables. Additive only: nothing here changes an existing table. Every row belongs to one
 * workspace (`ns`, the brand), and every row has a `mode`:
 *   live     real payments, production provider
 *   sandbox  the provider's test environment (no real money)
 *   demo     the built-in demo provider: simulated, never grants real entitlements
 * KREO's own records (plan, cycle, status, dates) are kept apart from the provider's ids and raw
 * statuses (external_* columns), so another provider can be added without changing these tables.
 */
import { sql } from "../store.js";

sql.exec(`
  CREATE TABLE IF NOT EXISTS billing_subscriptions (
    id TEXT PRIMARY KEY,
    ns TEXT NOT NULL,
    mode TEXT NOT NULL CHECK (mode IN ('live', 'sandbox', 'demo')),
    provider TEXT NOT NULL,
    plan_key TEXT NOT NULL,
    cycle TEXT NOT NULL CHECK (cycle IN ('monthly', 'yearly')),
    status TEXT NOT NULL CHECK (status IN ('incomplete', 'trialing', 'active', 'past_due', 'canceled', 'expired', 'replaced')),
    cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
    current_period_start TEXT, current_period_end TEXT,
    canceled_at TEXT, ended_at TEXT,
    amount_cents INTEGER, currency TEXT NOT NULL DEFAULT 'usd',
    external_customer_id TEXT, external_subscription_id TEXT, external_plan_id TEXT, external_status TEXT,
    manage_url TEXT,
    source_updated_at TEXT,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS billing_sub_external ON billing_subscriptions (provider, external_subscription_id) WHERE external_subscription_id IS NOT NULL;
  -- One subscription that grants access per brand and mode: no duplicate active subscriptions.
  CREATE UNIQUE INDEX IF NOT EXISTS billing_sub_one_active ON billing_subscriptions (ns, mode) WHERE status IN ('trialing', 'active', 'past_due');
  CREATE INDEX IF NOT EXISTS billing_sub_ns ON billing_subscriptions (ns, mode, created_at);

  CREATE TABLE IF NOT EXISTS billing_payments (
    id TEXT PRIMARY KEY,
    ns TEXT NOT NULL,
    mode TEXT NOT NULL CHECK (mode IN ('live', 'sandbox', 'demo')),
    provider TEXT NOT NULL,
    subscription_id TEXT,
    status TEXT NOT NULL CHECK (status IN ('pending', 'paid', 'failed', 'refunded', 'partially_refunded')),
    amount_cents INTEGER NOT NULL DEFAULT 0, refunded_cents INTEGER NOT NULL DEFAULT 0, currency TEXT NOT NULL DEFAULT 'usd',
    plan_key TEXT, cycle TEXT,
    description TEXT, receipt_url TEXT, failure_reason TEXT,
    external_payment_id TEXT, external_status TEXT,
    paid_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS billing_pay_external ON billing_payments (provider, external_payment_id) WHERE external_payment_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS billing_pay_ns ON billing_payments (ns, mode, created_at);

  -- Checkouts KREO started: the bridge between a provider checkout and the brand that started it.
  CREATE TABLE IF NOT EXISTS billing_checkouts (
    id TEXT PRIMARY KEY,
    ns TEXT NOT NULL,
    mode TEXT NOT NULL, provider TEXT NOT NULL,
    plan_key TEXT NOT NULL, cycle TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'completed', 'expired')),
    external_checkout_id TEXT, created_by TEXT,
    created_at TEXT NOT NULL, completed_at TEXT
  );
  CREATE INDEX IF NOT EXISTS billing_checkout_ns ON billing_checkouts (ns, created_at);

  -- Monthly usage counters (period = YYYY-MM). Things KREO can count from its own data aren't stored here.
  CREATE TABLE IF NOT EXISTS billing_usage (
    ns TEXT NOT NULL, period TEXT NOT NULL, metric TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (ns, period, metric)
  );

  -- Every webhook received, once per provider event id (idempotency), with its processing result.
  CREATE TABLE IF NOT EXISTS billing_events (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL, external_event_id TEXT NOT NULL, type TEXT NOT NULL,
    ns TEXT, status TEXT NOT NULL CHECK (status IN ('received', 'processed', 'ignored', 'unmatched', 'failed')),
    attempts INTEGER NOT NULL DEFAULT 0, error TEXT, payload TEXT,
    received_at TEXT NOT NULL, processed_at TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS billing_event_once ON billing_events (provider, external_event_id);
  CREATE INDEX IF NOT EXISTS billing_event_recent ON billing_events (received_at);

  -- A platform admin's plan override for one brand (support, partners, migrations). Audited.
  CREATE TABLE IF NOT EXISTS billing_overrides (
    ns TEXT PRIMARY KEY, plan_key TEXT NOT NULL, reason TEXT NOT NULL, by TEXT NOT NULL,
    until TEXT, created_at TEXT NOT NULL
  );

  -- Observation mode: what limits WOULD have blocked, so pricing can be checked against real use.
  CREATE TABLE IF NOT EXISTS billing_observations (
    ns TEXT NOT NULL, period TEXT NOT NULL, key TEXT NOT NULL, plan_key TEXT NOT NULL,
    count INTEGER NOT NULL DEFAULT 0, last_at TEXT NOT NULL,
    PRIMARY KEY (ns, period, key)
  );

  -- Platform settings for billing (e.g. the plan catalogue edited by admins), as JSON.
  CREATE TABLE IF NOT EXISTS billing_config (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_by TEXT, updated_at TEXT NOT NULL);
`);

/* ---------- later additions (additive: new columns and tables only) ---------- */
const cols = (table) => new Set(sql.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
const addColumns = (table, defs) => {
  const have = cols(table);
  for (const [name, type] of defs) if (!have.has(name)) sql.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
};
// Subscriptions: scheduled changes (downgrade / cycle change at period end), trial end, grace end, payment method.
addColumns("billing_subscriptions", [["scheduled_plan_key", "TEXT"], ["scheduled_cycle", "TEXT"], ["trial_end", "TEXT"], ["grace_until", "TEXT"], ["payment_method_id", "TEXT"], ["end_reason", "TEXT"]]);
// Payments: invoice detail. amount_cents stays the total charged; collected = amount when paid, 0 when failed.
addColumns("billing_payments", [["kind", "TEXT"], ["invoice_number", "TEXT"], ["subtotal_cents", "INTEGER"], ["discount_cents", "INTEGER NOT NULL DEFAULT 0"], ["credit_cents", "INTEGER NOT NULL DEFAULT 0"],
  ["tax_cents", "INTEGER NOT NULL DEFAULT 0"], ["tax_rate", "REAL"], ["promo_code", "TEXT"], ["method_label", "TEXT"], ["period_start", "TEXT"], ["period_end", "TEXT"], ["failure_code", "TEXT"], ["refunds", "TEXT"]]);
sql.exec(`
  -- Saved payment methods. Only brand, last 4 digits and expiry: never a full card number or CVC.
  -- In demo mode only synthetic test cards can be added.
  CREATE TABLE IF NOT EXISTS billing_payment_methods (
    id TEXT PRIMARY KEY, ns TEXT NOT NULL, mode TEXT NOT NULL, brand TEXT NOT NULL, last4 TEXT NOT NULL,
    exp_month INTEGER NOT NULL, exp_year INTEGER NOT NULL, holder TEXT, scenario TEXT, is_default INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS billing_pm_ns ON billing_payment_methods (ns, mode);
  -- The brand's billing profile (who invoices are addressed to), per mode.
  CREATE TABLE IF NOT EXISTS billing_profiles (ns TEXT NOT NULL, mode TEXT NOT NULL, data TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (ns, mode));
  -- Idempotency for billing actions: the same request id never runs twice (double clicks, retries).
  CREATE TABLE IF NOT EXISTS billing_requests (ns TEXT NOT NULL, key TEXT NOT NULL, action TEXT NOT NULL, result TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (ns, key));
`);

export { sql };
