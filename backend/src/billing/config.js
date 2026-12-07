/*
 * Billing settings, from the backend environment only (never sent to the browser as values).
 * With none of them set, KREO runs exactly as before: no provider, nothing charged, no limits enforced.
 *
 *   BILLING_PROVIDER      none (default) | whop | stripe (stripe is planned, not implemented)
 *   BILLING_ENFORCEMENT   off | observe (default) | enforce   — enforce only after management approves limits
 *   BILLING_PLAN_STEP     off (default) | optional — suggest picking a plan after setup (never mandatory)
 *   BILLING_DEMO          on | off (default) — the simulated demo provider, for designated accounts only
 *   BILLING_DEMO_ACCOUNTS comma-separated sign-in emails allowed to use demo billing (platform admins always are)
 *   BILLING_GRACE_DAYS    days a past-due subscription keeps its plan (default 7)
 *   APP_URL               the frontend's public URL, for checkout return links (e.g. https://app.kreo.example)
 *   WHOP_*                see providers/whop.js
 */
const env = (k, d = "") => String(process.env[k] ?? d).trim();
const list = (k) => env(k).split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
const oneOf = (k, allowed, d) => (allowed.includes(env(k).toLowerCase()) ? env(k).toLowerCase() : d);

export const billingConfig = () => ({
  provider: oneOf("BILLING_PROVIDER", ["none", "whop", "stripe"], "none"),
  enforcement: oneOf("BILLING_ENFORCEMENT", ["off", "observe", "enforce"], "observe"),
  planStep: oneOf("BILLING_PLAN_STEP", ["off", "optional"], "off"),
  demo: oneOf("BILLING_DEMO", ["on", "off"], "off") === "on",
  demoAccounts: list("BILLING_DEMO_ACCOUNTS"),
  graceDays: Math.max(0, Math.min(60, Number(env("BILLING_GRACE_DAYS", "7")) || 0)),
  appUrl: env("APP_URL").replace(/\/+$/, ""),
});

/** Statuses that grant the subscription's plan. past_due keeps it during the grace period. */
export const ENTITLED = ["trialing", "active", "past_due"];
