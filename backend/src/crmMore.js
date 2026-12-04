/*
 * The other CRMs a workspace can read its TikTok Shop data from, besides Cruva (crm.js):
 *
 *   Reacher  API key (rk_live_…), Reacher's public API https://api.reacherapp.com/public/v1
 *            (x-api-key + x-shop-id headers; docs.reacherapp.com).
 *   Euka     the brand's Euka sign-in (OAuth, euka.js), read through Euka's MCP dashboard tools.
 *
 * Each returns the same tools, in the same shapes, as the Cruva client and the sample data, so every
 * page, card and automation works whichever CRM is connected. What a CRM doesn't offer comes back
 * empty (e.g. GMV Max ad numbers) rather than made up.
 */
import { STAT_LABELS } from "./sampleData.js";
// crm.js imports this file too; these are only used inside functions, so the cycle is safe.
import { EMPTY_CREATOR, isDate, productLabel, rangeOrThrow, sampleDiscordMembers } from "./crm.js";
import { addDays, daysBetween, ymd } from "./dates.js";
import { normalizeLevel } from "./levels.js";
import { withEuka } from "./euka.js";

const toolError = (message, status = 502) => Object.assign(new Error(message), { status, code: "tool_error" });
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : Number.isFinite(Number(v)) && v !== null && v !== "" ? Number(v) : 0);
const r2 = (v) => Math.round(num(v) * 100) / 100;
const day = (s) => (s ? String(s).slice(0, 10) : null);
const plus14 = (d) => (d ? ymd(addDays(new Date(d + "T00:00:00Z"), 14)) : null);
const prevRange = (from, to) => {
  const len = daysBetween(from, to) + 1;
  return { from: ymd(addDays(new Date(from + "T00:00:00Z"), -len)), to: ymd(addDays(new Date(from + "T00:00:00Z"), -1)) };
};
const pctOf = (v, prev) => (prev ? ((v - prev) / prev) * 100 : null);
const stat = (k, v, p, series = []) => ({ label: STAT_LABELS[k], v, dir: p == null ? null : p >= 0 ? "up" : "down", pct: p == null ? null : Math.abs(p), series });

/** Cruva's sample states, which the app's automations ask for. */
const SAMPLE_STATES = ["Content Pending", "Overdue", "Posted"];

/** A small read cache: CRMs are slow and pages ask for the same numbers several times. */
function cached(ttl = 5 * 60_000) {
  const m = new Map();
  return (key, fn) => {
    const hit = m.get(key);
    if (hit && Date.now() - hit.at < ttl) return hit.value;
    const value = Promise.resolve().then(fn);
    m.set(key, { at: Date.now(), value });
    value.catch(() => m.delete(key));
    if (m.size > 300) m.delete(m.keys().next().value);
    return value;
  };
}

/* ================================================================ Reacher */

export const REACHER_API = () => process.env.REACHER_API_URL || "https://api.reacherapp.com/public/v1";

async function reacherFetch(key, method, path, { shop, body } = {}) {
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetch(REACHER_API() + path, {
        method,
        headers: { "x-api-key": key, ...(shop ? { "x-shop-id": String(shop) } : {}), ...(body ? { "Content-Type": "application/json" } : {}), Accept: "application/json" },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(60_000),
      });
    } catch (e) {
      if (attempt < 1) continue;
      console.error(`[reacher] ${method} ${path} → network error: ${e.cause?.code || e.message}`);
      throw toolError("Couldn’t reach Reacher. Try again in a moment.");
    }
    if (res.status === 429 && attempt < 2) { await new Promise((r) => setTimeout(r, 1500 * (attempt + 1))); continue; }
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      const why = json?.detail || json?.error?.message || json?.message || res.statusText;
      console.error(`[reacher] ${method} ${path} → ${res.status}: ${typeof why === "string" ? why : JSON.stringify(why)}`);
      throw Object.assign(toolError(res.status === 401 ? "Reacher rejected the API key. Reconnect Reacher in Settings → CRM & data with a current key."
        : res.status === 403 ? "This Reacher API key isn’t allowed to read that shop or data." : "Reacher returned an error. Try again in a moment."), { upstream: res.status });
    }
    return json;
  }
}

const reacherShopRows = (data = []) => data
  .filter((s) => !s.status || !/inactive|disconnect|deleted/i.test(s.status))
  .map((s) => ({ name: s.shop_name, id: String(s.shop_id), plan: "", region: String(s.region || "us").toLowerCase() }));

/** Check a Reacher key before it's saved. Resolves its shops; rejects with a message for the user. */
export async function verifyReacherKey(key) {
  let res;
  try {
    res = await fetch(REACHER_API() + "/shops", { headers: { "x-api-key": key, Accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
  } catch {
    throw Object.assign(new Error("Couldn’t reach Reacher to check the key. Try again in a moment."), { status: 502, code: "reacher_unreachable" });
  }
  if (res.status === 401 || res.status === 403) throw Object.assign(new Error("Reacher didn’t accept that API key. Copy it again from Reacher → Settings → API and paste the whole key."), { status: 400, code: "bad_key", field: "apiKey" });
  if (!res.ok) throw Object.assign(new Error(`Reacher couldn’t check the key right now (${res.status}). Try again in a moment.`), { status: 502, code: "reacher_error" });
  const shops = reacherShopRows(((await res.json().catch(() => null)) || {}).data);
  if (!shops.length) throw Object.assign(new Error("That key works, but its Reacher account has no TikTok Shop connected yet. Connect a shop in Reacher first."), { status: 400, code: "no_shops", field: "apiKey" });
  return shops;
}

/** App stat key → Reacher summary/timeseries metric. */
const REACHER_STAT = {
  total_gmv: "total_gmv", orders: "orders", affiliate_gmv: "gmv", daily_active_affiliates: "active_creators",
  videos_posted: "videos_posted", video_views: "video_views", sample_requests: "sample_requests",
  samples_approved: "samples_approved", dms_sent: "creators_messaged",
};
const REACHER_SERIES = { ...REACHER_STAT, daily_active_affiliates: "creators" };

/** Reacher's time series come keyed by metric; accept the usual shapes. */
function seriesOf(data, metric) {
  const rows = Array.isArray(data?.[metric]) ? data[metric] : Array.isArray(data) ? data : Array.isArray(data?.series) ? data.series : [];
  return rows.map((r) => ({ date: day(r.date || r.period || r.day || r.start_date), v: num(r[metric] ?? r.value ?? r.v ?? r.count) })).filter((r) => r.date);
}

export function makeReacher(key) {
  const memo = cached();
  const call = (method, path, opts = {}) => memo(method + path + (opts.shop || "") + JSON.stringify(opts.body || ""), () => reacherFetch(key, method, path, opts));
  const shops = () => memo("shops", async () => reacherShopRows((await reacherFetch(key, "GET", "/shops")).data));
  const shopOrThrow = async (id) => { if (!(await shops()).some((s) => s.id === String(id))) throw toolError("Unknown shop", 404); };
  /** Page through a Reacher list (100 a page). */
  const pages = async (path, shop, body, max = 5) => {
    const all = [];
    for (let page = 1; page <= max; page++) {
      const j = await call("POST", path, { shop, body: { ...body, page, page_size: 100 } });
      const rows = j?.data || [];
      all.push(...rows);
      const pg = j?.pagination || {};
      if (rows.length < 100 || pg.has_more === false || (pg.total_pages && page >= pg.total_pages)) break;
    }
    return all;
  };

  return {
    listShops: shops,

    async getShopStats({ shop_id, date_from, date_to, stats = [], include_charts }) {
      await shopOrThrow(shop_id);
      rangeOrThrow(date_from, date_to);
      const want = stats.filter((k) => REACHER_STAT[k]);
      if (!want.length) return {};
      const prev = prevRange(date_from, date_to);
      const [cur, before, ts] = await Promise.all([
        call("POST", "/metrics/summary", { shop: shop_id, body: { start_date: date_from, end_date: date_to } }),
        call("POST", "/metrics/summary", { shop: shop_id, body: { start_date: prev.from, end_date: prev.to } }).catch(() => null),
        include_charts ? call("POST", "/metrics/timeseries", { shop: shop_id, body: { metrics: [...new Set(want.map((k) => REACHER_SERIES[k]))], start_date: date_from, end_date: date_to, granularity: "day" } }).catch(() => null) : null,
      ]);
      const out = {};
      for (const k of want) {
        const m = REACHER_STAT[k];
        if (cur?.[m] == null) continue;
        const v = num(cur[m]);
        out[k] = stat(k, v, before?.[m] == null ? null : pctOf(v, num(before[m])), ts ? seriesOf(ts.data, REACHER_SERIES[k]) : []);
      }
      return out;
    },

    async searchVideos({ shop_id, date_from, date_to, sort_by = "gmv", page_size = 25, page_number = 1, handle }) {
      await shopOrThrow(shop_id);
      rangeOrThrow(date_from, date_to);
      const size = Math.min(Math.max(1, page_size | 0), 100);
      const j = await call("POST", "/videos/list", {
        shop: shop_id,
        body: {
          start_date: date_from, end_date: date_to, page: Math.max(1, page_number | 0), page_size: size, sort_dir: "desc",
          sort_by: { gmv: "video_gmv", views: "views", units_sold: "units_sold" }[sort_by] || "video_gmv",
          ...(handle ? { creator_handle: String(handle).replace(/^@/, "") } : {}),
        },
      });
      const rows = j?.data || [];
      const videos = rows.map((v) => ({
        video_id: String(v.video_id), handle: v.creator_handle || "", title: "", content_overview: "",
        post_time: day(v.posted_date) || "", hooks: [],
        video_link: v.tiktok_url || v.video_url || (v.creator_handle ? `https://www.tiktok.com/@${v.creator_handle}/video/${v.video_id}` : ""),
        product: v.product_name || v.products?.[0]?.product_name || "", product_id: v.product_id || v.products?.[0]?.product_id || "", transcript: "",
        commission: 0, comments: num(v.comment_count), gmv: r2(v.video_gmv), units_sold: num(v.units_sold), views: num(v.views),
        ads_gmv: null, roi: null,
      }));
      const pg = j?.pagination || {};
      return { videos, more: pg.has_more ?? (pg.total_pages ? (page_number | 0) < pg.total_pages : rows.length === size) };
    },

    /** Creators with their sales in the range; emails from their sample requests (Reacher keeps them there). */
    async listCreators({ shop_id, date_from, date_to }) {
      await shopOrThrow(shop_id);
      rangeOrThrow(date_from, date_to);
      const [rows, samples] = await Promise.all([
        pages("/creators/list", shop_id, { start_date: date_from, end_date: date_to, sort_by: "shop_gmv", sort_dir: "desc" }),
        pages("/samples/list", shop_id, { sort_by: "updated_at", sort_dir: "desc" }, 3).catch(() => []),
      ]);
      const email = new Map();
      for (const s of samples) if (s.creator_handle && s.email && !email.has(s.creator_handle)) email.set(s.creator_handle, s.email);
      return rows.filter((c) => c.creator_handle).map((c) => {
        const platformGmv = c.overall_gmv == null ? null : num(c.overall_gmv);
        return {
          ...EMPTY_CREATOR, handle: c.creator_handle, name: c.creator_handle, email: email.get(c.creator_handle) || "",
          followers: c.follower_count == null ? null : num(c.follower_count), platformGmv,
          level: normalizeLevel(c.tiktok_creator_level ?? (c.creator_level == null ? null : String(c.creator_level).replace(/^L/i, "")), platformGmv),
          gmv: r2(c.shop_gmv), sales: num(c.shop_units_sold), units: num(c.shop_units_sold), videos: num(c.shop_video_count),
          views: num(c.video_views), commission: r2(c.est_commission),
        };
      }).sort((a, b) => b.gmv - a.gmv);
    },

    // GMV Max per-video ad numbers aren't in Reacher's video list.
    async adCreatives() { return []; },

    async topProducts({ shop_id, date_from, date_to }) {
      await shopOrThrow(shop_id);
      rangeOrThrow(date_from, date_to);
      const j = await call("POST", "/products/list", { shop: shop_id, body: { start_date: date_from, end_date: date_to, sort_by: "gmv", sort_dir: "desc", page: 1, page_size: 100 } });
      return (j?.data || []).filter((p) => num(p.gmv) > 0).map((p) => ({ name: p.product_name || p.product_id, gmv: r2(p.gmv), orders: num(p.units_sold) }));
    },

    async listSamples({ shop_id, statuses = ["Content Pending", "Overdue"], time_from }) {
      await shopOrThrow(shop_id);
      const want = new Set((Array.isArray(statuses) ? statuses : []).filter((s) => SAMPLE_STATES.includes(s)));
      const rows = await pages("/samples/list", shop_id, { sort_by: "updated_at", sort_dir: "desc", ...(isDate(time_from) ? { start_date: time_from } : {}) });
      const state = (s) => {
        const v = String(s || "").toLowerCase();
        if (/complete|posted|fulfilled(?!.*un)/.test(v) && !/unfulfill/.test(v)) return "Posted";
        if (/unfulfill|overdue|expired/.test(v)) return "Overdue";
        if (/content.?pending|delivered|awaiting.?content/.test(v)) return "Content Pending";
        return null;
      };
      return rows.map((x) => ({ x, status: state(x.status) })).filter(({ x, status }) => x.creator_handle && status && want.has(status)).map(({ x, status }) => {
        const at = day(x.updated_at);
        return {
          applyId: `${x.creator_handle}:${x.product_id || ""}:${x.sku_id || ""}`, handle: x.creator_handle, product: productLabel(x.product_title, x.sku_desc),
          productId: x.product_id || "", status, requestedAt: at, receivedAt: at, dueDate: plus14(at), postedAt: status === "Posted" ? at : null,
        };
      });
    },

    listDiscordMembers: async (input) => sampleDiscordMembers(input),
  };
}

/* ================================================================ Euka */

/** Euka's sample status for each of the app's. */
const EUKA_SAMPLE = { "Content Pending": "Content Pending", Overdue: "Content Unfulfilled", Posted: "Completed" };
const FROM_EUKA_SAMPLE = Object.fromEntries(Object.entries(EUKA_SAMPLE).map(([a, b]) => [b, a]));
/** App stat key → Euka overview field (and its previous value / percent change). */
const EUKA_STAT = {
  total_gmv: "totalShopGMV", orders: "totalOrders", affiliate_gmv: "totalAffiliateGMV", daily_active_affiliates: "activeCreators",
  video_views: "allAccountVideoViews", samples_approved: "samplesApproved", samples_delivered: "samplesShipped", dms_sent: "messagesSent",
};

/**
 * Euka tools for a workspace. `brand()` is the Euka brand it reads (picked in Settings) and its stores.
 * Euka's dashboard numbers are per brand; each store is listed as a shop.
 */
export function makeEuka(ns, brand) {
  const memo = cached();
  const run = (key, tool, args) => memo(args.brandId + "|" + key, () => withEuka(ns, (call) => call(tool, args)));
  const b = () => {
    const x = brand();
    if (!x?.brandId) throw toolError("Pick which Euka brand to read in Settings → CRM & data.", 400);
    return x;
  };
  const shops = async () => {
    const x = b();
    const stores = x.stores?.length ? x.stores : x.store ? [x.store] : [];
    const list = stores.map((s) => ({ name: s.storeName || x.brandName, id: String(s.storeId || s.shopId), plan: "", region: String(s.region || "us").toLowerCase() }));
    return list.length ? list : [{ name: x.brandName || "Euka brand", id: x.brandId, plan: "", region: "us" }];
  };
  const shopOrThrow = async (id) => { if (!(await shops()).some((s) => s.id === String(id))) throw toolError("Unknown shop", 404); };
  const brandId = () => b().brandId;

  const series = (from, to) => run(`series|${from}|${to}`, "get_dashboard_performance_series", { brandId: brandId(), startDate: from, endDate: to });
  const topVideos = (from, to) => run(`videos|${from}|${to}`, "get_dashboard_top_videos_by_revenue", { brandId: brandId(), filter: { postedDateRange: { startDate: from, endDate: to } }, limit: 50 });

  return {
    listShops: shops,

    async getShopStats({ shop_id, date_from, date_to, stats = [], include_charts }) {
      await shopOrThrow(shop_id);
      rangeOrThrow(date_from, date_to);
      const want = stats.filter((k) => EUKA_STAT[k] || k === "commission" || k === "videos_posted" || k === "sample_requests");
      if (!want.length) return {};
      const needSeries = include_charts || want.includes("sample_requests") || want.includes("videos_posted");
      const prev = prevRange(date_from, date_to);
      const [o, s, sPrev] = await Promise.all([
        run(`overview|${date_from}|${date_to}`, "get_dashboard_performance_overview", { brandId: brandId(), startDate: date_from, endDate: date_to }),
        needSeries ? series(date_from, date_to) : null,
        want.includes("sample_requests") || want.includes("videos_posted") ? series(prev.from, prev.to).catch(() => null) : null,
      ]);
      const d = s?.data || {};
      const daily = (rows, field) => (rows || []).map((r) => ({ date: day(r.date), v: num(r[field]) })).sort((a, b2) => (a.date < b2.date ? -1 : 1));
      const sum = (rows, field) => (rows || []).reduce((a, r) => a + num(r[field]), 0);
      const SERIES = {
        total_gmv: () => daily(d.performances, "total_shop_gmv"), orders: () => daily(d.performances, "total_orders"),
        affiliate_gmv: () => daily(d.performances, "total_gmv"), videos_posted: () => daily(d.videoPosted, "videos_posted"),
        sample_requests: () => daily(d.analyticsAggregated, "sample_requests"), samples_delivered: () => daily(d.analyticsAggregated, "samples_shipped"),
        dms_sent: () => daily(d.analyticsAggregated, "messages_sent"),
      };
      const out = {};
      for (const k of want) {
        const chart = include_charts && SERIES[k] ? SERIES[k]() : [];
        if (k === "commission") {
          const c = o?.affiliateCommission;
          if (c) out[k] = stat(k, r2(c.current), c.previous == null ? null : pctOf(num(c.current), num(c.previous)), chart);
        } else if (k === "videos_posted") {
          const v = sum(d.videoPosted, "videos_posted");
          out[k] = stat(k, v, sPrev ? pctOf(v, sum(sPrev.data?.videoPosted, "videos_posted")) : null, chart);
        } else if (k === "sample_requests") {
          const v = sum(d.analyticsAggregated, "sample_requests");
          out[k] = stat(k, v, sPrev ? pctOf(v, sum(sPrev.data?.analyticsAggregated, "sample_requests")) : null, chart);
        } else {
          const f = EUKA_STAT[k];
          const v = k === "samples_delivered" ? o?.samplesShippedTotal : o?.[f];
          if (v == null) continue;
          const p = o?.[f + "Difference"];
          out[k] = stat(k, k.endsWith("gmv") ? r2(v) : num(v), typeof p === "number" ? p : null, chart);
        }
      }
      return out;
    },

    /** Creator videos posted in the range, by revenue (Euka ranks up to 50). */
    async searchVideos({ shop_id, date_from, date_to, sort_by = "gmv", page_size = 25, page_number = 1, handle }) {
      await shopOrThrow(shop_id);
      rangeOrThrow(date_from, date_to);
      const j = await topVideos(date_from, date_to);
      const h = String(handle || "").replace(/^@/, "").toLowerCase();
      const all = (j?.videos || []).filter((v) => !h || String(v.creatorHandle || "").toLowerCase().includes(h)).map((v) => ({
        video_id: String(v.videoId), handle: v.creatorHandle || "", title: v.description || "", content_overview: "",
        post_time: day(v.postedDate) || "", hooks: [],
        video_link: v.creatorHandle ? `https://www.tiktok.com/@${v.creatorHandle}/video/${v.videoId}` : "",
        product: v.productTitle ? productLabel(v.productTitle) : "", product_id: v.productId || "", transcript: "",
        commission: 0, comments: num(v.commentsCount), gmv: r2(v.revenue), units_sold: num(v.itemsSoldCount), views: num(v.viewsCount),
        ads_gmv: v.adSales == null ? null : r2(v.adSales), roi: v.adRoi == null ? null : num(v.adRoi),
      }));
      const key = { gmv: "gmv", views: "views", units_sold: "units_sold" }[sort_by] || "gmv";
      all.sort((a, c) => c[key] - a[key]);
      const size = Math.min(Math.max(1, page_size | 0), 100);
      const start = (Math.max(1, page_number | 0) - 1) * size;
      return { videos: all.slice(start, start + size), more: all.length > start + size };
    },

    /** Top creators by affiliate GMV in the range (Euka ranks up to 50), with profile details from their sample requests. */
    async listCreators({ shop_id, date_from, date_to }) {
      await shopOrThrow(shop_id);
      rangeOrThrow(date_from, date_to);
      const [top, samples] = await Promise.all([
        run(`creators|${date_from}|${date_to}`, "get_dashboard_top_creators_by_gmv", { brandId: brandId(), postedDateRange: { startDate: date_from, endDate: date_to }, limit: 50, compareTo: { type: "none" } }),
        run("samples|all", "search_sample_requests", { brandId: brandId(), filter: { status: "all" }, pageSize: 100, sort: { field: "requestedAt", direction: "desc" } }).catch(() => null),
      ]);
      const by = new Map();
      const row = (handle) => {
        if (!by.has(handle)) by.set(handle, { ...EMPTY_CREATOR, handle, name: handle });
        return by.get(handle);
      };
      for (const it of samples?.items || []) {
        const c = it.creator;
        if (!c?.handle || by.has(c.handle)) continue;
        const r = row(c.handle);
        r.name = c.name || c.handle;
        r.avatar = c.avatarUrl || null;
        r.followers = c.followers == null ? null : num(c.followers);
        r.platformGmv = c.gmv30d == null ? null : num(c.gmv30d);
        r.level = c.gmvTier ? String(c.gmvTier).replace(/^L/i, "") : null;
        r.gmv = r2(c.brandGmv);
      }
      for (const a of top?.affiliates || []) {
        if (!a.handle) continue;
        const r = row(a.handle);
        r.gmv = r2(a.totalGmv);
        r.videos = num(a.videoCount);
      }
      for (const r of by.values()) r.level = normalizeLevel(r.level, r.platformGmv);
      return [...by.values()].sort((a, c) => c.gmv - a.gmv);
    },

    /** GMV Max numbers for videos Euka has an ad report for. */
    async adCreatives({ shop_id, date_from, date_to, video_ids }) {
      await shopOrThrow(shop_id);
      rangeOrThrow(date_from, date_to);
      const only = Array.isArray(video_ids) && video_ids.length ? new Set(video_ids.map(String)) : null;
      const j = await topVideos(date_from, date_to);
      return (j?.videos || []).filter((v) => v.gmvMaxCost != null && (!only || only.has(String(v.videoId)))).map((v) => ({
        video_id: String(v.videoId), handle: v.creatorHandle || "", ad_spend: r2(v.gmvMaxCost), gross_revenue: r2(v.gmvGrossRevenue),
        impressions: num(v.productImpressions), clicks: num(v.productClicks), orders: num(v.gmvOrders),
        view_rate_2s: num(v.adVideoViewRate2s), view_rate_6s: num(v.adVideoViewRate6s),
      })).sort((a, c) => c.ad_spend - a.ad_spend);
    },

    async topProducts({ shop_id, date_from, date_to }) {
      await shopOrThrow(shop_id);
      rangeOrThrow(date_from, date_to);
      const j = await run(`products|${date_from}|${date_to}`, "get_dashboard_products_performance", { brandId: brandId(), postedDateRange: { startDate: date_from, endDate: date_to }, pageSize: 100, sortField: "gmv", sortOrder: "DESC" });
      return (j?.products || []).filter((p) => num(p.totalGmv) > 0).map((p) => ({ name: productLabel(p.title), gmv: r2(p.totalGmv), orders: num(p.orders) }));
    },

    async listSamples({ shop_id, statuses = ["Content Pending", "Overdue"], time_from }) {
      await shopOrThrow(shop_id);
      const want = (Array.isArray(statuses) ? statuses : []).filter((s) => EUKA_SAMPLE[s]);
      const all = [];
      for (const s of want) {
        for (let page = 1; page <= 5; page++) {
          const j = await run(`samples|${s}|${time_from || ""}|${page}`, "search_sample_requests", {
            brandId: brandId(), filter: { status: EUKA_SAMPLE[s], ...(isDate(time_from) ? { dateRange: { field: "requestedAt", startDate: time_from } } : {}) },
            page, pageSize: 100, sort: { field: "requestedAt", direction: "desc" },
          });
          const items = j?.items || [];
          all.push(...items);
          if (items.length < 100 || (j.total != null && page * 100 >= j.total)) break;
        }
      }
      return all.filter((x) => x.creator?.handle).map((x) => {
        const received = day(x.contentPendingAt) || day(x.shippedAt);
        return {
          applyId: String(x.applicationId), handle: x.creator.handle, product: productLabel(x.product?.title, x.product?.skuDescription),
          productId: x.product?.id || "", status: FROM_EUKA_SAMPLE[x.status] || x.status,
          requestedAt: day(x.requestedAt), receivedAt: received, dueDate: plus14(received), postedAt: day(x.completedAt),
        };
      });
    },

    listDiscordMembers: async (input) => sampleDiscordMembers(input),
  };
}

