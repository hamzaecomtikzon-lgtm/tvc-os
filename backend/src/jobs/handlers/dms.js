/*
 * Jobs on creators' DM threads: reply, link a TikTok handle, resolve, mark read and welcome.
 */
import { store } from "../../store.js";
import { discord, dmRefusal } from "../../discord.js";
import { ownBotOrThrow } from "../../brandBots.js";
import { fail, now, ownGuild } from "../shared.js";

export const DM_HANDLERS = {
  /** Reply to a creator's DM: always from the workspace's own bot, never the shared one. */
  dm: (ns, payload) => replyDm(ns, payload, ownBotOrThrow(ns)),

  /** Link (or unlink) a member's TikTok handle by hand: fixes a wrong answer, or links someone who skipped it. */
  async dm_link(ns, { userId, tiktok }) {
    const g = ownGuild(ns);
    const t = /^\d+$/.test(userId || "") && store.get(ns, "dms/" + userId);
    if (!t || t.guild !== g.guildId) throw fail("Unknown conversation.", 404);
    const h = String(tiktok || "").trim().replace(/^@/, "").replace(/^.*tiktok\.com\/@/i, "").replace(/[/?#].*$/, "").toLowerCase();
    if (h && !/^[a-z0-9._]{2,24}$/.test(h)) throw fail("That isn’t a TikTok handle. Use letters, numbers, dots and underscores, like @mia.beauty.");
    const taken = h && store.list(ns, "dms", (x) => x.guild === g.guildId && x.tiktok === h && x.userId !== userId)[0];
    if (taken) throw fail(`@${h} is already linked to ${taken.name}. Unlink it there first.`, 409, "taken");
    store.set(ns, "dms/" + userId, { ...t, tiktok: h, linkedBy: "team" });
    return { tiktok: h };
  },

  /** Mark a conversation resolved (no reply needed) or reopen it. */
  async dm_status(ns, { userId, status }) {
    const g = ownGuild(ns);
    const t = /^\d+$/.test(userId || "") && store.get(ns, "dms/" + userId);
    if (!t || t.guild !== g.guildId) throw fail("Unknown conversation.", 404);
    if (!["done", "needs"].includes(status)) throw fail("Unknown status.");
    if (t.status === "progress" || t.status === "closed") throw fail("This member is still onboarding.");
    store.set(ns, "dms/" + userId, { ...t, status, unread: false });
  },

  /** Welcome every member who joined before the bot was listening (at most 100 per run). */
  async welcome_all(ns) {
    const g = ownGuild(ns);
    const { startOnboarding } = await import("../../bot.js");
    const todo = (store.get(ns, "members/" + g.guildId)?.list || []).filter((m) => !m.bot && !m.left && !store.get(ns, "dms/" + m.id)).slice(0, 100);
    let sent = 0, failed = 0;
    for (const m of todo) {
      await startOnboarding(ns, g, m);
      if (store.get(ns, "dms/" + m.id)?.status === "closed") failed++;
      else sent++;
      await new Promise((r) => setTimeout(r, 1200)); // stay well under Discord's DM rate limits
    }
    return { sent, failed, left: Math.max(0, (store.get(ns, "members/" + g.guildId)?.list || []).filter((m) => !m.bot && !m.left && !store.get(ns, "dms/" + m.id)).length) };
  },

  async dm_read(ns, { userId }) {
    const t = /^\d+$/.test(userId || "") && store.get(ns, "dms/" + userId);
    if (t?.unread) store.set(ns, "dms/" + userId, { ...t, unread: false });
  },

  /** Welcome a member by DM now (used for people who joined before the bot was listening). */
  async welcome(ns, { userId }) {
    const g = ownGuild(ns);
    const m = store.get(ns, "members/" + g.guildId)?.list.find((x) => x.id === userId && !x.bot);
    if (!m) throw fail("Unknown member.", 404);
    const { startOnboarding } = await import("../../bot.js");
    await startOnboarding(ns, g, m);
    const t = store.get(ns, "dms/" + userId);
    if (t?.status === "closed") throw fail(t.error || "The DM couldn’t be delivered.", 409, "dm_failed");
  },
};

/** Reply on a member's DM thread (dms/<userId>), as `bot`: the workspace's bot by default, or the client the caller passes. */
export async function replyDm(ns, { userId, text }, bot = discord) {
  const g = ownGuild(ns);
  text = String(text || "").trim().slice(0, 1900);
  const t = /^\d+$/.test(userId || "") && store.get(ns, "dms/" + userId);
  if (!t || t.guild !== g.guildId) throw fail("Unknown conversation.", 404);
  if (!text) throw fail("Write a message first.");
  try {
    const sent = await bot.dm(userId, text);
    store.set(ns, "dms/" + userId, {
      ...t, channelId: sent.channelId, msgs: [...t.msgs, { from: "bot", text, at: now(), by: "team" }],
      status: t.status === "needs" || t.status === "closed" ? "done" : t.status, unread: false, error: null, updatedAt: now(),
    });
  } catch (e) {
    throw fail(dmRefusal(e, t.name) || e.message, 409, "dm_failed");
  }
}
