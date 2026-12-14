/*
 * Viral Hooks API (signed-in; every read and write is limited to the user's own workspace).
 * Owners and admins change settings and start research; every member can read results.
 *
 *   GET  /api/viral                          the automation, provider capabilities, latest run per product, budgets used
 *   PUT  /api/viral                          save products / criteria / delivery / budgets / status
 *   GET  /api/viral/catalog?q=&page=&size=   the brand's own products from its CRM (paged)
 *   POST /api/viral/intelligence             { product } → AI product intelligence to review (nothing saved)
 *   POST /api/viral/research                 { productKey } → start research (joins a running one)
 *   GET  /api/viral/runs?product=            research history
 *   GET  /api/viral/runs/:id                 one run (progress, counts, API calls, tokens per stage)
 *   POST /api/viral/runs/:id/cancel | retry | regenerate
 *   GET  /api/viral/runs/:id/insights        numbers, patterns, anonymous reference videos, recommendations
 *   GET  /api/viral/runs/:id/videos          researched videos, one page (no handles, links or video ids)
 *   POST /api/viral/runs/:id/hooks           { ids, status: approved | rejected | saved | new }
 *   GET  /api/viral/report/preview?product=  the report as Discord would get it (nothing is created or sent)
 *   POST /api/viral/report                   { productKey, test } → report draft (test: moderators' channel only)
 *   GET  /api/viral/deliveries               delivery history with each report's draft status
 *   GET  /api/viral/thumb/:ref               a researched video's thumbnail, proxied (its URL never reaches the browser)
 */
import { store } from "../store.js";
import { vhDb } from "./db.js";
import { KEY, configOf, saveConfig } from "./config.js";
import { adapterFor } from "./providers/index.js";
import { aiReady, productIntelligence, recommend } from "./analyze.js";
import { cancelRun, deliveredHooks, retryRun, startResearch } from "./engine.js";
import { deliverReport, markHooks, previewReport } from "./delivery.js";
import { brandKnowledge, brandRules } from "./knowledge.js";
import { publicVideo } from "./video.js";

const fail = (status, message, code = "bad_request") => Object.assign(new Error(message), { status, code });
const monthStart = () => new Date().toISOString().slice(0, 7) + "-01";
const int = (v, d) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : d);
const isAdmin = (user) => user.role === "Owner" || user.role === "Admin";
const STATUSES = ["approved", "rejected", "saved", "new"];

function tokensLeft(ns, cfg) {
  const s = vhDb.spentSince(ns, monthStart());
  return cfg.budgets.monthTokens - (s.input + s.output);
}

async function overview(ns) {
  const cfg = configOf(ns);
  const { adapter, reason } = await adapterFor(ns).catch((e) => ({ adapter: null, reason: e.message }));
  const latest = Object.fromEntries(cfg.products.map((p) => [p.key, vhDb.runs(ns, p.key, 1)[0] || null]));
  return {
    key: KEY, config: cfg, aiReady: aiReady(),
    provider: adapter ? { name: adapter.name, caps: adapter.caps } : { name: null, reason },
    latest, spent: { ...vhDb.spentSince(ns, monthStart()), since: monthStart() },
  };
}

const publicRun = ({ ns: _ns, ...r }) => r;

async function thumb(ns, ref, res) {
  const v = /^[\w-]{16}$/.test(ref) && vhDb.videoByRef(ns, ref);
  const url = v?.thumbnail;
  let u;
  try { u = new URL(url); } catch { throw fail(404, "No thumbnail.", "not_found"); }
  // Provider CDNs only: https, a host name (no IP literals), never this server or a private network.
  if (u.protocol !== "https:" || /^(localhost|\[|\d+\.\d+\.\d+\.\d+$)/.test(u.hostname) || !u.hostname.includes(".")) throw fail(404, "No thumbnail.", "not_found");
  const r = await fetch(u, { signal: AbortSignal.timeout(10_000), redirect: "error" }).catch(() => null);
  const type = r?.headers.get("content-type") || "";
  if (!r?.ok || !/^image\/(jpeg|png|webp|gif|avif)/.test(type)) throw fail(404, "No thumbnail.", "not_found");
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > 3 * 1024 * 1024) throw fail(404, "No thumbnail.", "not_found");
  res.writeHead(200, { "Content-Type": type, "Cache-Control": "private, max-age=86400", "Content-Length": buf.length, "Referrer-Policy": "no-referrer" });
  res.end(buf);
}

export async function viralRoute({ p, m, user, url, readJson, res }) {
  const ns = user.workspace;
  const admin = () => { if (!isAdmin(user)) throw fail(403, "Only owners and admins can change Viral Hooks.", "forbidden"); };

  if (p === "/api/viral" && m === "GET") return overview(ns);
  if (p === "/api/viral" && m === "PUT") {
    admin();
    const body = await readJson();
    if (body.status === "active") {
      const next = { ...configOf(ns), ...body };
      if (!(next.products || []).some((x) => x.approved)) throw fail(409, "Approve at least one product’s intelligence before deploying.", "not_ready");
      if (!/^\d{17,20}$/.test(next.delivery?.channel || "")) throw fail(409, "Pick the Discord channel for reports before deploying.", "no_channel");
    }
    saveConfig(ns, body, user.email);
    return overview(ns);
  }

  if (p === "/api/viral/catalog" && m === "GET") {
    const { adapter, reason } = await adapterFor(ns);
    if (!adapter) throw fail(409, reason, "no_provider");
    const out = await adapter.catalog({ q: String(url.searchParams.get("q") || "").slice(0, 100), page: int(url.searchParams.get("page"), 1), size: Math.min(50, int(url.searchParams.get("size"), 24)) });
    return { ...out, catalog: adapter.caps.catalog, provider: adapter.name };
  }

  if (p === "/api/viral/intelligence" && m === "POST") {
    admin();
    const cfg = configOf(ns);
    if (!aiReady()) throw fail(503, "AI isn’t configured on this server, so product intelligence can’t be suggested. Add the details by hand.", "no_ai");
    if (tokensLeft(ns, cfg) < 4000) throw fail(429, "This workspace used its monthly AI budget for Viral Hooks.", "budget");
    const { product = {} } = await readJson();
    if (!String(product.name || "").trim()) throw fail(400, "Pick a product first.");
    const usage = {};
    const prod = { name: String(product.name).slice(0, 200), category: String(product.category || "").slice(0, 200), description: String(product.description || "").slice(0, 3000) };
    const intel = await productIntelligence(ns, { product: prod, details: product.details || "", knowledge: brandKnowledge(ns, prod) }, usage);
    return { intel, usage };
  }

  if (p === "/api/viral/research" && m === "POST") {
    admin();
    const { productKey } = await readJson();
    return { run: publicRun(await startResearch(ns, String(productKey || ""))) };
  }

  if (p === "/api/viral/runs" && m === "GET") return { runs: vhDb.runs(ns, url.searchParams.get("product") || null, 30).map(publicRun) };

  const rm = /^\/api\/viral\/runs\/(\d+)(?:\/(cancel|retry|regenerate|insights|videos|hooks))?$/.exec(p);
  if (rm) {
    const id = Number(rm[1]);
    const run = vhDb.run(id, ns);
    if (!run) throw fail(404, "Unknown research run.", "not_found");
    const action = rm[2];
    if (!action && m === "GET") return { run: publicRun(run) };
    if (action === "cancel" && m === "POST") { admin(); return { run: publicRun(cancelRun(ns, id)) }; }
    if (action === "retry" && m === "POST") { admin(); return { run: publicRun(retryRun(ns, id)) }; }
    if (action === "insights" && m === "GET") return { run: publicRun(run), insights: vhDb.insights(ns, id) };
    if (action === "videos" && m === "GET") {
      const page = vhDb.videoPage(ns, run.productKey, run.provider, {
        page: int(url.searchParams.get("page"), 1), size: [25, 50, 100].includes(Number(url.searchParams.get("size"))) ? Number(url.searchParams.get("size")) : 25,
        sort: url.searchParams.get("sort") || "score", only: url.searchParams.get("only") === "all" ? "all" : "qualifying",
      });
      return { ...page, rows: page.rows.map((v) => publicVideo(v)) };
    }
    if (action === "hooks" && m === "POST") {
      admin();
      const { ids, status } = await readJson();
      if (!STATUSES.includes(status) || !Array.isArray(ids)) throw fail(400, "Pick hooks and a status.");
      return { recommendations: markHooks(ns, id, ids.map(String).slice(0, 20), status) };
    }
    if (action === "regenerate" && m === "POST") {
      admin();
      const cfg = configOf(ns);
      const prod = cfg.products.find((x) => x.key === run.productKey);
      const ins = vhDb.insights(ns, id);
      if (!prod || !ins?.stats) throw fail(409, "This research has no results to write recommendations from.", "no_research");
      if (!aiReady()) throw fail(503, "AI isn’t configured on this server.", "no_ai");
      if (tokensLeft(ns, cfg) < 8000) throw fail(429, "This workspace used its monthly AI budget for Viral Hooks.", "budget");
      const usage = { ...run.usage };
      const references = (ins.patterns.references || []).map((r) => ({ video: { views: r.views }, summary: { angle: r.angle, hook: r.hook } }));
      const kept = (ins.recommendations.hooks || []).filter((h) => h.status === "approved" || h.status === "saved");
      const rec = await recommend(ns, { product: prod, intel: prod.intel, stats: ins.stats, patterns: ins.patterns, references, rules: brandRules(ns, prod), hooks: Math.max(5, cfg.delivery.hooks), language: cfg.delivery.language, avoid: [...deliveredHooks(ns, run.productKey), ...(ins.recommendations.hooks || []).map((h) => h.text)] }, usage);
      rec.hooks = [...kept, ...rec.hooks.map((h, i) => ({ ...h, id: "g" + Date.now().toString(36) + i }))];
      vhDb.saveInsights(ns, id, { stats: ins.stats, patterns: ins.patterns, recommendations: rec });
      vhDb.saveRun(id, { ...run, usage });
      return { recommendations: rec, usage };
    }
  }

  if (p === "/api/viral/report/preview" && m === "GET") return previewReport(ns, String(url.searchParams.get("product") || ""));
  if (p === "/api/viral/report" && m === "POST") {
    admin();
    const { productKey, test } = await readJson();
    return deliverReport(ns, String(productKey || ""), { test: !!test, source: test ? "test" : "manual" });
  }

  if (p === "/api/viral/deliveries" && m === "GET") {
    const drafts = store.list(ns, "drafts", (d) => d.automation === KEY).sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || "")).slice(0, 50)
      .map((d) => ({ id: d.id, name: d.name, status: d.status, test: !!d.test, source: d.source, createdAt: d.createdAt, postedAt: d.postedAt || null, error: d.error || null, channelName: d.channelName, productKey: d.viral?.productKey || null }));
    return { deliveries: vhDb.deliveries(ns), drafts };
  }

  const tm = /^\/api\/viral\/thumb\/([\w-]+)$/.exec(p);
  if (tm && m === "GET") { await thumb(ns, tm[1], res); return null; }

  throw fail(404, "Not found.", "not_found");
}

