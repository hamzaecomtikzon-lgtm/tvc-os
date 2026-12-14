/*
 * Discord REST client for the bot (https://discord.com/developers/docs).
 * Needs DISCORD_BOT_TOKEN in backend/.env. Live events (joins, DMs, messages,
 * reactions) arrive over the gateway connection in gateway.js.
 */
import { AsyncLocalStorage } from "node:async_hooks";

const API = process.env.DISCORD_API_BASE || "https://discord.com/api/v10"; // overridable for tests
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PERM = { ADMIN: 1n << 3n, MANAGE_CHANNELS: 1n << 4n, VIEW: 1n << 10n, SEND: 1n << 11n, HISTORY: 1n << 16n, MANAGE_ROLES: 1n << 28n };
// Any of these makes a role a moderator role (kick, ban, admin, manage channels, manage messages, manage roles, timeout).
const MOD_PERMS = (1n << 1n) | (1n << 2n) | (1n << 3n) | (1n << 4n) | (1n << 13n) | (1n << 28n) | (1n << 40n);
// Application flags: the Message Content intent, approved (large bots) or enabled in the Developer Portal (small bots).
const MESSAGE_CONTENT = (1 << 18) | (1 << 19);
// view, send, embed, attach, react, mention everyone, manage channels, manage roles, history, change nickname
const INVITE_PERMISSIONS = "335793232";
const TEXT_TYPES = [0, 5]; // text, announcement
const CATEGORY = 4;

export class DiscordError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Channel name without its emoji prefix: "🏆・share-wins" → "share-wins". */
const baseName = (n) => String(n).replace(/^.*・/, "").replace(/^[^a-z0-9]+/i, "").toLowerCase();

/**
 * One Discord bot client. Each client has its own token (read from the env var `tokenVar`), its own
 * cached identity and its own rate-limit retries, so two bots (the brand bot and the official KREO
 * bot) never share state. `invitePermissions` is what the "add to server" link asks for.
 * `getToken` replaces the env var for a brand's own bot (its token is kept encrypted, see brandBots.js).
 */
export function createDiscord({ tokenVar = "DISCORD_BOT_TOKEN", clientIdVar = null, invitePermissions = INVITE_PERMISSIONS, getToken = null, missing = null, onAuthError = null, identityTtlMs = Infinity } = {}) {
const token = () => (getToken ? getToken() : process.env[tokenVar] || "").trim();
const where = getToken ? "your bot token in Settings → Bot" : `${tokenVar} in backend/.env`;

async function call(method, path, body) {
  if (!token()) throw missing ? new DiscordError(missing, 409, "no_own_bot") : new DiscordError(getToken ? "Your bot token is missing. Connect your bot again in Settings → Bot." : `The Discord bot token isn’t set. Add ${tokenVar} to backend/.env and restart the server.`, 503, "not_configured");
  for (let attempt = 0; ; attempt++) {
    // A FormData body (file uploads) sets its own multipart Content-Type.
    const form = body instanceof FormData;
    const res = await fetch(API + path, {
      method,
      headers: { Authorization: "Bot " + token(), ...(form ? {} : { "Content-Type": "application/json" }), "User-Agent": "DiscordBot (https://localhost, 1.0)" },
      body: form ? body : body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 429 && attempt < 4) {
      const wait = (await res.json().catch(() => ({}))).retry_after || 1;
      await sleep(wait * 1000 + 100);
      continue;
    }
    if (res.status === 204) return null;
    const data = await res.json().catch(() => null);
    if (res.ok) return data;
    if (res.status === 401) onAuthError?.();
    if (res.status === 401) throw new DiscordError(`Discord rejected the bot token. Check ${where}.`, 401, "bad_token");
    throw new DiscordError(data?.message || "Discord error " + res.status, res.status, data?.code);
  }
}

let me = null; // the bot's own user, cached after the first call
let meAt = 0; // when `me` was read; it stays good for `identityTtlMs` (forever by default)
async function self(fresh = false) {
  if (!me || fresh || Date.now() - meAt > identityTtlMs) {
    me = await call("GET", "/users/@me");
    meAt = Date.now();
  }
  return me;
}
/** Discord's own default avatar for a user who hasn't uploaded one (what Discord itself shows). */
const defaultAvatar = (u) => {
  const i = u.discriminator && u.discriminator !== "0" ? Number(u.discriminator) % 5 : Number((BigInt(u.id) >> 22n) % 6n);
  return `https://cdn.discordapp.com/embed/avatars/${i}.png`;
};

/** Effective permissions of the bot in one channel. */
/** Whether a role can see a channel: @everyone plus that role, with the channel's own overwrites (synced from its category). */
function roleCanView(guild, role, channel) {
  const base = BigInt(guild.roles.find((r) => r.id === guild.id)?.permissions || 0);
  let p = base | BigInt(role.permissions);
  if (p & PERM.ADMIN) return true;
  const ow = channel.permission_overwrites || [];
  for (const o of [ow.find((x) => x.id === guild.id), role.id !== guild.id && ow.find((x) => x.type === 0 && x.id === role.id)]) {
    if (o) p = (p & ~BigInt(o.deny || 0)) | BigInt(o.allow || 0);
  }
  return Boolean(p & PERM.VIEW);
}

function permsIn(guild, member, channel) {
  const roles = new Map(guild.roles.map((r) => [r.id, BigInt(r.permissions)]));
  let p = roles.get(guild.id) || 0n;
  for (const id of member.roles) p |= roles.get(id) || 0n;
  if (guild.owner_id === member.user.id || p & PERM.ADMIN) return ~0n;
  const ow = channel.permission_overwrites || [];
  const apply = (o) => { p = (p & ~BigInt(o.deny || 0)) | BigInt(o.allow || 0); };
  const everyone = ow.find((o) => o.id === guild.id);
  if (everyone) apply(everyone);
  let allow = 0n, deny = 0n;
  for (const o of ow) {
    if (o.type === 0 && o.id !== guild.id && member.roles.includes(o.id)) {
      allow |= BigInt(o.allow || 0);
      deny |= BigInt(o.deny || 0);
    }
  }
  p = (p & ~deny) | allow;
  const mine = ow.find((o) => o.type === 1 && o.id === member.user.id);
  if (mine) apply(mine);
  return p;
}

const client = {
  configured: () => !!token(),

  /** Who the bot is, and the link that adds it to a server. `fresh` reads it from Discord again. */
  async info({ fresh = false } = {}) {
    if (!token()) return { configured: false, ...(missing ? { error: missing, code: "no_own_bot" } : {}) };
    try {
      const u = await self(fresh);
      const appId = (clientIdVar && (process.env[clientIdVar] || "").trim()) || u.id; // a bot's user id is its application id
      return {
        configured: true,
        bot: { id: u.id, name: u.global_name || u.username, avatar: u.avatar ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=128` : null, avatarDefault: defaultAvatar(u) },
        inviteUrl: `https://discord.com/oauth2/authorize?client_id=${appId}&permissions=${invitePermissions}&scope=bot%20applications.commands`,
      };
    } catch (e) {
      return { configured: false, error: e.message };
    }
  },

  /** Servers the bot has joined: `[{ id, name }]`. */
  async guilds() {
    return (await call("GET", "/users/@me/guilds")).map((g) => ({ id: g.id, name: g.name }));
  },

  /**
   * Is this channel really private to moderators? Read fresh from Discord: every role that can see it (through
   * @everyone, the role itself and the channel’s overwrites) must have moderator powers, and every member given
   * access individually must be the bot, the owner or a moderator, and no bot other than this workspace's own may
   * see it (through its integration role, an individual permission, a moderator role or Administrator).
   * `{ private, reasons }`; anything that can’t be checked counts against it.
   */
  async channelPrivacy(guildId, channelId) {
    const [g, c, bot] = await Promise.all([call("GET", "/guilds/" + guildId), call("GET", "/channels/" + channelId), call("GET", "/users/@me")]);
    if (c.guild_id !== guildId) return { private: false, reasons: ["That channel belongs to another server."] };
    const isMod = (perm) => Boolean(perm & MOD_PERMS);
    const reasons = [];
    const others = new Map(); // bot user id → name: bots other than this workspace's own that can see the channel
    // People: every role that can see it must be a moderator role. A bot's own integration role is checked as that bot.
    for (const r of g.roles.filter((x) => !x.tags?.bot_id && roleCanView(g, x, c) && !isMod(BigInt(x.permissions)))) reasons.push(r.id === g.id ? "@everyone can see it" : `the ${r.name || "unnamed"} role can see it`);
    for (const r of g.roles.filter((x) => x.tags?.bot_id && x.tags.bot_id !== bot.id && roleCanView(g, x, c))) others.set(r.tags.bot_id, r.name || "another");
    const individual = (c.permission_overwrites || []).filter((o) => o.type === 1 && BigInt(o.allow || 0) & PERM.VIEW && o.id !== bot.id && o.id !== g.owner_id);
    // Only the first 25 are looked up; any beyond them are unchecked, so the channel isn't confirmed private.
    if (individual.length > 25) reasons.push(`${individual.length} members have individual access, too many to check`);
    const members = individual.slice(0, 25);
    const roles = new Map(g.roles.map((r) => [r.id, BigInt(r.permissions)]));
    for (const o of members) {
      const m = await call("GET", `/guilds/${guildId}/members/${o.id}`).catch(() => null);
      if (!m) { reasons.push("a member with individual access couldn’t be checked"); continue; }
      const p = (m.roles || []).reduce((acc, id) => acc | (roles.get(id) || 0n), roles.get(g.id) || 0n);
      if (m.user?.bot) others.set(m.user.id, m.nick || m.user.global_name || m.user.username || "another");
      else if (!isMod(p)) reasons.push(`${m.nick || m.user?.global_name || m.user?.username || "a member"} has individual access`);
    }
    // Bots can also see it through a moderator role or Administrator. Only the workspace's own bot is trusted:
    // finding the others needs the member list (the Server Members intent); without it, privacy can't be confirmed.
    let after = "0", complete = false;
    for (let page = 0; page < 10; page++) {
      const list = await call("GET", `/guilds/${guildId}/members?limit=1000&after=${after}`).catch(() => null);
      if (!Array.isArray(list)) { reasons.push("KREO couldn’t check which other bots can see it (turn on the Server Members intent for your bot)"); break; }
      for (const m of list) if (m.user?.bot && m.user.id !== bot.id && permsIn(g, m, c) & PERM.VIEW) others.set(m.user.id, m.nick || m.user.global_name || m.user.username || "another");
      if (list.length < 1000) { complete = true; break; }
      after = list.at(-1).user.id;
    }
    // A list cut off at 10,000 members leaves bots unchecked: not confirmed private.
    if (!complete && !reasons.some((x) => x.includes("Server Members intent"))) reasons.push("the server has too many members for KREO to check every bot");
    for (const name of [...others.values()].slice(0, 5)) reasons.push(`the ${name} bot can see it`);
    return { private: reasons.length === 0, reasons };
  },

  /** One server as the app stores it: text channels in sidebar order, with what the bot can do in each. */
  async guild(id) {
    const bot = await self();
    const [g, channels, member, app] = await Promise.all([
      call("GET", "/guilds/" + id),
      call("GET", `/guilds/${id}/channels`),
      call("GET", `/guilds/${id}/members/${bot.id}`),
      call("GET", "/applications/@me").catch(() => null), // only for the Message Content intent; unknown when it fails
    ]);
    const everyone = g.roles.find((r) => r.id === g.id) || { id: g.id, permissions: "0" };
    const people = g.roles.filter((r) => r.id !== g.id && !r.managed);
    const cats = new Map(channels.filter((c) => c.type === CATEGORY).map((c) => [c.id, c]));
    const order = (c) => (c.parent_id ? (cats.get(c.parent_id)?.position ?? 0) + 1 : 0) * 1000 + c.position;
    const base = permsIn(g, member, {});
    return {
      guildId: g.id,
      guildName: g.name,
      botName: member.nick || bot.global_name || bot.username,
      channels: channels
        .filter((c) => TEXT_TYPES.includes(c.type))
        .sort((a, b) => order(a) - order(b))
        .map((c) => {
          const p = permsIn(g, member, c);
          const view = Boolean(p & PERM.VIEW);
          return {
            id: c.id, name: c.name, category: cats.get(c.parent_id)?.name || "", canPost: Boolean(view && p & PERM.SEND),
            // The bot's effective permissions here (roles, then @everyone, role and member overwrites), and who else can see it.
            perms: { view, send: Boolean(view && p & PERM.SEND), history: Boolean(view && p & PERM.HISTORY) },
            everyoneCanView: roleCanView(g, everyone, c),
            viewRoles: people.filter((r) => roleCanView(g, r, c)).map((r) => ({ name: r.name, mod: Boolean(BigInt(r.permissions) & MOD_PERMS) })),
          };
        }),
      roleNames: Object.fromEntries(g.roles.filter((r) => r.id !== g.id).map((r) => [r.id, r.name])),
      // The bot's own (managed) role: members often pick it instead of the bot when they type "@".
      botRoleId: g.roles.find((r) => r.managed && r.tags?.bot_id === bot.id)?.id || "",
      roles: g.roles.filter((r) => r.id !== g.id && !r.managed).sort((a, b) => b.position - a.position).map((r) => r.name),
      canManageChannels: Boolean(base & PERM.MANAGE_CHANNELS),
      canManageRoles: Boolean(base & PERM.MANAGE_ROLES),
      // The bot can only give out roles below its own highest role.
      botRolePosition: Math.max(0, ...member.roles.map((id) => g.roles.find((r) => r.id === id)?.position ?? 0)),
      messageContent: app && Number.isFinite(app.flags) ? Boolean(app.flags & MESSAGE_CONTENT) : null,
      syncedAt: new Date().toISOString(),
    };
  },

  /** Set the bot's nickname (and picture, when Discord allows it) in one server. */
  async setProfile(guildId, { name, avatar }) {
    const nick = String(name || "").trim().slice(0, 32);
    if (avatar?.startsWith("data:image/")) {
      try {
        return await call("PATCH", `/guilds/${guildId}/members/@me`, { nick, avatar });
      } catch {
        /* per-server pictures aren't available to every bot: fall back to the name only */
      }
    }
    return call("PATCH", `/guilds/${guildId}/members/@me`, { nick });
  },

  /**
   * Create channels (and their categories) that don't exist yet.
   * `todo` is `[{ name, category, perm }]` with perm "everyone" | "read" | "mods".
   * Returns the names that were created.
   */
  async createChannels(guildId, todo) {
    const bot = await self();
    const existing = await call("GET", `/guilds/${guildId}/channels`);
    const cats = new Map(existing.filter((c) => c.type === CATEGORY).map((c) => [c.name.toLowerCase(), c.id]));
    const taken = new Set(existing.filter((c) => TEXT_TYPES.includes(c.type)).map((c) => baseName(c.name)));
    const botRow = { id: bot.id, type: 1, allow: String(PERM.VIEW | PERM.SEND) };
    const overwrites = {
      everyone: [],
      read: [{ id: guildId, type: 0, deny: String(PERM.SEND) }, botRow],
      mods: [{ id: guildId, type: 0, deny: String(PERM.VIEW) }, botRow],
    };
    const created = [];
    for (const x of todo) {
      if (taken.has(baseName(x.name))) continue;
      let parent = null;
      if (x.category && x.category !== "No category") {
        const key = x.category.toLowerCase();
        if (!cats.has(key)) cats.set(key, (await call("POST", `/guilds/${guildId}/channels`, { name: x.category, type: CATEGORY })).id);
        parent = cats.get(key);
      }
      const ch = await call("POST", `/guilds/${guildId}/channels`, {
        name: x.name, type: 0, parent_id: parent, permission_overwrites: overwrites[x.perm] || [],
      });
      taken.add(baseName(ch.name));
      created.push(ch.name);
    }
    return created;
  },

  /**
   * Post text to a channel (split at Discord's 2,000-character limit). Returns the last message.
   * `replyTo` is a message id in the same channel to answer. `mentions: "none"` pings nobody (used for
   * AI-written text). `nonce` makes a retry of the same send return the first message instead of posting
   * it twice. `components` (buttons) go on the last part.
   */
  async send(channelId, text, { replyTo, mentions, nonce, components, mustExist = false } = {}) {
    let last = null;
    const parts = chunks(String(text), 2000);
    for (const [i, content] of parts.entries()) {
      last = await call("POST", `/channels/${channelId}/messages`, {
        content,
        allowed_mentions: mentions === "none" ? { parse: [], replied_user: false } : { parse: ["users", "everyone"], replied_user: false },
        ...(replyTo && !i ? { message_reference: { message_id: replyTo, fail_if_not_exists: mustExist } } : {}),
        ...(nonce ? { nonce: `${nonce}-${i}`.slice(0, 25), enforce_nonce: true } : {}),
        ...(components && i === parts.length - 1 ? { components } : {}),
      });
    }
    return last;
  },

  /** Show "typing…" in a channel for a few seconds. Never throws. */
  typing: (channelId) => call("POST", `/channels/${channelId}/typing`).catch(() => null),
  /** Change one of the bot's own messages (`body` is Discord's message edit object). */
  edit: (channelId, messageId, body) => call("PATCH", `/channels/${channelId}/messages/${messageId}`, body),

  /**
   * Post images (PNG buffers) to a channel, with optional text. `files` is `[{ name, data }]`, up to 10.
   * Returns the message.
   */
  async sendFiles(channelId, files, text = "") {
    const form = new FormData();
    form.append("payload_json", JSON.stringify({
      ...(text ? { content: String(text).slice(0, 2000) } : {}),
      allowed_mentions: { parse: ["users", "everyone"] },
      attachments: files.slice(0, 10).map((f, i) => ({ id: i, filename: f.name })),
    }));
    files.slice(0, 10).forEach((f, i) => form.append(`files[${i}]`, new Blob([f.data], { type: "image/png" }), f.name));
    return call("POST", `/channels/${channelId}/messages`, form);
  },

  /** Send a direct message to a member. Returns `{ channelId, message }`. */
  async dm(userId, text) {
    const ch = await call("POST", "/users/@me/channels", { recipient_id: userId });
    return { channelId: ch.id, message: await client.send(ch.id, text) };
  },

  /** Add the bot's reaction to a message. Failures are ignored: a missing reaction never blocks a post. */
  async react(channelId, messageId, emojis) {
    for (const e of emojis) {
      await call("PUT", `/channels/${channelId}/messages/${messageId}/reactions/${encodeURIComponent(e)}/@me`).catch(() => {});
    }
  },

  /**
   * Everyone in a server: `[{ id, user, name, joined, roles, bot }]`, or null when the bot
   * may not list members (the Server Members intent is off in the Developer Portal).
   */
  async members(guildId, roleNames = {}) {
    const me = await self();
    const out = [];
    try {
      for (let after = "0"; ;) {
        const page = await call("GET", `/guilds/${guildId}/members?limit=1000&after=${after}`);
        for (const m of page) out.push({ ...memberRow(m, roleNames), ...(m.user.id === me.id ? { bot: true } : {}) });
        if (page.length < 1000) break;
        after = page[page.length - 1].user.id;
      }
    } catch (e) {
      if (e.status === 403) return null;
      throw e;
    }
    return out;
  },

  /* ---------- roles (creator tiers) ---------- */

  /** Every role in a server: `[{ id, name, color, position, managed }]`. */
  async roles(guildId) {
    return (await call("GET", `/guilds/${guildId}/roles`)).map((r) => ({ id: r.id, name: r.name, color: r.color, position: r.position, managed: r.managed }));
  },
  /** Create a role (it lands at the bottom, under the bot's own role). `color` is "#rrggbb". */
  async createRole(guildId, { name, color, hoist = true }) {
    const r = await call("POST", `/guilds/${guildId}/roles`, { name: String(name).slice(0, 100), color: parseInt(String(color || "#99aab5").slice(1), 16) || 0, hoist, mentionable: false, permissions: "0" });
    return { id: r.id, name: r.name, position: r.position };
  },
  async editRole(guildId, roleId, { name, color }) {
    return call("PATCH", `/guilds/${guildId}/roles/${roleId}`, { name: String(name).slice(0, 100), color: parseInt(String(color || "#99aab5").slice(1), 16) || 0 });
  },
  /** One member's role ids, or null when they're no longer in the server. */
  async memberRoles(guildId, userId) {
    try {
      return (await call("GET", `/guilds/${guildId}/members/${userId}`)).roles || [];
    } catch (e) {
      if (e.status === 404) return null;
      throw e;
    }
  },
  addRole: (guildId, userId, roleId) => call("PUT", `/guilds/${guildId}/members/${userId}/roles/${roleId}`),
  removeRole: (guildId, userId, roleId) => call("DELETE", `/guilds/${guildId}/members/${userId}/roles/${roleId}`),

  /** Which privileged gateway intents the application has switched on. */
  async intents() {
    const flags = (await call("GET", "/applications/@me")).flags || 0;
    return { members: Boolean(flags & ((1 << 14) | (1 << 15))), content: Boolean(flags & ((1 << 18) | (1 << 19))) };
  },

  token,
  /** Low-level REST call with this bot's token (for things the helpers above don't cover). */
  call,
  /** Forget the cached identity (after the token changes). */
  reset() { me = null; },
  /** Take the bot's own user from the gateway (READY, USER_UPDATE), so a rename shows without a restart. */
  remember(u) {
    if (!u?.id || (me && me.id !== u.id)) return;
    me = { ...me, ...u };
    meAt = Date.now();
  },
};
return client;
}

/**
 * The legacy shared bot (DISCORD_BOT_TOKEN). Customers never talk through it: it is only read to refuse
 * its token when a customer connects a bot. Each customer workspace connects its own bot (brandBots.js).
 */
export const sharedDiscord = createDiscord();
export const NO_BOT = "Connect your Discord bot in Settings → Bot & server to continue.";
/** Why Discord refused a DM, in words a brand can act on. */
export function dmRefusal(e, who = "This member") {
  if (e?.code === 50007) return `${who} doesn’t accept DMs from server members.`;
  // 50278: the bot and the person share no server (a new bot not yet added, or they left).
  if (e?.code === 50278) return `Your bot isn’t in a server with ${who === "This member" ? "this member" : who}. Add your bot to your Discord server (Settings → Bot & server → Add to Discord), and make sure they’re a member there.`;
  return null;
}
/** What a workspace without its own bot gets: every call fails with NO_BOT (409 no_own_bot). Never a fallback bot. */
const noBot = createDiscord({ getToken: () => "", missing: NO_BOT });

/*
 * Which workspace's bot to use. Each request, job, scheduled run and gateway event runs inside
 * `inWorkspace(ns, fn)`, so `discord.x()` anywhere below it talks as that workspace's own bot
 * (brandBots.js registers the resolver). Without one, every call fails with NO_BOT: never another bot.
 */
const scope = new AsyncLocalStorage();
let resolveBot = () => null;
export const setBotResolver = (fn) => { resolveBot = fn; };
/** Run `fn` as workspace `ns` (its bot answers every `discord` call inside, including later awaits). */
export const inWorkspace = (ns, fn) => scope.run({ ns }, fn);
/** Name the workspace for the rest of a call already inside `inWorkspace` (requests learn it after sign-in). */
export const setWorkspace = (ns) => { const s = scope.getStore(); if (s) s.ns = ns; };
export const currentWorkspace = () => scope.getStore()?.ns || null;

/** The bot of the workspace in scope: its own connected bot, or one that refuses everything (NO_BOT). */
export const discord = new Proxy(noBot, {
  get: (none, key) => (resolveBot(currentWorkspace()) || none)[key],
});

/** A guild member as the app stores it. */
export function memberRow(m, roleNames = {}) {
  return {
    id: m.user.id,
    user: m.user.username,
    name: m.nick || m.user.global_name || m.user.username,
    joined: (m.joined_at || "").slice(0, 10),
    roles: (m.roles || []).map((r) => roleNames[r]).filter(Boolean),
    bot: !!m.user.bot,
  };
}

function chunks(text, max) {
  const out = [];
  let rest = text;
  while (rest.length > max) {
    let cut = rest.lastIndexOf("\n", max);
    if (cut < max / 2) cut = max;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n/, "");
  }
  if (rest.trim()) out.push(rest);
  return out;
}
