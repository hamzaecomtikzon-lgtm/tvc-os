/*
 * The plan catalogue. The defaults below are PROVISIONAL, for demos only: names, prices, limits,
 * trials and features are placeholders until management approves them. Platform admins can replace
 * the whole catalogue from the admin panel (stored in billing_config), so nothing here is final.
 *
 * Limits: a number, or null for unlimited. Monthly limits reset on the 1st (UTC).
 * Prices are in cents. A plan with `contact: true` has no checkout (Enterprise: talk to sales).
 * Provider plan ids are NOT part of the catalogue: they come from the environment (e.g.
 * WHOP_PLAN_STARTER_MONTHLY), so the same catalogue works with any provider.
 */
import { sql } from "./db.js";

export const LIMITS = [
  ["discordServers", "Connected Discord servers", "total"],
  ["managedCreators", "Managed creators (server members)", "total"],
  ["teamMembers", "Team members", "total"],
  ["outreachPerMonth", "Creator outreach messages", "month"],
  ["aiMessagesPerMonth", "AI generations", "month"],
  ["automatedConversationsPerMonth", "Automated onboarding conversations", "month"],
  ["postsPerMonth", "Automated posts and campaigns", "month"],
];
export const FEATURES = [
  ["builtInAutomations", "Built-in Discord automations"],
  ["customAutomations", "Custom automations"],
  ["onboardingInbox", "Onboarding DMs and unified inbox"],
  ["creatorSearch", "AI creator search (Discord, KREO, TikTok)"],
  ["tiktokOutreach", "TikTok Shop DMs (Euka / Cruva)"],
  ["crmIntegrations", "CRM integrations (Cruva, Euka, Reacher)"],
  ["advancedAnalytics", "Advanced analytics and creator scoring"],
  ["aiBuilders", "AI automation and community builders"],
  ["auditLogs", "Audit logs"],
  ["prioritySupport", "Priority support"],
];

const f = (keys) => Object.fromEntries(FEATURES.map(([k]) => [k, keys.includes(k)]));
const BASE = ["builtInAutomations", "onboardingInbox"];
export const DEFAULT_PLANS = [
  { key: "free", name: "Free", tagline: "Try KREO with one community.", monthly: 0, yearly: 0, trialDays: 0,
    limits: { discordServers: 1, managedCreators: 100, teamMembers: 1, outreachPerMonth: 20, aiMessagesPerMonth: 10, automatedConversationsPerMonth: 50, postsPerMonth: 20 },
    features: f(BASE) },
  { key: "starter", name: "Starter", tagline: "For a brand starting its creator community.", monthly: 9900, yearly: 99000, trialDays: 14,
    limits: { discordServers: 1, managedCreators: 500, teamMembers: 3, outreachPerMonth: 200, aiMessagesPerMonth: 100, automatedConversationsPerMonth: 500, postsPerMonth: 120 },
    features: f([...BASE, "creatorSearch", "crmIntegrations", "auditLogs"]) },
  { key: "growth", name: "Growth", tagline: "Automations, outreach and analytics for growing programs.", monthly: 24900, yearly: 249000, trialDays: 14, recommended: true,
    limits: { discordServers: 1, managedCreators: 2500, teamMembers: 10, outreachPerMonth: 1000, aiMessagesPerMonth: 500, automatedConversationsPerMonth: 2500, postsPerMonth: 500 },
    features: f([...BASE, "customAutomations", "creatorSearch", "tiktokOutreach", "crmIntegrations", "advancedAnalytics", "aiBuilders", "auditLogs"]) },
  { key: "pro", name: "Pro", tagline: "High-volume creator programs and larger teams.", monthly: 59900, yearly: 599000, trialDays: 14,
    limits: { discordServers: 3, managedCreators: 10000, teamMembers: 25, outreachPerMonth: 5000, aiMessagesPerMonth: 2500, automatedConversationsPerMonth: 10000, postsPerMonth: 2000 },
    features: f(FEATURES.map(([k]) => k)) },
  { key: "enterprise", name: "Enterprise", tagline: "Custom limits, onboarding and support.", monthly: null, yearly: null, trialDays: 0, contact: true,
    limits: Object.fromEntries(LIMITS.map(([k]) => [k, null])),
    features: f(FEATURES.map(([k]) => k)) },
];

const KEY_RE = /^[a-z][a-z0-9_-]{1,30}$/;
const money = (v) => v === null || (Number.isInteger(v) && v >= 0 && v <= 100_000_000);
const limit = (v) => v === null || (Number.isInteger(v) && v >= 0 && v <= 1e9);

/** Check an admin-edited catalogue; returns the cleaned plans or throws a message saying what's wrong. */
export function validatePlans(input) {
  if (!Array.isArray(input) || !input.length || input.length > 10) throw new Error("Give 1 to 10 plans.");
  const keys = new Set();
  const out = input.map((p, i) => {
    const at = `Plan ${i + 1}`;
    if (!p || typeof p !== "object") throw new Error(`${at} isn’t an object.`);
    if (!KEY_RE.test(p.key || "")) throw new Error(`${at}: key must be lowercase letters, digits, - or _.`);
    if (keys.has(p.key)) throw new Error(`${at}: the key “${p.key}” is used twice.`);
    keys.add(p.key);
    const name = String(p.name || "").trim();
    if (!name || name.length > 40) throw new Error(`${at}: give a name of up to 40 characters.`);
    const contact = Boolean(p.contact);
    if (!contact && (!money(p.monthly) || !money(p.yearly))) throw new Error(`${p.key}: monthly and yearly must be whole cents (or null).`);
    const limits = {};
    for (const [k] of LIMITS) {
      const v = p.limits?.[k] ?? null;
      if (!limit(v)) throw new Error(`${p.key}: limit ${k} must be a whole number or null (unlimited).`);
      limits[k] = v;
    }
    const features = Object.fromEntries(FEATURES.map(([k]) => [k, Boolean(p.features?.[k])]));
    return {
      key: p.key, name, tagline: String(p.tagline || "").slice(0, 120), contact,
      monthly: contact ? null : p.monthly, yearly: contact ? null : p.yearly,
      trialDays: Math.max(0, Math.min(90, Number(p.trialDays) || 0)), recommended: Boolean(p.recommended), limits, features,
    };
  });
  if (!keys.has("free")) throw new Error("Keep a plan with the key “free”: brands without a subscription use it.");
  return out;
}

const q = {
  get: sql.prepare("SELECT value, updated_by, updated_at FROM billing_config WHERE key = 'plans'"),
  put: sql.prepare("INSERT INTO billing_config (key, value, updated_by, updated_at) VALUES ('plans', ?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at"),
  del: sql.prepare("DELETE FROM billing_config WHERE key = 'plans'"),
};

/** The catalogue in use: the admin-edited one, or the provisional defaults. */
export function getPlans() {
  const row = q.get.get();
  if (row) {
    try { return { plans: validatePlans(JSON.parse(row.value)), custom: true, updatedBy: row.updated_by, updatedAt: row.updated_at }; } catch { /* fall back */ }
  }
  return { plans: validatePlans(DEFAULT_PLANS), custom: false, provisional: true };
}
export const planByKey = (key) => getPlans().plans.find((p) => p.key === key) || null;
export const freePlan = () => planByKey("free");
export function savePlans(plans, by) {
  const clean = validatePlans(plans);
  q.put.run(JSON.stringify(clean), by, new Date().toISOString());
  return clean;
}
export const resetPlans = () => q.del.run();
