/*
 * Each brand's own Discord bot. Without one, a workspace talks through the shared brand bot
 * (DISCORD_BOT_TOKEN), so every brand's creators get DMs from the same app. A brand that connects its
 * own app (Settings → Bot) gets DMs, posts, roles and replies from that app instead: its name and
 * picture, in its own DM thread.
 *
 * Discord has no API to create applications, so the brand makes one in the Developer Portal and pastes
 * its bot token here. The token is checked with Discord, kept encrypted on the server and never sent
 * back to the browser. Each connected bot has its own live connection (gateway); the shared bot ignores
 * servers whose brand has its own.
 *
 *   GET    /api/bot          the workspace's bot: own or shared, who it is, live status, in the server or not
 *   PUT    /api/bot          { token } connect the brand's own bot (owners and admins)
 *   DELETE /api/bot          go back to the shared bot (the token is deleted)
 */
import { sql, store } from "./store.js";
import { seal, unseal } from "./crmKeys.js";
import { createDiscord, inWorkspace, setBotResolver, sharedDiscord } from "./discord.js";
import { createGateway, gateway as sharedGateway } from "./gateway.js";
import * as audit from "./audit.js";

const fail = (status, message, code = "bad_request", field) => Object.assign(new Error(message), { status, code, field });
const now = () => new Date().toISOString();
const PORTAL = "https://discord.com/developers/applications";

sql.exec(`
  CREATE TABLE IF NOT EXISTS brand_bots (
    ns TEXT PRIMARY KEY, enc TEXT NOT NULL, bot_id TEXT NOT NULL UNIQUE, added_at TEXT NOT NULL
  );
`);
const q = {
  all: sql.prepare("SELECT ns, enc, bot_id FROM brand_bots"),
  byBot: sql.prepare("SELECT ns FROM brand_bots WHERE bot_id = ?"),
  put: sql.prepare("INSERT INTO brand_bots (ns, enc, bot_id, added_at) VALUES (?, ?, ?, ?) ON CONFLICT (ns) DO UPDATE SET enc = excluded.enc, bot_id = excluded.bot_id, added_at = excluded.added_at"),
  del: sql.prepare("DELETE FROM brand_bots WHERE ns = ?"),
};

/** ns → { token, botId, client, gw } for every workspace with its own bot. */
const bots = new Map();
let handler = null; // gateway events go here (bot.js onEvent), set by startBrandBots

function build(ns, token, botId) {
  const client = createDiscord({ getToken: () => token });
  const gw = createGateway(client, { browser: "kreo-brand" });
  return { token, botId, client, gw };
}
function listen(ns, b) {
  if (handler) b.gw.start((type, d) => inWorkspace(ns, () => handler(type, d, ns))).catch((e) => console.error(`[brand bot ${ns}]`, e.message));
}

for (const row of q.all.all()) {
  try { bots.set(row.ns, build(row.ns, unseal(row.enc), row.bot_id)); } catch { /* the server key changed: the brand reconnects */ }
}
// Every `discord` call made as a workspace with its own bot goes out as that bot.
setBotResolver((ns) => (ns && bots.get(ns)?.client) || null);

export const hasOwnBot = (ns) => Boolean(ns && bots.has(ns));
/** The live connection status for this workspace's bot (its own, or the shared one). */
export const botGateway = (ns) => (hasOwnBot(ns) ? bots.get(ns).gw.status : sharedGateway.status);

/** Connect every brand bot (once, at server start). `onEvent(type, data, ns)` gets their events. */
export function startBrandBots(onEvent) {
  handler = onEvent;
  for (const [ns, b] of bots) listen(ns, b);
  if (bots.size) console.log(`Brand bots: ${bots.size} connected`);
}

/**
 * A brand bot can change its own Discord name and picture (the shared one can't: it's every brand's).
 * That is what creators see in their DM list. Returns a warning when Discord refused, or null.
 */
export async function applyOwnProfile(ns, { name, avatar }) {
  const b = bots.get(ns);
  if (!b) return null;
  const username = String(name || "").trim().slice(0, 32);
  const body = {
    ...(username.length >= 2 ? { username } : {}),
    ...(avatar?.startsWith("data:image/") ? { avatar } : {}),
  };
  if (!Object.keys(body).length) return null;
  try {
    await b.client.call("PATCH", "/users/@me", body);
    b.client.reset();
    if (username.length >= 2) store.update(ns, "integrations/bot", { name: username });
    return null;
  } catch (e) {
    // Discord limits how often a bot may rename itself (about twice an hour).
    return e.status === 429 || /too many|rate/i.test(e.message) ? "Discord only lets a bot change its own name a couple of times an hour. The new name applies in the server now; try again later for DMs."
      : "Couldn’t update the bot’s Discord profile: " + e.message;
  }
}

/* ---------------------------------------------------------------- route */

async function view(ns) {
  const gid = store.get(ns, "workspace/main")?.guildId || "";
  const b = bots.get(ns);
  const s = await sharedDiscord.info();
  const shared = s.configured ? { name: s.bot.name, avatar: s.bot.avatar } : null;
  if (!b) return { own: false, shared, portal: PORTAL };
  const info = await b.client.info();
  let inGuild = null;
  if (gid && info.configured) {
    try { await b.client.call("GET", `/guilds/${gid}`); inGuild = true; } catch (e) { inGuild = e.status === 403 || e.status === 404 ? false : null; }
  }
  return {
    own: true,
    shared,
    bot: info.configured ? info.bot : null,
    error: info.configured ? null : info.error || "Discord didn’t accept the saved token. Connect the bot again.",
    inviteUrl: info.inviteUrl ? info.inviteUrl + (gid ? `&guild_id=${gid}&disable_guild_select=true` : "") : null,
    gateway: b.gw.status,
    guildId: gid,
    inGuild,
    portal: PORTAL,
    meta: store.get(ns, "integrations/bot") || null,
  };
}

export async function botRoute({ m, user, readJson }) {
  const ns = user.workspace;
  const admin = user.role === "Owner" || user.role === "Admin";
  const needAdmin = () => { if (!admin) throw fail(403, "Only the workspace owner or an admin can change the bot.", "forbidden"); };

  if (m === "GET") return view(ns);

  if (m === "PUT") {
    needAdmin();
    const body = await readJson();
    const token = String(body?.token || "").trim().replace(/^Bot\s+/i, "");
    if (token.length < 50 || token.length > 120 || /\s/.test(token) || token.split(".").length !== 3) {
      throw fail(400, "That doesn’t look like a bot token. In the Developer Portal open your app → Bot → Reset Token, then copy the whole token.", "bad_token", "token");
    }
    const probe = createDiscord({ getToken: () => token });
    const info = await probe.info();
    if (!info.configured) throw fail(400, "Discord didn’t accept that token. Reset it in the Developer Portal (your app → Bot → Reset Token) and paste the new one.", "bad_token", "token");
    const botId = info.bot.id;
    const shared = await sharedDiscord.info();
    if (shared.configured && shared.bot.id === botId) throw fail(400, "That’s the shared KREO bot. Create a new application for your brand in the Developer Portal and use its token.", "shared_bot", "token");
    const taken = q.byBot.get(botId);
    if (taken && taken.ns !== ns) throw fail(409, "This bot is already connected to another KREO workspace. Each brand needs its own Discord application.", "bot_taken", "token");
    let intents = { members: false, content: false };
    try { intents = await probe.intents(); } catch { /* checked again when it connects */ }

    bots.get(ns)?.gw.stop();
    q.put.run(ns, seal(token), botId, now());
    const b = build(ns, token, botId);
    bots.set(ns, b);
    listen(ns, b);
    store.set(ns, "integrations/bot", { own: true, botId, name: info.bot.name, avatar: info.bot.avatar, addedAt: now(), by: user.name });
    audit.log(ns, audit.actorOf(user), { category: "bot", action: "bot.own_connect", label: info.bot.name, summary: `Connected the brand’s own bot ${info.bot.name}. DMs and posts now come from it.` });
    return { ...(await view(ns)), intents };
  }

  if (m === "DELETE") {
    needAdmin();
    const b = bots.get(ns);
    if (!b) return view(ns);
    b.gw.stop();
    bots.delete(ns);
    q.del.run(ns);
    const name = store.get(ns, "integrations/bot")?.name || "its own bot";
    store.remove(ns, "integrations/bot");
    audit.log(ns, audit.actorOf(user), { category: "bot", action: "bot.own_disconnect", label: name, summary: `Disconnected ${name}. The workspace uses the shared bot again.` });
    return view(ns);
  }
  throw fail(405, "Method not allowed.");
}
