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

// The Reacher client lives in crm/reacher.js; these names stay importable from here.
export { makeReacher, verifyReacherKey, REACHER_API } from "./crm/reacher.js";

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

