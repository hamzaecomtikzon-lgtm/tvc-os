/*
 * Tests for workspace-owned Discord bots (backend/src/brandBots.js): one bot per workspace, resolved for every
 * Discord call made as that workspace, its identity read from Discord and changed only on Discord's confirmation,
 * no fallback to the old shared bot or the official KREO bot, and the KREO bot left untouched.
 *
 *   npm run test:bots
 *
 * Discord is mocked (fetch): nothing reaches Discord, no message is sent.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";

const dir = mkdtempSync(join(tmpdir(), "kreo-bots-"));
process.env.DATABASE_FILE = join(dir, "test.db");
process.env.KREO_SECRET_KEY ||= "test-secret";
const tok = (c) => c.repeat(24) + "." + c.repeat(6) + "." + c.repeat(27);
const T = { a: tok("a"), b: tok("b"), c: tok("c"), kreo: tok("k"), shared: tok("s") };
process.env.KREO_DISCORD_BOT_TOKEN = T.kreo;
process.env.KREO_DISCORD_CLIENT_ID = "900";
process.env.DISCORD_BOT_TOKEN = T.shared;

// Discord, per token: who the bot is, and every call made with it.
const users = {
  [T.a]: { id: "111", username: "assa", bot: true, avatar: null }, [T.b]: { id: "222", username: "bravo", bot: true, avatar: null },
  [T.c]: { id: "333", username: "cee", bot: true, avatar: null }, [T.kreo]: { id: "900", username: "KREO", bot: true, avatar: null },
  [T.shared]: { id: "800", username: "Pharmlitalia TVC Bot", bot: true, avatar: null },
};
const calls = [];
// A server for the Moderator Chat privacy check: @everyone can't see #mods; moderators and the workspace's bot (222) can.
const VIEW = String(1 << 10), MANAGE_MESSAGES = String(1 << 13), ADMIN = String(1 << 3);
const privBase = () => ({
  guild: { id: "G1", owner_id: "999", roles: [
    { id: "G1", name: "@everyone", permissions: "0" }, { id: "MOD", name: "Mods", permissions: MANAGE_MESSAGES },
    { id: "R222", name: "bravo", managed: true, tags: { bot_id: "222" }, permissions: "0" },
    { id: "R777", name: "Hamza's brand Bot", managed: true, tags: { bot_id: "777" }, permissions: "0" },
  ] },
  channel: { id: "C1", guild_id: "G1", permission_overwrites: [{ id: "G1", type: 0, deny: VIEW, allow: "0" }, { id: "MOD", type: 0, allow: VIEW, deny: "0" }, { id: "R222", type: 0, allow: VIEW, deny: "0" }] },
  members: [{ user: { id: "222", bot: true, username: "bravo" }, roles: ["R222"] }, { user: { id: "5", username: "mod" }, roles: ["MOD"] }, { user: { id: "777", bot: true, username: "Hamza's brand Bot" }, roles: ["R777"] }],
  extra: [], listFails: false, huge: false,
});
let priv = privBase();
let refusePatch = null;
const json = (status, body) => ({ status, ok: status < 300, json: async () => body });
globalThis.fetch = async (url, opts = {}) => {
  const token = String(opts.headers?.Authorization || "").replace(/^Bot /, "");
  const path = new URL(url).pathname.replace(/^\/api\/v\d+/, "");
  const method = opts.method || "GET";
  calls.push({ token, method, path });
  const u = users[token];
  if (!u) return json(401, { message: "401: Unauthorized" });
  if (path === "/users/@me" && method === "GET") return json(200, u);
  if (path === "/guilds/G1") return json(200, priv.guild);
  if (path === "/channels/C1") return json(200, priv.channel);
  if (path === "/guilds/G1/members") {
    if (priv.listFails) return json(403, { message: "Missing Access" });
    // A huge server: every page is full (1000 people), so the list never ends within KREO's limit.
    if (priv.huge) { const after = Number(new URL(url).searchParams.get("after")); return json(200, Array.from({ length: 1000 }, (_, i) => ({ user: { id: String(after + i + 1), username: "p" }, roles: [] }))); }
    return json(200, priv.members);
  }
  if (path.startsWith("/guilds/G1/members/")) { const m = [...priv.members, ...priv.extra].find((x) => x.user.id === path.split("/").pop()); return m ? json(200, m) : json(404, { message: "Unknown Member" }); }
  if (path === "/oauth2/applications/@me") return json(200, { id: u.id, flags: (1 << 15) | (1 << 19) });
  if (path === "/users/@me" && method === "PATCH") {
    if (refusePatch) return json(400, { message: refusePatch });
    const body = JSON.parse(opts.body);
    if (body.username) u.username = body.username;
    if ("avatar" in body) u.avatar = body.avatar ? "hash" + calls.length : null;
    return json(200, u);
  }
  return json(404, { message: "Unknown" });
};
const by = (token, method) => calls.filter((c) => c.token === token && (!method || c.method === method));

const { store } = await import("../src/store.js");
const { discord, inWorkspace } = await import("../src/discord.js");
const bb = await import("../src/brandBots.js");
const { kreo } = await import("../src/kreo.js");
const { botNameOf } = await import("../src/jobs/shared.js");

const owner = (ns) => ({ workspace: ns, role: "Owner", name: "Owner of " + ns, email: ns + "@example.test" });
const put = (ns, token) => bb.botRoute({ m: "PUT", user: owner(ns), readJson: async () => ({ token }) });
const asWs = (ns, fn) => inWorkspace(ns, fn);
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test("each workspace gets its own bot; every Discord call made as a workspace uses that bot's token", async () => {
  await put("wsA", T.a);
  await put("wsB", T.b);
  assert.equal((await asWs("wsA", () => discord.info())).bot.name, "assa");
  assert.equal((await asWs("wsB", () => discord.info())).bot.name, "bravo");
  calls.length = 0;
  await asWs("wsA", () => discord.call("GET", "/guilds/1")).catch(() => {});
  assert.deepEqual(calls.map((c) => c.token), [T.a]);
  assert.equal(store.get("wsA", "integrations/bot").botId, "111", "identity by Discord user id");
});

test("the KREO bot, the old shared bot and another workspace's bot are refused as a workspace bot", async () => {
  await assert.rejects(put("wsC", T.kreo), /KREO platform bot/);
  await assert.rejects(put("wsC", T.shared), /KREO system bot/);
  await assert.rejects(put("wsC", T.a), /already connected to another KREO workspace/);
});

test("a workspace without a bot can't send, and never falls back to the shared or KREO bot", async () => {
  calls.length = 0;
  const info = await asWs("wsNone", () => discord.info());
  assert.equal(info.configured, false);
  await assert.rejects(asWs("wsNone", () => discord.send("1", "hi")), /bot/i);
  assert.equal(calls.length, 0, "no call with any token");
  const outside = await discord.info();
  assert.equal(outside.configured, false, "outside a workspace there is no bot either");
});

test("the identity shown follows Discord: a rename in the Developer Portal shows on the next check", async () => {
  users[T.a].username = "assa-renamed";
  const v = await bb.botRoute({ m: "GET", user: owner("wsA") });
  assert.equal(v.bot.name, "assa-renamed");
  assert.equal(store.get("wsA", "integrations/bot").name, "assa-renamed");
  users[T.a].username = "assa";
  await bb.botRoute({ m: "GET", user: owner("wsA") });
});

test("Save bot identity changes the workspace's own bot on Discord, and only that bot", async () => {
  calls.length = 0;
  const r = await bb.applyOwnProfile("wsA", { name: "Hamza's brand Bot", avatar: "data:image/png;base64,AAAA" });
  assert.equal(r.error, undefined);
  assert.equal(r.bot.name, "Hamza's brand Bot");
  assert.deepEqual(calls.filter((c) => c.method === "PATCH").map((c) => c.token), [T.a]);
  assert.equal(store.get("wsA", "integrations/bot").name, "Hamza's brand Bot");
  assert.ok(store.get("wsA", "integrations/bot").avatar, "the real Discord picture");
  assert.equal(users[T.b].username, "bravo");
  assert.equal(users[T.kreo].username, "KREO");
  assert.equal(by(T.kreo, "PATCH").length + by(T.shared, "PATCH").length, 0);
  calls.length = 0;
  await bb.applyOwnProfile("wsA", { name: "Hamza's brand Bot", avatar: "data:image/png;base64,AAAA" });
  assert.equal(calls.filter((c) => c.method === "PATCH").length, 0, "an unchanged identity doesn't use up a rename");
  const gone = await bb.applyOwnProfile("wsA", { name: "Hamza's brand Bot", removeAvatar: true });
  assert.equal(gone.bot.avatar, null, "picture removed on Discord");
});

test("nothing is saved unless Discord confirms; invalid names are refused before calling Discord", async () => {
  const before = JSON.stringify(store.get("wsA", "integrations/bot"));
  refusePatch = "You are changing your username too fast. Try again later.";
  const r = await bb.applyOwnProfile("wsA", { name: "Another Name" });
  refusePatch = null;
  assert.match(r.error, /Discord didn’t accept|couple of times/);
  assert.equal(JSON.stringify(store.get("wsA", "integrations/bot")), before);
  assert.equal(users[T.a].username, "Hamza's brand Bot");
  calls.length = 0;
  const bad = await bb.applyOwnProfile("wsA", { name: "my discord bot" });
  assert.match(bad.error, /Discord/);
  assert.equal(calls.filter((c) => c.method === "PATCH").length, 0);
  const { SETUP_HANDLERS } = await import("../src/jobs/handlers/setup.js");
  await assert.rejects(SETUP_HANDLERS.profile("wsA", { name: "my discord bot" }), /Discord/, "the save job fails, so the app saves nothing");
});

test("replacing the token switches the whole workspace to the new bot at once; the old token is never used again", async () => {
  await put("wsA", T.c);
  calls.length = 0;
  assert.equal((await asWs("wsA", () => discord.info())).bot.name, "cee");
  await asWs("wsA", () => discord.call("GET", "/guilds/1")).catch(() => {});
  assert.ok(calls.every((c) => c.token === T.c));
  assert.equal(store.get("wsA", "integrations/bot").botId, "333");
  assert.equal((await asWs("wsB", () => discord.info())).bot.name, "bravo", "other workspaces unaffected");
});

test("the name creators see comes from Discord, not the old name saved in the app", () => {
  store.set("wsA", "workspace/main", { guildId: "g1" });
  store.set("wsA", "config/g1", { botName: "Hamza's brand Bot" });
  assert.equal(botNameOf("wsA", "g1"), "cee", "the connected bot's real name");
  store.set("wsA", "discord/g1", { guildId: "g1", botName: "cee (server nickname)" });
  assert.equal(botNameOf("wsA", "g1"), "cee (server nickname)");
});

test("Moderator Chat privacy: only the workspace's own bot and moderators pass; any other bot fails it", async () => {
  const check = () => asWs("wsB", () => discord.channelPrivacy("G1", "C1"));
  priv = privBase();
  assert.deepEqual(await check(), { private: true, reasons: [] }, "moderators and the workspace's own bot");
  // Another bot through its own integration role.
  priv.channel.permission_overwrites.push({ id: "R777", type: 0, allow: VIEW, deny: "0" });
  let r = await check();
  assert.equal(r.private, false);
  assert.ok(r.reasons.some((x) => x.includes("Hamza's brand Bot bot can see it")), r.reasons.join("; "));
  // Another bot given a moderator role.
  priv = privBase(); priv.members.push({ user: { id: "778", bot: true, username: "Old Bot" }, roles: ["MOD"] });
  r = await check();
  assert.ok(!r.private && r.reasons.some((x) => x.includes("Old Bot bot")), r.reasons.join("; "));
  // Another bot with individual access.
  priv = privBase(); priv.extra.push({ user: { id: "779", bot: true, username: "Pharmlitalia TVC Test Bot" }, roles: [] });
  priv.channel.permission_overwrites.push({ id: "779", type: 1, allow: VIEW, deny: "0" });
  r = await check();
  assert.ok(!r.private && r.reasons.some((x) => x.includes("Pharmlitalia TVC Test Bot bot")), r.reasons.join("; "));
  // A bot with Administrator sees every channel.
  priv = privBase(); priv.guild.roles[3].permissions = ADMIN;
  r = await check();
  assert.ok(!r.private && r.reasons.some((x) => x.includes("Hamza's brand Bot bot")), r.reasons.join("; "));
  // Can't list members: other bots can't be ruled out, so it isn't confirmed private.
  priv = privBase(); priv.listFails = true;
  r = await check();
  assert.ok(!r.private && r.reasons.some((x) => x.includes("Server Members intent")), r.reasons.join("; "));
  // A human without moderator powers still fails it, as before.
  priv = privBase(); priv.extra.push({ user: { id: "6", username: "random" }, roles: [] });
  priv.channel.permission_overwrites.push({ id: "6", type: 1, allow: VIEW, deny: "0" });
  r = await check();
  assert.ok(!r.private && r.reasons.some((x) => x.includes("random has individual access")));
  // A truncated check never confirms privacy: too many individual overwrites to look up, or a member list cut off.
  priv = privBase();
  for (let i = 0; i < 26; i++) { priv.extra.push({ user: { id: String(9000 + i), username: "m" + i }, roles: ["MOD"] }); priv.channel.permission_overwrites.push({ id: String(9000 + i), type: 1, allow: VIEW, deny: "0" }); }
  r = await check();
  assert.ok(!r.private && r.reasons.some((x) => x.includes("too many to check")), r.reasons.join("; "));
  priv = privBase(); priv.huge = true;
  r = await check();
  assert.ok(!r.private && r.reasons.some((x) => x.includes("too many members")), r.reasons.join("; "));
  // Every call used the workspace's own bot token, never the shared or KREO bot.
  assert.ok(calls.filter((c) => c.path.startsWith("/guilds/G1") || c.path === "/channels/C1").every((c) => c.token === T.b));
});

test("a confirmed-private result is kept per workspace, server and bot: another workspace checks again with its own bot", async () => {
  const { modChannelProblem, forgetPrivacy } = await import("../src/chat/modChannel.js");
  const g = { guildId: "G1", channels: [{ id: "C1", name: "mods", everyoneCanView: false, perms: { view: true, send: true } }] };
  const s = { flagChannel: "C1" };
  priv = privBase(); forgetPrivacy();
  assert.equal(await asWs("wsB", () => modChannelProblem(g, s, "live")), "", "private for wsB's bot (bravo)");
  calls.length = 0;
  assert.equal(await asWs("wsB", () => modChannelProblem(g, s, "live")), "", "reused within 15 seconds");
  assert.equal(calls.length, 0, "no Discord calls for the cached result");
  // wsA's bot (cee) is another bot to this channel: bravo can see it. wsB's confirmation must not count for wsA.
  const forA = await asWs("wsA", () => modChannelProblem(g, s, "live"));
  assert.ok(forA.includes("bravo bot can see it"), forA);
  assert.ok(calls.length > 0 && calls.every((c) => c.token === T.c), "checked again, with wsA's own bot");
  // A permission change in the server forgets it: the next alert reads Discord again.
  priv.channel.permission_overwrites.push({ id: "R777", type: 0, allow: VIEW, deny: "0" });
  forgetPrivacy("G1");
  assert.ok((await asWs("wsB", () => modChannelProblem(g, s, "live"))).includes("Hamza's brand Bot bot"));
  priv = privBase(); forgetPrivacy();
});

test("disconnecting one workspace's bot pauses only that workspace", async () => {
  await bb.botRoute({ m: "DELETE", user: owner("wsA") });
  calls.length = 0;
  assert.equal(bb.hasOwnBot("wsA"), false);
  assert.equal((await asWs("wsA", () => discord.info())).configured, false);
  await assert.rejects(asWs("wsA", () => discord.send("1", "hi")));
  assert.equal(calls.length, 0, "no fallback to the shared or KREO bot");
  assert.equal(store.get("wsA", "integrations/bot"), null);
  assert.equal((await asWs("wsB", () => discord.info())).bot.name, "bravo");
});

test("restart: saved bots are restored per workspace with their own tokens; a disconnected bot stays disconnected", async () => {
  const again = await import("../src/brandBots.js?restart=1");
  assert.ok(again.hasOwnBot("wsB"));
  assert.equal(again.hasOwnBot("wsA"), false);
  calls.length = 0;
  assert.equal((await asWs("wsB", () => discord.info())).bot.name, "bravo");
  assert.ok(calls.every((c) => c.token === T.b));
});

test("the official KREO bot is untouched: own token, own identity, never used for a workspace", async () => {
  const k = await kreo.info();
  assert.equal(k.configured, true);
  assert.equal(k.bot.id, "900");
  assert.equal(k.bot.name, "KREO");
  assert.equal(by(T.kreo, "PATCH").length, 0, "never renamed");
  assert.ok(by(T.kreo).every((c) => c.method === "GET" && ["/users/@me", "/oauth2/applications/@me"].includes(c.path)), "only identity reads (to refuse it as a workspace bot)");
  assert.equal(by(T.shared, "PATCH").length, 0);
  assert.ok(by(T.shared).every((c) => c.path === "/users/@me"), "the old shared bot is only read to refuse it");
});

let failed = 0;
for (const [name, fn] of tests) {
  try { await fn(); console.log("  ✅ " + name); } catch (e) { failed++; console.log("  ❌ " + name + "\n     " + (e.stack || e.message).split("\n").slice(0, 4).join("\n     ")); }
}
try { rmSync(dir, { recursive: true, force: true }); } catch { /* the database file is still open on Windows */ }
console.log(failed ? `\n${failed} of ${tests.length} bot tests failed.` : `\nAll ${tests.length} bot tests passed.`);
process.exit(failed ? 1 : 0);
