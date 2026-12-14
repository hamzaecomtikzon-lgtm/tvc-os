/*
 * The Viral Hooks automation's settings: defaults, and cleaning what the browser sends (nothing is trusted
 * as-is). One automation per workspace, with one or more products, each researched on its own.
 */
import { vhDb } from "./db.js";

export const KEY = "viral_research"; // internal id; the older weekly automation keeps "viral_hooks"
export const NAME = "Viral Hooks";
export const MIN_VIEWS = [0, 10_000, 50_000, 100_000, 500_000, 1_000_000];
export const DAYS = [7, 14, 30, 90];
export const RANKS = ["combined", "views", "gmv", "engagement"];

export const DEFAULT_CRITERIA = { minViews: 10_000, minGmv: 0, minEngagement: 0, days: 30, dateFrom: null, dateTo: null, target: 7000, rank: "combined", categories: [], shortlist: 400, analyse: 60, useTranscripts: true };
export const DEFAULT_DELIVERY = { channel: "", frequency: "weekly", days: ["Mon"], time: "10:00", timezone: "", hooks: 3, includeReferences: true, includeHashtags: true, includePosting: true, includeScript: true, approval: true, refreshDays: 7, language: "English" };
// Budgets are caps, not targets: a typical run uses far less (see the test report for measured numbers).
export const DEFAULT_BUDGETS = { runTokens: 30_000, monthTokens: 400_000, runApiCalls: 400, monthApiCalls: 4_000, frames: false };

const clampInt = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const text = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const list = (v, max = 30, len = 80) => [...new Set((Array.isArray(v) ? v : []).map((x) => text(x, len)).filter(Boolean))].slice(0, max);
const isDay = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const WEEK = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function cleanCriteria(c = {}) {
  const custom = isDay(c.dateFrom) && isDay(c.dateTo) && c.dateFrom <= c.dateTo;
  return {
    minViews: clampInt(c.minViews, 0, 1e9, DEFAULT_CRITERIA.minViews),
    minGmv: clampInt(c.minGmv, 0, 1e9, 0),
    minEngagement: Math.min(100, Math.max(0, Number(c.minEngagement) || 0)),
    days: DAYS.includes(Number(c.days)) ? Number(c.days) : DEFAULT_CRITERIA.days,
    dateFrom: custom ? c.dateFrom : null, dateTo: custom ? c.dateTo : null,
    target: clampInt(c.target, 100, 20_000, DEFAULT_CRITERIA.target),
    rank: RANKS.includes(c.rank) ? c.rank : "combined",
    categories: list(c.categories, 10),
    shortlist: clampInt(c.shortlist, 50, 1000, DEFAULT_CRITERIA.shortlist),
    analyse: clampInt(c.analyse, 10, 120, DEFAULT_CRITERIA.analyse),
    useTranscripts: c.useTranscripts !== false,
  };
}

const item = (x) => (typeof x === "object" && x ? { ...x, text: text(x.text, 200) } : { text: text(x, 200), source: "user", verified: true });
export function cleanIntel(i = {}) {
  return {
    productType: text(i.productType, 80), category: text(i.category, 80), subcategory: text(i.subcategory, 80),
    ingredients: (Array.isArray(i.ingredients) ? i.ingredients : []).map((x) => ({ name: text(x?.name ?? x, 80), quote: text(x?.quote, 200) })).filter((x) => x.name).slice(0, 20),
    usps: (i.usps || []).map(item).filter((x) => x.text).slice(0, 10),
    benefits: (i.benefits || []).map(item).filter((x) => x.text).slice(0, 10),
    audience: list(i.audience, 8), painPoints: list(i.painPoints, 10), useCases: list(i.useCases, 8),
    similarProducts: list(i.similarProducts, 10), competitors: list(i.competitors, 10),
    keywords: list(i.keywords, 40), hashtags: list(i.hashtags, 20).map((h) => "#" + h.replace(/^#+/, "").toLowerCase().replace(/\s+/g, "")),
    excluded: list(i.excluded, 30),
  };
}

export const productKey = (p) => String(p.id || p.name).toLowerCase().replace(/[^\w:.-]+/g, "-").slice(0, 120);

export function cleanProduct(p = {}) {
  const name = text(p.name, 200);
  if (!name) return null;
  const out = {
    id: text(p.id, 140) || null, name, category: text(p.category, 200), description: String(p.description || "").slice(0, 3000), image: /^https:\/\//.test(p.image || "") ? String(p.image).slice(0, 500) : null,
    manual: !!p.manual, details: String(p.details || "").slice(0, 2000),
    intel: p.intel ? cleanIntel(p.intel) : null, approved: !!p.approved && !!p.intel,
    criteria: p.criteria ? cleanCriteria(p.criteria) : null,
  };
  out.key = text(p.key, 120) || productKey(out);
  return out;
}

export function cleanDelivery(d = {}) {
  return {
    channel: /^\d{17,20}$/.test(d.channel || "") ? d.channel : "",
    frequency: ["daily", "weekly", "custom"].includes(d.frequency) ? d.frequency : "weekly",
    days: (Array.isArray(d.days) ? d.days : []).filter((x) => WEEK.includes(x)),
    time: HHMM.test(d.time || "") ? d.time : DEFAULT_DELIVERY.time,
    timezone: text(d.timezone, 60),
    hooks: clampInt(d.hooks, 1, 10, 3),
    includeReferences: d.includeReferences !== false, includeHashtags: d.includeHashtags !== false,
    includePosting: d.includePosting !== false, includeScript: d.includeScript !== false,
    approval: d.approval !== false, // on unless switched off
    refreshDays: clampInt(d.refreshDays, 1, 30, 7),
    language: text(d.language, 30) || "English",
  };
}

export function cleanBudgets(b = {}) {
  return {
    runTokens: clampInt(b.runTokens, 2_000, 200_000, DEFAULT_BUDGETS.runTokens),
    monthTokens: clampInt(b.monthTokens, 10_000, 5_000_000, DEFAULT_BUDGETS.monthTokens),
    runApiCalls: clampInt(b.runApiCalls, 10, 2_000, DEFAULT_BUDGETS.runApiCalls),
    monthApiCalls: clampInt(b.monthApiCalls, 50, 50_000, DEFAULT_BUDGETS.monthApiCalls),
    frames: false, // video frame analysis stays off (not built: it needs approval for its cost)
  };
}

/** The workspace's automation, with defaults filled in. */
export function configOf(ns) {
  const c = vhDb.config(ns) || {};
  return {
    status: ["draft", "active", "paused"].includes(c.status) ? c.status : "draft",
    products: (c.products || []).map(cleanProduct).filter(Boolean),
    criteria: cleanCriteria(c.criteria || DEFAULT_CRITERIA),
    delivery: cleanDelivery({ ...DEFAULT_DELIVERY, ...(c.delivery || {}) }),
    budgets: cleanBudgets({ ...DEFAULT_BUDGETS, ...(c.budgets || {}) }),
    deployedAt: c.deployedAt || null, updatedBy: c.updatedBy || null,
  };
}

/** Save a cleaned config (products de-duplicated by key, at most 10). */
export function saveConfig(ns, patch, by) {
  const cur = configOf(ns);
  const next = { ...cur };
  if (patch.products) {
    const seen = new Set();
    next.products = patch.products.map(cleanProduct).filter((p) => p && !seen.has(p.key) && seen.add(p.key)).slice(0, 10);
  }
  if (patch.criteria) next.criteria = cleanCriteria(patch.criteria);
  if (patch.delivery) next.delivery = cleanDelivery(patch.delivery);
  if (patch.budgets) next.budgets = cleanBudgets(patch.budgets);
  if (patch.status && ["draft", "active", "paused"].includes(patch.status)) next.status = patch.status;
  if (patch.status === "active" && cur.status === "draft") next.deployedAt = new Date().toISOString();
  next.updatedBy = by || null;
  vhDb.saveConfig(ns, next);
  return next;
}

export const criteriaFor = (cfg, p) => cleanCriteria({ ...cfg.criteria, ...(p.criteria || {}) });
