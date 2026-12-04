/*
 * Each brand's own Discord bot. Without one, a workspace talks through the shared brand bot
 * (DISCORD_BOT_TOKEN), so every brand's creators get DMs from the same app. A brand that connects its
 * own app (Settings → Bot) gets DMs, posts, roles and replies from that app instead: its name and
 * picture, in its own DM thread.
 *
 * Discord has no API to create applications, so KREO makes bot apps ahead of time (BRAND_BOT_POOL).
 * "Activate" hands one to the brand and sets its Discord name and picture to the brand's choice; the
 * brand then authorizes it into their server. Customers never see a token. (A brand that already has
 * its own app can still paste its token, under Advanced in Settings.) Tokens are kept encrypted on the
 * server and never sent to the browser. Each brand bot has its own live connection (gateway); the
 * shared bot ignores servers whose brand has its own.
 *
 *   GET    /api/bot          the workspace's bot: own or shared, who it is, live status, in the server or not
 *   POST   /api/bot          { name, avatar } activate a KREO brand bot with this name and picture (owners and admins)
 *   PUT    /api/bot          { token } connect a bot app the brand made itself (owners and admins)
 *   DELETE /api/bot          go back to the shared bot (the token is deleted)
 */
import { createHash } from "node:crypto";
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
  -- Bot apps KREO made ahead of time (BRAND_BOT_POOL). "Activate" hands one to a brand and gives it the
  -- brand's name and picture, so customers never see a token. A released bot is retired, never reused:
  -- its old DM threads carry the previous brand's conversations.
  CREATE TABLE IF NOT EXISTS bot_pool (
    bot_id TEXT PRIMARY KEY, enc TEXT NOT NULL, added_at TEXT NOT NULL,
    ns TEXT, claimed_at TEXT, retired_at TEXT
  );
`);
try { sql.exec("ALTER TABLE brand_bots ADD COLUMN managed INTEGER NOT NULL DEFAULT 0"); } catch { /* already there */ }
const q = {
  all: sql.prepare("SELECT ns, enc, bot_id, managed FROM brand_bots"),
  byBot: sql.prepare("SELECT ns FROM brand_bots WHERE bot_id = ?"),
  put: sql.prepare("INSERT INTO brand_bots (ns, enc, bot_id, added_at, managed) VALUES (?, ?, ?, ?, ?) ON CONFLICT (ns) DO UPDATE SET enc = excluded.enc, bot_id = excluded.bot_id, added_at = excluded.added_at, managed = excluded.managed"),
  del: sql.prepare("DELETE FROM brand_bots WHERE ns = ?"),
  poolHas: sql.prepare("SELECT bot_id FROM bot_pool WHERE bot_id = ?"),
  poolAdd: sql.prepare("INSERT INTO bot_pool (bot_id, enc, added_at) VALUES (?, ?, ?)"),
  poolFree: sql.prepare("SELECT bot_id, enc FROM bot_pool WHERE ns IS NULL AND retired_at IS NULL ORDER BY added_at, bot_id"),
  poolClaim: sql.prepare("UPDATE bot_pool SET ns = ?, claimed_at = ? WHERE bot_id = ? AND ns IS NULL AND retired_at IS NULL"),
  poolRetire: sql.prepare("UPDATE bot_pool SET retired_at = ? WHERE bot_id = ?"),
  poolCount: sql.prepare("SELECT COUNT(*) AS n FROM bot_pool WHERE ns IS NULL AND retired_at IS NULL"),
};
const poolLeft = () => Number(q.poolCount.get().n);

/** ns → { token, botId, client, gw } for every workspace with its own bot. */
const bots = new Map();
let handler = null; // gateway events go here (bot.js onEvent), set by startBrandBots

function build(ns, token, botId, managed = false) {
  const client = createDiscord({ getToken: () => token });
  const gw = createGateway(client, { browser: "kreo-brand" });
  return { token, botId, client, gw, managed };
}
function listen(ns, b) {
  if (handler) b.gw.start((type, d) => inWorkspace(ns, () => handler(type, d, ns))).catch((e) => console.error(`[brand bot ${ns}]`, e.message));
}

for (const row of q.all.all()) {
  try { bots.set(row.ns, build(row.ns, unseal(row.enc), row.bot_id, !!row.managed)); } catch { /* the server key changed: the brand reconnects */ }
}
// Every `discord` call made as a workspace with its own bot goes out as that bot.
setBotResolver((ns) => (ns && bots.get(ns)?.client) || null);

export const hasOwnBot = (ns) => Boolean(ns && bots.has(ns));
/** The workspace's own bot client (never the shared one), or null when it hasn't activated or connected one. */
export const ownDiscord = (ns) => (ns && bots.get(ns)?.client) || null;
/** The workspace's own bot for messages that must come from the brand (the inbox): never KREO's or the shared bot. */
export function ownBotOrThrow(ns) {
  const c = ownDiscord(ns);
  if (!c) throw Object.assign(new Error("Messages from the inbox only go out from your own bot. Activate it in Settings → Bot & server first."), { status: 409, code: "no_own_bot" });
  return c;
}
/** The live connection status for this workspace's bot (its own, or the shared one). */
export const botGateway = (ns) => (hasOwnBot(ns) ? bots.get(ns).gw.status : sharedGateway.status);

/** Connect every brand bot (once, at server start). `onEvent(type, data, ns)` gets their events. */
export function startBrandBots(onEvent) {
  handler = onEvent;
  for (const [ns, b] of bots) listen(ns, b);
  if (bots.size) console.log(`Brand bots: ${bots.size} connected`);
  loadPool().catch((e) => console.error("[bot pool]", e.message));
}

/**
 * Read BRAND_BOT_POOL (bot tokens, comma or newline separated) into the pool. Each new token is checked
 * with Discord once; tokens already in the pool, the shared bot and bots a brand connected are skipped.
 */
export async function loadPool(raw = process.env.BRAND_BOT_POOL || "") {
  const tokens = [...new Set(raw.split(/[\s,]+/).map((t) => t.replace(/^Bot\s*/i, "").trim()).filter(Boolean))];
  const shared = await sharedDiscord.info();
  let added = 0;
  for (const token of tokens) {
    const info = await createDiscord({ getToken: () => token }).info();
    if (!info.configured) { console.error(`[bot pool] Discord refused a pool token ending …${token.slice(-4)}`); continue; }
    const id = info.bot.id;
    if ((shared.configured && shared.bot.id === id) || q.poolHas.get(id) || q.byBot.get(id)) continue;
    q.poolAdd.run(id, seal(token), now());
    added++;
  }
  const left = poolLeft();
  if (tokens.length) console.log(`Brand bot pool: ${left} ready${added ? ` (${added} new)` : ""}`);
  if (tokens.length && left < 3) console.warn(`[bot pool] Only ${left} bots left. Create more apps in the Developer Portal and add their tokens to BRAND_BOT_POOL.`);
  return { added, left };
}

/** Hand a ready pool bot to this workspace. Returns it, or null when the pool is empty. */
function claimFromPool(ns) {
  for (const row of q.poolFree.all()) {
    let token;
    try { token = unseal(row.enc); } catch { q.poolRetire.run(now(), row.bot_id); continue; }
    if (!q.poolClaim.run(ns, now(), row.bot_id).changes) continue;
    return { token, botId: row.bot_id };
  }
  return null;
}

/**
 * A brand bot can change its own Discord name and picture (the shared one can't: it's every brand's).
 * That is what creators see in their DM list. Returns a warning when Discord refused, or null.
 */
export async function applyOwnProfile(ns, { name, avatar }) {
  const b = bots.get(ns);
  if (!b) return null;
  const username = String(name || "").trim().slice(0, 32);
  // Only send what changed: Discord allows a bot about two renames an hour, so a repeat must not use one up.
  const meta = store.get(ns, "integrations/bot") || {};
  const current = (await b.client.info()).bot?.name;
  const shared = await sharedDiscord.info();
  const posing = shared.configured && username === shared.bot.name; // never take the shared bot's name
  const avatarSig = avatar?.startsWith("data:image/") ? createHash("sha1").update(avatar).digest("hex") : "";
  const body = {
    ...(username.length >= 2 && username !== current && !posing ? { username } : {}),
    ...(avatarSig && avatarSig !== meta.avatarSig ? { avatar } : {}),
  };
  if (!Object.keys(body).length) return null;
  try {
    await b.client.call("PATCH", "/users/@me", body);
    b.client.reset();
    store.update(ns, "integrations/bot", { ...(body.username ? { name: username } : {}), ...(body.avatar ? { avatarSig } : {}) });
    return null;
  } catch (e) {
    // Discord limits how often a bot may rename itself (about twice an hour).
    return e.status === 429 || /too many|rate/i.test(e.message) ? "Discord only lets a bot change its own name a couple of times an hour. The new name applies in the server now; try again later for DMs."
      : "Couldn’t update the bot’s Discord profile: " + e.message;
  }
}

/** Discord's rules for a bot's name, in words; null when it's fine. */
function badBotName(name) {
  if (name.length < 2 || name.length > 32) return "Give your bot a name of 2 to 32 characters.";
  if (/discord|clyde/i.test(name)) return "Discord doesn’t allow “Discord” or “Clyde” in a bot’s name.";
  if (/[@#:]|```/.test(name)) return "Bot names can’t contain @, #, : or ```.";
  if (/^(everyone|here)$/i.test(name)) return "Pick a different name; Discord reserves that one.";
  return null;
}

/* ---------------------------------------------------------------- route */

async function view(ns) {
  const gid = store.get(ns, "workspace/main")?.guildId || "";
  const b = bots.get(ns);
  const s = await sharedDiscord.info();
  const shared = s.configured ? { name: s.bot.name, avatar: s.bot.avatar } : null;
  // canActivate: KREO has a ready bot to hand out, so the brand only picks a name and picture.
  if (!b) return { own: false, shared, canActivate: poolLeft() > 0, portal: PORTAL };
  const info = await b.client.info();
  let inGuild = null;
  if (gid && info.configured) {
    try { await b.client.call("GET", `/guilds/${gid}`); inGuild = true; } catch (e) { inGuild = e.status === 403 || e.status === 404 ? false : null; }
  }
  return {
    own: true,
    managed: b.managed,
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

  // Activate: KREO hands the brand a ready bot and gives it the brand's name and picture. No token involved.
  if (m === "POST") {
    needAdmin();
    const body = (await readJson()) || {};
    const name = String(body.name || "").trim();
    const nameError = badBotName(name);
    if (nameError) throw fail(400, nameError, "bad_name", "name");
    const s = await sharedDiscord.info();
    if (s.configured && name === s.bot.name) throw fail(400, "That’s the shared bot’s name. Give your bot your brand’s name.", "bad_name", "name");
    const avatar = typeof body.avatar === "string" && body.avatar.startsWith("data:image/") ? body.avatar : "";
    if (!bots.has(ns)) {
      const got = claimFromPool(ns);
      if (!got) {
        console.warn(`[bot pool] Empty: workspace ${ns} tried to activate a brand bot. Add tokens to BRAND_BOT_POOL.`);
        throw fail(503, "We’re getting more brand bots ready. Try again in a little while; your settings are saved.", "pool_empty");
      }
      q.put.run(ns, seal(got.token), got.botId, now(), 1);
      const b = build(ns, got.token, got.botId, true);
      bots.set(ns, b);
      listen(ns, b);
      store.set(ns, "integrations/bot", { own: true, managed: true, botId: got.botId, name, avatar: "", addedAt: now(), by: user.name });
      audit.log(ns, audit.actorOf(user), { category: "bot", action: "bot.activate", label: name, summary: `Activated the brand bot ${name}. DMs, posts and replies now come from it.` });
      const left = poolLeft();
      if (left < 3) console.warn(`[bot pool] Only ${left} bots left. Create more apps and add their tokens to BRAND_BOT_POOL.`);
    }
    const warning = await applyOwnProfile(ns, { name, avatar });
    return { ...(await view(ns)), warning };
  }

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

    const prev = bots.get(ns);
    prev?.gw.stop();
    if (prev?.managed && prev.botId !== botId) q.poolRetire.run(now(), prev.botId);
    q.put.run(ns, seal(token), botId, now(), 0);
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
    if (b.managed) {
      // A KREO bot leaves the brand's servers and is retired: its DM threads belong to this brand.
      try {
        for (const g of await b.client.call("GET", "/users/@me/guilds")) await b.client.call("DELETE", `/users/@me/guilds/${g.id}`).catch(() => {});
      } catch { /* best effort */ }
      q.poolRetire.run(now(), b.botId);
    }
    const name = store.get(ns, "integrations/bot")?.name || "its own bot";
    store.remove(ns, "integrations/bot");
    audit.log(ns, audit.actorOf(user), { category: "bot", action: "bot.own_disconnect", label: name, summary: `Disconnected ${name}. The workspace uses the shared bot again.` });
    return view(ns);
  }
  throw fail(405, "Method not allowed.");
}
