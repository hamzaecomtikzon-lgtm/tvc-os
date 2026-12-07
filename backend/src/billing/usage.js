/*
 * Usage per brand. Most numbers are counted from data KREO already has (members, DMs, posts, team),
 * so nothing new is written on those paths. Only events KREO doesn't otherwise keep (AI generations,
 * outreach sends) are counted here with bump(). Monthly figures are for the current UTC month.
 */
import { sql } from "./db.js";
import { store } from "../store.js";
import { auth } from "../auth.js";

export const period = (d = new Date()) => d.toISOString().slice(0, 7);
const q = {
  bump: sql.prepare("INSERT INTO billing_usage (ns, period, metric, count) VALUES (?, ?, ?, ?) ON CONFLICT (ns, period, metric) DO UPDATE SET count = count + excluded.count"),
  get: sql.prepare("SELECT metric, count FROM billing_usage WHERE ns = ? AND period = ?"),
};

/** Count `n` more of a monthly metric for this brand. Never throws: usage must not break the feature it counts. */
export function bump(ns, metric, n = 1) {
  if (!ns) return;
  try { q.bump.run(ns, period(), metric, n); } catch (e) { console.error("[billing usage]", e.message); }
}

/** Every metric for this brand, now: `{ discordServers, managedCreators, teamMembers, outreachPerMonth, ... }`. */
export function usageOf(ns) {
  const month = period();
  const inMonth = (iso) => typeof iso === "string" && iso.slice(0, 7) === month;
  const counted = Object.fromEntries(q.get.all(ns, month).map((r) => [r.metric, r.count]));
  const gid = store.get(ns, "workspace/main")?.guildId;
  const members = gid ? store.get(ns, "members/" + gid)?.list || [] : [];
  let team = 1;
  try { const t = auth.team(ns); team = t.members.length + t.invites.length; } catch { /* keep 1 */ }
  return {
    discordServers: gid ? 1 : 0,
    managedCreators: members.filter((m) => !m.bot && !m.left).length,
    teamMembers: team,
    outreachPerMonth: counted.outreachPerMonth || 0,
    aiMessagesPerMonth: counted.aiMessagesPerMonth || 0,
    automatedConversationsPerMonth: store.list(ns, "dms", (d) => inMonth(d.startedAt)).length,
    postsPerMonth: store.list(ns, "drafts", (d) => d.status === "posted" && inMonth(d.postedAt)).length,
  };
}
