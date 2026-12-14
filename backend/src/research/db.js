/*
 * Storage for Viral Hooks research (the new Social Intelligence automation, internal key `viral_research`).
 * Research rows live in their own tables, never in the workspace documents that are pushed live to the
 * browser, so thousands of videos never slow the app down. Every row carries its workspace (`ns`) and
 * every query filters on it: one brand never reads another brand's research.
 *
 *   vh_config     one Viral Hooks automation per workspace: products, their approved intelligence,
 *                 research criteria, delivery settings, budgets, status (draft | active | paused)
 *   vh_runs       research jobs: progress checkpoint, counts, API calls, AI tokens per stage
 *   vh_videos     researched videos per product, de-duplicated by provider + video id
 *   vh_analysis   cached compact content analysis per video (never analysed twice while unchanged)
 *   vh_insights   a run's numbers, patterns and recommendations (with their review status)
 *   vh_deliveries one row per product and delivery day: the guard against duplicate Discord reports
 */
import { sql } from "../store.js";

sql.exec(`
  CREATE TABLE IF NOT EXISTS vh_config (
    ns TEXT PRIMARY KEY, doc TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS vh_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ns TEXT NOT NULL, product_key TEXT NOT NULL, provider TEXT NOT NULL, kind TEXT NOT NULL,
    status TEXT NOT NULL, target INTEGER NOT NULL, criteria TEXT NOT NULL, progress TEXT NOT NULL DEFAULT '{}',
    researched INTEGER NOT NULL DEFAULT 0, qualifying INTEGER NOT NULL DEFAULT 0, new_videos INTEGER NOT NULL DEFAULT 0,
    api_calls INTEGER NOT NULL DEFAULT 0, usage TEXT NOT NULL DEFAULT '{}', note TEXT, error TEXT,
    created_at TEXT NOT NULL, started_at TEXT, finished_at TEXT
  );
  CREATE INDEX IF NOT EXISTS vh_runs_ns ON vh_runs (ns, product_key, id);
  CREATE TABLE IF NOT EXISTS vh_videos (
    ns TEXT NOT NULL, product_key TEXT NOT NULL, provider TEXT NOT NULL, video_id TEXT NOT NULL,
    data TEXT NOT NULL, relevance REAL NOT NULL DEFAULT 0, score REAL NOT NULL DEFAULT 0,
    views INTEGER, gmv REAL, engagement REAL, posted_at TEXT, qualifies INTEGER NOT NULL DEFAULT 0,
    query TEXT NOT NULL DEFAULT '', first_run INTEGER NOT NULL, last_run INTEGER NOT NULL, ref TEXT NOT NULL,
    PRIMARY KEY (ns, product_key, provider, video_id)
  );
  CREATE INDEX IF NOT EXISTS vh_videos_rank ON vh_videos (ns, product_key, qualifies, score);
  CREATE UNIQUE INDEX IF NOT EXISTS vh_videos_ref ON vh_videos (ref);
  CREATE TABLE IF NOT EXISTS vh_analysis (
    ns TEXT NOT NULL, provider TEXT NOT NULL, video_id TEXT NOT NULL, hash TEXT NOT NULL,
    mode TEXT NOT NULL, summary TEXT NOT NULL, created_at TEXT NOT NULL,
    PRIMARY KEY (ns, provider, video_id)
  );
  CREATE TABLE IF NOT EXISTS vh_insights (
    run_id INTEGER PRIMARY KEY, ns TEXT NOT NULL, stats TEXT NOT NULL, patterns TEXT NOT NULL DEFAULT '{}',
    recommendations TEXT NOT NULL DEFAULT '{}', updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS vh_deliveries (
    ns TEXT NOT NULL, product_key TEXT NOT NULL, day TEXT NOT NULL, run_id INTEGER, draft_id TEXT,
    status TEXT NOT NULL, error TEXT, created_at TEXT NOT NULL,
    PRIMARY KEY (ns, product_key, day)
  );
`);

const J = (s, d) => { try { return s == null ? d : JSON.parse(s); } catch { return d; } };
const now = () => new Date().toISOString();

const q = {
  cfgGet: sql.prepare("SELECT doc FROM vh_config WHERE ns = ?"),
  cfgPut: sql.prepare("INSERT INTO vh_config (ns, doc, updated_at) VALUES (?, ?, ?) ON CONFLICT (ns) DO UPDATE SET doc = excluded.doc, updated_at = excluded.updated_at"),
  cfgAll: sql.prepare("SELECT ns, doc FROM vh_config"),
  runAdd: sql.prepare(`INSERT INTO vh_runs (ns, product_key, provider, kind, status, target, criteria, created_at) VALUES (?, ?, ?, ?, 'queued', ?, ?, ?)`),
  run: sql.prepare("SELECT * FROM vh_runs WHERE id = ?"),
  runOf: sql.prepare("SELECT * FROM vh_runs WHERE id = ? AND ns = ?"),
  runs: sql.prepare("SELECT * FROM vh_runs WHERE ns = ? AND product_key = ? ORDER BY id DESC LIMIT ?"),
  allRuns: sql.prepare("SELECT * FROM vh_runs WHERE ns = ? ORDER BY id DESC LIMIT ?"),
  active: sql.prepare("SELECT * FROM vh_runs WHERE ns = ? AND product_key = ? AND status IN ('queued', 'running') ORDER BY id DESC LIMIT 1"),
  lastDone: sql.prepare("SELECT * FROM vh_runs WHERE ns = ? AND product_key = ? AND status = 'done' ORDER BY id DESC LIMIT 1"),
  pending: sql.prepare("SELECT * FROM vh_runs WHERE status IN ('queued', 'running') ORDER BY id"),
  runSet: sql.prepare(`UPDATE vh_runs SET status = ?, progress = ?, researched = ?, qualifying = ?, new_videos = ?, api_calls = ?, usage = ?, note = ?, error = ?,
    started_at = COALESCE(started_at, ?), finished_at = ? WHERE id = ?`),
  monthCalls: sql.prepare("SELECT COALESCE(SUM(api_calls), 0) AS n FROM vh_runs WHERE ns = ? AND created_at >= ?"),
  monthUsage: sql.prepare("SELECT usage FROM vh_runs WHERE ns = ? AND created_at >= ?"),
  vGet: sql.prepare("SELECT first_run, data FROM vh_videos WHERE ns = ? AND product_key = ? AND provider = ? AND video_id = ?"),
  vPut: sql.prepare(`INSERT INTO vh_videos (ns, product_key, provider, video_id, data, relevance, score, views, gmv, engagement, posted_at, qualifies, query, first_run, last_run, ref)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (ns, product_key, provider, video_id) DO UPDATE SET data = excluded.data, relevance = MAX(vh_videos.relevance, excluded.relevance), score = excluded.score,
      views = excluded.views, gmv = excluded.gmv, engagement = excluded.engagement, posted_at = excluded.posted_at, qualifies = excluded.qualifies, last_run = excluded.last_run`),
  vCount: sql.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(qualifies), 0) AS q FROM vh_videos WHERE ns = ? AND product_key = ? AND provider = ?"),
  vAll: sql.prepare("SELECT * FROM vh_videos WHERE ns = ? AND product_key = ? AND provider = ?"),
  vRef: sql.prepare("SELECT * FROM vh_videos WHERE ref = ? AND ns = ?"),
  aGet: sql.prepare("SELECT hash, mode, summary FROM vh_analysis WHERE ns = ? AND provider = ? AND video_id = ?"),
  aPut: sql.prepare(`INSERT INTO vh_analysis (ns, provider, video_id, hash, mode, summary, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (ns, provider, video_id) DO UPDATE SET hash = excluded.hash, mode = excluded.mode, summary = excluded.summary, created_at = excluded.created_at`),
  iGet: sql.prepare("SELECT * FROM vh_insights WHERE run_id = ? AND ns = ?"),
  iPut: sql.prepare(`INSERT INTO vh_insights (run_id, ns, stats, patterns, recommendations, updated_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (run_id) DO UPDATE SET stats = excluded.stats, patterns = excluded.patterns, recommendations = excluded.recommendations, updated_at = excluded.updated_at`),
  dClaim: sql.prepare("INSERT OR IGNORE INTO vh_deliveries (ns, product_key, day, status, created_at) VALUES (?, ?, ?, 'building', ?)"),
  dSet: sql.prepare("UPDATE vh_deliveries SET status = ?, run_id = ?, draft_id = ?, error = ? WHERE ns = ? AND product_key = ? AND day = ?"),
  dList: sql.prepare("SELECT * FROM vh_deliveries WHERE ns = ? ORDER BY created_at DESC LIMIT ?"),
};

const runRow = (r) => r && {
  id: r.id, ns: r.ns, productKey: r.product_key, provider: r.provider, kind: r.kind, status: r.status, target: r.target,
  criteria: J(r.criteria, {}), progress: J(r.progress, {}), researched: r.researched, qualifying: r.qualifying, newVideos: r.new_videos,
  apiCalls: r.api_calls, usage: J(r.usage, {}), note: r.note || null, error: r.error || null,
  createdAt: r.created_at, startedAt: r.started_at, finishedAt: r.finished_at,
};

export const vhDb = {
  config: (ns) => J(q.cfgGet.get(ns)?.doc, null),
  saveConfig: (ns, doc) => q.cfgPut.run(ns, JSON.stringify(doc), now()),
  configs: () => q.cfgAll.all().map((r) => ({ ns: r.ns, doc: J(r.doc, null) })).filter((x) => x.doc),

  addRun: (ns, { productKey, provider, kind, target, criteria }) => Number(q.runAdd.run(ns, productKey, provider, kind, target, JSON.stringify(criteria), now()).lastInsertRowid),
  run: (id, ns) => runRow(ns ? q.runOf.get(id, ns) : q.run.get(id)),
  runs: (ns, productKey, limit = 20) => (productKey ? q.runs.all(ns, productKey, limit) : q.allRuns.all(ns, limit)).map(runRow),
  activeRun: (ns, productKey) => runRow(q.active.get(ns, productKey)),
  lastDone: (ns, productKey) => runRow(q.lastDone.get(ns, productKey)),
  pendingRuns: () => q.pending.all().map((r) => ({ ...runRow(r), ns: r.ns })),
  saveRun(id, r) {
    q.runSet.run(r.status, JSON.stringify(r.progress || {}), r.researched || 0, r.qualifying || 0, r.newVideos || 0, r.apiCalls || 0,
      JSON.stringify(r.usage || {}), r.note || null, r.error || null, r.status === "running" ? now() : null,
      ["done", "failed", "cancelled"].includes(r.status) ? now() : null, id);
  },
  /** API calls and AI tokens this workspace used since `since` (ISO), for its monthly budgets. */
  spentSince(ns, since) {
    let input = 0, output = 0;
    for (const r of q.monthUsage.all(ns, since)) for (const s of Object.values(J(r.usage, {}))) { input += s.input || 0; output += s.output || 0; }
    return { apiCalls: q.monthCalls.get(ns, since).n, input, output };
  },

  /** Save one video (insert or refresh). Returns true when it is new for this product. */
  putVideo(ns, productKey, runId, v, { relevance, score, qualifies, query, ref }) {
    const prev = q.vGet.get(ns, productKey, v.provider, v.id);
    const { ref: _r, relevance: _rel, score: _s, qualifies: _q, query: _qu, firstRun: _f, lastRun: _l, ...data } = v;
    q.vPut.run(ns, productKey, v.provider, v.id, JSON.stringify(data), relevance, score, v.views ?? null, v.gmv ?? null, v.engagement ?? null,
      v.postedAt || null, qualifies ? 1 : 0, query, prev?.first_run ?? runId, runId, ref);
    return !prev;
  },
  counts: (ns, productKey, provider) => { const r = q.vCount.get(ns, productKey, provider); return { researched: r.n, qualifying: r.q }; },
  videos: (ns, productKey, provider) => q.vAll.all(ns, productKey, provider).map((r) => ({ ...J(r.data, {}), ref: r.ref, relevance: r.relevance, score: r.score, qualifies: !!r.qualifies, query: r.query, firstRun: r.first_run, lastRun: r.last_run })),
  /** One page of a product's videos for the dashboard, filtered and sorted in SQL. */
  videoPage(ns, productKey, provider, { page = 1, size = 25, sort = "score", only = "qualifying", runId = null } = {}) {
    const order = { score: "score", views: "views", gmv: "gmv", engagement: "engagement", date: "posted_at" }[sort] || "score";
    const where = ["ns = ?", "product_key = ?", "provider = ?"];
    const args = [ns, productKey, provider];
    if (only === "qualifying") where.push("qualifies = 1");
    if (runId) { where.push("first_run = ?"); args.push(runId); }
    const total = sql.prepare(`SELECT COUNT(*) AS n FROM vh_videos WHERE ${where.join(" AND ")}`).get(...args).n;
    const pages = Math.max(1, Math.ceil(total / size));
    const p = Math.min(Math.max(1, page), pages);
    const rows = sql.prepare(`SELECT * FROM vh_videos WHERE ${where.join(" AND ")} ORDER BY ${order} IS NULL, ${order} DESC, video_id LIMIT ? OFFSET ?`).all(...args, size, (p - 1) * size);
    return { total, page: p, pages, size, rows: rows.map((r) => ({ ...J(r.data, {}), ref: r.ref, score: r.score, qualifies: !!r.qualifies })) };
  },
  videoByRef: (ns, ref) => { const r = q.vRef.get(ref, ns); return r ? { ...J(r.data, {}), ref: r.ref } : null; },

  analysis: (ns, provider, videoId) => { const r = q.aGet.get(ns, provider, videoId); return r ? { hash: r.hash, mode: r.mode, summary: J(r.summary, {}) } : null; },
  saveAnalysis: (ns, provider, videoId, hash, mode, summary) => q.aPut.run(ns, provider, videoId, hash, mode, JSON.stringify(summary), now()),

  insights: (ns, runId) => { const r = q.iGet.get(runId, ns); return r && { runId, stats: J(r.stats, {}), patterns: J(r.patterns, {}), recommendations: J(r.recommendations, {}), updatedAt: r.updated_at }; },
  saveInsights: (ns, runId, { stats, patterns = {}, recommendations = {} }) => q.iPut.run(runId, ns, JSON.stringify(stats), JSON.stringify(patterns), JSON.stringify(recommendations), now()),

  /** Claim a product's delivery for a day. False when it was already claimed (by an earlier tick, a retry or another instance). */
  claimDelivery: (ns, productKey, day) => q.dClaim.run(ns, productKey, day, now()).changes === 1,
  setDelivery: (ns, productKey, day, { status, runId = null, draftId = null, error = null }) => q.dSet.run(status, runId, draftId, error, ns, productKey, day),
  deliveries: (ns, limit = 50) => q.dList.all(ns, limit).map((d) => ({ productKey: d.product_key, day: d.day, runId: d.run_id, draftId: d.draft_id, status: d.status, error: d.error, createdAt: d.created_at })),
};
