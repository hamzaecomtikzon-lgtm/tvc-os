/*
 * Shapes and checks every CRM client shares (sample, Cruva, and Reacher/Euka in crmMore.js).
 */
import { daysBetween } from "../dates.js";

export const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || "");
/** Every field a creator row from listCreators carries (live or sample). level is TikTok's L0–L7 (L1–L9 in UK/EU), null when unknown. */
export const EMPTY_CREATOR = {
  handle: "", name: "", email: "", phone: null, whatsapp: null, avatar: null,
  level: null, followers: null, platformGmv: null, categories: [], language: "", engagement: null,
  gmv: 0, sales: 0, units: 0, commission: 0, videos: 0, lives: 0, views: 0, likes: 0, comments: 0,
};

export const rangeOrThrow = (from, to) => {
  if (!isDate(from) || !isDate(to) || from > to || daysBetween(from, to) > 400) throw Object.assign(new Error("Bad date range"), { status: 400, code: "tool_error" });
};

/**
 * A short name for a sampled product, for messages: the SKU when it names a product ("Scalp Spray"),
 * otherwise the listing title up to its first separator ("Psoriasis Scalp Spray - 3% Salicylic…" → "Psoriasis Scalp Spray").
 */
export function productLabel(title, sku) {
  const v = String(sku || "").trim();
  if (v && !/\d|\||^default$/i.test(v) && v.split(/\s+/).length <= 4) return v;
  const head = String(title || "").split(/\s[|–—-]\s|,|\|/)[0].trim();
  if (!head) return "your sample";
  if (head.length <= 60) return head;
  return head.slice(0, 60).replace(/\s+\S*$/, "");
}
