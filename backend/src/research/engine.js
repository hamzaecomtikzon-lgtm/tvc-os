/*
 * The research job. Runs in the background (the request that starts it returns at once), at most two
 * runs at a time across all workspaces and one per workspace product, so research never slows the app.
 *
 * Collect: for each search term, page through the provider's results, save each video (de-duplicated
 * by provider + id), and save a checkpoint after every page. A term stops when it runs out, or when a
 * page sorted by views has no video meeting the criteria (later pages only get smaller). Collection stops
 * at the target, the run's API-call cap or the workspace's monthly cap, whichever comes first, and the
 * real numbers are recorded: research is never padded or its criteria loosened.
 *
 * Analyse: plain-code numbers for every collected video, then the AI stages on a small representative set
 * (research/analyze.js), within the run's token budget.
 *
 * Cancel stops at the next page. A failure keeps the checkpoint, so Retry continues where it stopped.
 * After a restart, runs that were queued or running continue from their checkpoint.
 */
import { vhDb } from "./db.js";
import { adapterFor } from "./providers/index.js";
import { configOf, criteriaFor } from "./config.js";
import { planTerms, qualifies, relevance, score, vocabulary } from "./terms.js";
import { pickForAnalysis, researchStats } from "./stats.js";
import { aiReady, analyseVideos, countPatterns, recommend } from "./analyze.js";
import { publicVideo, refOf } from "./video.js";
import { sleep } from "./providers/common.js";

const CONCURRENCY = 2;
const INCREMENTAL_TARGET = 1500;
const queue = [];
const running = new Set(); // run ids
const busyNs = new Set(); // "ns|product" being researched
let rulesOf = () => [];
/** server.js passes how to read the brand's rules and knowledge for the AI (kept out of this module's imports for tests). */
export const setRulesSource = (fn) => { rulesOf = fn; };

const fail = (status, message, code) => Object.assign(new Error(message), { status, code });
const monthStart = () => new Date().toISOString().slice(0, 7) + "-01";
const productOf = (cfg, key) => cfg.products.find((p) => p.key === key) || null;

/** Start (or join) research for one product. Returns the run. */
export async function startResearch(ns, key, { kind = "full" } = {}) {
  const cfg = configOf(ns);
  const p = productOf(cfg, key);
  if (!p) throw fail(404, "That product isn’t in this automation.", "not_found");
  if (!p.approved || !p.intel) throw fail(409, "Review and approve this product’s intelligence first.", "not_approved");
  const { adapter, reason } = await adapterFor(ns);
  if (!adapter) throw fail(409, reason, "no_provider");
  const active = vhDb.activeRun(ns, key);
  if (active) return active; // never two runs for one product
  const spent = vhDb.spentSince(ns, monthStart());
  if (spent.apiCalls >= cfg.budgets.monthApiCalls) throw fail(429, `This workspace used its monthly research budget (${cfg.budgets.monthApiCalls} provider requests). Raise it in Research criteria or wait for next month.`, "budget");
  const criteria = criteriaFor(cfg, p);
  const id = vhDb.addRun(ns, { productKey: key, provider: adapter.name, kind, target: kind === "incremental" ? Math.min(INCREMENTAL_TARGET, criteria.target) : criteria.target, criteria });
  enqueue(id);
  return vhDb.run(id);
}

export function cancelRun(ns, id) {
  const r = vhDb.run(id, ns);
  if (!r) throw fail(404, "Unknown research run.", "not_found");
  if (r.status === "queued" || r.status === "running") vhDb.saveRun(id, { ...r, status: "cancelled", note: "Cancelled. Videos already collected are kept." });
  return vhDb.run(id, ns);
}

/** Continue a failed or cancelled run from its checkpoint. */
export function retryRun(ns, id) {
  const r = vhDb.run(id, ns);
  if (!r) throw fail(404, "Unknown research run.", "not_found");
  if (!["failed", "cancelled"].includes(r.status)) return r;
  if (vhDb.activeRun(ns, r.productKey)) throw fail(409, "This product is already being researched.", "busy");
  vhDb.saveRun(id, { ...r, status: "queued", error: null, note: "Continuing from where it stopped." });
  enqueue(id);
  return vhDb.run(id, ns);
}

function enqueue(id) {
  if (!queue.includes(id) && !running.has(id)) queue.push(id);
  pump();
}

function pump() {
  while (running.size < CONCURRENCY && queue.length) {
    const i = queue.findIndex((id) => { const r = vhDb.run(id); return r && !busyNs.has(r.ns + "|" + r.productKey); });
    if (i < 0) return;
    const [id] = queue.splice(i, 1);
    const r = vhDb.run(id);
    if (!r || !["queued", "running"].includes(r.status)) continue;
    const lock = r.ns + "|" + r.productKey;
    running.add(id); busyNs.add(lock);
    runOne(id).catch((e) => console.error("[viral research]", e)).finally(() => { running.delete(id); busyNs.delete(lock); pump(); });
  }
}

/** Resolves when no research is queued or running (tests and shutdown). */
export async function idle() { while (queue.length || running.size) await sleep(10); }

/** After a restart: continue every run that was queued or running. */
export function resumeResearch() {
  for (const r of vhDb.pendingRuns()) enqueue(r.id);
}

async function runOne(id) {
  let run = vhDb.run(id);
  if (!run) return;
  const ns = run.ns;
  // A cancel from the user always wins over a checkpoint written by the running job.
  const save = (patch) => { run = { ...run, ...patch }; if (run.status === "running" && vhDb.run(id)?.status === "cancelled") run.status = "cancelled"; vhDb.saveRun(id, run); };
  const cancelled = () => vhDb.run(id)?.status === "cancelled";
  const cfg = configOf(ns);
  const p = productOf(cfg, run.productKey);
  if (!p) return save({ status: "failed", error: "The product was removed from the automation." });
  const { adapter, reason } = await adapterFor(ns);
  if (!adapter || adapter.name !== run.provider) return save({ status: "failed", error: reason || "The workspace's CRM changed since this research started." });
  save({ status: "running" });

  const usage = run.usage || {};
  const prog = { phase: "collect", ti: 0, state: {}, irrelevant: 0, termsDone: [], ...run.progress };
  const crit = run.criteria;
  const terms = planTerms(p, p.intel);
  const vocab = vocabulary(terms);
  const excluded = p.intel.excluded || [];
  let calls = run.apiCalls || 0;
  let newVideos = run.newVideos || 0;
  const monthCalls = vhDb.spentSince(ns, monthStart()).apiCalls - calls;
  const stop = { reason: null };
  const onCall = () => {
    if (calls + 1 > cfg.budgets.runApiCalls) throw Object.assign(new Error("run cap"), { budgetStop: `Stopped at this run’s cap of ${cfg.budgets.runApiCalls} provider requests.` });
    if (monthCalls + calls + 1 > cfg.budgets.monthApiCalls) throw Object.assign(new Error("month cap"), { budgetStop: `Stopped at the workspace’s monthly cap of ${cfg.budgets.monthApiCalls} provider requests.` });
    calls++;
  };
  const counts = () => vhDb.counts(ns, p.key, adapter.name);
  const checkpoint = () => { const c = counts(); save({ progress: { ...prog, terms: terms.length }, researched: c.researched, qualifying: c.qualifying, newVideos, apiCalls: calls, usage }); };

  try {
    /* ---------------- collect */
    if (prog.phase === "collect") {
      // Incremental runs only look at the recent days since the last delivery.
      const window = run.kind === "incremental" ? { ...crit, dateFrom: null, dateTo: null, days: 7 } : crit;
      let retries = 0;
      while (prog.ti < terms.length && counts().researched < run.target && !stop.reason) {
        if (cancelled()) return;
        const { term } = terms[prog.ti];
        try {
          await adapter.session(async () => {
            for (;;) {
              if (cancelled()) return;
              const res = await adapter.search(term, prog.state, { criteria: window, onCall });
              let pageQual = 0;
              for (const v of res.videos) {
                const rel = relevance(v, vocab, excluded);
                if (rel < 0) { prog.irrelevant++; continue; }
                const q = qualifies(v, crit);
                pageQual += q ? 1 : 0;
                if (vhDb.putVideo(ns, p.key, id, v, { relevance: rel, score: score(v, crit.rank), qualifies: q, query: term, ref: refOf(ns, p.key, v.provider, v.id) })) newVideos++;
              }
              prog.state = res.state;
              checkpoint();
              if (res.done || (res.videos.length && !pageQual) || counts().researched >= run.target) return;
            }
          });
          retries = 0;
        } catch (e) {
          if (e.budgetStop) { stop.reason = e.budgetStop; break; }
          if ((e.status === 429 || e.upstream === 429 || e.upstream === 503) && retries < 3) { retries++; await sleep(Math.min(60, e.retryAfter || 5 * retries) * 1000); continue; }
          throw e;
        }
        prog.termsDone.push(term);
        prog.ti++; prog.state = {};
        checkpoint();
      }
      prog.phase = "analyse";
      checkpoint();
    }
    if (cancelled()) return;

    /* ---------------- analyse */
    const all = vhDb.videos(ns, p.key, adapter.name);
    const qual = all.filter((v) => v.qualifies);
    const stats = researchStats({ videos: all, qualifying: qual, terms, region: adapter.region || "us", period: periodOf(all) });
    const notes = [];
    if (stats.researched < run.target && run.kind !== "incremental") notes.push(`Researched ${stats.researched.toLocaleString("en-US")} relevant videos, fewer than the ${run.target.toLocaleString("en-US")} target: ${stop.reason || "the searches ran out of matching videos for this product and period."}`);
    else if (stop.reason) notes.push(stop.reason);
    if (prog.irrelevant) notes.push(`${prog.irrelevant.toLocaleString("en-US")} videos were left out because they mention an excluded keyword.`);

    let patterns = { analysed: 0, modes: {}, angles: [], hookTypes: [], usps: [], ingredients: [] };
    let recommendations = null;
    let references = [];
    if (qual.length) {
      const { picks } = pickForAnalysis(qual, { shortlist: crit.shortlist, analyse: crit.analyse });
      // Transcripts the provider already holds, for the representative videos only.
      if (crit.useTranscripts && adapter.caps.transcripts && adapter.transcript) {
        await adapter.session(async () => {
          for (const v of picks) {
            if (v.transcript || cancelled()) continue;
            try { v.transcript = await adapter.transcript(v, { onCall }); } catch (e) { if (e.budgetStop) break; }
            if (v.transcript) vhDb.putVideo(ns, p.key, id, v, { relevance: v.relevance, score: v.score, qualifies: true, query: v.query, ref: v.ref });
          }
        });
      }
      if (aiReady()) {
        const spentTokens = () => Object.values(usage).reduce((a, s) => a + s.input + s.output, 0);
        const month = vhDb.spentSince(ns, monthStart());
        const cap = Math.min(cfg.budgets.runTokens, cfg.budgets.monthTokens - (month.input + month.output));
        const budget = { left: () => cap - spentTokens() - 6000 /* kept for the recommendations */, spend: () => {} };
        const { analysed, skippedForBudget } = await analyseVideos(ns, picks, { budget, usage });
        if (skippedForBudget) notes.push(`${skippedForBudget} of ${picks.length} representative videos weren’t analysed, to stay within the AI budget.`);
        checkpoint();
        patterns = countPatterns(analysed);
        const ranked = [...analysed].sort((a, b) => b.video.score - a.video.score);
        references = ranked.slice(0, 12);
        if (cap - spentTokens() >= 4000) {
          recommendations = await recommend(ns, { product: p, intel: p.intel, stats, patterns, references, rules: rulesOf(ns, p), hooks: Math.max(5, cfg.delivery.hooks), language: cfg.delivery.language, avoid: deliveredHooks(ns, p.key) }, usage);
        } else notes.push("Recommendations weren’t written: the AI budget for this run or month is used up.");
        if (!patterns.modes.transcript) notes.push("No transcripts were available, so content patterns come from captions and hashtags (metadata only): spoken hooks and visuals weren’t analysed.");
      } else notes.push("AI isn’t configured on this server, so only the numbers are shown.");
    } else notes.push("No researched video met the viral criteria. Lower the minimums or widen the period to see results.");

    vhDb.saveInsights(ns, id, {
      stats,
      patterns: { ...patterns, references: references.map((r, i) => ({ ...publicVideo({ ...r.video, qualifies: true }, i), hook: r.summary.hook, angle: r.summary.angle, hookType: r.summary.hookType, mode: r.mode })) },
      recommendations: recommendations || {},
    });
    prog.phase = "done";
    save({ status: "done", note: notes.join(" "), progress: prog, ...counts(), newVideos, apiCalls: calls, usage });
  } catch (e) {
    if (!e.status) console.error("[viral research]", e);
    save({ status: "failed", error: e.message || "Research failed.", progress: { ...prog, resumable: true }, apiCalls: calls, usage, ...counts() });
  }
}

/** What the metrics cover, from the videos themselves ("range", "lifetime", "last365" or "unknown"). */
const periodOf = (videos) => { const m = {}; for (const v of videos) m[v.period] = (m[v.period] || 0) + 1; return Object.entries(m).sort((a, b) => b[1] - a[1])[0]?.[0] || "unknown"; };

/** Hook texts already approved or sent for a product (so recurring reports don't repeat them). */
export function deliveredHooks(ns, key) {
  const out = [];
  for (const r of vhDb.runs(ns, key, 10)) {
    const i = vhDb.insights(ns, r.id);
    for (const h of i?.recommendations?.hooks || []) if (["approved", "sent"].includes(h.status)) out.push(h.text);
  }
  return out;
}
