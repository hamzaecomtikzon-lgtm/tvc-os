/*
 * Tests for the official bot's identity (backend/src/kreo.js + discord.js): Discord is the source of truth
 * for its name and avatar. A rename in the Developer Portal shows on page open, on Refresh, on
 * connect/restart, from the gateway (READY / USER_UPDATE) and after the short cache expires, with no
 * restart or redeploy. Customer bots keep their identity cache exactly as before.
 *
 *   npm run test:identity
 *
 * Discord is mocked (fetch): nothing reaches Discord and no message is sent.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";

const dir = mkdtempSync(join(tmpdir(), "kreo-identity-"));
process.env.DATABASE_FILE = join(dir, "test.db");
process.env.KREO_SECRET_KEY ||= "test-secret";
process.env.KREO_PLATFORM_ADMINS = "owner@example.com";
process.env.KREO_DISCORD_GATEWAY = "off"; // no live socket in tests; gateway events are fed in directly
const tok = (c) => c.repeat(24) + "." + c.repeat(6) + "." + c.repeat(27);
const KREO = tok("k"), BRAND = tok("b");
process.env.KREO_DISCORD_BOT_TOKEN = KREO;
process.env.KREO_DISCORD_CLIENT_ID = "1575586984401829989";

// What Discord says about each bot right now. Tests change it the way the Developer Portal would.
const users = {
  [KREO]: { id: "1575586984401829989", username: "Kreo", global_name: "Kreo", discriminator: "4257", bot: true, avatar: null },
  [BRAND]: { id: "222", username: "bravo", discriminator: "0", bot: true, avatar: null },
};
let meCalls = 0;
globalThis.fetch = async (url, opts = {}) => {
  const auth = String(opts.headers?.Authorization || "").replace(/^Bot /, "");
  const path = String(url).replace(/^https:\/\/discord\.com\/api\/v10/, "");
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  if (!users[auth]) return json({ message: "401: Unauthorized" }, 401);
  if (path === "/users/@me") { meCalls++; return json(users[auth]); }
  if (path.startsWith("/users/@me/guilds")) return json([{ id: "1570178185038135416", name: "Testing Server", approximate_member_count: 10, icon: null }]);
  if (path === "/applications/@me") return json({ flags: 0 });
  if (opts.method && opts.method !== "GET") throw new Error(`unexpected write in test: ${opts.method} ${path}`);
  return json({});
};

const { kreoRoute, kreoConnection, onKreoEvent } = await import("../src/kreo.js");
const { createDiscord } = await import("../src/discord.js");
const admin = { email: "owner@example.com" };
const status = (fresh = false) => kreoRoute({ p: "/api/kreo/status", m: "GET", user: admin, readJson: async () => ({}), fresh });
const rename = (patch) => Object.assign(users[KREO], patch);

let passed = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test("shows the name and avatar Discord has, never a hardcoded one", async () => {
  const s = await status(true);
  assert.equal(s.bot.name, "Kreo");
  assert.equal(s.bot.id, "1575586984401829989");
  // No uploaded avatar: Discord's own default for discriminator 4257 (4257 % 5 = 2), as Discord shows it.
  assert.equal(s.bot.avatar, "https://cdn.discordapp.com/embed/avatars/2.png");
});

test("a Developer Portal rename shows on page open (fresh read)", async () => {
  rename({ username: "circl", global_name: "circl" });
  assert.equal((await status()).bot.name, "Kreo", "the 15s poll may still use the short cache");
  const before = meCalls;
  assert.equal((await status(true)).bot.name, "circl");
  assert.equal(meCalls, before + 1, "fresh asks Discord exactly once");
});

test("an uploaded avatar replaces the default", async () => {
  rename({ avatar: "abc123" });
  const s = await status(true);
  assert.equal(s.bot.avatar, "https://cdn.discordapp.com/avatars/1575586984401829989/abc123.png?size=128");
});

test("USER_UPDATE from the gateway updates the identity without a request", async () => {
  const before = meCalls;
  await onKreoEvent("USER_UPDATE", { ...users[KREO], username: "circl2", global_name: "circl2", avatar: "def456" });
  const s = await status();
  assert.equal(s.bot.name, "circl2");
  assert.match(s.bot.avatar, /def456/);
  assert.equal(meCalls, before, "taken from the event, no extra Discord call");
});

test("READY carries the current identity", async () => {
  await onKreoEvent("READY", { user: { ...users[KREO], username: "circl", global_name: "circl", avatar: null }, guilds: [] });
  const s = await status();
  assert.equal(s.bot.name, "circl");
  assert.equal(s.bot.avatar, "https://cdn.discordapp.com/embed/avatars/2.png");
});

test("an event about another user never replaces the bot's identity", async () => {
  await onKreoEvent("USER_UPDATE", { id: "999", username: "someone", global_name: "Someone", avatar: null });
  assert.equal((await status()).bot.name, "circl");
});

test("connect/restart re-read the identity", async () => {
  rename({ username: "circl", global_name: "circl", avatar: "zzz" });
  const s = await kreoRoute({ p: "/api/kreo/connection", m: "POST", user: admin, readJson: async () => ({ action: "restart" }) });
  assert.match(s.bot.avatar, /zzz/);
});

test("brands see the same live identity (Add the official bot card)", async () => {
  rename({ username: "circl", global_name: "circl", avatar: null });
  await status(true);
  const k = await kreoConnection("1570178185038135416");
  assert.equal(k.bot.name, "circl");
  assert.equal(k.bot.avatar, "https://cdn.discordapp.com/embed/avatars/2.png");
  assert.equal(k.inviteUrl.includes("client_id=1575586984401829989"), true, "same application, same invite");
});

test("the cached identity expires after 5 minutes", async () => {
  rename({ username: "circl-later", global_name: "circl-later" });
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 5 * 60_000 + 1;
    assert.equal((await status()).bot.name, "circl-later");
  } finally {
    Date.now = realNow;
  }
});

test("a new-style username (no discriminator) gets Discord's id-based default avatar", async () => {
  const c = createDiscord({ getToken: () => BRAND });
  const info = await c.info();
  assert.equal(info.bot.avatarDefault, `https://cdn.discordapp.com/embed/avatars/${Number((222n >> 22n) % 6n)}.png`);
});

test("customer bots: cache unchanged (no expiry), avatar field unchanged", async () => {
  const c = createDiscord({ getToken: () => BRAND });
  const a = await c.info();
  assert.equal(a.bot.avatar, null, "customer bot avatar stays null when none uploaded");
  users[BRAND].username = "bravo-renamed";
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 24 * 3600_000;
    assert.equal((await c.info()).bot.name, "bravo", "no time-based refresh for customer bots");
  } finally {
    Date.now = realNow;
    users[BRAND].username = "bravo";
  }
});

test("the status route stays platform-admin only", async () => {
  await assert.rejects(kreoRoute({ p: "/api/kreo/status", m: "GET", user: { email: "brand@example.com" }, readJson: async () => ({}), fresh: true }), /Not found/);
});

for (const [name, fn] of tests) {
  try {
    await fn();
    passed++;
    console.log("  ok  ", name);
  } catch (e) {
    console.error("  FAIL", name, "\n      ", e.message);
    process.exitCode = 1;
  }
}
console.log(`\n${passed}/${tests.length} passed`);
try { rmSync(dir, { recursive: true, force: true }); } catch {}
