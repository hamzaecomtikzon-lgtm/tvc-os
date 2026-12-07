/*
 * The deterministic sample CRM every workspace without a live CRM reads, in the same shapes as Cruva.
 */
import { HANDLES, MEMBERS, SHOPS, STAT_LABELS, dayStats, lifeFraction, rangeStat, videoPool } from "../sampleData.js";
import { hash } from "../rng.js";
import { addDays, dateList, daysBetween, todayUTC, ymd } from "../dates.js";
import { levelOf } from "../levels.js";
import { EMPTY_CREATOR, rangeOrThrow } from "./shapes.js";

const shopOrThrow = (id) => {
  if (!SHOPS.some((s) => s.id === id)) throw Object.assign(new Error("Unknown shop"), { status: 404, code: "tool_error" });
};

export const sample = {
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
        video_id: v.video_id, handle: v.handle, ad_spend: Math.round(spend * 100) / 100, gross_revenue: Math.round(revenue * 100) / 100, impressions, clicks,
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

/** Discord membership isn't CRM data: every live CRM (Cruva, Reacher, Euka) keeps the sample list for now. */
export const sampleDiscordMembers = (input = {}) => sample.listDiscordMembers({ ...input, shop_id: SHOPS[0].id });
