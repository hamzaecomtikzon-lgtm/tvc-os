/*
 * Paged and by-handle creator reads for CRMs whose API has no creator paging of its own (Cruva, Euka, sample data).
 * They work on the CRM's listCreators answer (already cached per client), so search, filters and sorting cover every
 * creator that list returns, and only one page goes to the browser. Reacher pages on its own side (crm/reacher.js).
 */
import { PAGE_SIZES } from "./reacher.js";

const low = (h) => String(h || "").trim().replace(/^@/, "").toLowerCase();
const n = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

/** Sort keys the table offers → the creator field they sort by. */
const SORTS = { gmv: "gmv", followers: "followers", videos: "videos", units: "units", views: "views", sales: "sales", commission: "commission", level: "level" };

/** One page of `rows` (listCreators output) for creatorsPage's input; see crm/reacher.js for the shape. */
export function pageOf(rows, { view = "all", page = 1, page_size = 25, sort, q, minFollowers, minGmv, minVideos } = {}) {
  const size = PAGE_SIZES.includes(Number(page_size)) ? Number(page_size) : 25;
  const needle = low(q);
  const atLeast = (v, min) => n(min) == null || (n(v) ?? -Infinity) >= n(min);
  const field = SORTS[sort] || "gmv";
  const list = (Array.isArray(rows) ? rows : [])
    .filter((c) => view !== "selling" || (n(c.gmv) ?? 0) > 0)
    .filter((c) => !needle || low(c.handle).includes(needle) || String(c.name || "").toLowerCase().includes(needle))
    .filter((c) => atLeast(c.followers, minFollowers) && atLeast(c.gmv, minGmv) && atLeast(c.videos, minVideos))
    // Unknown values sort last; ties keep a stable order by handle, so no creator moves between pages.
    .sort((a, b) => (n(b[field]) ?? -Infinity) - (n(a[field]) ?? -Infinity) || low(a.handle).localeCompare(low(b.handle)));
  const total = list.length;
  const pages = Math.max(1, Math.ceil(total / size));
  const p = Math.min(Math.max(1, Math.floor(Number(page)) || 1), pages);
  return {
    rows: list.slice((p - 1) * size, p * size), page: p, pageSize: size, total, pages,
    view: view === "selling" ? "selling" : "all", period: "range",
    capabilities: { views: ["all", "selling"], sorts: Object.keys(SORTS), filters: ["q", "minFollowers", "minGmv", "minVideos"] },
  };
}

/** The creators among `rows` with the given handles (up to 100). */
export function findIn(rows, handles) {
  const want = new Set((Array.isArray(handles) ? handles : []).slice(0, 100).map(low).filter(Boolean));
  return (Array.isArray(rows) ? rows : []).filter((c) => want.has(low(c.handle)));
}

/** Add creatorsPage and findCreators to a CRM's tools when it has no native ones. */
export function withPaging(impl) {
  return {
    ...impl,
    creatorsPage: impl.creatorsPage || (async (input = {}) => pageOf(await impl.listCreators(input), input)),
    findCreators: impl.findCreators || (async (input = {}) => findIn(await impl.listCreators(input), input.handles)),
  };
}
