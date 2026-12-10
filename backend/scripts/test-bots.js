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
