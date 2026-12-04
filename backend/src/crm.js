/*
 * CRM data (TikTok Shop analytics). A workspace with a Cruva key (its own, connected in
 * setup or Settings, or the server's CRUVA_API_KEY for allowed owners) reads the live
 * Cruva API (https://cruva.com/docs/api); every other workspace gets the deterministic
 * sample data below, in the same shapes.
 */
import { HANDLES, MEMBERS, SHOPS, STAT_LABELS, dayStats, lifeFraction, rangeStat, videoPool } from "./sampleData.js";
import { hash } from "./rng.js";
import { addDays, dateList, daysBetween, todayUTC, ymd } from "./dates.js";
import { createHash } from "node:crypto";
import { store } from "./store.js";
import { crmKeys } from "./crmKeys.js";
import { levelOf, normalizeLevel } from "./levels.js";
import { makeEuka, makeReacher } from "./crmMore.js";
import { eukaBrand, eukaConnected } from "./euka.js";

const shopOrThrow = (id) => {
  if (!SHOPS.some((s) => s.id === id)) throw Object.assign(new Error("Unknown shop"), { status: 404, code: "tool_error" });
};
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

const sample = {
  listShops() {
    return SHOPS.map((s) => ({ ...s }));
  },

  getShopStats({ shop_id, date_from, date_to, stats = [], include_charts }) {
    shopOrThrow(shop_id);
    rangeOrThrow(date_from, date_to);
    const len = daysBetween(date_from, date_to) + 1;
    const pTo = ymd(addDays(date_from, -1));
    const pFrom = ymd(addDays(date_from, -len));
    const out = {};
    for (const k of stats) {
      if (!STAT_LABELS[k]) continue;
      const v = rangeStat(shop_id, k, date_from, date_to);
      const prev = rangeStat(shop_id, k, pFrom, pTo);
      const p = prev ? ((v - prev) / prev) * 100 : null;
      out[k] = {
        label: STAT_LABELS[k],
        v,
        dir: p == null ? null : p >= 0 ? "up" : "down",
        pct: p == null ? null : Math.abs(p),
        series: include_charts ? dateList(date_from, date_to).map((date) => ({ date, v: dayStats(shop_id, date)[k] })) : [],
      };
    }
    return out;
  },

  searchVideos({ shop_id, date_from, date_to, sort_by = "gmv", page_size = 25, page_number = 1, handle }) {
    shopOrThrow(shop_id);
    rangeOrThrow(date_from, date_to);
    const h = String(handle || "").toLowerCase();
    const rows = [];
    for (const v of videoPool(shop_id)) {
      if (h && !v.handle.toLowerCase().includes(h)) continue;
      const f = lifeFraction(v.post_date, date_from, date_to);
      if (f <= 0) continue;
      const b = v.base;
      const gmv = Math.round(b.gmv * f * 100) / 100;
      const ads = b.unknown ? null : Math.round(gmv * b.adsShare * 100) / 100;
      rows.push({
        video_id: v.video_id, handle: v.handle, title: v.title, content_overview: v.content_overview,
        post_time: v.post_date, hooks: v.hooks, video_link: v.video_link,
        product: v.product, product_id: "p" + hash(v.product), transcript: v.transcript,
        gmv, units_sold: Math.max(1, Math.round(gmv / b.price)), views: Math.round(b.views * f),
        commission: Math.round(gmv * 0.12 * 100) / 100, comments: Math.round(b.views * f * 0.0004),
        ads_gmv: ads, roi: b.unknown || !b.hasAds ? null : ads / (b.spend * f),
      });
    }
    rows.sort((a, b) => (b[sort_by] ?? -1) - (a[sort_by] ?? -1));
    const size = Math.min(Math.max(1, page_size | 0), 100);
    const start = (Math.max(1, page_number | 0) - 1) * size;
    return { videos: rows.slice(start, start + size), more: rows.length > start + size };
  },

  /**
   * Every creator the CRM knows, with contact details and what they sold in the range.
   * Sample contacts use example.com addresses and 555 numbers.
   */
  listCreators({ shop_id, date_from, date_to }) {
    shopOrThrow(shop_id);
    rangeOrThrow(date_from, date_to);
    const by = Object.fromEntries(HANDLES.map((h) => [h, { gmv: 0, sales: 0, videos: 0, views: 0 }]));
    for (const v of videoPool(shop_id)) {
      const f = lifeFraction(v.post_date, date_from, date_to);
      if (f <= 0) continue;
      const t = by[v.handle];
      t.gmv += v.base.gmv * f;
      t.sales += Math.max(1, Math.round((v.base.gmv * f) / v.base.price));
      t.views += Math.round(v.base.views * f);
      if (v.post_date >= date_from && v.post_date <= date_to) t.videos++;
    }
    return HANDLES.map((handle) => {
      const n = hash("contact" + handle);
      const first = handle.split(/[._]/)[0];
      const digits = String(1000 + (n % 9000));
      const t = by[handle];
      // Profile numbers are stable per creator; engagement scales with the range's views.
      const followers = 800 + (hash("followers" + handle) % 250_000);
      return {
        ...EMPTY_CREATOR,
        // A stable 30-day platform GMV per creator (~$1 to ~$2M, most small), and the level it gives.
        ...((g) => ({ platformGmv: g, level: levelOf(g) }))(Math.round(Math.exp(((hash("gmv30" + handle) % 1000) / 1000) * 14.5))),
        followers, avatar: null,
        units: Math.round(t.sales * (1 + (n % 4) / 10)), lives: n % 7 === 0 ? 1 + (n % 3) : 0,
        likes: Math.round(t.views * (0.02 + (n % 5) / 100)), comments: Math.round(t.views * 0.0015),
        commission: Math.round(t.gmv * 0.12 * 100) / 100,
        handle,
        name: first[0].toUpperCase() + first.slice(1) + " " + "ABCDEFGHJKLMNPRSTW"[n % 18] + ".",
        email: handle.replace(/[^a-z0-9]/g, "") + "@example.com",
        phone: n % 3 ? `+1 (${[305, 213, 646, 512, 786, 470][n % 6]}) 555-${digits}` : null,
        whatsapp: n % 5 === 0 ? `+1 ${[305, 213, 646, 512, 786, 470][n % 6]} 555 ${digits}` : null,
        gmv: Math.round(by[handle].gmv * 100) / 100, sales: by[handle].sales, videos: by[handle].videos, views: by[handle].views,
      };
    }).sort((a, b) => b.gmv - a.gmv);
  },

  /**
   * GMV Max ad performance per video in the range, biggest spend first:
   * `[{ video_id, handle, ad_spend, gross_revenue, impressions, clicks, orders, view_rate_2s, view_rate_6s }]`
   * (rates are percentages). `video_ids` narrows it to those videos.
   */
  adCreatives({ shop_id, date_from, date_to, video_ids }) {
    shopOrThrow(shop_id);
    rangeOrThrow(date_from, date_to);
    const only = Array.isArray(video_ids) && video_ids.length ? new Set(video_ids.map(String)) : null;
    const rows = [];
    for (const v of videoPool(shop_id)) {
      if (!v.base.hasAds || (only && !only.has(v.video_id))) continue;
      const f = lifeFraction(v.post_date, date_from, date_to);
      if (f <= 0) continue;
      const n = hash("ad" + v.video_id);
      const spend = v.base.spend * f;
      const impressions = Math.round(v.base.views * f * (0.6 + (n % 35) / 100));
      const clicks = Math.max(1, Math.round(impressions * (0.008 + (n % 25) / 1000)));
      const revenue = v.base.gmv * f * v.base.adsShare * 1.6;
      rows.push({
        video_id: v.video_id, handle: v.handle, ad_spend: r2(spend), gross_revenue: r2(revenue), impressions, clicks,
        orders: Math.max(0, Math.round(revenue / v.base.price)), view_rate_2s: 22 + (n % 30), view_rate_6s: 7 + (n % 12),
      });
    }
    return rows.sort((a, b) => b.ad_spend - a.ad_spend);
  },

  /** GMV and orders per product in the range. */
  topProducts({ shop_id, date_from, date_to }) {
    shopOrThrow(shop_id);
    rangeOrThrow(date_from, date_to);
    const by = {};
    for (const v of videoPool(shop_id)) {
      const f = lifeFraction(v.post_date, date_from, date_to);
      if (f <= 0) continue;
      const t = by[v.product] || (by[v.product] = { name: v.product, gmv: 0, orders: 0 });
      t.gmv += v.base.gmv * f;
      t.orders += Math.max(1, Math.round((v.base.gmv * f) / v.base.price));
    }
    return Object.values(by).map((p) => ({ ...p, gmv: Math.round(p.gmv * 100) / 100 })).sort((a, b) => b.gmv - a.gmv);
  },

  /**
   * Sample requests in the given states (Cruva's names: "Content Pending" = delivered, no video yet;
   * "Overdue" = past the content due date; "Posted"). Sample data: one request per few creators.
   */
  listSamples({ shop_id, statuses = ["Content Pending", "Overdue"] }) {
    shopOrThrow(shop_id);
    const products = [...new Set(videoPool(shop_id).map((v) => v.product))].slice(0, 4);
    const out = [];
    HANDLES.forEach((handle, i) => {
      if (i % 3) return;
      const ago = 2 + (hash(handle + "s") % 20); // delivered 2 to 21 days ago
      const posted = hash(handle + "p") % 4 === 0;
      const status = posted ? "Posted" : ago > 14 ? "Overdue" : "Content Pending";
      if (!statuses.includes(status)) return;
      const received = addDays(todayUTC(), -ago);
      out.push({
        applyId: "s" + hash(handle + shop_id), handle, product: products[i % products.length] || "Sample product", productId: "p" + (i % 4), status,
        requestedAt: ymd(addDays(received, -6)), receivedAt: ymd(received), dueDate: ymd(addDays(received, 14)), postedAt: posted ? ymd(addDays(received, 5)) : null,
      });
    });
    return out;
  },

  listDiscordMembers({ shop_id, page = 1, page_size = 100 }) {
    shopOrThrow(shop_id);
    const all = MEMBERS.map(({ id, user, display, tiktok, linked, roles, joined }) => ({ id, user, display, tiktok, linked, roles: roles.length, joined }));
    const linked = all.filter((m) => m.linked).length;
    const size = Math.min(Math.max(1, page_size | 0), 100);
    const start = (Math.max(1, page | 0) - 1) * size;
    return {
      header: { members: all.length, linked, unlinked: all.length - linked, synced: ymd(todayUTC()) },
      members: all.slice(start, start + size),
      more: all.length > start + size,
    };
  },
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

/** Discord membership isn't CRM data: every live CRM (Cruva, Reacher, Euka) keeps the sample list for now. */
export const sampleDiscordMembers = (input = {}) => sample.listDiscordMembers({ ...input, shop_id: SHOPS[0].id });

/* ---------------------------------------------------------------- Cruva (live) */

const CRUVA = "https://api.cruva.com";
/** A Cruva client for one API key, with its own response cache. */
function makeLive(apiKey) {
  const TTL = 5 * 60_000;
  const cache = new Map(); // request key → { at, value: Promise }
  const toolError = (message, status = 502) => Object.assign(new Error(message), { status, code: "tool_error" });

  /** One Cruva request. Retries once on a rate limit; caches successful reads for a few minutes. */
  async function cruva(method, path, { shop, body } = {}) {
    const key = method + path + (shop || "") + JSON.stringify(body || "");
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < TTL) return hit.value;
    const value = (async () => {
      for (let attempt = 0; ; attempt++) {
        let res;
        try {
          res = await fetch(CRUVA + path, {
            method,
            headers: { "x-api-key": apiKey, ...(shop ? { "x-shop-id": shop } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
            body: body ? JSON.stringify(body) : undefined,
            signal: AbortSignal.timeout(60_000),
          });
        } catch (e) {
          if (attempt < 1) continue; // one retry on a dropped connection
          console.error(`[cruva] ${method} ${path} → network error: ${e.cause?.code || e.message}`);
          throw toolError("Couldn’t reach Cruva. Try again in a moment.");
        }
        if (res.status === 429 && attempt < 2) { await new Promise((r) => setTimeout(r, 1200 * (attempt + 1))); continue; }
        const json = await res.json().catch(() => null);
        if (!res.ok) {
          const why = json?.error?.message || json?.message || json?.detail || res.statusText;
          console.error(`[cruva] ${method} ${path} → ${res.status}: ${typeof why === "string" ? why : JSON.stringify(why)}`);
          if (res.status === 401) throw toolError("Cruva rejected the API key. Reconnect Cruva in Settings → CRM with a current key.");
          if (res.status === 403) throw toolError("This Cruva API key isn’t allowed to read that shop or data.");
          throw toolError("Cruva returned an error. Try again in a moment.");
        }
        return json;
      }
    })();
    cache.set(key, { at: Date.now(), value });
    value.catch(() => cache.delete(key));
    if (cache.size > 500) cache.delete(cache.keys().next().value);
    return value;
  }

  const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const r2 = (v) => Math.round(num(v) * 100) / 100;
  /** Cruva video dates come as MM/DD/YYYY; the app uses YYYY-MM-DD. */
  const isoDate = (s) => {
    const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s || "");
    return m ? `${m[3]}-${m[1]}-${m[2]}` : String(s || "").slice(0, 10);
  };
  /** App stat key → Cruva stat key, where they differ. */
  const STAT_KEY = { orders: "platform_orders" };

  let shopList = null; // { at, value }
  async function liveShops() {
    if (shopList && Date.now() - shopList.at < TTL) return shopList.value;
    const { data = [] } = await cruva("GET", "/account/shops");
    const pinned = process.env.CRUVA_SHOP_ID;
    let rows = data.filter((s) => s.is_active || s.shop_id === pinned);
    if (!rows.length) rows = data;
    rows.sort((a, b) => (b.shop_id === pinned) - (a.shop_id === pinned) || a.shop_name.localeCompare(b.shop_name));
    const value = rows.map((s) => ({ name: s.shop_name, id: s.shop_id, plan: s.plan ? s.plan[0].toUpperCase() + s.plan.slice(1) : "", region: s.region || "us" }));
    shopList = { at: Date.now(), value };
    return value;
  }
  async function liveShopOrThrow(id) {
    if (!(await liveShops()).some((s) => s.id === id)) throw toolError("Unknown shop", 404);
  }

  /** Page through a Cruva list until it runs out (or `max` pages), `batch` pages at a time. */
  async function pages(fetchPage, { size = 100, max = 10, batch = 3 } = {}) {
    const all = [];
    for (let n = 1; n <= max; n += batch) {
      const got = await Promise.all(Array.from({ length: Math.min(batch, max - n + 1) }, (_, i) => fetchPage(n + i, size)));
      for (const { rows } of got) all.push(...rows);
      const last = got[got.length - 1];
      if (got.some(({ rows }) => rows.length < size) || !(last.more ?? last.rows.length === size)) break;
    }
    return all;
  }

  const live = {
    listShops: liveShops,

    async getShopStats({ shop_id, date_from, date_to, stats = [], include_charts }) {
      await liveShopOrThrow(shop_id);
      rangeOrThrow(date_from, date_to);
      const want = stats.filter((k) => typeof k === "string" && /^[a-z_]{1,60}$/.test(k));
      if (!want.length) return {};
      const { data } = await cruva("POST", "/shop/stats", {
        shop: shop_id,
        body: { date_range: { from: date_from, to: date_to }, include_charts: !!include_charts, stats: want.map((k) => STAT_KEY[k] || k) },
      });
      const by = Object.fromEntries((data?.stats || []).map((s) => [s.key, s]));
      const out = {};
      for (const k of want) {
        const s = by[STAT_KEY[k] || k];
        if (!s) continue;
        const p = typeof s.percent_change === "number" ? s.percent_change : null;
        out[k] = {
          label: STAT_LABELS[k] || s.title,
          v: num(s.total_count),
          dir: p == null ? null : p >= 0 ? "up" : "down",
          pct: p == null ? null : Math.abs(p),
          series: include_charts ? (s.daily_counts || []).map((d) => ({ date: d.date, v: num(d.count) })) : [],
        };
      }
      return out;
    },

    async searchVideos({ shop_id, date_from, date_to, sort_by = "gmv", page_size = 25, page_number = 1, handle }) {
      await liveShopOrThrow(shop_id);
      rangeOrThrow(date_from, date_to);
      const size = Math.min(Math.max(1, page_size | 0), 100);
      // The windowed endpoint: GMV and views earned during the range (not videos posted in it).
      const j = await cruva("POST", "/timeseries/videos", {
        shop: shop_id,
        body: {
          page_size: size, page_number: Math.max(1, page_number | 0),
          search_params: { date_range: { from: date_from, to: date_to }, sort_by: ["gmv", "views", "units_sold"].includes(sort_by) ? sort_by : "gmv", sort_direction: "DESC", ...(handle ? { handle: String(handle) } : {}) },
        },
      });
      const rows = j.data || [];
      const videos = rows.map((v) => ({
        video_id: v.video_id, handle: v.handle, title: v.title || "", content_overview: v.content_overview || "",
        post_time: isoDate(v.post_time), hooks: Array.isArray(v.hooks) ? v.hooks : [],
        video_link: v.video_link || v.video_url || `https://www.tiktok.com/@${v.handle}/video/${v.video_id}`,
        product: v.product_name || "", product_id: v.product_id || "", transcript: v.transcript || "",
        commission: r2(v.commission), comments: num(v.comments),
        gmv: r2(v.gmv), units_sold: num(v.units_sold), views: num(v.views ?? v.view_count),
        ads_gmv: v.ads_gmv == null ? null : r2(v.ads_gmv),
        roi: num(v.ad_spend) > 0 ? num(v.ads_gmv) / v.ad_spend : null,
      }));
      return { videos, more: j.has_more ?? rows.length === size };
    },

    /** Creators with sales in the range (from Cruva's time series) joined with contact details from the Cruva CRM. */
    async listCreators({ shop_id, date_from, date_to }) {
      await liveShopOrThrow(shop_id);
      rangeOrThrow(date_from, date_to);
      const [sales, contacts] = await Promise.all([
        pages(async (n, size) => {
          const j = await cruva("POST", "/timeseries/affiliates", { shop: shop_id, body: { page_size: size, page_number: n, search_params: { date_range: { from: date_from, to: date_to }, sort_by: "gmv", sort_direction: "DESC" } } });
          return { rows: j.data || [], more: j.has_more };
        }),
        pages(async (n, size) => {
          const j = await cruva("POST", "/affiliate/crm/list", { shop: shop_id, body: { page_size: size, page_number: n, sort_by: "gmv", sort_direction: "DESC" } });
          return { rows: j.results || j.data?.results || [], more: j.has_more ?? j.data?.has_more };
        }, { max: 5 }), // contact details for the 500 creators with the most GMV; more would be slow to load
      ]);
      const by = new Map();
      const row = (handle, nickname) => {
        if (!by.has(handle)) by.set(handle, { ...EMPTY_CREATOR, handle, name: nickname || handle });
        return by.get(handle);
      };
      // Profile fields (level, followers, 30-day platform GMV) come from either list; the range's numbers from the time series.
      const profile = (r, x) => {
        if (x.level != null && x.level !== "") r.level = num(x.level);
        if (x.follower_cnt != null) r.followers = num(x.follower_cnt);
        if (x.med_gmv_revenue != null) r.platformGmv = num(x.med_gmv_revenue);
        if (x.avatar_url) r.avatar = x.avatar_url;
        if (Array.isArray(x.category) && x.category.length) r.categories = x.category.slice(0, 5).map(String);
        if (x.language) r.language = String(x.language);
        if (x.engagement_rate != null) r.engagement = num(x.engagement_rate);
      };
      for (const c of contacts) {
        if (!c.handle) continue;
        const r = row(c.handle, c.nickname);
        r.email = c.email || "";
        r.phone = c.phone_number || null;
        profile(r, c);
      }
      for (const a of sales) {
        if (!a.handle) continue;
        const r = row(a.handle, a.nickname);
        profile(r, a);
        Object.assign(r, {
          gmv: r2(a.gmv), sales: num(a.units_sold), units: num(a.items_sold ?? a.units_sold), videos: num(a.video_count), lives: num(a.live_count),
          views: num(a.views), likes: num(a.likes), comments: num(a.comments), commission: r2(a.commission),
        });
      }
      // Only the L0–L7 ladder (levels.js): TikTok’s level when it fits, else worked out from 30-day GMV.
      for (const r of by.values()) r.level = normalizeLevel(r.level, r.platformGmv);
      return [...by.values()].sort((a, b) => b.gmv - a.gmv);
    },

    /** GMV Max ad performance per video (Cruva lists one row per video per campaign; they're summed here). */
    async adCreatives({ shop_id, date_from, date_to, video_ids }) {
      await liveShopOrThrow(shop_id);
      rangeOrThrow(date_from, date_to);
      const ids = Array.isArray(video_ids) ? video_ids.map(String).filter((x) => /^\d{5,25}$/.test(x)).slice(0, 100) : [];
      const { data } = await cruva("POST", "/ads/creatives", {
        shop: shop_id,
        body: { performance_date: { from: date_from, to: date_to }, ...(ids.length ? { video_ids: ids } : {}), sort_by: "ad_spend", sort_direction: "DESC", page: 1, page_size: 200 },
      });
      const by = new Map();
      for (const c of data?.creatives || []) {
        const t = by.get(c.video_id) || { video_id: c.video_id, handle: c.handle, ad_spend: 0, gross_revenue: 0, impressions: 0, clicks: 0, orders: 0, w2: 0, w6: 0 };
        const imp = num(c.impressions);
        Object.assign(t, {
          ad_spend: t.ad_spend + num(c.ad_spend), gross_revenue: t.gross_revenue + num(c.gross_revenue), impressions: t.impressions + imp,
          clicks: t.clicks + num(c.clicks), orders: t.orders + num(c.orders), w2: t.w2 + num(c.view_rate_2s) * imp, w6: t.w6 + num(c.view_rate_6s) * imp,
        });
        by.set(c.video_id, t);
      }
      return [...by.values()].map(({ w2, w6, ...t }) => ({
        ...t, ad_spend: r2(t.ad_spend), gross_revenue: r2(t.gross_revenue),
        view_rate_2s: t.impressions ? w2 / t.impressions : 0, view_rate_6s: t.impressions ? w6 / t.impressions : 0,
      })).sort((a, b) => b.ad_spend - a.ad_spend);
    },

    /** GMV and units sold per product in the range. */
    async topProducts({ shop_id, date_from, date_to }) {
      await liveShopOrThrow(shop_id);
      rangeOrThrow(date_from, date_to);
      const { data = [] } = await cruva("POST", "/timeseries/products", {
        shop: shop_id,
        body: { page_size: 100, page_number: 1, search_params: { date_range: { from: date_from, to: date_to }, sort_by: "total_gmv", sort_direction: "DESC" } },
      });
      return data.filter((p) => num(p.total_gmv) > 0).map((p) => ({ name: p.product_name, gmv: r2(p.total_gmv), orders: num(p.units_sold) }));
    },

    /** Sample requests in the given states, newest first (at most 1,000). `time_from` limits by request date. */
    async listSamples({ shop_id, statuses = ["Content Pending", "Overdue"], time_from }) {
      await liveShopOrThrow(shop_id);
      const want = (Array.isArray(statuses) ? statuses : []).filter((x) => typeof x === "string" && x.length < 40).slice(0, 9);
      const rows = await pages(async (n, size) => {
        const j = await cruva("POST", "/affiliate/samples/list", {
          shop: shop_id,
          body: { page_size: size, page_number: n, sample_status: want, sort_by: "timestamp", sort_direction: "desc", ...(isDate(time_from) ? { time_from } : {}) },
        });
        return { rows: j.data?.results || [], more: j.data?.has_more };
      });
      const day = (s) => (s ? String(s).slice(0, 10) : null);
      return rows.filter((x) => x.handle && !x.ignore).map((x) => ({
        applyId: String(x.apply_id), handle: x.handle, product: productLabel(x.product_info?.product_name, x.sku_desc),
        productId: x.product_info?.product_id || x.sampled_product || "", status: x.status,
        requestedAt: day(x.timestamp), receivedAt: day(x.sample_received),
        // No due date on some requests: TikTok's content window is about two weeks from delivery.
        dueDate: day(x.expire_date) || (x.sample_received ? ymd(addDays(new Date(day(x.sample_received) + "T00:00:00Z"), 14)) : null),
        postedAt: day(x.sample_posted),
      }));
    },

    // Discord membership isn't CRM data; it stays on the sample until it's built from the bot's own member list.
    listDiscordMembers: sampleDiscordMembers,
  };
  return live;
}

/*
 * Which Cruva key a workspace reads with:
 *   1. the key its owner connected in setup or Settings (stored encrypted, see crmKeys.js);
 *   2. otherwise the server-wide CRUVA_API_KEY, but only for owners listed in
 *      CRUVA_ALLOWED_EMAILS (comma-separated; team members share their owner's workspace);
 *   3. otherwise none, and the workspace sees the sample data.
 */
const allowed = () => new Set(String(process.env.CRUVA_ALLOWED_EMAILS || "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean));
const envKeyFor = (ns) => (process.env.CRUVA_API_KEY && ns && allowed().has(String(store.owner(ns)?.email || "").toLowerCase()) ? process.env.CRUVA_API_KEY : null);

/** The Cruva API key a workspace's data is read with, or null for sample data. Server-side only. */
export const cruvaKeyFor = (ns) => crmKeys.key(ns, "cruva") || envKeyFor(ns);

const wrap = (impl) => Object.fromEntries(Object.keys(sample).map((name) => [name, async (input = {}) => impl[name](input)]));
const SAMPLE = wrap(sample);
const clients = new Map(); // sha256(key) → wrapped live tools; one client (and cache) per key
const keyId = (key) => createHash("sha256").update(key).digest("hex");
function liveTools(key) {
  const id = keyId(key);
  if (!clients.has(id)) {
    if (clients.size > 200) clients.delete(clients.keys().next().value);
    clients.set(id, wrap(makeLive(key)));
  }
  return clients.get(id);
}
/** Drop a key's client and cache (after it's replaced or disconnected). */
export const forgetCruvaKey = (key) => key && clients.delete(keyId(key));

/** The CRM tools for a workspace. Every tool resolves its data (a Promise either way). */
export const crmFor = (ns) => {
  const src = crmSource(ns);
  if (src === "reacher") return otherTools("reacher:" + keyId(crmKeys.key(ns, "reacher")), () => makeReacher(crmKeys.key(ns, "reacher")));
  if (src === "euka") return otherTools("euka:" + ns, () => makeEuka(ns, () => eukaBrand(ns)));
  const key = cruvaKeyFor(ns);
  return key ? liveTools(key) : SAMPLE;
};

/** Reacher and Euka clients (crmMore.js), one per key or workspace, kept like the Cruva ones. */
const others = new Map();
function otherTools(id, make) {
  if (!others.has(id)) {
    if (others.size > 200) others.delete(others.keys().next().value);
    others.set(id, wrap(make()));
  }
  return others.get(id);
}
/** Drop a workspace's Reacher or Euka client (after its key is replaced or it's disconnected). */
export function forgetOtherCrm(ns, key) {
  if (key) others.delete("reacher:" + keyId(key));
  others.delete("euka:" + ns);
}

/**
 * Where a workspace's data comes from: "cruva", "reacher", "euka" or "sample".
 * Reacher needs its saved key; Euka needs the workspace's Euka sign-in to still work.
 */
export const crmSource = (ns) => {
  const p = crmKeys.info(ns)?.provider;
  if (p === "reacher" && crmKeys.key(ns, "reacher")) return "reacher";
  if (p === "euka" && eukaConnected(ns)) return "euka";
  return cruvaKeyFor(ns) ? "cruva" : "sample";
};

/**
 * Check a Cruva key before it's saved: reads its shops with no caching.
 * Resolves `[{ name, id, plan, region }]`; rejects with a message for the user.
 */
export async function verifyCruvaKey(key) {
  let res;
  try {
    res = await fetch(CRUVA + "/account/shops", { headers: { "x-api-key": key }, signal: AbortSignal.timeout(20_000) });
  } catch {
    throw Object.assign(new Error("Couldn’t reach Cruva to check the key. Try again in a moment."), { status: 502, code: "cruva_unreachable" });
  }
  if (res.status === 401 || res.status === 403) throw Object.assign(new Error("Cruva didn’t accept that API key. Copy it again from Cruva → Settings → API and paste the whole key."), { status: 400, code: "bad_key", field: "apiKey" });
  if (!res.ok) throw Object.assign(new Error(`Cruva couldn’t check the key right now (${res.status}). Try again in a moment.`), { status: 502, code: "cruva_error" });
  const { data = [] } = (await res.json().catch(() => null)) || {};
  if (!data.length) throw Object.assign(new Error("That key works, but its Cruva account has no TikTok Shop connected yet. Connect a shop in Cruva first."), { status: 400, code: "no_shops", field: "apiKey" });
  return data.map((s) => ({ name: s.shop_name, id: s.shop_id, plan: s.plan || "", region: s.region || "us" }));
}

/** The workspace's shop object for an id (falls back to its first shop). */
export async function shopFor(ns, id) {
  const list = await crmFor(ns).listShops();
  return list.find((s) => s.id === id) || list[0] || null;
}
