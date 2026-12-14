/*
 * Tests for the Reacher client (backend/src/crm/reacher.js) and the paged creator reads every CRM now answers
 * (backend/src/crm/paging.js): key checks, authentication and rate-limit errors, Retry-After, pagination over a
 * roster far beyond 500 creators, missing fields kept unknown (never a made-up 0), sample statuses, creator
 * matching by handle, and Reacher's creator search.
 *
 *   npm run test:reacher
 *
 * Reacher is mocked (fetch): nothing reaches Reacher, and nothing is written or sent anywhere.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";

const dir = mkdtempSync(join(tmpdir(), "kreo-reacher-"));
process.env.DATABASE_FILE = join(dir, "test.db");
process.env.KREO_SECRET_KEY ||= "test-secret";
delete process.env.CRUVA_API_KEY;
process.env.REACHER_API_URL = "https://reacher.test/public/v1";

const GOOD = "rk_live_" + "g".repeat(32);
const BAD = "rk_live_" + "b".repeat(32);
const SHOP = "15346";
const RANGE = { shop_id: SHOP, date_from: "2026-11-14", date_to: "2026-12-13" };

/* ---------------------------------------------------------------- a fake Reacher */
const N = 1234; // creators in the shop's roster: well past the old 500 cap
const roster = Array.from({ length: N }, (_, k) => {
  const i = k + 1;
  return {
    creator_handle: "creator" + i,
    follower_count: i % 7 === 0 ? null : 1000 + i * 3, // some creators have no follower count
    overall_gmv: i % 5 === 0 ? null : i * 100,
    shop_gmv: (N - i) * 10, shop_units_sold: N - i, shop_video_count: i % 4, video_views: i * 50, est_commission: (N - i),
    ...(i % 9 === 0 ? {} : { creator_level: "L" + (i % 8) }), // and some no level
    status: "Active", created_at: "2026-01-01", updated_at: "2026-12-01",
  };
});
// Creators with sales in the dates: every 8th one, plus one not (yet) in the roster.
const perf = [...roster.filter((_, k) => (k + 1) % 8 === 1).map((r, j) => ({
  creator_handle: r.creator_handle, creator_id: "id-" + r.creator_handle, gmv: 5000 - j * 3, units_sold: 50 - (j % 50), order_count: 40 - (j % 40), est_commission: 100 - (j % 100), follower_count: r.follower_count,
})), { creator_handle: "newseller", creator_id: "id-new", gmv: 1.5, units_sold: 1, order_count: 1, est_commission: 0.2, follower_count: 77 }];
const SAMPLES = [
  ["alpha", "Content Pending"], ["bravo", "Content Unfulfilled"], ["charlie", "Sample Request Expired"], ["delta", "Completed"],
  ["echo", "Sample Requested"], ["foxtrot", "Sample Shipped"], ["golf", "Sample Rejected"], ["hotel", "Sample Cancelled"], ["india", "Sample Approved"],
].map(([h, status], i) => ({ creator_handle: h, status, product_id: "p" + i, product_title: "Serum", sku_desc: "30ml", email: h + "@mail.test", requested_at: "2026-11-01T10:00:00Z", updated_at: "2026-11-20T10:00:00Z" }));

const calls = [];
let script = []; // queued special answers: { path, status, headers, throw }
const page = (rows, body) => {
  const size = Math.min(100, body.page_size || 20), p = body.page || 1;
  return { data: rows.slice((p - 1) * size, p * size), pagination: { page: p, page_size: size, total_count: rows.length, total_pages: Math.max(1, Math.ceil(rows.length / size)), has_more: p * size < rows.length } };
};
const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const sortBy = (rows, key, dir = "desc") => [...rows].sort((a, b) => ((b[key] ?? -Infinity) - (a[key] ?? -Infinity)) * (dir === "asc" ? -1 : 1) || a.creator_handle.localeCompare(b.creator_handle));
const matches = (rows, q) => (q ? rows.filter((r) => r.creator_handle.includes(String(q).toLowerCase())) : rows);

globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  const path = u.pathname.replace("/public/v1", "");
  const body = opts.body ? JSON.parse(opts.body) : {};
  const key = opts.headers?.["x-api-key"];
  calls.push({ method: opts.method || "GET", path, body, shop: opts.headers?.["x-shop-id"] });
  const s = script.findIndex((x) => !x.path || x.path === path);
  if (s >= 0) {
    const [x] = script.splice(s, 1);
    if (x.throw) throw new TypeError("fetch failed");
    return json(x.status, x.body || { detail: "nope" }, x.headers);
  }
  if (key !== GOOD) return json(401, { detail: "Invalid API key" });
  if (path === "/shops") return json(200, { data: [{ shop_id: 15346, shop_name: "Test Shop", region: "US", status: "active" }] });
  if (opts.headers?.["x-shop-id"] !== SHOP) return json(403, { detail: "shop" });
  if (path === "/creators/list") {
    let rows = matches(roster, body.creator_handle);
    if (body.min_followers != null) rows = rows.filter((r) => (r.follower_count ?? -1) >= body.min_followers);
    if (body.min_shop_gmv != null) rows = rows.filter((r) => r.shop_gmv >= body.min_shop_gmv);
    if (body.min_videos != null) rows = rows.filter((r) => r.shop_video_count >= body.min_videos);
    return json(200, page(sortBy(rows, body.sort_by || "shop_gmv", body.sort_dir), body));
  }
  if (path === "/creators/performance") {
    let rows = matches(perf, body.creator_handle);
    if (body.min_gmv != null) rows = rows.filter((r) => r.gmv >= body.min_gmv);
    return json(200, page(sortBy(rows, body.sort_by || "gmv", body.sort_dir), body));
  }
  if (path === "/samples/list") return json(200, page(SAMPLES.filter((x) => !body.status || x.status === body.status), body));
  if (path === "/ai-search/creators") {
    const rows = [
      { creator_name: "glowwithgia", follower_count: 52000, gmv: 18000, shop_gmv: 0, engagement_rate: 4.2, creator_level: "L4", categories: ["Beauty & Personal Care"], top_videos: [{ tiktok_url: "https://www.tiktok.com/@glowwithgia/video/1", views: 9000 }] },
      { creator_name: "quietcreator", follower_count: null, gmv: null, shop_gmv: null, engagement_rate: null, creator_level: null, categories: [] },
    ];
    return json(200, { data: rows, pagination: { page: body.page, page_size: body.page_size, total_count: 2, total_pages: 1 } });
  }
  return json(404, { detail: "Not found" });
};

const { makeReacher, verifyReacherKey, reacherFetch, reacherCreator, retryAfterMs, sampleState, reacherSearch, reacherSearchBody, reacherCaller, _setSleep } = await import("../src/crm/reacher.js");
const { pageOf } = await import("../src/crm/paging.js");
const { crmFor, crmSource } = await import("../src/crm.js");
const { crmKeys } = await import("../src/crmKeys.js");
const waits = [];
_setSleep(async (ms) => { waits.push(ms); });

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const since = (n) => calls.slice(n);

/* ---------------------------------------------------------------- key checks and errors */
test("key validation: a good key resolves its shops; a bad key and a rate limit give clear errors", async () => {
  const shops = await verifyReacherKey(GOOD);
  assert.deepEqual(shops, [{ name: "Test Shop", id: SHOP, plan: "", region: "us" }]);
  await assert.rejects(verifyReacherKey(BAD), (e) => e.code === "bad_key" && e.status === 400);
  script.push({ path: "/shops", status: 429, headers: { "retry-after": "5" } });
  await assert.rejects(verifyReacherKey(GOOD), (e) => e.code === "reacher_rate_limited" && e.status === 429);
});

test("authentication errors: a revoked key tells the brand to reconnect; a forbidden shop says so", async () => {
  await assert.rejects(reacherFetch(BAD, "POST", "/creators/list", { shop: SHOP, body: {} }), (e) => e.upstream === 401 && /Reconnect Reacher/.test(e.message));
  await assert.rejects(reacherFetch(GOOD, "POST", "/creators/list", { shop: "999", body: {} }), (e) => e.upstream === 403 && /isn’t allowed/.test(e.message));
});

test("rate limits: 429 waits what Retry-After says, retries, then succeeds", async () => {
  waits.length = 0;
  script.push({ path: "/creators/list", status: 429, headers: { "retry-after": "2" } });
  const j = await reacherFetch(GOOD, "POST", "/creators/list", { shop: SHOP, body: { page: 1, page_size: 5 } });
  assert.equal(j.data.length, 5);
  assert.deepEqual(waits, [2000]);
});

test("rate limits: still limited after retries → a 429 error with the wait, not a generic failure", async () => {
  waits.length = 0;
  for (let i = 0; i < 3; i++) script.push({ path: "/creators/list", status: 429, headers: { "retry-after": "7" } });
  await assert.rejects(reacherFetch(GOOD, "POST", "/creators/list", { shop: SHOP, body: {} }), (e) => e.status === 429 && e.retryAfter === 7 && /about 7 seconds/.test(e.message));
  assert.equal(waits.length, 2, "two retries, then gives up");
  assert.equal(retryAfterMs("999", 1000), 30_000, "waits are capped");
  assert.equal(retryAfterMs(null, 1500), 1500, "no header → the fallback wait");
  assert.ok(retryAfterMs(new Date(Date.now() + 4000).toUTCString(), 0) > 2000, "an HTTP date works too");
});

test("a network error is retried once; a 503 is retried; a 422 gives a filters message", async () => {
  script.push({ path: "/creators/list", throw: true });
  assert.equal((await reacherFetch(GOOD, "POST", "/creators/list", { shop: SHOP, body: { page_size: 3 } })).data.length, 3);
  script.push({ path: "/creators/list", status: 503 });
  assert.equal((await reacherFetch(GOOD, "POST", "/creators/list", { shop: SHOP, body: { page_size: 2 } })).data.length, 2);
  script.push({ path: "/creators/list", status: 422, body: { detail: [{ msg: "bad" }] } });
  await assert.rejects(reacherFetch(GOOD, "POST", "/creators/list", { shop: SHOP, body: {} }), (e) => e.status === 400 && /filters/.test(e.message));
});

/* ---------------------------------------------------------------- pagination */
test("pagination: one Reacher request per page, with the total; every creator once across all pages", async () => {
  const R = makeReacher(GOOD);
  const n = calls.length;
  const p3 = await R.creatorsPage({ ...RANGE, view: "all", page: 3, page_size: 25 });
  assert.equal(p3.rows.length, 25);
  assert.equal(p3.total, N);
  assert.equal(p3.pages, Math.ceil(N / 25));
  assert.equal(p3.period, "lifetime");
  const lists = since(n).filter((c) => c.path === "/creators/list");
  assert.equal(lists.length, 1, "only the page asked for is read from the roster");
  assert.deepEqual([lists[0].body.page, lists[0].body.page_size], [3, 25]);

  const seen = new Set();
  for (let p = 1; p <= Math.ceil(N / 100); p++) {
    const r = await R.creatorsPage({ ...RANGE, view: "all", page: p, page_size: 100 });
    for (const c of r.rows) { assert.ok(!seen.has(c.handle), "no creator on two pages: " + c.handle); seen.add(c.handle); }
  }
  assert.equal(seen.size, N, "no creator missing, including those past 500");
  // An unsupported page size falls back to 25.
  assert.equal((await R.creatorsPage({ ...RANGE, page_size: 7 })).pageSize, 25);
});

test("pagination: search, filters and sorts are applied by Reacher across the whole roster", async () => {
  const R = makeReacher(GOOD);
  const q = await R.creatorsPage({ ...RANGE, view: "all", q: "creator123", page_size: 25 });
  assert.deepEqual(q.rows.map((c) => c.handle).sort(), ["creator123", "creator1230", "creator1231", "creator1232", "creator1233", "creator1234"]);
  const byFollowers = await R.creatorsPage({ ...RANGE, view: "all", sort: "followers", page_size: 25 });
  assert.equal(byFollowers.rows[0].handle, "creator1234", "the most followers is the last creator in the roster");
  const min = await R.creatorsPage({ ...RANGE, view: "all", minFollowers: 4600, page_size: 100 });
  assert.ok(min.total > 0 && min.rows.every((c) => c.followers >= 4600));
  assert.ok(byFollowers.capabilities.sorts.includes("followers") && !byFollowers.capabilities.sorts.includes("likes"), "only sorts Reacher can apply are offered");
});

test("selling view: range numbers from /creators/performance, level from the roster even for creators past the top 500", async () => {
  const R = makeReacher(GOOD);
  const r = await R.creatorsPage({ ...RANGE, view: "selling", page: 2, page_size: 100 });
  assert.equal(r.period, "range");
  assert.equal(r.total, perf.length);
  const deep = r.rows.find((c) => c.handle === "creator1201");
  assert.ok(deep, "a seller deep in the roster");
  assert.equal(deep.level, 1201 % 8, "level from their roster row (looked up by handle)");
  assert.equal(deep.lifetime.gmv, (N - 1201) * 10, "all-time GMV kept apart from range GMV");
  assert.notEqual(deep.gmv, deep.lifetime.gmv);
  assert.equal(deep.videos, null, "Reacher has no per-range video count: unknown, not 0");
});

/* ---------------------------------------------------------------- missing fields */
test("missing fields stay unknown (null), a real zero stays zero, and overall GMV is labelled, not called 30-day", () => {
  const list = roster[6]; // creator7: follower_count null
  const unknown = reacherCreator(list, null, { perfKnown: false });
  assert.equal(unknown.followers, null);
  assert.equal(unknown.gmv, null, "range GMV not read → unknown");
  assert.equal(unknown.platformGmv, 700);
  assert.equal(unknown.platformGmvLabel, "TikTok GMV (overall)");
  const zero = reacherCreator(list, null, { perfKnown: true });
  assert.equal(zero.gmv, 0, "every range page read and they're not on it → a real 0");
  const none = reacherCreator({ creator_handle: "x1", overall_gmv: null, shop_gmv: null }, null);
  assert.equal(none.platformGmv, null);
  assert.equal(none.lifetime.gmv, null);
  assert.equal(none.level, null, "no level and no GMV → unknown level");
  const sparse = reacherCreator({ creator_handle: "x2" }, { creator_handle: "x2", gmv: "12.345" });
  assert.equal(sparse.gmv, 12.35);
  assert.equal(sparse.orders, 0);
});

/* ---------------------------------------------------------------- creator matching */
test("creator matching: exact handle among partial matches, past the top 500, unknown and invalid handles left out", async () => {
  const R = makeReacher(GOOD);
  const n = calls.length;
  const found = await R.findCreators({ ...RANGE, handles: ["@Creator10", "creator1201", "nobody_here", "not a handle!", "creator10"] });
  assert.deepEqual(found.map((c) => c.handle).sort(), ["creator10", "creator1201"]);
  const c10 = found.find((c) => c.handle === "creator10");
  assert.equal(c10.lifetime.gmv, (N - 10) * 10, "creator10, not creator100 or creator1000");
  assert.equal(c10.gmv, 0, "known roster creator without range sales → 0");
  const c1201 = found.find((c) => c.handle === "creator1201");
  assert.ok(c1201.gmv > 0);
  const lookups = since(n).filter((c) => c.body.creator_handle);
  assert.equal(lookups.length, 6, "two small requests per valid handle; duplicates and invalid handles skipped");
});

test("listCreators: the top creators for dashboards, sellers outside the roster's top 500 included, sorted by range GMV", async () => {
  const R = makeReacher(GOOD);
  const rows = await R.listCreators(RANGE);
  const handles = new Set(rows.map((c) => c.handle));
  assert.ok(handles.has("creator1201") && handles.has("newseller"));
  assert.equal(rows[0].handle, "creator1");
  for (let i = 1; i < rows.length; i++) assert.ok((rows[i - 1].gmv ?? -1) >= (rows[i].gmv ?? -1));
  assert.equal(rows.find((c) => c.handle === "creator2").gmv, 0, "range fully read: no sales is a real 0");
});

test("the app's CRM tools on a Reacher workspace include paging and lookups; other workspaces get them over their list", async () => {
  crmKeys.save("wsR", "reacher", GOOD, 1);
  assert.equal(crmSource("wsR"), "reacher");
  const R = crmFor("wsR");
  assert.equal((await R.creatorsPage({ ...RANGE, page: 2 })).total, N);
  assert.equal((await R.findCreators({ ...RANGE, handles: ["creator999"] }))[0].handle, "creator999");

  assert.equal(crmSource("wsS"), "sample", "no key → sample data, unchanged");
  const S = crmFor("wsS");
  const shop = (await S.listShops())[0].id;
  const all = await S.listCreators({ ...RANGE, shop_id: shop });
  const p1 = await S.creatorsPage({ ...RANGE, shop_id: shop, page: 1, page_size: 25, sort: "gmv" });
  assert.equal(p1.total, all.length);
  assert.equal(p1.period, "range");
  assert.deepEqual(p1.rows.map((c) => c.handle), [...all].sort((a, b) => b.gmv - a.gmv || a.handle.localeCompare(b.handle)).slice(0, 25).map((c) => c.handle));
  const one = all[all.length - 1].handle;
  assert.deepEqual((await S.findCreators({ ...RANGE, shop_id: shop, handles: [one.toUpperCase()] })).map((c) => c.handle), [one]);
});

test("generic paging: filters, unknown values sorted last, stable order, no duplicates or gaps", () => {
  const rows = Array.from({ length: 60 }, (_, i) => ({ handle: "h" + i, name: "Name " + i, gmv: i % 3 ? i : 0, followers: i % 10 === 0 ? null : i * 10, videos: i % 5 }));
  const seen = [];
  for (let p = 1; p <= 3; p++) seen.push(...pageOf(rows, { page: p, page_size: 25, sort: "followers" }).rows.map((c) => c.handle));
  assert.equal(new Set(seen).size, 60);
  assert.equal(seen.at(-1).length > 0 && rows.find((c) => c.handle === seen.at(-1)).followers, null, "unknown followers sort last");
  assert.equal(pageOf(rows, { view: "selling" }).total, rows.filter((c) => c.gmv > 0).length);
  assert.equal(pageOf(rows, { minFollowers: 500, page_size: 100 }).rows.every((c) => c.followers >= 500), true);
  assert.equal(pageOf(rows, { q: "name 5" }).total, 11);
  assert.equal(pageOf(rows, { page: 99 }).page, 3, "a page past the end shows the last page");
});

/* ---------------------------------------------------------------- samples */
test("sample statuses: Reacher's labels map exactly; an expired, never-shipped request is never overdue", async () => {
  assert.equal(sampleState("Content Pending"), "Content Pending");
  assert.equal(sampleState("Content Unfulfilled"), "Overdue");
  assert.equal(sampleState("Completed"), "Posted");
  for (const s of ["Sample Request Expired", "Sample Requested", "Sample Approved", "Sample Shipped", "Sample Rejected", "Sample Cancelled", "Sold Products"]) assert.equal(sampleState(s), null, s);

  const R = makeReacher(GOOD);
  const n = calls.length;
  const rows = await R.listSamples({ shop_id: SHOP, statuses: ["Content Pending", "Overdue"] });
  assert.deepEqual(rows.map((r) => [r.handle, r.status]).sort(), [["alpha", "Content Pending"], ["bravo", "Overdue"]]);
  assert.ok(!rows.some((r) => r.handle === "charlie"), "expired request left out");
  const asked = since(n).filter((c) => c.path === "/samples/list").map((c) => c.body.status).sort();
  assert.deepEqual(asked, ["Content Pending", "Content Unfulfilled"], "asks Reacher for exactly the matching labels");
  const posted = await R.listSamples({ shop_id: SHOP, statuses: ["Posted"] });
  assert.deepEqual(posted.map((r) => [r.handle, r.status, r.postedAt]), [["delta", "Posted", "2026-11-20"]]);
  assert.equal(rows[0].requestedAt, "2026-11-01");
});

test("sample statuses: a mislabelled row the filter lets through is still not counted", async () => {
  const R = makeReacher(GOOD);
  script.push({ path: "/samples/list", status: 200, body: { data: [{ creator_handle: "zulu", status: "Sample Request Expired", updated_at: "2026-11-02" }], pagination: { total_pages: 1 } } });
  script.push({ path: "/samples/list", status: 200, body: { data: [], pagination: { total_pages: 1 } } });
  assert.deepEqual(await R.listSamples({ shop_id: SHOP, statuses: ["Overdue"], time_from: "2026-10-01" }), []);
});

/* ---------------------------------------------------------------- creator search */
test("creator search: filters map to Reacher's body; GMV is overall (not 30-day); unknowns stay null; cached", async () => {
  const body = reacherSearchBody({ text: "@glow", levels: [2, 3], minFollowers: 1000, maxFollowers: null, minGmv: 500, niches: ["Beauty & skincare"] }, "", 1, 20);
  assert.deepEqual(body, { page: 1, page_size: 20, query: "glow", creator_level: ["L2", "L3"], min_followers: 1000, min_gmv: 500, categories: ["Beauty & Personal Care"] });
  assert.equal(reacherSearchBody({}, "", 1, 20).query, undefined, "no text → Reacher's browse mode");
  const call = reacherCaller(GOOD);
  const n = calls.length;
  const r = await reacherSearch(call, SHOP, { levels: [] }, "skincare routine", 1, 20);
  await reacherSearch(call, SHOP, { levels: [] }, "skincare routine", 1, 20);
  assert.equal(since(n).filter((c) => c.path === "/ai-search/creators").length, 1, "the same search is answered from cache");
  assert.equal(r.total, 2);
  const [gia, quiet] = r.rows;
  assert.equal(gia.gmv30, null);
  assert.equal(gia.gmv, 18000);
  assert.equal(gia.level, 4);
  assert.equal(quiet.followers, null);
  assert.equal(quiet.gmv, null);
  assert.equal(quiet.level, null);
});

test("read-only: every request the client made is a read (no approve, send, message, create or update calls)", () => {
  const writes = calls.filter((c) => /approve|reject|send|message|create|update|delete|publish|bulk/i.test(c.path));
  assert.deepEqual(writes, []);
  assert.ok(calls.every((c) => c.method === "GET" || ["/creators/list", "/creators/performance", "/samples/list", "/ai-search/creators"].includes(c.path)));
});

let failed = 0;
for (const [name, fn] of tests) {
  try { await fn(); console.log("  ✅ " + name); } catch (e) { failed++; console.log("  ❌ " + name + "\n     " + (e.stack || e.message).split("\n").slice(0, 4).join("\n     ")); }
}
try { rmSync(dir, { recursive: true, force: true }); } catch { /* the database file is still open on Windows */ }
console.log(failed ? `\n${failed} of ${tests.length} Reacher tests failed.` : `\nAll ${tests.length} Reacher tests passed.`);
process.exit(failed ? 1 : 0);
