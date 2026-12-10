/*
 * Customer-owned Discord bots: every workspace connects its own bot app, and every customer-facing Discord
 * call it makes (DMs, inbox replies, welcome and onboarding, reminders, scheduled posts, roles, server sync)
 * goes out as that bot. There is no shared fallback: a workspace without a working bot can't send anything
 * on Discord (see NO_BOT in discord.js). The official KREO bot (kreo.js) is separate and never touched here.
 *
 * The bot token is the only thing a customer enters. KREO checks it with Discord, reads the bot's id,
 * application id, name and picture, and builds the "add to server" link. Tokens are encrypted at rest with
 * KREO_SECRET_KEY (crmKeys.js), stored against the workspace, and never returned, logged or audited.
 * A bot belongs to one workspace only (UNIQUE bot_id). Each bot has its own gateway connection; all are
 * restored from the database when the backend starts.
 *
 *   GET    /api/bot                 the workspace's bot: who it is, status, server, intents (any member)
 *   PUT    /api/bot  { token }      connect or replace the bot (owners and admins)
 *   DELETE /api/bot                 disconnect it: token deleted, connection closed (owners and admins)
 *   GET    /api/admin/bots          every workspace's bot status (KREO platform admins)
 *   PUT    /api/admin/bots/<ns>     { token } connect or replace a workspace's bot (platform admins)
 *   DELETE /api/admin/bots/<ns>     disconnect a workspace's bot (platform admins)
 */
import { createHash } from "node:crypto";
import { sql, store } from "./store.js";
import { seal, unseal } from "./crmKeys.js";
import { createDiscord, inWorkspace, NO_BOT, setBotResolver, sharedDiscord } from "./discord.js";
import { createGateway } from "./gateway.js";
import { isPlatformAdmin, kreo } from "./kreo.js";
import * as audit from "./audit.js";

const fail = (status, message, code = "bad_request", field) => Object.assign(new Error(message), { status, code, field });
const now = () => new Date().toISOString();
const PORTAL = "https://discord.com/developers/applications";

sql.exec(`
  CREATE TABLE IF NOT EXISTS brand_bots (
    ns TEXT PRIMARY KEY, enc TEXT NOT NULL, bot_id TEXT NOT NULL UNIQUE, added_at TEXT NOT NULL
  );
`);
for (const col of ["managed INTEGER NOT NULL DEFAULT 0", "app_id TEXT", "name TEXT", "avatar TEXT", "status TEXT NOT NULL DEFAULT 'connected'", "error TEXT", "guild_id TEXT", "updated_at TEXT"]) {
  try { sql.exec("ALTER TABLE brand_bots ADD COLUMN " + col); } catch { /* already there */ }
}
const q = {
  all: sql.prepare("SELECT * FROM brand_bots"),
  byBot: sql.prepare("SELECT ns FROM brand_bots WHERE bot_id = ?"),
  put: sql.prepare(`INSERT INTO brand_bots (ns, enc, bot_id, added_at, app_id, name, avatar, status, error, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'connected', NULL, ?)
    ON CONFLICT (ns) DO UPDATE SET enc = excluded.enc, bot_id = excluded.bot_id, added_at = excluded.added_at, app_id = excluded.app_id, name = excluded.name,
    avatar = excluded.avatar, status = 'connected', error = NULL, managed = 0, updated_at = excluded.updated_at`),
  status: sql.prepare("UPDATE brand_bots SET status = ?, error = ?, updated_at = ? WHERE ns = ?"),
  profile: sql.prepare("UPDATE brand_bots SET name = ?, avatar = ?, updated_at = ? WHERE ns = ?"),
  guild: sql.prepare("UPDATE brand_bots SET guild_id = ? WHERE ns = ?"),
  del: sql.prepare("DELETE FROM brand_bots WHERE ns = ?"),
  brand: sql.prepare("SELECT brand FROM users WHERE id = ? OR workspace_id = ? ORDER BY (id = ?) DESC LIMIT 1"),
};

/** ns → { botId, client, gw, invalid } for every workspace with a connected bot. */
const bots = new Map();
let handler = null; // gateway events go here (bot.js onEvent), set by startBrandBots

const BAD_TOKEN = "Discord no longer accepts this bot’s token (it was reset or the app was deleted). Replace the token in Settings → Bot & server.";
function build(ns, token, botId) {
  const b = { botId, invalid: false };
  // A 401 from Discord means the token is dead: pause this workspace's Discord work until it's replaced.
  b.client = createDiscord({ getToken: () => token, onAuthError: () => markInvalid(ns, b) });
  b.gw = createGateway(b.client, { browser: "kreo-brand" });
  return b;
}
function markInvalid(ns, b) {
  if (b.invalid || bots.get(ns) !== b) return;
  b.invalid = true;
  b.gw.stop();
  q.status.run("invalid", BAD_TOKEN, now(), ns);
  console.warn(`[brand bot ${ns}] token rejected by Discord; paused until it's replaced`);
}
function listen(ns, b) {
  if (handler && !b.invalid) b.gw.start((type, d) => inWorkspace(ns, () => handler(type, d, ns))).catch((e) => console.error(`[brand bot ${ns}]`, e.message));
}

for (const row of q.all.all()) {
  try {
    const b = build(row.ns, unseal(row.enc), row.bot_id);
    b.invalid = row.status === "invalid";
    bots.set(row.ns, b);
  } catch { q.status.run("invalid", "KREO can’t read the saved token (the server key changed). Connect the bot again.", now(), row.ns); }
}
// Every `discord` call made as a workspace goes out as that workspace's bot, and only that one.
setBotResolver((ns) => (ns && bots.get(ns)?.client) || null);

export const hasOwnBot = (ns) => Boolean(ns && bots.has(ns));
/** The workspace's bot can send right now (connected and its token still accepted). Automations pause otherwise. */
export const botReady = (ns) => Boolean(ns && bots.has(ns) && !bots.get(ns).invalid);
/** The workspace's own bot client, or null. */
export const ownDiscord = (ns) => (ns && bots.get(ns)?.client) || null;

/** The bot the inbox sends from: the workspace's own, working bot. Throws NO_BOT (or the token problem) otherwise. */
export function ownBotOrThrow(ns) {
  const b = ns && bots.get(ns);
  if (!b) throw fail(409, NO_BOT, "no_own_bot");
  if (b.invalid) throw fail(409, BAD_TOKEN, "bad_token");
  return b.client;
}
/** The live connection status of this workspace's bot. */
export const botGateway = (ns) => bots.get(ns)?.gw.status || { connected: false, members: false, content: false, error: hasOwnBot(ns) ? null : NO_BOT, since: null };

/** Connect every saved bot (once, at server start). `onEvent(type, data, ns)` gets their events. */
export function startBrandBots(onEvent) {
  handler = onEvent;
  for (const [ns, b] of bots) listen(ns, b);
  if (bots.size) console.log(`Customer bots: ${bots.size} restored`);
}

/** Remember the bot's identity exactly as Discord reports it (id, name, picture), for the app to show. */
function remember(ns, bot) {
  if (!bot?.id) return;
  const meta = store.get(ns, "integrations/bot") || {};
  if (meta.botId === bot.id && meta.name === bot.name && meta.avatar === bot.avatar) return;
  q.profile.run(bot.name, bot.avatar, now(), ns);
  store.set(ns, "integrations/bot", { ...meta, own: true, botId: bot.id, name: bot.name, avatar: bot.avatar, syncedAt: now() });
}

/**
 * Apply a name and picture to the workspace's own bot's Discord profile (what creators see in DMs, and its name in
 * the server). Only this workspace's bot is changed. `avatar`: a new picture as a data URL (anything else keeps the
 * current one); `removeAvatar` clears it. Returns `{ error }` when Discord refused or the bot can't be changed,
 * otherwise `{ bot }` as Discord now reports it. Nothing is stored unless Discord confirmed it.
 */
export async function applyOwnProfile(ns, { name, avatar, removeAvatar = false }) {
  const b = bots.get(ns);
  if (!b) return { error: NO_BOT };
  if (b.invalid) return { error: BAD_TOKEN };
  const username = String(name || "").trim().slice(0, 32);
  b.client.reset(); // compare with Discord as it is now, not a cached copy
  const info = await b.client.info();
  if (!info.configured) return { error: "Couldn’t reach your bot on Discord: " + (info.error || "no answer") };
  const meta = store.get(ns, "integrations/bot") || {};
  const avatarSig = typeof avatar === "string" && avatar.startsWith("data:image/") ? createHash("sha1").update(avatar).digest("hex") : "";
  const rename = username && username !== info.bot.name;
  const bad = rename ? badBotName(username) : null;
  if (bad) return { error: bad };
  // Only send what changed: Discord allows a bot about two renames an hour, so a repeat must not use one up.
  const body = {
    ...(rename ? { username } : {}),
    ...(avatarSig && avatarSig !== meta.avatarSig ? { avatar } : removeAvatar && info.bot.avatar ? { avatar: null } : {}),
  };
  if (!Object.keys(body).length) { remember(ns, info.bot); return { bot: info.bot }; }
  try {
    await b.client.call("PATCH", "/users/@me", body);
  } catch (e) {
    // Discord limits how often a bot may rename itself (about twice an hour).
    return { error: e.status === 429 || /too many|rate/i.test(e.message) ? "Discord only lets a bot change its name a couple of times an hour. Nothing was changed; try again later."
      : "Discord didn’t accept the change: " + e.message };
  }
  b.client.reset();
  const after = await b.client.info();
  const bot = after.configured ? after.bot : { ...info.bot, ...(rename ? { name: username } : {}) };
  remember(ns, bot);
  const m = store.get(ns, "integrations/bot") || {};
  if ("avatar" in body) store.set(ns, "integrations/bot", { ...m, avatarSig: body.avatar ? avatarSig : "" });
  return { bot };
}

/** Discord's rules for a bot's name, in words; null when it's fine. */
function badBotName(name) {
  if (name.length < 2 || name.length > 32) return "Give your bot a name of 2 to 32 characters.";
  if (/discord|clyde/i.test(name)) return "Discord doesn’t allow “Discord” or “Clyde” in a bot’s name.";
  if (/[@#:]|```/.test(name)) return "Bot names can’t contain @, #, : or ```.";
  if (/^(everyone|here)$/i.test(name)) return "Pick a different name; Discord reserves that one.";
  return null;
}

/* ---------------------------------------------------------------- connect / disconnect */

const avatarUrl = (u) => (u.avatar ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=128` : null);
const intentsOf = (flags = 0) => ({ members: Boolean(flags & ((1 << 14) | (1 << 15))), content: Boolean(flags & ((1 << 18) | (1 << 19))) });

/** Check a token with Discord and read who it is. Throws a clear error for anything that isn't a usable bot token. */
async function inspect(ns, raw) {
  const token = String(raw || "").trim().replace(/^Bot\s+/i, "");
  if (token.length < 50 || token.length > 120 || /\s/.test(token) || token.split(".").length !== 3) {
    throw fail(400, "That doesn’t look like a bot token. In the Discord Developer Portal open your app → Bot → Reset Token, then copy the whole token.", "bad_token", "token");
  }
  const probe = createDiscord({ getToken: () => token });
  let u, app;
  try {
    u = await probe.call("GET", "/users/@me");
    app = await probe.call("GET", "/oauth2/applications/@me");
  } catch (e) {
    if (e.status === 401) throw fail(400, "Discord didn’t accept that token. Use a bot token (Developer Portal → your app → Bot → Reset Token), not your personal Discord login.", "bad_token", "token");
    throw fail(502, "Couldn’t reach Discord to check the token: " + e.message, "discord_unreachable");
  }
  if (!u?.bot) throw fail(400, "That’s a personal Discord account, not a bot. Use the token from your app’s Bot page in the Developer Portal.", "user_token", "token");
  const kreoId = (process.env.KREO_DISCORD_CLIENT_ID || "").trim();
  const k = kreo.configured() ? await kreo.info() : null;
  if (u.id === kreoId || app?.id === kreoId || (k?.configured && k.bot.id === u.id)) {
    throw fail(400, "That’s the KREO platform bot. Create your own application in the Discord Developer Portal and use its token.", "platform_bot", "token");
  }
  const s = sharedDiscord.configured() ? await sharedDiscord.info() : null;
  if (s?.configured && s.bot.id === u.id) throw fail(400, "That’s a KREO system bot. Create your own application in the Discord Developer Portal and use its token.", "platform_bot", "token");
  const taken = q.byBot.get(u.id);
  if (taken && taken.ns !== ns) throw fail(409, "This bot is already connected to another KREO workspace. Each brand needs its own Discord application.", "bot_taken", "token");
  return { token, botId: u.id, appId: app?.id || u.id, name: u.global_name || u.username, avatar: avatarUrl(u), intents: intentsOf(app?.flags) };
}

/** Connect (or replace) a workspace's bot. `actor` is who did it, for the audit log. */
async function connect(ns, raw, actor, byAdmin = false) {
  const t = await inspect(ns, raw);
  const prev = bots.get(ns);
  prev?.gw.stop(); // one gateway per bot: close the old connection before the new one opens
  bots.delete(ns);
  try {
    q.put.run(ns, seal(t.token), t.botId, now(), t.appId, t.name, t.avatar, now());
  } catch (e) {
    if (prev) { bots.set(ns, prev); listen(ns, prev); }
    if (/UNIQUE/i.test(e.message)) throw fail(409, "This bot is already connected to another KREO workspace. Each brand needs its own Discord application.", "bot_taken", "token");
    throw e;
  }
  const b = build(ns, t.token, t.botId);
  bots.set(ns, b);
  listen(ns, b);
  const replaced = prev && prev.botId !== t.botId;
  store.set(ns, "integrations/bot", { own: true, botId: t.botId, appId: t.appId, name: t.name, avatar: t.avatar, addedAt: now(), by: actor.name });
  audit.log(ns, actor, {
    category: "bot", action: prev ? "bot.own_replace" : "bot.own_connect", label: t.name,
    summary: `${prev ? "Replaced the token of" : "Connected"} the workspace’s Discord bot ${t.name}${replaced ? " (a different bot than before)" : ""}${byAdmin ? " (by a KREO admin)" : ""}.`,
  });
  return t.intents;
}

async function disconnect(ns, actor, byAdmin = false) {
  const b = bots.get(ns);
  const name = store.get(ns, "integrations/bot")?.name || "the Discord bot";
  b?.gw.stop();
  bots.delete(ns);
  q.del.run(ns);
  store.remove(ns, "integrations/bot");
  if (b) audit.log(ns, actor, { category: "bot", action: "bot.own_disconnect", label: name, summary: `Disconnected ${name}${byAdmin ? " (by a KREO admin)" : ""}. Discord messaging is paused until a bot is connected.` });
}

/* ---------------------------------------------------------------- views and routes */

async function view(ns) {
  const gid = store.get(ns, "workspace/main")?.guildId || "";
  const b = bots.get(ns);
  const row = q.all.all().find((r) => r.ns === ns);
  if (!b) return { own: false, portal: PORTAL, error: row?.error || null };
  if (!b.invalid) b.client.reset(); // "Check again" reads the bot as Discord has it now (renamed in the Developer Portal, say)
  const info = b.invalid ? { configured: false } : await b.client.info();
  if (info.configured) remember(ns, info.bot);
  let inGuild = null, intents = null;
  if (info.configured) {
    if (gid) {
      try { await b.client.call("GET", `/guilds/${gid}`); inGuild = true; } catch (e) { inGuild = e.status === 403 || e.status === 404 ? false : null; }
      if (inGuild && row?.guild_id !== gid) q.guild.run(gid, ns);
    }
    try { intents = intentsOf((await b.client.call("GET", "/oauth2/applications/@me")).flags); } catch { /* shown as unknown */ }
  }
  const g = gid ? store.get(ns, "discord/" + gid) : null;
  return {
    own: true,
    bot: info.configured ? info.bot : row ? { id: row.bot_id, name: row.name, avatar: row.avatar } : null,
    appId: row?.app_id || b.botId,
    status: b.invalid ? "invalid" : info.configured ? "connected" : "error",
    error: b.invalid ? row?.error || BAD_TOKEN : info.configured ? null : info.error || "Discord didn’t answer. Try again in a moment.",
    inviteUrl: info.inviteUrl ? info.inviteUrl + (gid ? `&guild_id=${gid}&disable_guild_select=true` : "") : null,
    gateway: b.gw.status,
    intents,
    perms: inGuild && g ? { manageChannels: g.canManageChannels !== false, manageRoles: g.canManageRoles !== false } : null,
    guildId: gid,
    inGuild,
    portal: PORTAL,
    connectedAt: row?.added_at || null,
    updatedAt: row?.updated_at || null,
  };
}

export async function botRoute({ m, user, readJson }) {
  const ns = user.workspace;
  const admin = user.role === "Owner" || user.role === "Admin";
  const needAdmin = () => { if (!admin) throw fail(403, "Only the workspace owner or an admin can change the bot.", "forbidden"); };
  if (m === "GET") return view(ns);
  if (m === "PUT") {
    needAdmin();
    const intents = await connect(ns, (await readJson())?.token, audit.actorOf(user));
    return { ...(await view(ns)), intents };
  }
  if (m === "DELETE") {
    needAdmin();
    await disconnect(ns, audit.actorOf(user));
    return view(ns);
  }
  throw fail(405, "Method not allowed.");
}

/** KREO platform admins helping a customer: see every workspace's bot status, replace or disconnect. Never the token. */
export async function adminBotRoute({ p, m, user, readJson }) {
  if (!isPlatformAdmin(user)) throw fail(404, "Not found.", "not_found");
  const actor = { ...audit.actorOf(user), role: "KREO admin" };
  if (p === "/api/admin/bots" && m === "GET") {
    const rows = new Map(q.all.all().map((r) => [r.ns, r]));
    return {
      workspaces: store.workspaces().map(({ ns, ws }) => {
        const r = rows.get(ns);
        const b = bots.get(ns);
        return {
          ns, brand: q.brand.get(ns, ns, ns)?.brand || ns, guildId: ws.guildId || null,
          bot: r ? { id: r.bot_id, appId: r.app_id, name: r.name, avatar: r.avatar } : null,
          status: !r ? "none" : b && !b.invalid ? (b.gw.status.connected ? "connected" : "connecting") : "invalid",
          error: r?.error || (b?.gw.status.error ?? null), connectedAt: r?.added_at || null, updatedAt: r?.updated_at || null,
        };
      }),
    };
  }
  const one = /^\/api\/admin\/bots\/([\w-]{1,80})$/.exec(p);
  if (one) {
    const ns = one[1];
    if (!store.workspaces().some((w) => w.ns === ns)) throw fail(404, "No such workspace.", "not_found");
    if (m === "PUT") { const intents = await connect(ns, (await readJson())?.token, actor, true); return { ok: true, intents, bot: (await view(ns)).bot }; }
    if (m === "DELETE") { await disconnect(ns, actor, true); return { ok: true }; }
  }
  throw fail(404, "Not found.", "not_found");
}
