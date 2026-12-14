/*
 * Cruva research adapter, through Cruva's MCP server with the workspace's own key (the same tools the
 * existing weekly automation uses):
 *
 *   search_marketplace_products     TikTok Shop products matching a term, ranked by views in the window
 *   list_marketplace_product_videos each product's videos in the window (views, GMV, likes, comments, post time)
 *
 * Cruva has no keyword video search, so a term is researched through the products it matches. Pages are
 * capped at 15 per search by Cruva. Market tools may need a Cruva plan that includes market data: Cruva
 * then answers "isn't available on your current plan", and research stops with that message.
 * The brand's own catalogue comes from its sales (product names only); details are added in the app.
 */
import { withCruvaMcp } from "../../cruvaMcp.js";
import { parseProducts } from "../../viral.js";
import { toVideo } from "../video.js";
import { pacer, researchError, windowOf } from "./common.js";

const NOT_ON_PLAN = /isn.t available on your current plan|enterprise/i;
const PRODUCT_PAGES = 15, PRODUCTS_PAGE = 50, VIDEO_PAGES = 3, VIDEOS_PAGE = 50;
const pace = pacer(600); // Cruva's market tools allow about 2 requests a second

/** Videos in list_marketplace_product_videos text, keeping the full post time (the old parser keeps the date only). */
export function parseMarketVideos(text) {
  const out = [];
  const re = /^- @(\S+) \(video_id: (\d+)\) \| GMV: [^\d]*([\d,.]+) \| Views: ([\d,]+) \| Likes: ([\d,]+) \| Comments: ([\d,]+) \| Posted: (\S+)\s*\n\s+Product: (.+?) \(product_id: (\d+)\)\s*\n\s+(https?:\/\/\S+)/gm;
  for (const m of text.matchAll(re)) {
    out.push({ handle: m[1], video_id: m[2], gmv: m[3], views: m[4], likes: m[5], comments: m[6], post_time: m[7], product_name: m[8].trim(), product_id: m[9], link: m[10] });
  }
  return out;
}

/** `open(fn)` runs fn(call) inside one MCP session (default: Cruva's MCP with the key). `topProducts` lists the brand's sold products. */
export function cruvaAdapter({ key, region = "us", topProducts, open = (fn) => withCruvaMcp(key, fn) }) {
  let call = null;
  const tool = async (name, args, ctx) => {
    if (!call) throw researchError("Cruva session isn't open.");
    await pace();
    ctx.onCall?.();
    const text = String(await call(name, args));
    return text;
  };
  return {
    name: "cruva",
    caps: {
      catalog: "names", keywordSearch: false, productVideos: true, transcripts: false, engagementFilter: false, gmvFilter: true,
      maxDays: 180, verified: false,
      notes: [
        "Cruva can’t search videos by keyword: each keyword finds matching TikTok Shop products, then their videos.",
        "Product details (description, ingredients) aren’t in Cruva’s product list: add them in Product intelligence.",
        "Market data may need a Cruva plan that includes it.",
        "Engagement is worked out from likes and comments (Cruva sends no shares).",
      ],
    },
    async catalog({ q = "", page = 1, size = 25 } = {}) {
      const end = new Date(Date.now() - 864e5), start = new Date(end.getTime() - 89 * 864e5);
      const all = (await topProducts({ date_from: start.toISOString().slice(0, 10), date_to: end.toISOString().slice(0, 10) })) || [];
      const rows = all.filter((p) => !q || p.name.toLowerCase().includes(q.toLowerCase()))
        .map((p) => ({ id: "name:" + p.name.toLowerCase().replace(/\s+/g, " ").slice(0, 120), name: p.name, category: "", description: "", image: null }));
      const pages = Math.max(1, Math.ceil(rows.length / size));
      return { products: rows.slice((page - 1) * size, page * size), page, pages, total: rows.length };
    },
    session: (fn) => open(async (c) => { call = c; try { return await fn(); } finally { call = null; } }),
    /** state: { pp: product page, products: [ids…], pi: product index, vp: video page } */
    async search(term, state = {}, ctx = {}) {
      const w = windowOf(ctx.criteria || {});
      if (w.days > 180) throw researchError("Cruva’s market data goes back 180 days at most. Pick a shorter research period.", "range_too_long");
      let { pp = 1, products = [], pi = 0, vp = 1 } = state;
      if (pi >= products.length) {
        if (pp > PRODUCT_PAGES) return { videos: [], state, done: true };
        const text = await tool("search_marketplace_products", { search: term.slice(0, 100), region, date_from: w.from, date_to: w.to, sort: "views", page: pp, page_size: PRODUCTS_PAGE }, ctx);
        const found = parseProducts(text);
        if (!found.length && NOT_ON_PLAN.test(text)) throw researchError("Cruva’s market data isn’t included in this workspace’s Cruva plan, so it can’t research other TikTok Shop videos.", "not_on_plan");
        if (!found.length) return { videos: [], state: { pp: pp + 1, products: [], pi: 0, vp: 1 }, done: true };
        products = found.map((p) => p.id); pi = 0; vp = 1; pp += 1;
      }
      const text = await tool("list_marketplace_product_videos", { product_id: products[pi], region, ts_start: w.from, ts_end: w.to, sort: "views", page: vp, page_size: VIDEOS_PAGE }, ctx);
      if (NOT_ON_PLAN.test(text) && !parseMarketVideos(text).length) throw researchError("Cruva’s market data isn’t included in this workspace’s Cruva plan, so it can’t research other TikTok Shop videos.", "not_on_plan");
      const videos = parseMarketVideos(text).map((r) => toVideo("cruva", r, { period: "unknown" })).filter(Boolean);
      const more = videos.length >= VIDEOS_PAGE && vp < VIDEO_PAGES;
      const next = more ? { pp, products, pi, vp: vp + 1 } : { pp, products, pi: pi + 1, vp: 1 };
      return { videos, state: next, done: false };
    },
  };
}
