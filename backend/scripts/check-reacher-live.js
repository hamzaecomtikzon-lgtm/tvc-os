/*
 * Live, read-only check of circl's own Reacher client (src/crm/reacher.js) against Reacher's real API.
 *
 *   REACHER_TEST_KEY=rk_live_… node scripts/check-reacher-live.js [--search]
 *
 * Uses a read-only key from the environment (never printed, never saved). Reads only: shops, dashboard metrics,
 * videos, products, creators (pages, a lookup by handle), and sample requests. Nothing is approved, sent or changed.
 * --search also runs one browse-mode page of Reacher's creator search (/ai-search/creators); Reacher documents no
 * credit cost for it, but it's left off by default. Handles are masked in the output.
 */
import assert from "node:assert/strict";
import { makeReacher, verifyReacherKey, reacherCaller, reacherSearch } from "../src/crm/reacher.js";
import { addDays, todayUTC, ymd } from "../src/dates.js";

const key = process.env.REACHER_TEST_KEY || "";
if (!/^rk_live_\S{8,}$/.test(key)) {
  console.error("Set REACHER_TEST_KEY to a read-only Reacher API key (rk_live_…). It is not printed or saved.");
  process.exit(2);
}
const mask = (h) => (h ? String(h).slice(0, 2) + "***" : h);
const range = { date_from: ymd(addDays(todayUTC(), -30)), date_to: ymd(addDays(todayUTC(), -1)) };
const results = [];
const step = async (name, fn) => {
  const t = Date.now();
  try { const out = await fn(); results.push({ step: name, ok: true, ms: Date.now() - t, ...out }); }
  catch (e) { results.push({ step: name, ok: false, ms: Date.now() - t, error: e.message, upstream: e.upstream ?? null }); }
};

const shops = await verifyReacherKey(key).catch((e) => { console.error("Key check failed:", e.message); process.exit(1); });
const shop = shops[0].id;
const R = makeReacher(key);
const at = { shop_id: shop, ...range };
console.log(`Key accepted: ${shops.length} shop(s). Checking the first one over ${range.date_from} … ${range.date_to}.`);

await step("dashboard: getShopStats", async () => {
  const s = await R.getShopStats({ ...at, stats: ["total_gmv", "orders", "affiliate_gmv", "daily_active_affiliates", "videos_posted", "video_views", "sample_requests"], include_charts: true });
  return { stats: Object.keys(s), seriesPoints: Object.values(s).map((x) => x.series.length) };
});
await step("content: searchVideos", async () => { const v = await R.searchVideos({ ...at, page_size: 25 }); return { videos: v.videos.length, more: v.more }; });
await step("analytics: topProducts", async () => ({ products: (await R.topProducts(at)).length }));
let all1, sell1;
await step("creators: page 1 (all, all-time)", async () => { all1 = await R.creatorsPage({ ...at, view: "all", page: 1, page_size: 25 }); return { rows: all1.rows.length, total: all1.total, pages: all1.pages }; });
await step("creators: a page past 500 (all)", async () => {
  if (!all1?.total || all1.total <= 500) return { skipped: "roster has 500 creators or fewer" };
  const p = await R.creatorsPage({ ...at, view: "all", page: 21, page_size: 25 });
  const p1 = new Set(all1.rows.map((c) => c.handle));
  assert.ok(p.rows.every((c) => !p1.has(c.handle)), "page 21 repeats page 1");
  return { rows: p.rows.length, firstRank: 501 };
});
await step("creators: page 1 (selling, range)", async () => { sell1 = await R.creatorsPage({ ...at, view: "selling", page: 1, page_size: 25 }); return { rows: sell1.rows.length, total: sell1.total, topRangeGmv: sell1.rows[0]?.gmv ?? null, topLifetimeGmv: sell1.rows[0]?.lifetime?.gmv ?? null }; });
await step("creators: listCreators (dashboard top list)", async () => { const l = await R.listCreators(at); return { rows: l.length, withLevel: l.filter((c) => c.level != null).length, withFollowers: l.filter((c) => c.followers != null).length }; });
await step("matching: findCreators by exact handle (past the top list when possible)", async () => {
  const deep = all1?.total > 500 ? (await R.creatorsPage({ ...at, view: "all", page: 21, page_size: 25 })).rows[0]?.handle : all1?.rows[0]?.handle;
  if (!deep) return { skipped: "no creators" };
  const found = await R.findCreators({ ...at, handles: [deep, "zz_not_a_real_creator_zz"] });
  assert.equal(found.length, 1);
  return { handle: mask(deep), found: found.length, level: found[0].level, followers: found[0].followers != null };
});
await step("samples: listSamples (Content Pending, Overdue = Content Unfulfilled)", async () => {
  const s = await R.listSamples({ shop_id: shop, statuses: ["Content Pending", "Overdue"] });
  return { pending: s.filter((x) => x.status === "Content Pending").length, overdue: s.filter((x) => x.status === "Overdue").length };
});
if (process.argv.includes("--search")) {
  await step("creator search: browse mode, 1 page of 20", async () => {
    const r = await reacherSearch(reacherCaller(key), shop, { levels: [] }, "", 1, 20);
    return { rows: r.rows.length, total: r.total, withGmv: r.rows.filter((c) => c.gmv != null).length };
  });
}

for (const r of results) console.log(`${r.ok ? "✅" : "❌"} ${r.step} (${r.ms} ms) ${JSON.stringify(Object.fromEntries(Object.entries(r).filter(([k]) => !["step", "ok", "ms"].includes(k))))}`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
