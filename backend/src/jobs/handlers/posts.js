/*
 * Jobs that build, post, reject and test drafts, and the tier and sample previews.
 */
import { store } from "../../store.js";
import { discord } from "../../discord.js";
import { AUTO_NAMES, BUILD } from "../../drafts.js";
import { crmFor, crmSource, shopFor } from "../../crm.js";
import * as tiers from "../../tiers.js";
import * as samples from "../../samples.js";
import { ID_RE, autosOf, cfgOf, fail, now, ownGuild, sendMessages, tellMods, workspace } from "../shared.js";
import { announceDraft } from "../review.js";

const POSTED_REACTIONS = ["🔥", "🤍", "🚀", "📈"];

export const POST_HANDLERS = {
  /**
   * Build a draft. `automation` is a built-in key, or `custom` is the id of a custom automation.
   * `test` sends it to the moderators' channel instead of its own.
   */
  async draft(ns, { automation, custom, test, replaces, source, videoId, rank }) {
    rank = Number.isInteger(rank) && rank >= 1 && rank <= 10 ? rank : null;
    const g = ownGuild(ns);
    const cfg = cfgOf(ns, g.guildId);
    let name, messages, channel, auto, extra = {};
    if (automation === "tiers") {
      const shop = await shopFor(ns, workspace(ns).shopId);
      if (!shop) throw fail("No shop found in your CRM.");
      const p = await tiers.plan(ns, g, autosOf(ns, g.guildId).tiers, { crm: crmFor(ns), shop });
      if (!p.changes.length) return { draftId: null, nothing: p.rows.length ? `All ${p.rows.length} linked creators are already in the right tier.` : "No creators are linked yet. Creators are linked when they give their TikTok handle in the onboarding DM." };
      const t = tiers.draftFor(p, g, shop);
      [name, messages, channel, auto] = [AUTO_NAMES.tiers, t.messages, t.channel, "tiers"];
      extra = { summary: t.summary, action: t.action };
      if (test) test = false; // role changes are never "tested" into the mods' channel; the review there shows them
    } else if (automation === "samples") {
      const shop = await shopFor(ns, workspace(ns).shopId);
      if (!shop) throw fail("No shop found in your CRM.");
      const p = await samples.plan(ns, g, autosOf(ns, g.guildId).samples, { crm: crmFor(ns), shop });
      if (!p.nudges.length) {
        return { draftId: null, nothing: p.pending
          ? `No one to nudge right now. ${p.pending} sample${p.pending === 1 ? " is" : "s are"} waiting on a video${p.unlinked ? `. ${p.unlinked} creator${p.unlinked === 1 ? " is" : "s are"} due a nudge but not linked to a Discord member yet` : ", and they were nudged already or arrived too recently"}.`
          : "Every delivered sample has a video. Nothing to follow up on." };
      }
      const t = samples.draftFor(p);
      [name, messages, channel, auto] = [AUTO_NAMES.samples, t.messages, "dm", "samples"];
      extra = { summary: t.summary, action: t.action };
      if (test) test = false;
    } else if (custom) {
      const c = ID_RE.test(custom) && store.get(ns, "custom/" + custom);
      if (!c) throw fail("Unknown automation.", 404);
      const ping = c.channel === "dm" || !c.mention || c.mention === "none" ? "" : c.mention + " ";
      const text = String(c.text || "").replace(/^@(here|everyone)\s*/i, "");
      [name, messages, channel, auto] = [c.name, [{ text: ping + text }], c.channel, "custom:" + custom];
    } else {
      if (!BUILD[automation]) throw fail("This automation can’t build drafts yet.");
      const s = autosOf(ns, g.guildId)[automation] || {};
      const shop = await shopFor(ns, workspace(ns).shopId);
      if (!shop) throw fail("No shop found in your CRM.");
      [name, messages, channel, auto] = [AUTO_NAMES[automation], await BUILD[automation](shop, s, { videoId, ns, tz: cfg.timezone, rank, crm: crmFor(ns) }), s.channel, automation];
    }
    const target = test ? cfg.modChannel : channel;
    const id = store.add(ns, "drafts", {
      guild: g.guildId, automation: auto, name,
      channel: target || "", channelName: target === "dm" ? "Direct message" : g.channels.find((c) => c.id === target)?.name || "",
      test: !!test, source: source || (test ? "test" : "schedule"), replaces: ID_RE.test(replaces || "") ? replaces : null,
      messages, text: messages.map((m) => m.text).join("\n\n"), ...extra,
      status: "pending", createdAt: now(), history: [{ at: now(), what: "Draft built" }],
    });
    if (ID_RE.test(replaces || "") && store.get(ns, "drafts/" + replaces)?.status === "pending") store.update(ns, "drafts/" + replaces, { status: "replaced" });
    if (!test) await announceDraft(ns, g, id);
    return { draftId: id };
  },

  async post(ns, { draftId, by }) {
    if (!ID_RE.test(draftId || "")) throw fail("Unknown draft.");
    const path = "drafts/" + draftId;
    const d = store.get(ns, path);
    if (!d) throw fail("Unknown draft.", 404);
    if (d.status !== "pending") return { posted: d.status === "posted" };
    const g = ownGuild(ns);
    const hist = (what) => [...(d.history || []), { at: now(), what }];
    const back = (error) => {
      store.update(ns, path, { status: "pending", error, history: hist("Post failed") });
      return { posted: false, error };
    };
    const messages = d.messages?.length ? d.messages : [{ text: d.text }];
    const who = String(by || "You").slice(0, 80);
    store.update(ns, path, { status: "posting" });

    if (d.action?.type === "nudges") {
      const r = await samples.apply(ns, g, d.action, d.action.templates.map((_, i) => d.messages?.[i]?.text));
      if (!r.sent) return back(r.failed ? "None of the DMs could be delivered. These creators may have closed their DMs." : "Nobody to DM.");
      const did = `Sent ${r.sent} sample follow-up${r.sent === 1 ? "" : "s"} by DM${r.failed ? `, ${r.failed} couldn’t be delivered` : ""}`;
      store.update(ns, path, { status: "posted", error: null, by: who, postedAt: now(), history: hist(did) });
      if (d.modMessageId) await tellMods(ns, g.guildId, `✅ Approved by ${who}. ${did}.`, { replyTo: d.modMessageId });
      return { posted: true, sent: r.sent, failed: r.failed };
    }

    if (d.action?.type === "tiers") {
      let r;
      try {
        r = await tiers.apply(ns, g, d.action);
      } catch (e) {
        return back(e.message);
      }
      const did = `Moved ${r.moved} creator${r.moved === 1 ? "" : "s"} to their new tier${r.failed ? `, ${r.failed} failed` : ""}`;
      let messageUrl = null, note = "";
      const ch = d.channel && d.messages?.length && g.channels.find((c) => c.id === d.channel);
      if (ch) {
        try {
          const last = await sendMessages(ch.id, d.messages);
          messageUrl = last ? `https://discord.com/channels/${g.guildId}/${ch.id}/${last.id}` : null;
          note = `; announced in #${ch.name}`;
        } catch (e) {
          note = `; the announcement couldn’t be posted in #${ch.name}`;
        }
      }
      store.update(ns, path, { status: "posted", error: r.failed ? r.errors.join("\n") : null, by: who, postedAt: now(), messageUrl, history: hist(did + note) });
      if (d.modMessageId) await tellMods(ns, g.guildId, `✅ Applied by ${who}. ${did}${note}.${r.failed ? "\n" + r.errors.slice(0, 5).join("\n") : ""}`, { replyTo: d.modMessageId });
      return { posted: true, moved: r.moved, failed: r.failed };
    }

    if (d.channel === "dm") {
      // One DM per member the bot already has a thread with; {first_name} is filled per person.
      const threads = store.list(ns, "dms", (t) => t.guild === g.guildId && t.status !== "closed");
      if (!threads.length) return back("No creators to DM yet. The bot can DM members once they’ve been welcomed.");
      let sent = 0;
      for (const { id, ...t } of threads) {
        const text = messages.map((m) => m.text).join("\n\n").replace(/\{(first_name|name)\}/g, t.name.split(/\s+/)[0]);
        try {
          await discord.dm(id, text);
          store.set(ns, "dms/" + id, { ...t, msgs: [...t.msgs, { from: "bot", text, at: now() }], updatedAt: now() });
          sent++;
        } catch { /* this member closed their DMs */ }
      }
      if (!sent) return back("None of the DMs could be delivered.");
      store.update(ns, path, { status: "posted", error: null, by: who, postedAt: now(), history: hist(`Sent to ${sent} creator${sent === 1 ? "" : "s"} by DM`) });
    } else {
      const ch = g.channels.find((c) => c.id === d.channel);
      if (!ch) return back("This draft has no channel in your server. Pick one in Automations, then build it again.");
      try {
        const last = await sendMessages(ch.id, messages);
        if (last && !d.test) await discord.react(ch.id, last.id, POSTED_REACTIONS);
        store.update(ns, path, {
          status: "posted", error: null, by: who, postedAt: now(),
          messageUrl: last ? `https://discord.com/channels/${g.guildId}/${ch.id}/${last.id}` : null,
          history: hist(`Posted to #${ch.name}`),
        });
      } catch (e) {
        return back(e.status === 403 ? `The bot can’t post in #${ch.name}. Give it View Channel and Send Messages there, then try again.` : e.message);
      }
    }
    if (d.modMessageId) await tellMods(ns, g.guildId, `✅ Posted by ${who}.`, { replyTo: d.modMessageId });
    return { posted: true };
  },

  async reject(ns, { draftId, by }) {
    if (!ID_RE.test(draftId || "")) throw fail("Unknown draft.");
    const d = store.get(ns, "drafts/" + draftId);
    if (!d || d.status !== "pending") return;
    const who = String(by || "You").slice(0, 80);
    store.update(ns, "drafts/" + draftId, { status: "rejected", by: who, history: [...(d.history || []), { at: now(), what: "Rejected" }] });
    if (d.modMessageId) await tellMods(ns, d.guild, `❌ Rejected by ${who}.`, { replyTo: d.modMessageId });
  },

  /** Show a draft to the moderators without posting it anywhere else. */
  async test(ns, { draftId }) {
    const g = ownGuild(ns);
    const d = ID_RE.test(draftId || "") && store.get(ns, "drafts/" + draftId);
    if (!d) throw fail("Unknown draft.", 404);
    if (!cfgOf(ns, g.guildId).modChannel) throw fail("Pick an approvals channel in Settings → Channels first.", 409, "no_mod_channel");
    const mod = cfgOf(ns, g.guildId).modChannel;
    try {
      await discord.send(mod, `🧪 **Test: ${d.name}**. This is exactly what the channel will get:`);
      await sendMessages(mod, d.messages?.length ? d.messages : [{ text: d.text }], { quiet: true });
    } catch (e) {
      throw fail(e.status === 403 ? "The bot can’t post in your approvals channel. Give it View Channel, Send Messages and Attach Files there." : e.message, 403, "missing_permission");
    }
  },

  /** Creator tiers with the given (unsaved) settings: who's in each tier and who would move. Changes nothing. */
  async tiers_preview(ns, { settings }) {
    const g = ownGuild(ns);
    const shop = await shopFor(ns, workspace(ns).shopId);
    if (!shop) throw fail("No shop found in your CRM.");
    const p = await tiers.plan(ns, g, settings || autosOf(ns, g.guildId).tiers, { crm: crmFor(ns), shop });
    const count = Object.fromEntries(p.settings.tiers.map((t) => [t.id, 0]));
    for (const r of p.rows) if (r.target) count[r.target]++;
    const fresh = await discord.guild(g.guildId).catch(() => g);
    return {
      from: p.from, to: p.to, linked: p.rows.length, unlinked: p.unlinked, count,
      changes: p.changes.slice(0, 50), near: p.near, source: crmSource(ns),
      canManageRoles: fresh.canManageRoles ?? null, state: store.get(ns, "tierstate/" + g.guildId),
    };
  },

  /** Sample follow-ups with the given (unsaved) settings: who would be nudged now, and how earlier nudges did. */
  async samples_preview(ns, { settings }) {
    const g = ownGuild(ns);
    const shop = await shopFor(ns, workspace(ns).shopId);
    if (!shop) throw fail("No shop found in your CRM.");
    const p = await samples.plan(ns, g, settings || autosOf(ns, g.guildId).samples, { crm: crmFor(ns), shop });
    const first = p.nudges.find((c) => c.n === 1), second = p.nudges.find((c) => c.n === 2);
    return {
      pending: p.pending, unlinked: p.unlinked, nudges: p.nudges.slice(0, 50), total: p.nudges.length, stats: p.stats, source: crmSource(ns),
      examples: { first: first ? samples.fill(p.settings.text, first) : null, second: second ? samples.fill(p.settings.text2, second) : null },
    };
  },
};
