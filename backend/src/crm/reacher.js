/*
 * Reacher: a workspace's TikTok Shop data from Reacher's public API (https://api.reacherapp.com/public/v1,
 * x-api-key + x-shop-id headers, OpenAPI at /openapi.json). Returns the same tools, in the same shapes, as the
 * Cruva client and the sample data, plus the paged and targeted creator reads that big rosters need.
 *
 * What each Reacher number means (from Reacher's API reference, checked against live data):
 *   /creators/list         one row per creator in the shop's roster. shop_gmv / shop_units_sold / shop_video_count /
 *                          video_views / est_commission are ALL-TIME for this shop ("not a rolling 30- or 90-day
 *                          window"). overall_gmv is the creator's GMV from Reacher's regional creator table, with no
 *                          period stated, so it is never called 30-day GMV here. Without dates it lists the whole roster.
 *   /creators/performance  GMV, units, orders and commission earned IN the date range (the dashboard's Top Creators).
 *   /ai-search/creators    the wider TikTok creator universe (Creator search → TikTok). Its gmv is the creator's overall
 *                          public-profile GMV, sparse (null for most creators).
 *   /samples/list          sample requests, with Reacher's status labels (see SAMPLE_STATUS).
 *
 * Reads only: nothing here writes to Reacher or sends a message.
 */
import { createHash } from "node:crypto";
import { STAT_LABELS } from "../sampleData.js";
import { sampleDiscordMembers } from "./sample.js";
import { EMPTY_CREATOR, isDate, productLabel, rangeOrThrow } from "./shapes.js";
import { addDays, daysBetween, ymd } from "../dates.js";
import { normalizeLevel } from "../levels.js";

export const REACHER_API = () => process.env.REACHER_API_URL || "https://api.reacherapp.com/public/v1";

const toolError = (message, status = 502, extra = {}) => Object.assign(new Error(message), { status, code: "tool_error", ...extra });
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : Number.isFinite(Number(v)) && v !== null && v !== "" ? Number(v) : 0);
/** A number, or null when Reacher has no value (unknown is not zero). */
const numOrNull = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const r2 = (v) => Math.round(num(v) * 100) / 100;
const r2OrNull = (v) => (numOrNull(v) == null ? null : r2(v));
const day = (s) => (s ? String(s).slice(0, 10) : null);
const plus14 = (d) => (d ? ymd(addDays(new Date(d + "T00:00:00Z"), 14)) : null);
const low = (h) => String(h || "").trim().replace(/^@/, "").toLowerCase();
const HANDLE = /^[a-z0-9._]{2,30}$/;
const prevRange = (from, to) => {
  const len = daysBetween(from, to) + 1;
  return { from: ymd(addDays(new Date(from + "T00:00:00Z"), -len)), to: ymd(addDays(new Date(from + "T00:00:00Z"), -1)) };
};
const pctOf = (v, prev) => (prev ? ((v - prev) / prev) * 100 : null);
const stat = (k, v, p, series = []) => ({ label: STAT_LABELS[k], v, dir: p == null ? null : p >= 0 ? "up" : "down", pct: p == null ? null : Math.abs(p), series });

/** Page sizes the creators table offers. */
export const PAGE_SIZES = [25, 50, 100];
/** Pages a whole-list read may walk (100 a page): a guard against runaway reads, far above real sample backlogs. */
const MAX_LIST_PAGES = 50;
/** Pages of top creators kept for dashboards (top 500 by GMV in the range); anyone else is looked up by handle. */
const TOP_PAGES = 5;

/* ---------------------------------------------------------------- HTTP */

let sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Tests only: make waits instant. */
export const _setSleep = (fn) => { sleep = fn; };

/** How long to wait from a Retry-After header (seconds or an HTTP date), between 0.25 s and 30 s. */
export function retryAfterMs(value, fallback) {
  if (value == null || value === "") return fallback;
  const s = Number(value);
  const ms = Number.isFinite(s) ? s * 1000 : Date.parse(value) - Date.now();
  return Math.max(250, Math.min(Number.isFinite(ms) ? ms : fallback, 30_000));
}

/**
 * One Reacher request. Retries a network error once, and a 429 / 503 twice, waiting what Retry-After says.
 * Errors carry `upstream` (Reacher's status) and a message a brand can act on.
 */
export async function reacherFetch(key, method, path, { shop, body } = {}) {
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
    const wait = res.headers.get("retry-after");
    if ((res.status === 429 || res.status === 503) && attempt < 2) { await sleep(retryAfterMs(wait, 1500 * (attempt + 1))); continue; }
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      const why = json?.detail || json?.error?.message || json?.message || res.statusText;
      console.error(`[reacher] ${method} ${path} → ${res.status}: ${typeof why === "string" ? why : JSON.stringify(why)}`);
      const secs = Math.ceil(retryAfterMs(wait, 30_000) / 1000);
      const message = {
        401: "Reacher rejected the API key. Reconnect Reacher in Settings → CRM & data with a current key.",
        403: "This Reacher API key isn’t allowed to read that shop or data.",
        404: "Reacher doesn’t have that record.",
        422: "Reacher didn’t accept the request’s filters. Change the filters and try again.",
        429: `Reacher is limiting requests for this shop right now. Try again in about ${secs} seconds.`,
      }[res.status] || "Reacher returned an error. Try again in a moment.";
      throw toolError(message, res.status === 404 ? 404 : res.status === 422 ? 400 : res.status === 429 ? 429 : 502, { upstream: res.status, ...(res.status === 429 ? { retryAfter: secs } : {}) });
    }
    return json;
  }
}

/** A small read cache: the same request within `ttl` shares one answer (and one request in flight). */
function cached(ttl = 5 * 60_000) {
  const m = new Map();
  return (key, fn) => {
    const hit = m.get(key);
    if (hit && Date.now() - hit.at < ttl) return hit.value;
    const value = Promise.resolve().then(fn);
    m.set(key, { at: Date.now(), value });
    value.catch(() => m.delete(key));
    if (m.size > 500) m.delete(m.keys().next().value);
    return value;
  };
}

/** Run `fn` over `items`, at most `limit` at a time. */
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}

const shopRows = (data = []) => data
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
  if (res.status === 429) throw Object.assign(new Error("Reacher is limiting requests right now. Wait a minute, then connect again."), { status: 429, code: "reacher_rate_limited" });
  if (!res.ok) throw Object.assign(new Error(`Reacher couldn’t check the key right now (${res.status}). Try again in a moment.`), { status: 502, code: "reacher_error" });
  const shops = shopRows(((await res.json().catch(() => null)) || {}).data);
  if (!shops.length) throw Object.assign(new Error("That key works, but its Reacher account has no TikTok Shop connected yet. Connect a shop in Reacher first."), { status: 400, code: "no_shops", field: "apiKey" });
  return shops;
}

/* ---------------------------------------------------------------- mapping */

/** App stat key → Reacher summary/timeseries metric. */
const REACHER_STAT = {
  total_gmv: "total_gmv", orders: "orders", affiliate_gmv: "gmv", daily_active_affiliates: "active_creators",
  videos_posted: "videos_posted", video_views: "video_views", sample_requests: "sample_requests",
  samples_approved: "samples_approved", dms_sent: "creators_messaged",
};
const REACHER_SERIES = { ...REACHER_STAT, daily_active_affiliates: "creators" };

/** Reacher's time series come keyed by metric ({ metric: [{ date, value }] }); accept the usual shapes. */
function seriesOf(data, metric) {
  const rows = Array.isArray(data?.[metric]) ? data[metric] : Array.isArray(data) ? data : Array.isArray(data?.series) ? data.series : [];
  return rows.map((r) => ({ date: day(r.date || r.period || r.day || r.start_date), v: num(r[metric] ?? r.value ?? r.v ?? r.count) })).filter((r) => r.date);
}

const levelOfRow = (c, platformGmv) => normalizeLevel(c.tiktok_creator_level ?? (c.creator_level == null ? null : String(c.creator_level).replace(/^L/i, "")), platformGmv);

/**
 * A creator row in the app's shape. `list` is their /creators/list row (profile and all-time numbers), `perf` their
 * /creators/performance row for the range. `perfKnown` says whether a missing `perf` means "no sales in the range"
 * (every page of the range was read) or "not read" (the range numbers are then null, never a made-up 0).
 */
export function reacherCreator(list, perf, { perfKnown = false, email = "" } = {}) {
  const handle = list?.creator_handle || perf?.creator_handle || "";
  const platformGmv = list ? numOrNull(list.overall_gmv) : null;
  const sold = perf || (perfKnown ? {} : null);
  return {
    ...EMPTY_CREATOR,
    handle, name: handle, email,
    followers: numOrNull(perf?.follower_count) ?? numOrNull(list?.follower_count),
    platformGmv, platformGmvLabel: "TikTok GMV (overall)",
    level: list ? levelOfRow(list, platformGmv) : null,
    // In the selected dates (from /creators/performance).
    gmv: sold ? r2(sold.gmv) : null, sales: sold ? num(sold.units_sold) : null, units: sold ? num(sold.units_sold) : null,
    orders: sold ? num(sold.order_count) : null, commission: sold ? r2(sold.est_commission) : null,
    // Reacher has no per-range video, view, like or comment counts per creator.
    videos: null, views: null, likes: null, comments: null, lives: null,
    // All time in this shop (from /creators/list).
    lifetime: list ? {
      gmv: r2OrNull(list.shop_gmv), units: numOrNull(list.shop_units_sold), videos: numOrNull(list.shop_video_count),
      views: numOrNull(list.video_views), commission: r2OrNull(list.est_commission),
    } : null,
    status: list?.status || "",
  };
}

/* ---------------------------------------------------------------- samples */

/**
 * Reacher's sample status labels (API reference, /samples/list `status`) → the app's three states.
 * Only these three count; every other label is ignored on purpose:
 *   Sample Requested / Approved / Shipped    not delivered yet, nothing to post
 *   Sample Rejected / Cancelled              never sent
 *   Sample Request Expired                   the request lapsed before it was ever shipped: NOT an overdue sample
 *   Sold Products / Showcasing / Livestreamed roster pseudo-statuses, not sample states
 */
export const SAMPLE_STATUS = { "content pending": "Content Pending", "content unfulfilled": "Overdue", completed: "Posted" };
const REACHER_LABEL = { "Content Pending": "Content Pending", Overdue: "Content Unfulfilled", Posted: "Completed" };
export const sampleState = (status) => SAMPLE_STATUS[String(status || "").trim().toLowerCase()] || null;

/* ---------------------------------------------------------------- client */

export function makeReacher(key) {
  const memo = cached();
  const call = (method, path, opts = {}) => memo(method + path + (opts.shop || "") + JSON.stringify(opts.body || ""), () => reacherFetch(key, method, path, opts));
  const shops = () => memo("shops", async () => shopRows((await reacherFetch(key, "GET", "/shops")).data));
  const shopOrThrow = async (id) => { if (!(await shops()).some((s) => s.id === String(id))) throw toolError("Unknown shop", 404); };

  /** Read a Reacher list 100 a page, up to `max` pages: { rows, complete, total }. */
  const readAll = async (path, shop, body, max = MAX_LIST_PAGES) => {
    const rows = [];
    let total = null, complete = false;
    for (let page = 1; page <= max; page++) {
      const j = await call("POST", path, { shop, body: { ...body, page, page_size: 100 } });
      const got = j?.data || [];
      rows.push(...got);
      const pg = j?.pagination || {};
      total = pg.total_count ?? total;
      if (got.length < 100 || pg.has_more === false || (pg.total_pages && page >= pg.total_pages)) { complete = true; break; }
    }
    return { rows, complete, total };
  };
  /** Each row once, by handle (Reacher's lists can shift between pages while it syncs). */
  const byHandle = (rows) => { const m = new Map(); for (const r of rows) { const h = low(r.creator_handle); if (h && !m.has(h)) m.set(h, r); } return m; };

  /** Creator emails, from sample requests (Reacher keeps them there). */
  const emails = (shop) => memo("emails" + shop, async () => {
    const { rows } = await readAll("/samples/list", shop, { sort_by: "updated_at", sort_dir: "desc" }, 3).catch(() => ({ rows: [] }));
    const m = new Map();
    for (const s of rows) if (s.creator_handle && s.email && !m.has(low(s.creator_handle))) m.set(low(s.creator_handle), s.email);
    return m;
  });

  /** One creator by handle: their roster row (all time) and their range row. Null when the shop doesn't know them. */
  const lookup = async (shop, handle, date_from, date_to) => {
    const [l, p] = await Promise.all([
      call("POST", "/creators/list", { shop, body: { creator_handle: handle, page: 1, page_size: 20 } }),
      call("POST", "/creators/performance", { shop, body: { creator_handle: handle, start_date: date_from, end_date: date_to, page: 1, page_size: 20 } }),
    ]);
    // The filter matches part of a handle ("beauty" finds "beautywithbella"), so keep the exact one.
    const list = (l?.data || []).find((x) => low(x.creator_handle) === handle);
    const perf = (p?.data || []).find((x) => low(x.creator_handle) === handle);
    return list || perf ? reacherCreator(list, perf, { perfKnown: true }) : null;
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

    /**
     * The shop's top creators for the range: the 500 with the most GMV in the dates, with their profile and all-time
     * numbers where the roster's top 500 has them. For a creator outside both, use findCreators (by handle) or
     * creatorsPage (every creator, a page at a time).
     */
    async listCreators({ shop_id, date_from, date_to }) {
      await shopOrThrow(shop_id);
      rangeOrThrow(date_from, date_to);
      const [perf, roster, mail] = await Promise.all([
        readAll("/creators/performance", shop_id, { start_date: date_from, end_date: date_to, sort_by: "gmv", sort_dir: "desc" }, TOP_PAGES),
        readAll("/creators/list", shop_id, { sort_by: "shop_gmv", sort_dir: "desc" }, TOP_PAGES),
        emails(shop_id),
      ]);
      const sold = byHandle(perf.rows), known = byHandle(roster.rows);
      const out = [];
      for (const [h, p] of sold) out.push(reacherCreator(known.get(h), p, { email: mail.get(h) || "" }));
      for (const [h, l] of known) if (!sold.has(h)) out.push(reacherCreator(l, null, { perfKnown: perf.complete, email: mail.get(h) || "" }));
      return out.sort((a, b) => (b.gmv ?? -1) - (a.gmv ?? -1));
    },

    /**
     * Specific creators by TikTok handle (up to 100), for Discord-member matching and enrichment: two small
     * requests each, at most 4 at a time, cached. Creators the shop doesn't know are left out.
     */
    async findCreators({ shop_id, date_from, date_to, handles }) {
      await shopOrThrow(shop_id);
      rangeOrThrow(date_from, date_to);
      const want = [...new Set((Array.isArray(handles) ? handles : []).map(low).filter((h) => HANDLE.test(h)))].slice(0, 100);
      const [found, mail] = await Promise.all([mapLimit(want, 4, (h) => lookup(shop_id, h, date_from, date_to)), emails(shop_id)]);
      return found.filter(Boolean).map((c) => ({ ...c, email: mail.get(low(c.handle)) || "" }));
    },

    /**
     * One page of the shop's creators, read from Reacher a page at a time (never the whole roster):
     *   view "all"     every creator in the roster, all-time numbers for this shop (/creators/list)
     *   view "selling" creators with sales in the dates, ranked by them (/creators/performance)
     * `q` matches part of a handle. Sorts and filters are only those Reacher applies itself, so they cover every
     * creator, not just the page; `capabilities` lists them for the table.
     */
    async creatorsPage({ shop_id, date_from, date_to, view = "all", page = 1, page_size = 25, sort, q, minFollowers, minGmv, minVideos }) {
      await shopOrThrow(shop_id);
      rangeOrThrow(date_from, date_to);
      const size = PAGE_SIZES.includes(Number(page_size)) ? Number(page_size) : 25;
      const n = Math.max(1, Math.floor(Number(page)) || 1);
      const handle = String(q || "").trim().replace(/^@/, "").slice(0, 100);
      const min = (v) => (v === "" || v == null || !Number.isFinite(Number(v)) ? undefined : Number(v));
      const selling = view === "selling";
      let rows, pg;
      if (selling) {
        const SORT = { gmv: "gmv", units: "units_sold", orders: "order_count", commission: "est_commission", followers: "follower_count" };
        const j = await call("POST", "/creators/performance", { shop: shop_id, body: {
          start_date: date_from, end_date: date_to, page: n, page_size: size, sort_by: SORT[sort] || "gmv", sort_dir: "desc",
          ...(handle ? { creator_handle: handle } : {}), ...(min(minGmv) != null ? { min_gmv: min(minGmv) } : {}),
        } });
        pg = j?.pagination || {};
        // Level and all-time numbers come from the roster: the top of it is cached; the rest are looked up (a page at most).
        const perfRows = [...byHandle(j?.data || []).values()];
        const top = byHandle((await readAll("/creators/list", shop_id, { sort_by: "shop_gmv", sort_dir: "desc" }, TOP_PAGES)).rows);
        const missing = perfRows.map((p) => low(p.creator_handle)).filter((h) => !top.has(h) && HANDLE.test(h));
        const extra = await mapLimit(missing, 4, async (h) => {
          const l = await call("POST", "/creators/list", { shop: shop_id, body: { creator_handle: h, page: 1, page_size: 20 } }).catch(() => null);
          return (l?.data || []).find((x) => low(x.creator_handle) === h) || null;
        });
        missing.forEach((h, i) => { if (extra[i]) top.set(h, extra[i]); });
        rows = perfRows.map((p) => reacherCreator(top.get(low(p.creator_handle)), p));
      } else {
        const SORT = { gmv: "shop_gmv", followers: "follower_count", videos: "shop_video_count", units: "shop_units_sold", views: "video_views", newest: "created_at", updated: "updated_at" };
        const j = await call("POST", "/creators/list", { shop: shop_id, body: {
          page: n, page_size: size, sort_by: SORT[sort] || "shop_gmv", sort_dir: "desc",
          ...(handle ? { creator_handle: handle } : {}), ...(min(minFollowers) != null ? { min_followers: min(minFollowers) } : {}),
          ...(min(minGmv) != null ? { min_shop_gmv: min(minGmv) } : {}), ...(min(minVideos) != null ? { min_videos: min(minVideos) } : {}),
        } });
        pg = j?.pagination || {};
        rows = [...byHandle(j?.data || []).values()].map((l) => reacherCreator(l, null));
      }
      const mail = await emails(shop_id);
      rows = rows.map((c) => ({ ...c, email: mail.get(low(c.handle)) || "" }));
      const total = numOrNull(pg.total_count);
      return {
        rows, page: n, pageSize: size, total, pages: numOrNull(pg.total_pages) ?? (total == null ? null : Math.max(1, Math.ceil(total / size))),
        view: selling ? "selling" : "all", period: selling ? "range" : "lifetime",
        capabilities: selling
          ? { views: ["all", "selling"], sorts: ["gmv", "units", "commission", "followers"], filters: ["q", "minGmv"] }
          : { views: ["all", "selling"], sorts: ["gmv", "followers", "videos", "units", "views", "newest"], filters: ["q", "minFollowers", "minGmv", "minVideos"] },
      };
    },

    // GMV Max per-video ad numbers aren't in Reacher's video list.
    async adCreatives() { return []; },

    async topProducts({ shop_id, date_from, date_to }) {
      await shopOrThrow(shop_id);
      rangeOrThrow(date_from, date_to);
      const j = await call("POST", "/products/list", { shop: shop_id, body: { start_date: date_from, end_date: date_to, sort_by: "gmv", sort_dir: "desc", page: 1, page_size: 100 } });
      return (j?.data || []).filter((p) => num(p.gmv) > 0).map((p) => ({ name: p.product_name || p.product_id, gmv: r2(p.gmv), orders: num(p.units_sold) }));
    },

    /**
     * Sample requests in the app's states. Asks Reacher for exactly the matching labels (SAMPLE_STATUS), so an
     * expired, cancelled or never-shipped request is never treated as an overdue sample.
     */
    async listSamples({ shop_id, statuses = ["Content Pending", "Overdue"], time_from }) {
      await shopOrThrow(shop_id);
      const want = [...new Set((Array.isArray(statuses) ? statuses : []).filter((s) => REACHER_LABEL[s]))];
      const lists = await Promise.all(want.map((s) => readAll("/samples/list", shop_id, {
        status: REACHER_LABEL[s], sort_by: "updated_at", sort_dir: "desc", ...(isDate(time_from) ? { start_date: time_from } : {}),
      })));
      const seen = new Set(), out = [];
      for (const x of lists.flatMap((l) => l.rows)) {
        const status = sampleState(x.status);
        if (!x.creator_handle || !status || !want.includes(status)) continue; // Reacher's own label decides, not the filter alone
        const applyId = `${x.creator_handle}:${x.product_id || ""}:${x.sku_id || ""}`;
        if (seen.has(applyId)) continue;
        seen.add(applyId);
        const at = day(x.updated_at);
        out.push({
          applyId, handle: x.creator_handle, product: productLabel(x.product_title, x.sku_desc), productId: x.product_id || "", status,
          requestedAt: day(x.requested_at) || at, receivedAt: at, dueDate: plus14(at), postedAt: status === "Posted" ? at : null,
        });
      }
      return out;
    },

    // Discord membership isn’t CRM data: every live CRM keeps the sample list for now (crm/sample.js).
    listDiscordMembers: async (input) => sampleDiscordMembers(input),
  };
}

/* ---------------------------------------------------------------- Creator search (TikTok) */

/** App niche → TikTok Shop category names (the same ones Cruva's search uses). */
const CATEGORY = {
  "Health & wellness": ["Health"], "Beauty & skincare": ["Beauty & Personal Care"], Fashion: ["Womenswear & Underwear", "Fashion Accessories"],
  Fitness: ["Sports & Outdoor"], "Food & drink": ["Food & Beverages"], "Home & kitchen": ["Home Supplies", "Kitchenware"],
  "Tech & gadgets": ["Phones & Electronics", "Computers & Office Equipment"], Pets: ["Pet Supplies"], "Baby & kids": ["Baby & Maternity", "Toys & Hobbies"],
};

/** The /ai-search/creators body for Creator search's filters (normalizeFilters shape) and AI phrase. */
export function reacherSearchBody(f, content, page, size) {
  const body = { page, page_size: Math.min(100, Math.max(1, size)) };
  const query = String(content || "").trim() || String(f.text || "").trim().replace(/^@/, "");
  if (query) body.query = query.slice(0, 200);
  if (f.levels?.length) body.creator_level = f.levels.map((l) => "L" + l);
  if (f.minFollowers != null) body.min_followers = f.minFollowers;
  if (f.maxFollowers != null) body.max_followers = f.maxFollowers;
  if (f.minGmv != null) body.min_gmv = f.minGmv;
  if (f.maxGmv != null) body.max_gmv = f.maxGmv;
  if (!content && f.niches?.length) { const cats = f.niches.flatMap((n) => CATEGORY[n] || []).slice(0, 30); if (cats.length) body.categories = cats; }
  return body;
}

/**
 * One page of Reacher's TikTok creator search, as Creator search rows: { rows, more, total }.
 * `call` is a cached Reacher request for the workspace. Reacher returns handles only (no display names or pictures).
 */
export async function reacherSearch(call, shopId, f, content, page, size) {
  const j = await call("POST", "/ai-search/creators", { shop: shopId, body: reacherSearchBody(f, content, page, size) });
  const rows = (j?.data || []).filter((c) => c.creator_name).map((c) => {
    const lv = c.creator_level == null ? null : normalizeLevel(String(c.creator_level).replace(/^L/i, ""), numOrNull(c.gmv));
    return {
      handle: low(c.creator_name), name: low(c.creator_name), avatar: null, email: false,
      followers: numOrNull(c.follower_count), gmv30: null, gmv: numOrNull(c.gmv), shopGmv: numOrNull(c.shop_gmv),
      level: lv ?? null, engagement: numOrNull(c.engagement_rate), categories: Array.isArray(c.categories) ? c.categories.slice(0, 5) : [],
      videos: (c.top_videos || []).slice(0, 3).map((v) => ({ url: v.tiktok_url, views: numOrNull(v.views), cover: null })).filter((v) => v.url),
    };
  });
  const pg = j?.pagination || {};
  const total = numOrNull(pg.total_count ?? pg.total);
  return { rows, total, more: pg.total_pages ? page < pg.total_pages : rows.length >= size };
}

/** A cached Reacher request function for one key (Creator search uses it outside the CRM tools). */
const searchers = new Map();
export function reacherCaller(key) {
  const id = createHash("sha256").update(String(key)).digest("hex");
  if (!searchers.has(id)) {
    if (searchers.size > 100) searchers.delete(searchers.keys().next().value);
    const memo = cached(10 * 60_000);
    searchers.set(id, (method, path, opts = {}) => memo(method + path + (opts.shop || "") + JSON.stringify(opts.body || ""), () => reacherFetch(key, method, path, opts)));
  }
  return searchers.get(id);
}
