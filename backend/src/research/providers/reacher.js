/*
 * Reacher research adapter (Reacher public API, read-only GET/POST reads).
 *
 *   POST /products/catalog                              the brand's catalogue: title, description, category chain, image
 *   GET  /social-intelligence/videos/trending           TikTok Shop videos by keyword, dates, views, GMV, engagement (100 a page)
 *   GET  /social-intelligence/videos/{id}/transcript    a market video's spoken transcript (when Reacher has one)
 *
 * The trending endpoint's response fields aren't documented in Reacher's OpenAPI file, so rows are read
 * defensively (research/video.js) and its metric period is reported as "unknown" until verified live.
 */
import { reacherFetch } from "../../crm/reacher.js";
import { toVideo } from "../video.js";
import { rowsOf, windowOf } from "./common.js";

const RANGES = { 1: "1 day", 7: "7 days", 14: "14 days", 28: "28 days", 30: "30 days", 90: "90 days", 180: "180 days", 365: "365 days" };
const PAGE = 100;

/** `get(method, path, body)` resolves Reacher's JSON (default: the real API with the workspace's key and shop). */
export function reacherAdapter({ key, shopId, get = (method, path, body) => reacherFetch(key, method, path, { shop: shopId, body }) }) {
  return {
    name: "reacher",
    caps: {
      catalog: "full", keywordSearch: true, productVideos: true, transcripts: true, engagementFilter: true, gmvFilter: true,
      maxDays: 365, verified: false,
      notes: ["Searches all of TikTok Shop by keyword with date, views, GMV and engagement filters.", "Transcripts are used when Reacher holds one for a video."],
    },
    async catalog({ q = "", page = 1, size = 25 } = {}, ctx = {}) {
      ctx.onCall?.();
      const j = await get("POST", "/products/catalog", { page, page_size: Math.min(100, size), include_skus: false, ...(q ? { product_name: q } : {}) });
      const products = rowsOf(j).map((p) => ({
        id: String(p.product_id ?? p.id ?? ""), name: String(p.title || p.product_name || "").slice(0, 200),
        category: Array.isArray(p.category_chain) ? p.category_chain.map((c) => c?.name ?? c).join(" › ") : String(p.category_chain || p.category || ""),
        description: String(p.description || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 3000),
        image: p.primary_image_url || p.image_urls?.[0] || null, status: p.product_status || null,
      })).filter((p) => p.id && p.name);
      return { products, page, pages: Number(j?.pagination?.total_pages) || (products.length < size ? page : page + 1), total: Number(j?.pagination?.total_count) || null };
    },
    session: (fn) => fn(),
    /** state: { page } */
    async search(term, state = {}, ctx = {}) {
      const page = state.page || 1;
      const w = windowOf(ctx.criteria || {});
      const range = !ctx.criteria?.dateFrom && RANGES[w.days];
      const qs = new URLSearchParams({ search: term.slice(0, 200), page: String(page), page_size: String(PAGE), sort_by: "views", sort_order: "desc", ...(range ? { time_range: range } : { start_date: w.from, end_date: w.to }) });
      ctx.onCall?.();
      const j = await get("GET", "/social-intelligence/videos/trending?" + qs);
      const videos = rowsOf(j).map((r) => toVideo("reacher", r, { period: "unknown" })).filter(Boolean);
      const pages = Number(j?.pagination?.total_pages ?? j?.total_pages);
      const done = !videos.length || (pages ? page >= pages : videos.length < PAGE);
      return { videos, state: { page: page + 1 }, done };
    },
    async transcript(video, ctx = {}) {
      ctx.onCall?.();
      const j = await get("GET", `/social-intelligence/videos/${encodeURIComponent(video.id)}/transcript`).catch(() => null);
      const d = j?.data || j;
      return d?.available === false ? null : String(d?.transcript || "").slice(0, 6000) || null;
    },
  };
}
