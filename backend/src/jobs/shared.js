/*
 * Helpers every job module shares: the account's settings, the server it chose,
 * notes to the moderators and posting a draft's messages to a channel.
 */
import { store } from "../store.js";
import { discord } from "../discord.js";
import { ymd } from "../dates.js";

export const now = () => new Date().toISOString();
export const fail = (message, status = 400, code = "bad_request") => Object.assign(new Error(message), { status, code });
export const ID_RE = /^[A-Za-z0-9]+$/;

export const workspace = (ns) => store.get(ns, "workspace/main") || {};
export const cfgOf = (ns, gid) => store.get(ns, "config/" + gid) || {};
/**
 * The name creators see for the workspace’s own bot, from Discord: its name in the server (nickname or profile, as
 * last synced), else its Discord profile name. The name saved in the app settings only fills in when neither is known.
 */
export const botNameOf = (ns, gid) => store.get(ns, "discord/" + gid)?.botName || store.get(ns, "integrations/bot")?.name || cfgOf(ns, gid).botName || "Bot";
export const autosOf = (ns, gid) => store.get(ns, "automations/" + gid)?.items || {};
export const obOf = (ns, gid) => ({
  welcome: "Hey {first_name}, welcome to {server}! 👋 A few quick questions so we can set you up.",
  questions: ["What’s your TikTok handle?", "What kind of content do you usually make?", "How many videos can you post a week?", "What’s the best way for our team to reach you? (WhatsApp or email)"],
  done: "Thanks, that’s everything. You’re all set! 🚀",
  notifyDone: true,
  doneRole: "",
  ...(store.get(ns, "onboarding/" + gid) || {}),
});

/** Post a note in the moderators' channel. Never throws: a missing mod channel must not break the work. */
export async function tellMods(ns, gid, text, opts) {
  const mod = cfgOf(ns, gid).modChannel;
  if (!mod) return null;
  try {
    return await discord.send(mod, text, opts);
  } catch {
    return null;
  }
}

/** The server this account chose in setup. Jobs only ever act on this one. */
export function ownGuild(ns) {
  const gid = workspace(ns).guildId;
  const g = gid && store.get(ns, "discord/" + gid);
  if (!g) throw fail("Pick your Discord server first.", 409, "no_guild");
  return g;
}

/** True when another account already uses this server. */
export function claimedByOther(ns, guildId) {
  return store.workspaces().some((w) => w.ns !== ns && w.ws.guildId === guildId);
}

export async function refreshGuild(ns, guildId, withMembers) {
  const g = await discord.guild(guildId);
  store.set(ns, "discord/" + guildId, g);
  if (withMembers) {
    const list = await discord.members(guildId, g.roleNames);
    const prev = store.get(ns, "members/" + guildId);
    // Keep people who left (their history still counts), and note when listing isn't allowed.
    const gone = (prev?.list || []).filter((m) => m.left || (list && !list.some((x) => x.id === m.id))).map((m) => ({ ...m, left: m.left || ymd(new Date()) }));
    store.set(ns, "members/" + guildId, { guild: guildId, list: list ? [...list, ...gone.filter((m) => !list.some((x) => x.id === m.id))] : prev?.list || [], allowed: !!list, syncedAt: now() });
    // Earlier versions filled analytics with sample activity; only what the bot counted itself stays.
    for (const d of store.list(ns, "activity", (x) => x.guild === guildId && !x.live)) store.remove(ns, "activity/" + d.id);
    for (const d of store.list(ns, "onboarding_responses")) store.remove(ns, "onboarding_responses/" + d.id);
  }
  return g;
}

/** Text for the mods' channel: user mentions shown as text so nobody is pinged by a review. */
export const quietText = (t) => String(t || "").replace(/<@[!&]?\w+>/g, "@member").replace(/@(here|everyone)/g, "@\u200b$1");

/** Post a draft's messages to a channel, uploading its generated card images. Returns the last message. */
export async function sendMessages(channelId, messages, { quiet } = {}) {
  let last = null;
  for (const m of messages) {
    // Generated PNG cards are uploaded; preview-only SVG cards (data: URLs) stay in the app.
    const files = (m.images || []).map((u) => /^\/api\/media\/([A-Za-z0-9_-]+)\.png$/.exec(u)).filter(Boolean)
      .map((x, i) => ({ name: `card-${i + 1}.png`, data: store.media(x[1])?.data })).filter((f) => f.data);
    // Tests go to the mods: @here/@everyone are defused there.
    const text = quiet ? quietText(m.text) : m.text || "";
    if (files.length && text.length <= 2000) last = (await discord.sendFiles(channelId, files, text)) || last;
    else {
      if (text.trim()) last = (await discord.send(channelId, text)) || last;
      if (files.length) last = (await discord.sendFiles(channelId, files)) || last;
    }
  }
  return last;
}

const draftText = (d) => (d.messages?.length ? d.messages.map((m) => m.text).join("\n\n") : d.text || "");
