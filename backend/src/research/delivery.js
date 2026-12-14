/*
 * Viral Hooks delivery: builds the report as a draft in the existing drafts flow, so it gets the same
 * moderator approval, Approvals page, spaced posting and posting as the workspace's own bot as every other
 * automation. Moderator approval is on by default: then nothing is posted until a moderator approves.
 *
 * Schedule: each active automation is checked every 30 seconds in its time zone. A product's report for a
 * day is claimed in the database before any work starts (vh_deliveries primary key), so a retry, a restart
 * or a second server instance can never send it twice. Before a report, research is refreshed with an
 * incremental run (recent days only) when the last research is older than `refreshDays`.
 */
import { store } from "../store.js";
import { inWorkspace } from "../discord.js";
import { botReady } from "../brandBots.js";
import { startJob } from "../jobs/run.js";
import { announceDraft } from "../jobs/review.js";
import { cfgOf, now, ownGuild, workspace } from "../jobs/shared.js";
import { vhDb } from "./db.js";
import { KEY, NAME, configOf } from "./config.js";
import { startResearch } from "./engine.js";
import { buildReport, chooseHooks } from "./report.js";
import { sleep } from "./providers/common.js";

const fail = (status, message, code) => Object.assign(new Error(message), { status, code });
const BRAND = process.env.BRAND_NAME || "circl";

/** The newest finished research for a product and its insights. */
export function latest(ns, key) {
  const run = vhDb.lastDone(ns, key);
  return run ? { run, insights: vhDb.insights(ns, run.id) } : null;
}

const periodLabel = (c) => (c.dateFrom ? `${c.dateFrom} to ${c.dateTo}` : `Last ${c.days} days`);

/**
 * Build a product's report as a draft. `test`: shown only in the moderators' channel. Otherwise it waits for
 * approval (or is posted at once when approval is switched off). Returns `{ draftId, posted? }`.
 */
export async function deliverReport(ns, key, { test = false, source = "manual" } = {}) {
  const cfg = configOf(ns);
  const p = cfg.products.find((x) => x.key === key);
  if (!p) throw fail(404, "That product isn’t in this automation.", "not_found");
  const last = latest(ns, key);
  if (!last?.insights) throw fail(409, "Research this product first: there are no results to report yet.", "no_research");
  const hooks = chooseHooks(last.insights.recommendations, cfg.delivery.hooks);
  if (!hooks.length) throw fail(409, "There are no new hooks to send. Regenerate the recommendations or approve some first.", "no_hooks");
  const g = ownGuild(ns);
  const gcfg = cfgOf(ns, g.guildId);
  const target = test ? gcfg.modChannel : cfg.delivery.channel;
  if (!target) throw fail(409, test ? "Pick an approvals channel in Settings → Channels to receive test reports." : "Pick the channel for Viral Hooks reports in Delivery settings.", "no_channel");
  const messages = buildReport({ product: p, run: last.run, insights: last.insights, hooks, delivery: cfg.delivery, brand: BRAND, periodLabel: periodLabel(last.run.criteria) });
  const id = store.add(ns, "drafts", {
    guild: g.guildId, automation: KEY, name: `${NAME} · ${p.name}`.slice(0, 120),
    channel: target, channelName: g.channels?.find((c) => c.id === target)?.name || "",
    test: !!test, source, messages, text: messages.map((m) => m.text).join("\n\n"),
    viral: { productKey: key, runId: last.run.id, hooks: hooks.map((h) => h.id) },
    status: "pending", createdAt: now(), history: [{ at: now(), what: test ? "Test report built" : "Report built" }],
  });
  if (!test) markHooks(ns, last.run.id, hooks.map((h) => h.id), "sent");
  if (test) {
    const r = await startJob(ns, "test", { draftId: id }).done;
    if (r.status === "failed") throw fail(502, r.error, "test_failed");
    return { draftId: id, test: true };
  }
  if (cfg.delivery.approval) { await announceDraft(ns, g, id); return { draftId: id, waitingApproval: true }; }
  const r = await startJob(ns, "post", { draftId: id, by: "Schedule" }).done;
  return { draftId: id, posted: r.status === "done" && r.result?.posted !== false, error: r.error || r.result?.error || null };
}

/** The report exactly as Discord would get it, without creating a draft (for Preview). */
export function previewReport(ns, key) {
  const cfg = configOf(ns);
  const p = cfg.products.find((x) => x.key === key);
  const last = p && latest(ns, key);
  if (!last?.insights) throw fail(409, "Research this product first: there are no results to preview yet.", "no_research");
  const hooks = chooseHooks(last.insights.recommendations, cfg.delivery.hooks);
  return { messages: buildReport({ product: p, run: last.run, insights: last.insights, hooks, delivery: cfg.delivery, brand: BRAND, periodLabel: periodLabel(last.run.criteria) }), hooks: hooks.length };
}

/** Set the review status of hooks in a run's recommendations. */
export function markHooks(ns, runId, ids, status) {
  const i = vhDb.insights(ns, runId);
  if (!i?.recommendations?.hooks) return null;
  const set = new Set(ids);
  const rec = { ...i.recommendations, hooks: i.recommendations.hooks.map((h) => (set.has(h.id) ? { ...h, status } : h)) };
  vhDb.saveInsights(ns, runId, { stats: i.stats, patterns: i.patterns, recommendations: rec });
  return rec;
}

/* ---------------------------------------------------------------- schedule */
function clock(tz) {
  let f;
  try { f = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit" }); } catch { return clock("America/New_York"); }
  const p = Object.fromEntries(f.formatToParts(new Date()).map((x) => [x.type, x.value]));
  return { today: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}`, weekday: p.weekday };
}

export function isDue(delivery, { time, weekday }) {
  if (delivery.time !== time) return false;
  if (delivery.frequency === "daily") return true;
  return (delivery.days || []).includes(weekday);
}

/** Wait for a run to finish (at most `ms`). */
async function settle(ns, id, ms = 20 * 60_000) {
  const end = Date.now() + ms;
  for (;;) {
    const r = vhDb.run(id, ns);
    if (!r || !["queued", "running"].includes(r.status) || Date.now() > end) return r;
    await sleep(2000);
  }
}

/** One product's scheduled delivery (already claimed for `day`). */
export async function deliverScheduled(ns, key, day) {
  const cfg = configOf(ns);
  try {
    const last = vhDb.lastDone(ns, key);
    const stale = !last || Date.now() - Date.parse(last.finishedAt || last.createdAt) > cfg.delivery.refreshDays * 864e5;
    let runId = last?.id || null;
    if (stale) {
      const r = await startResearch(ns, key, { kind: last ? "incremental" : "full" });
      const done = await settle(ns, r.id);
      runId = done?.id || runId;
      if (done?.status !== "done" && !last) throw new Error(done?.error || "Research didn’t finish in time.");
    }
    const out = await inWorkspace(ns, () => deliverReport(ns, key, { source: "schedule" }));
    vhDb.setDelivery(ns, key, day, { status: out.waitingApproval ? "awaiting_approval" : out.posted ? "posted" : "failed", runId, draftId: out.draftId, error: out.error || null });
  } catch (e) {
    vhDb.setDelivery(ns, key, day, { status: "failed", error: e.message });
    console.error(`[viral delivery ${ns}]`, e.message);
  }
}

async function tick() {
  for (const { ns, doc } of vhDb.configs()) {
    if (doc.status !== "active") continue;
    const ws = workspace(ns);
    if (!ws.done || !ws.guildId || !botReady(ns)) continue; // no working bot: wait rather than fail
    const cfg = configOf(ns);
    const c = clock(cfg.delivery.timezone || cfgOf(ns, ws.guildId).timezone || "America/New_York");
    if (!isDue(cfg.delivery, c)) continue;
    for (const p of cfg.products.filter((x) => x.approved)) {
      if (!vhDb.claimDelivery(ns, p.key, c.today)) continue; // already done today (or another instance has it)
      deliverScheduled(ns, p.key, c.today).catch((e) => console.error("[viral delivery]", e));
    }
  }
}

export function startViralSchedule() {
  setInterval(() => tick().catch((e) => console.error("[viral schedule]", e)), 30_000).unref();
}
export const _tick = tick;
