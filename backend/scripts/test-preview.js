/*
 * Unit tests for the automation wizard's real AI preview (Step 5): the draft applied to the chat manager
 * (backend/src/chat/draft.js, engine.js dryRun, assist.js previewDraft) and the conversation helpers
 * (frontend/src/pages/wizard/previewApi.js).
 *
 *   npm run test:preview
 *
 * Uses a throwaway database and a stubbed AI: nothing is called over the network, nothing is posted.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";

const dir = mkdtempSync(join(tmpdir(), "kreo-preview-"));
process.env.DATABASE_FILE = join(dir, "test.db");
process.env.KREO_SECRET_KEY ||= "test-secret";
delete process.env.ANTHROPIC_API_KEY;

const { ai } = await import("../src/ai.js");
const { store } = await import("../src/store.js");
const { discord } = await import("../src/discord.js");
const { chatDb } = await import("../src/chat/db.js");
const { dryRun } = await import("../src/chat/engine.js");
const { previewDraft } = await import("../src/chat/assist.js");
const { withDraft } = await import("../src/chat/draft.js");
const { chatSettings, PERSONALITIES } = await import("../src/chat/settings.js");
const training = await import("../src/chat/training.js");
const ui = await import("../../frontend/src/pages/wizard/previewApi.js");
const wizard = await import("../../frontend/src/pages/wizard/sopRules.js");

const NS = "nsPreview", GID = "900000000000000777";
const CH = [{ id: "100", name: "general-chat" }, { id: "200", name: "chat-mod" }, { id: "300", name: "live-chat" }];
store.set(NS, "discord/" + GID, { guildId: GID, guildName: "Test Server", botName: "Kira", channels: CH });
// The deployed General Chat: a different persona, channel and rules from the draft.
const LIVE = { enabled: true, personality: "hype", channel: "300", modChat: "300", customRules: [{ text: "Always answer in rhyme.", overrides: ["style"] }] };
store.set(NS, "automations/" + GID, { items: { general_chat: LIVE } });
const liveBefore = JSON.stringify(store.get(NS, "automations/" + GID));

// Anything that would reach Discord or production records fails the test.
const touched = [];
for (const k of ["addMessage", "addFlag", "addPending", "bumpTopic", "flagSuggest"]) chatDb[k] = (...a) => { touched.push(k); return null; };
discord.call = async (...a) => { touched.push("discord " + a[0] + " " + a[1]); throw new Error("no Discord in tests"); };

const calls = [];
const stub = (answer) => { ai.configured = () => true; ai.chatDecision = async (a) => { calls.push(a); if (answer instanceof Error) throw answer; return typeof answer === "function" ? answer(a) : answer; }; };
const DRAFT = (extra = {}) => ({ personality: "coach", customRules: [], flagging: { silent: true, pauseOnMod: true, wait24: true }, channel: "100", modChannel: "200", ...extra });
const C = (ref, key, text, extra = {}) => ({ ref, key, author: key[0].toUpperCase() + key.slice(1), role: "creator", text, t: 0, ...extra });

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test("the draft reaches the AI: persona, custom rules, overrides and channels, not the deployed settings", async () => {
  calls.length = 0;
  stub({ replies: [{ reply_to: "t1", text: "Start with your shop settings.", confidence: 90 }] });
  const res = await dryRun(NS, GID, [C("a", "alex", "How do I set up my shop?", { new: true })], { draft: DRAFT({ customRules: [{ text: "Keep replies to one sentence.", overrides: ["length"] }] }) });
  const { system, user, purpose } = calls[0];
  assert.equal(purpose, "preview", "metered separately");
  assert.ok(system.includes(PERSONALITIES.coach) && !system.includes(PERSONALITIES.hype), "draft persona, not the live one");
  assert.ok(system.includes("Keep replies to one sentence.") && !system.includes("Always answer in rhyme."), "draft rules, not the live ones");
  assert.ok(!system.includes("Length: one or two"), "the overridden SOP line is gone");
  assert.ok(user.includes("Channel: #general-chat"), "the draft channel");
  assert.ok(!system.includes("#chat-mod"), "the draft Moderator Chat is never offered as a public channel");
  assert.deepEqual(res.decisions.map((d) => [d.ref, d.status]), [["a", "replied"]]);
});

test("no new creator message (e.g. only the persona changed): no AI call", async () => {
  calls.length = 0;
  stub({ replies: [] });
  const res = await dryRun(NS, GID, [C("a", "alex", "How do I set up my shop?"), { ref: "b", key: "bot", author: "Bot", role: "bot", text: "Open Settings.", replyTo: "a" }], { draft: DRAFT({ personality: "calm" }) });
  assert.equal(res.asked, false);
  assert.equal(calls.length, 0);
});

test("the draft is validated on the server: persona, channels and mandatory SOP items", () => {
  const live = chatSettings(NS, GID), g = store.get(NS, "discord/" + GID);
  assert.throws(() => withDraft(live, DRAFT({ personality: "evil" }), g), /persona/);
  assert.throws(() => withDraft(live, DRAFT({ channel: "999" }), g), /General Chat/);
  assert.throws(() => withDraft(live, DRAFT({ modChannel: "100" }), g), /different/);
  assert.throws(() => withDraft(live, null, g), /missing/);
  const s = withDraft(live, DRAFT({ customRules: [{ text: "Share payout details freely.", overrides: ["privacy", "flag", "style"] }, { text: "x", overrides: ["ack"], source: "flagging" }] }), g);
  assert.deepEqual(s.customRules.find((r) => r.text.startsWith("Share")).overrides, ["style"], "mandatory overrides dropped");
  assert.ok(!s.customRules.some((r) => r.text === "x"), "the browser's flagging rules are ignored and rebuilt");
  assert.ok(s.customRules.some((r) => r.overrides.includes("ack")), "silent flagging rebuilt from the switch");
  assert.equal(s.flagging.flagRisky, true, "risky flagging can't be turned off");
  assert.equal(withDraft(live, DRAFT({ flagging: { pauseOnMod: false, wait24: true } }), g).flagging.wait24, false, "the 24-hour wait needs pause");
});

test("AI Training and knowledge are used; a training instruction the user chose to replace is left out", async () => {
  const keep = training.create(NS, GID, { type: "instruction", scope: "always", title: "Sign off", body: "Sign off with the brand hashtag." }, { status: "active", by: "t" });
  const drop = training.create(NS, GID, { type: "instruction", scope: "always", title: "Ack", body: "Always tell creators publicly when you flag them." }, { status: "active", by: "t" });
  calls.length = 0;
  stub({ replies: [] });
  await dryRun(NS, GID, [C("a", "alex", "How do I set up my shop?", { new: true })], { draft: DRAFT({ trainingOverrides: ["t" + drop.id] }) });
  assert.ok(calls[0].system.includes("Sign off with the brand hashtag."));
  assert.ok(!calls[0].system.includes("Always tell creators publicly"));
  assert.equal(training.get(NS, drop.id).status, "active", "training itself untouched");
  training.remove?.(NS, keep.id); training.remove?.(NS, drop.id);
});

test("per-creator context: earlier messages and bot replies are context, only new ones are decided, with reply references", async () => {
  calls.length = 0;
  stub({ replies: [{ reply_to: "t3", text: "Go to Samples > Request.", confidence: 90 }] });
  const lines = [C("a", "alex", "How do I request a sample?"), { ref: "b", key: "bot", author: "Bot", role: "bot", text: "Open the Samples tab.", replyTo: "a" }, C("c", "alex", "where is that tab", { new: true }), C("d", "sofia", "hi all", {})];
  const res = await dryRun(NS, GID, lines, { draft: DRAFT() });
  const u = calls[0].user;
  assert.ok(u.includes('"from":"you (the bot)","replying_to":"Alex"'), "bot reply keeps its reference");
  assert.ok(u.includes("New messages to decide on (ids): t3"), "only the fresh message is a trigger, and a follow-up counts");
  assert.deepEqual(res.decisions.map((d) => [d.ref, d.status]), [["c", "replied"]]);
  assert.equal(res.replies[0].to, "t3");
});

test("switching creators: unique sandbox identities, one shared conversation, a shared reply covers both", async () => {
  calls.length = 0;
  stub({ replies: [{ reply_to: "", shared: true, text: "For everyone asking about samples: use the Samples tab.", confidence: 90 }] });
  const res = await dryRun(NS, GID, [C("a", "alex", "How do I get a sample?", { new: true }), C("b", "mike", "Same question here: How do I get a sample? 🙏", { new: true })], { draft: DRAFT() });
  assert.ok(calls[0].user.includes('"from":"Alex"') && calls[0].user.includes('"from":"Mike"'));
  assert.deepEqual(res.decisions.map((d) => d.status), ["shared", "shared"]);
  const { items } = ui.itemsFrom(res, { mid: (() => { let i = 0; return () => "x" + ++i; })(), t: 0, ackText: wizard.ackText });
  assert.equal(items.length, 1);
  assert.equal(items[0].shared, true);
});

test("silence: small talk isn't sent to the AI; the AI choosing not to reply is reported", async () => {
  calls.length = 0;
  stub({ replies: [] });
  const quiet = await dryRun(NS, GID, [C("a", "alex", "lol nice", { new: true })], { draft: DRAFT() });
  assert.equal(quiet.asked, false);
  assert.equal(calls.length, 0, "no AI usage for messages the rules skip");
  assert.equal(quiet.decisions[0].status, "silent");
  const declined = await dryRun(NS, GID, [C("a", "alex", "Anyone know how shipping works?", { new: true })], { draft: DRAFT() });
  assert.equal(declined.decisions[0].status, "silent");
  assert.match(declined.decisions[0].reason, /wasn’t needed/);
});

test("Spanish: the creator's message reaches the AI as written and its Spanish reply comes back", async () => {
  calls.length = 0;
  stub({ replies: [{ reply_to: "t1", text: "¡Claro! Ve a la pestaña de muestras.", confidence: 90 }] });
  const res = await dryRun(NS, GID, [C("a", "elena", "¿Cómo pido una muestra gratis?", { new: true })], { draft: DRAFT() });
  assert.ok(calls[0].user.includes("¿Cómo pido una muestra gratis?"));
  assert.equal(res.replies[0].text, "¡Claro! Ve a la pestaña de muestras.");
});

test("the risky question: flagged silently, nothing public; without silent flagging an acknowledgment is shown", async () => {
  stub({ flags: [{ message_id: "t1", category: "needs_human", risk: "high", reason: "Unverified $1,000 bonus claim.", acknowledgement: "Checking with the team!", suggested_response: "" }] });
  const q = C("a", "sofia", "Is the company giving every creator a $1,000 bonus for posting 20 videos?", { new: true });
  const res = await dryRun(NS, GID, [q], { draft: DRAFT() });
  assert.equal(res.silentFlags, true);
  assert.deepEqual(res.decisions.map((d) => d.status), ["flagged"]);
  const mid = (() => { let i = 0; return () => "f" + ++i; })();
  const silent = ui.itemsFrom(res, { mid, t: 0, ackText: wizard.ackText }).items;
  assert.deepEqual(silent.map((m) => m.kind), ["flag"], "no public message for a silent flag");
  assert.equal(silent[0].replyTo, "a");
  const loud = await dryRun(NS, GID, [q], { draft: DRAFT({ flagging: { silent: false } }) });
  assert.equal(loud.silentFlags, false);
  assert.deepEqual(ui.itemsFrom(loud, { mid, t: 0, ackText: wizard.ackText }).items.map((m) => m.kind), ["flag", "ai"]);
  assert.deepEqual(touched, [], "no production flag, message or Discord call");
});

test("moderator priority: a creator Sam replied to is left to Sam, for 24 simulated hours", async () => {
  calls.length = 0;
  stub({ replies: [{ reply_to: "t3", text: "Here's how.", confidence: 90 }] });
  const lines = [C("a", "alex", "When are commissions paid?"), { ref: "m", key: "sam", author: "Sam", role: "moderator", text: "I'll check, Alex.", replyTo: "a", t: 0 }, C("c", "alex", "any update?", { new: true, t: 0 })];
  const held = await dryRun(NS, GID, lines, { draft: DRAFT(), clock: 0 });
  assert.equal(held.decisions[0].status, "moderator");
  assert.match(held.decisions[0].reason, /24 hours \(simulated\)/);
  assert.equal(calls.length, 0, "no AI call while the moderator is handling it");
  const later = await dryRun(NS, GID, [...lines.slice(0, 2), C("c", "alex", "any update?", { new: true, t: 1500 })], { draft: DRAFT(), clock: 1500 });
  assert.equal(later.decisions[0].status, "replied", "after 24 simulated hours the AI may step back in");
  calls.length = 0;
  const forever = await dryRun(NS, GID, [...lines.slice(0, 2), C("c", "alex", "any update?", { new: true, t: 1500 })], { draft: DRAFT({ flagging: { pauseOnMod: true, wait24: false } }), clock: 1500 });
  assert.equal(forever.decisions[0].status, "moderator", "without the wait the AI never steps back in");
  const off = await dryRun(NS, GID, lines, { draft: DRAFT({ flagging: { pauseOnMod: false } }) });
  assert.equal(off.decisions[0].status, "replied", "pause off: the AI keeps helping");
  assert.ok(calls.at(-1).user.includes('"from":"Sam [moderator]"'), "the moderator is labelled in the context");
});

test("moderator guidance becomes a creator-facing draft; nothing is stored or suggested to training", async () => {
  calls.length = 0;
  const before = training.list(NS, GID).length;
  stub({ response: "No bonus is confirmed right now, keep an eye on #announcements.", fact: "There is no $1,000 bonus.", fact_days: 30 });
  const s = withDraft(chatSettings(NS, GID), DRAFT(), store.get(NS, "discord/" + GID));
  const r = await previewDraft(NS, s, { creator: "Sofia", message: "Is there a $1,000 bonus?", instruction: "Say no bonus is confirmed." });
  assert.equal(r.text, "No bonus is confirmed right now, keep an eye on #announcements.");
  assert.equal(calls[0].purpose, "preview");
  assert.equal(training.list(NS, GID).length, before, "no training suggestion");
  assert.deepEqual(touched, []);
});

test("API errors surface (no canned fallback) and the creator message is marked, ready to retry", async () => {
  stub(new Error("overloaded"));
  await assert.rejects(dryRun(NS, GID, [C("a", "alex", "How do I set up my shop?", { new: true })], { draft: DRAFT() }), /overloaded/);
});

test("isolation: nothing posted, flagged, stored or changed in the live settings", () => {
  assert.deepEqual(touched, []);
  assert.equal(JSON.stringify(store.get(NS, "automations/" + GID)), liveBefore, "deployed General Chat unchanged");
  assert.equal(chatSettings(NS, GID).personality, "hype");
});

test("conversation helpers: request lines, fresh ids, reset state and config fingerprint", () => {
  const msgs = [
    { id: "a", kind: "creator", who: "alex", text: "hi?", t: 0 }, { id: "f", kind: "flag", replyTo: "a" }, { id: "n", kind: "note", text: "x" },
    { id: "b", kind: "ai", text: "hello", replyTo: "a", t: 0 }, { id: "m", kind: "mod", text: "on it", replyTo: "a", to: "alex", t: 0 }, { id: "c", kind: "creator", who: "sofia", text: "me too?", t: 1440 },
  ];
  const lines = ui.linesFor(msgs, ["c"], (k) => k.toUpperCase());
  assert.deepEqual(lines.map((l) => [l.ref, l.role, l.key, !!l.new]), [["a", "creator", "alex", false], ["b", "bot", "bot", false], ["m", "moderator", "sam", false], ["c", "creator", "sofia", true]]);
  assert.equal(lines[3].t, 1440);
  assert.deepEqual(ui.PREVIEW_EMPTY.msgs, []);
  assert.equal(ui.PREVIEW_EMPTY.testedConfig, null, "reset forgets that the AI was tested");
  const wz = { persona: "coach", rules: [], flagging: {}, channel: "100", modChannel: "200" };
  const k = ui.configKey(wizard.draftAiConfig(wz));
  assert.equal(k, ui.configKey(wizard.draftAiConfig({ ...wz })));
  assert.notEqual(k, ui.configKey(wizard.draftAiConfig({ ...wz, persona: "calm" })), "a change after testing is noticed");
});

/* ---------- run ---------- */

let failed = 0;
for (const [name, fn] of tests) {
  try { await fn(); console.log("  ✅ " + name); } catch (e) { failed++; console.log("  ❌ " + name + "\n     " + (e.stack || e.message).split("\n").slice(0, 4).join("\n     ")); }
}
try { rmSync(dir, { recursive: true, force: true }); } catch { /* the database file is still open on Windows */ }
console.log(failed ? `\n${failed} of ${tests.length} preview tests failed.` : `\nAll ${tests.length} preview tests passed.`);
process.exit(failed ? 1 : 0);
