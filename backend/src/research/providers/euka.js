/*
 * Euka research adapter, through Euka's MCP server with the brand's own Euka sign-in:
 *
 *   discover_social_intelligence_videos   market videos for a keyword, ranked by views, 100 a page (cursor)
 *   get_social_intelligence_video         one video's transcript and stored hooks / selling points
 *
 * Euka's market ranking covers at most 31 days of sales dates, so a longer period is researched in
 * 31-day slices. The brand's own catalogue comes from its sales (product names only).
 */
import { withEuka } from "../../euka.js";
import { pick, toVideo } from "../video.js";
import { researchError, rowsOf, windowOf } from "./common.js";

const SLICE = 31;
const ymd = (t) => new Date(t).toISOString().slice(0, 10);

/** The window cut into slices of at most 31 days, newest first. */
export function slices(from, to) {
  const out = [];
  let end = Date.parse(to);
  const start = Date.parse(from);
  while (end >= start) {
    const s = Math.max(start, end - (SLICE - 1) * 864e5);
    out.push({ startDate: ymd(s), endDate: ymd(end) });
    end = s - 864e5;
  }
  return out;
}

export function eukaAdapter({ ns, brandId, topProducts, open = (fn) => withEuka(ns, fn) }) {
  let call = null;
  const tool = async (name, args, ctx) => {
    if (!call) throw researchError("Euka session isn't open.");
    ctx.onCall?.();
    return call(name, { brandId, ...args });
  };
  return {
    name: "euka",
    caps: {
      catalog: "names", keywordSearch: true, productVideos: true, transcripts: true, engagementFilter: false, gmvFilter: true,
      maxDays: 365, verified: false,
      notes: [
        "Euka ranks market videos by sales dates up to 31 days at a time; longer periods are researched in 31-day slices.",
        "Product details aren’t in Euka’s sales list: add them in Product intelligence.",
      ],
    },
    async catalog({ q = "", page = 1, size = 25 } = {}) {
      const end = new Date(Date.now() - 864e5), start = new Date(end.getTime() - 89 * 864e5);
      const all = (await topProducts({ date_from: ymd(start), date_to: ymd(end) })) || [];
      const rows = all.filter((p) => !q || p.name.toLowerCase().includes(q.toLowerCase()))
        .map((p) => ({ id: "name:" + p.name.toLowerCase().replace(/\s+/g, " ").slice(0, 120), name: p.name, category: "", description: "", image: null }));
      const pages = Math.max(1, Math.ceil(rows.length / size));
      return { products: rows.slice((page - 1) * size, page * size), page, pages, total: rows.length };
    },
    session: (fn) => open(async (c) => { call = c; try { return await fn(); } finally { call = null; } }),
    /** state: { si: slice index, cursor } */
    async search(term, state = {}, ctx = {}) {
      if (String(term).trim().length < 3) return { videos: [], state, done: true }; // Euka needs 3+ characters
      const w = windowOf(ctx.criteria || {});
      const parts = slices(w.from, w.to);
      const { si = 0, cursor = null } = state;
      if (si >= parts.length) return { videos: [], state, done: true };
      const out = await tool("discover_social_intelligence_videos", { query: term.slice(0, 200), dateRange: parts[si], sortBy: "views", limit: 100, ...(cursor ? { cursor } : {}) }, ctx);
      const videos = rowsOf(out).map((r) => toVideo("euka", r, { period: "range" })).filter(Boolean);
      const next = pick(out, "nextCursor", "cursor", "pageInfo.nextCursor", "pagination.nextCursor");
      const moreHere = !!next && videos.length > 0;
      return { videos, state: moreHere ? { si, cursor: next } : { si: si + 1, cursor: null }, done: !moreHere && si + 1 >= parts.length };
    },
    async transcript(video, ctx = {}) {
      const out = await tool("get_social_intelligence_video", { videoId: video.id, includeMedia: false }, ctx).catch(() => null);
      return String(out?.transcript || out?.video?.transcript || "").slice(0, 6000) || null;
    },
  };
}
