/* ---------- approving in the moderators' channel, now or spaced out ---------- */
import { store } from "../store.js";
import * as audit from "../audit.js";
import { now, tellMods } from "./shared.js";
import { startJob } from "./run.js";

const GAP_MAX = 12 * 60; // minutes

/** Pending drafts the mods were shown in Discord, oldest first. */
export const reviewable = (ns, gid) => store.list(ns, "drafts", (x) => x.guild === gid && x.status === "pending" && !x.test && x.modMessageId)
  .sort((a, b) => (a.createdAt || "").localeCompare(b.createdAt || ""));

/**
 * Approve drafts from Discord. With `gap` (minutes) the first posts now and each next one that
 * many minutes later. While earlier approvals are still waiting their turn, new ones join the end of
 * that line (same gap), so "approve these too" keeps the spacing. Returns the plan: [{ draft, at }].
 */
export async function approveDrafts(ns, gid, drafts, { by, gap = 0 }) {
  const t0 = Date.now();
  const waiting = reviewable(ns, gid).filter((x) => x.postAt && Date.parse(x.postAt) > t0).sort((a, b) => a.postAt.localeCompare(b.postAt));
  const last = waiting[waiting.length - 1];
  const step = Math.min(GAP_MAX, Math.max(0, Math.round(gap || (last ? last.gap || 0 : 0)))) * 60_000;
  let next = last ? Date.parse(last.postAt) + step : t0;
  const plan = [];
  for (const d of drafts) {
    if (step && next > t0 + 1000) {
      store.update(ns, "drafts/" + d.id, { postAt: new Date(next).toISOString(), gap: step / 60_000, approvedBy: by, history: [...(d.history || []), { at: now(), what: `Approved by ${by}, posting at ${new Date(next).toISOString()}` }] });
      plan.push({ draft: d, at: next });
    } else plan.push({ draft: d, at: 0 });
    next += step;
  }
  // The ones due now go out one after another, in order.
  for (const p of plan) if (!p.at) p.result = await startJob(ns, "post", { draftId: p.draft.id, by }, audit.discordActor(by.replace(/ \(in Discord\)$/, ""))).done;
  return plan;
}

/** Post approved drafts whose turn has come. Called by the scheduler. */
export async function postDue(ns, gid) {
  const t = Date.now();
  for (const d of reviewable(ns, gid).filter((x) => x.postAt && Date.parse(x.postAt) <= t)) {
    store.update(ns, "drafts/" + d.id, { postAt: null });
    const by = d.approvedBy || "a moderator (in Discord)";
    const r = await startJob(ns, "post", { draftId: d.id, by }, audit.discordActor(by.replace(/ \(in Discord\)$/, ""))).done;
    const err = r.status === "failed" ? r.error : r.result?.posted === false ? r.result.error : null;
    if (err) await tellMods(ns, gid, `⚠️ **${d.name}** was approved but couldn’t be posted: ${err}`, { replyTo: d.modMessageId });
  }
}
