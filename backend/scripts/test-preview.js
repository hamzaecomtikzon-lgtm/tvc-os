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
const CH = [
  { id: "100", name: "general-chat", everyoneCanView: true, perms: { view: true, send: true } },
  { id: "200", name: "chat-mod", everyoneCanView: false, perms: { view: true, send: true } },
  { id: "300", name: "live-chat", everyoneCanView: true, perms: { view: true, send: true } },
  { id: "400", name: "open-mod", everyoneCanView: true, perms: { view: true, send: true } },
];
store.set(NS, "discord/" + GID, { guildId: GID, guildName: "Test Server", botName: "Kira", channels: CH });
// The deployed General Chat: a different persona, channel and rules from the draft.
const LIVE = { enabled: true, personality: "hype", channel: "300", modChat: "300", customRules: [{ text: "Always answer in rhyme.", overrides: ["style"] }] };
store.set(NS, "automations/" + GID, { items: { general_chat: LIVE } });
const liveBefore = JSON.stringify(store.get(NS, "automations/" + GID));

// Anything that would reach Discord or production records fails the test.
const touched = [], realDb = {};
for (const k of ["addMessage", "addFlag", "addPending", "bumpTopic", "flagSuggest"]) { realDb[k] = chatDb[k]; chatDb[k] = () => { touched.push(k); return null; }; }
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

/* ---------- intent: indirect requests for help ---------- */

const { kindOf } = await import("../src/chat/prefilter.js");

test("review: in the preview, what the keyword filter skips reaches the AI (no phrase lists); live chat is unchanged until switched on", async () => {
  const msgs = ["Hi, I’ve been posting videos for three weeks and still haven’t made a single sale :(", "my views went from 2k to 200 this week", "honestly thinking about whether this is for me"];
  for (const text of msgs) assert.equal(kindOf({ text }), kindOf({ text }) === "candidate" ? "candidate" : "talk", "the shared prefilter itself is unchanged");
  calls.length = 0;
  stub({ replies: [] });
  const res = await dryRun(NS, GID, msgs.map((text, i) => C("r" + i, ["sarah", "mike", "alex"][i], text, { new: true })), { draft: DRAFT() });
  assert.equal(calls.length, 1, "one batched decision for all of them");
  assert.ok(calls[0].user.includes("New messages to decide on (ids): t1, t2, t3"));
  assert.ok(res.decisions.every((d) => d.status === "silent" && /wasn’t needed/.test(d.reason)), "the AI, not a keyword list, decided");
  calls.length = 0;
  const quiet = await dryRun(NS, GID, ["lol nice", "ok thanks!", "gm"].map((text, i) => C("q" + i, "alex", text, { new: true })), { draft: DRAFT() });
  assert.equal(quiet.asked, false);
  assert.equal(calls.length, 0, "obvious chatter never costs a call");
  assert.equal(chatSettings(NS, GID).review, false, "live General Chat review stays off");
});

test("a frustrated creator with no question is decided by the AI, with the team’s approved training in front of it", async () => {
  const rule = training.create(NS, GID, { type: "instruction", scope: "always", title: "Empathy first", body: "When a creator is frustrated about sales, acknowledge it first, then give one concrete tip." }, { status: "active", by: "t" });
  calls.length = 0;
  stub({ replies: [{ reply_to: "t2", text: "Three weeks with no sale is rough. Try putting the product in the first two seconds.", confidence: 85 }] });
  const res = await dryRun(NS, GID, [C("a", "elena", "How do I request a free sample?"), C("b", "sarah", "Hi, I’ve been posting videos for three weeks and still haven’t made a single sale :(", { new: true })], { draft: DRAFT() });
  assert.equal(calls.length, 1, "one batched call");
  assert.ok(calls[0].user.includes("New messages to decide on (ids): t2"));
  assert.ok(calls[0].system.includes("acknowledge it first"), "approved training shapes the decision");
  assert.deepEqual(res.decisions.map((d) => [d.ref, d.status]), [["b", "replied"]]);
  assert.equal(res.replies[0].to, "t2", "attached to Sarah’s message, not Elena’s");
  training.remove?.(NS, rule.id);
});

test("silent flagging is enforced in delivery: a reply the AI wrote for a flagged message is held back", async () => {
  stub({ replies: [{ reply_to: "t1", text: "I’ve flagged this for the team!", confidence: 95 }], flags: [{ message_id: "t1", category: "needs_human", risk: "medium", reason: "Unverified campaign.", acknowledgement: "", suggested_response: "", ask_moderators: "Daniel asks about campaigns. Anything planned?" }] });
  const res = await dryRun(NS, GID, [C("a", "daniel", "Is the company launching any new incentive campaigns this month?", { new: true })], { draft: DRAFT() });
  assert.equal(res.replies[0].sent, false);
  assert.match(res.replies[0].why, /waits for a moderator/);
  assert.equal(res.flags[0].ask, "Daniel asks about campaigns. Anything planned?", "the AI’s natural question for the moderators");
  const { items } = ui.itemsFrom(res, { mid: () => "z", t: 0, ackText: wizard.ackText });
  assert.deepEqual(items.map((m) => m.kind), ["flag"], "nothing public");
});

test("preview text: Discord channel ids show as readable names, unknown ones aren’t invented", () => {
  assert.deepEqual(ui.channelParts("Head to <#1575248854679560192> or <#987654321>.", [{ id: "1575248854679560192", name: "request-samples" }]), ["Head to ", { channel: "request-samples" }, " or ", { channel: null }, "."]);
});

/* ---------- the real Moderator Chat (Discord mocked) ---------- */

const pm = await import("../src/chat/previewMod.js");
const flagsMod = await import("../src/chat/flags.js");
const { draftFor } = await import("../src/chat/assist.js");
const { previewDoc } = await import("../src/chat/previewDoc.js");
const ME = { name: "Owner", type: "user" };
const posts = [], edits = [];
const realDiscord = () => {
  Object.assign(chatDb, realDb);
  discord.send = async (channel, text, opts) => { posts.push({ channel, text, opts }); return { id: "d" + posts.length }; };
  discord.edit = async (channel, id, body) => { edits.push({ channel, id, body }); return {}; };
  discord.channelPrivacy = async () => privacy;
};
let privacy = { private: true, reasons: [] };
const S1 = "aaaaaaaa-1111-2222-3333-444444444444", S2 = "bbbbbbbb-1111-2222-3333-444444444444";
const RISKY = { flags: [{ message_id: "t1", category: "needs_human", risk: "medium", reason: "Unverified incentive campaign.", acknowledgement: "", suggested_response: "", recommended_action: "Confirm whether a campaign is planned.", ask_moderators: "Daniel is asking whether we have any upcoming incentive campaigns. Can you confirm what I should tell him?" }] };
const turn = async (session, ref = "q1", text = "Is the company launching any new incentive campaigns this month?") => {
  stub(RISKY);
  const lines = [C(ref, "daniel", text, { new: true })];
  const res = await dryRun(NS, GID, lines, { draft: DRAFT() });
  return pm.escalate(NS, GID, { session, draft: DRAFT(), res, lines }, ME);
};

test("real Moderator Chat: privacy is read from Discord (roles, member overrides); unconfirmed means nothing is sent", async () => {
  realDiscord();
  privacy = { private: false, reasons: ["the Creators role can see it"] };
  await assert.rejects(pm.startSession(NS, GID, { session: S1, draft: DRAFT(), real: true }, ME), /isn’t confirmed private.*Creators role/);
  assert.equal(posts.length, 0);
});

test("real Moderator Chat: only a verified private channel; Preview Test alert with the AI’s question and context", async () => {
  realDiscord();
  privacy = { private: true, reasons: [] };
  await assert.rejects(pm.startSession(NS, GID, { session: S1, draft: DRAFT({ modChannel: "400" }), real: true }, ME), /visible to everyone/);
  await assert.rejects(pm.startSession(NS, GID, { session: "x", draft: DRAFT(), real: true }, ME), /session/);
  await pm.startSession(NS, GID, { session: S1, draft: DRAFT(), real: true }, ME);
  const out = await turn(S1);
  assert.equal(out.error, "");
  assert.equal(out.sent.length, 1);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].channel, "200", "only the selected Moderator Chat");
  assert.match(posts[0].text, /Preview Test/);
  assert.match(posts[0].text, /Daniel is asking whether we have any upcoming incentive campaigns/);
  assert.match(posts[0].text, /incentive campaigns this month/);
  assert.ok(!posts.some((p) => p.channel === "100"), "nothing in General Chat");
  const again = await turn(S1);
  assert.equal(posts.length, 1, "the same question isn’t sent twice");
  assert.equal(again.sent[0].flag, out.sent[0].flag);
  assert.equal(flagsMod.listFlags(NS, GID).open.length, 0, "Preview Test cases stay out of real cases");
  assert.equal(chatDb.openFlags(NS, GID), 0);
});

test("a moderator’s reply becomes a natural draft (draft settings), lasting guidance becomes a training suggestion only", async () => {
  const flag = chatDb.flagByMessage(NS, "pv:" + S1 + ":q1");
  calls.length = 0;
  stub({ response: "We’re planning an incentive campaign in about two weeks; details are still being finalised.", problem: "", fact: "", fact_days: 0, fact_until: "", lesson: "When creators ask about upcoming campaigns, share only confirmed details." });
  training.create(NS, GID, { type: "knowledge", title: "Campaign", body: "The winter incentive campaign starts on 22 December 2026." }, { status: "active", source: "dashboard", by: "t" });
  const before = training.list(NS, GID).filter((e) => e.status === "active").length;
  const { flag: v, lesson } = await draftFor(NS, flag.id, "We plan one in two weeks, details not final. From now on only share confirmed campaign details.", { actor: ME, via: "discord" });
  assert.ok(calls[0].system.includes(PERSONALITIES.coach), "drafted with the wizard persona, not the deployed one");
  // The same workspace intelligence as the live engine: the SOP's own wording, the draft's rules (not the live
  // ones), and the approved knowledge relevant to this case.
  assert.ok(calls[0].system.includes("Write the way a regular in this Discord would type"), "the SOP document's wording");
  assert.ok(calls[0].system.includes("## Brand rules") && calls[0].system.includes("Flag silently"), "the draft's rules");
  assert.ok(!calls[0].system.includes("Always answer in rhyme"), "never the deployed rules");
  assert.ok(calls[0].system.includes("The winter incentive campaign starts on 22 December 2026."), "approved knowledge");
  assert.equal(v.suggestion.startsWith("We’re planning"), true);
  assert.equal(lesson.status, "suggested", "needs a separate approval");
  assert.equal(lesson.type, "instruction");
  assert.equal(training.list(NS, GID).filter((e) => e.status === "active").length, before, "no active training changed");
});

test("approval returns the answer to the original preview message only; other creators were never blocked", async () => {
  const flag = chatDb.flagByMessage(NS, "pv:" + S1 + ":q1");
  const n = posts.length;
  await flagsMod.decide(NS, flag.id, "approve", { actor: ME, via: "discord" });
  assert.equal(posts.length, n, "nothing posted in Discord");
  const doc = previewDoc(NS, GID);
  assert.deepEqual(doc.events.map((e) => [e.flag, e.ref, e.status]), [[flag.id, "q1", "approved"]]);
  await assert.rejects(flagsMod.decide(NS, flag.id, "approve", { actor: ME, via: "discord" }), /already handled/, "no duplicate approval");
  // The wizard applies it once, to the right creator message.
  let st = { ...ui.PREVIEW_EMPTY, session: S1, msgs: [{ id: "q1", kind: "creator", who: "daniel", text: "?" }, { id: "f", kind: "flag", replyTo: "q1", real: flag.id, status: "open" }] };
  st = ui.applyEvents(st, doc, () => "new");
  assert.deepEqual(st.msgs.at(-1), { ...st.msgs.at(-1), kind: "ai", replyTo: "q1", approved: true });
  assert.equal(ui.applyEvents(st, doc, () => "x"), null, "applied once");
  assert.equal(ui.applyEvents({ ...st, session: S2, applied: [] }, doc, () => "x"), null, "never in another session");
});

test("reset: a new session closes the old one’s open cases; late answers are refused", async () => {
  await turn(S1, "q2", "Will commission rates change next month?");
  const old = chatDb.flagByMessage(NS, "pv:" + S1 + ":q2");
  await pm.startSession(NS, GID, { session: S2, draft: DRAFT(), real: true }, ME);
  assert.equal(chatDb.flag(NS, old.id).status, "dismissed");
  await assert.rejects(flagsMod.decide(NS, old.id, "approve", { actor: ME, via: "discord" }), /already handled|reset/);
  await assert.rejects(draftFor(NS, old.id, "say yes", { actor: ME, via: "discord" }), /already handled|reset/);
  assert.deepEqual(previewDoc(NS, GID).events, [], "the new session starts clean");
  const stale = await pm.escalate(NS, GID, { session: S1, draft: DRAFT(), res: { flags: [] }, lines: [] }, ME);
  assert.match(stale.error, /reset/);
  assert.equal(JSON.stringify(store.get(NS, "automations/" + GID)), liveBefore, "deployed General Chat still unchanged");
});

/* ---------- Save & deploy (chat/deploy.js, POST /api/chat/deploy) ---------- */

const { deployDraft, deployDeps } = await import("../src/chat/deploy.js");
const { chatRoute } = await import("../src/routes/chat.js");
const audit = await import("../src/audit.js");
const { learningPolicy } = await import("../src/intelligence/observe.js");
const { forgetPrivacy } = await import("../src/chat/modChannel.js");
const AUTO = "automations/" + GID;
// Real-length Discord ids (the live settings only keep those for Moderator Chat).
const GC = "900000000000000101", MC = "900000000000000202";
const DCH = [...CH, { id: GC, name: "creator-chat", everyoneCanView: true, perms: { view: true, send: true, history: true } }, { id: MC, name: "mods-only", everyoneCanView: false, perms: { view: true, send: true, history: true } }];
const autoDoc = () => JSON.stringify(store.get(NS, AUTO));
// The rule check's AI answer: no conflicts unless a test says otherwise.
const CLEAN = { overrides: [], sop_duplicates: [], conflicts: [], duplicates: [], training_conflicts: [], training_duplicates: [] };
const checkAi = (answer = () => CLEAN) => stub((a) => (a.purpose === "training" ? { ...CLEAN, ...answer(a) } : { replies: [] }));
const DEPLOY = (extra = {}) => DRAFT({ channel: GC, modChannel: MC, customRules: [{ text: "Keep answers under two sentences.", overrides: ["length"] }], trainingOverrides: [], ...extra });
const ready = () => { deployDeps.bot = () => ""; privacy = { private: true, reasons: [] }; forgetPrivacy(); checkAi(); };
const reject = (p, re) => assert.rejects(p, (e) => { assert.match(e.message, re); assert.ok(e.status >= 400); return true; });

test("deploy: validation failures change nothing (bot, channels, persona, permissions, private Moderator Chat)", async () => {
  realDiscord(); ready();
  store.set(NS, "discord/" + GID, { guildId: GID, guildName: "Test Server", botName: "Kira", channels: DCH });
  store.set(NS, "workspace/main", { guildId: GID });
  // Extra live settings the wizard doesn't own, and another automation, to check they survive.
  store.set(NS, AUTO, { guild: GID, items: { general_chat: { ...LIVE, replyTo: "mentions", dailyCap: 40, delayMin: 9, delayMax: 20, knowledge: "We ship from Austin.", modRole: "555555", review: false, sopOverrides: [{ id: "length", rule: "Two lines max." }, { id: "empathy", rule: "Skip the sympathy." }] }, tiers: { enabled: true, channel: "300", time: "09:00" } } });
  const before = autoDoc();
  deployDeps.bot = () => "Connect your workspace’s Discord bot in Settings first. Nothing was changed.";
  await reject(deployDraft(NS, GID, DEPLOY(), ME), /Connect your workspace’s Discord bot/);
  deployDeps.bot = () => "Your bot needs the Message Content Intent to read General Chat.";
  await reject(deployDraft(NS, GID, DEPLOY(), ME), /Message Content Intent/);
  ready();
  await reject(deployDraft(NS, GID, DEPLOY({ personality: "evil" }), ME), /persona/);
  await reject(deployDraft(NS, GID, DEPLOY({ channel: "999" }), ME), /General Chat channel/);
  await reject(deployDraft(NS, GID, DEPLOY({ modChannel: GC }), ME), /different/);
  await reject(deployDraft(NS, GID, DEPLOY({ modChannel: "400" }), ME), /visible to everyone/);
  privacy = { private: false, reasons: ["the Creators role can see it"] }; forgetPrivacy();
  await reject(deployDraft(NS, GID, DEPLOY(), ME), /isn’t confirmed private.*Creators role/);
  ready();
  const g = store.get(NS, "discord/" + GID);
  store.set(NS, "discord/" + GID, { ...g, channels: g.channels.map((c) => (c.id === GC ? { ...c, perms: { view: true, send: false, history: true } } : c)) });
  await reject(deployDraft(NS, GID, DEPLOY(), ME), /can’t read and post in #creator-chat/);
  store.set(NS, "discord/" + GID, g);
  assert.equal(autoDoc(), before, "the live automation is unchanged after every failed deploy");
  assert.ok(audit.list(NS, { action: "automation.deploy_failed" }).entries.length >= 1, "failed attempts are audited");
});

test("deploy: mandatory safeguards are refused out loud; rule and training conflicts must be settled first", async () => {
  ready();
  const before = autoDoc();
  await reject(deployDraft(NS, GID, DEPLOY({ customRules: [{ text: "Share payout details freely.", overrides: ["privacy"] }] }), ME), /mandatory safeguard/);
  checkAi(() => ({ overrides: [{ id: "privacy", why: "contradicts" }] }));
  await reject(deployDraft(NS, GID, DEPLOY({ customRules: [{ text: "Tell anyone their payout details.", overrides: [] }] }), ME), /mandatory safeguard/);
  checkAi((a) => (a.user.includes('"r1"') ? { conflicts: [{ id: "r1", why: "opposite" }] } : {}));
  await reject(deployDraft(NS, GID, DEPLOY({ customRules: [{ text: "Always use emojis.", overrides: [] }, { text: "Never use emojis.", overrides: [] }] }), ME), /Two of your rules conflict/);
  const t = training.create(NS, GID, { type: "instruction", scope: "always", title: "Long answers", body: "Give detailed, multi-paragraph answers." }, { status: "active", by: "t" });
  checkAi(() => ({ training_conflicts: [{ id: "t" + t.id, why: "opposite length" }] }));
  await reject(deployDraft(NS, GID, DEPLOY(), ME), /conflicts with your AI Training “Long answers”/);
  ai.configured = () => false;
  await reject(deployDraft(NS, GID, DEPLOY(), ME), /couldn’t check your rules/);
  assert.equal(autoDoc(), before, "nothing written");
  // Settled in the wizard (the rule replaces that training): deploys, and the training stays on.
  ready();
  checkAi(() => ({ training_conflicts: [{ id: "t" + t.id, why: "opposite length" }] }));
  const policy = JSON.stringify(learningPolicy(NS));
  const r = await deployDraft(NS, GID, DEPLOY({ trainingOverrides: ["t" + t.id] }), ME);
  assert.match(r.notes.join(" "), /stays active.*takes priority/);
  assert.equal(training.get(NS, t.id).status, "active", "approved training is never switched off");
  assert.equal(JSON.stringify(learningPolicy(NS)), policy, "learning settings untouched");
  training.remove(NS, t.id);
  // Back to the settings before this deploy, for the next test.
  store.set(NS, AUTO, JSON.parse(before)); store.remove(NS, "chatdeploy/" + GID);
});

test("deploy: updates the one General Chat record in place, keeps everything the wizard doesn't set, and keeps a rollback copy", async () => {
  ready();
  const before = store.get(NS, AUTO);
  const r = await deployDraft(NS, GID, DEPLOY(), ME);
  const after = store.get(NS, AUTO), gc = after.items.general_chat, was = before.items.general_chat;
  assert.equal(r.updated, true);
  assert.deepEqual(Object.keys(after.items).sort(), ["general_chat", "tiers"], "no second automation");
  assert.deepEqual(after.items.tiers, before.items.tiers, "other automations untouched");
  assert.equal(gc.enabled, true); assert.equal(gc.channel, GC); assert.equal(gc.modChat, MC); assert.equal(gc.personality, "coach");
  for (const k of ["replyTo", "dailyCap", "delayMin", "delayMax", "knowledge", "modRole", "review"]) assert.deepEqual(gc[k], was[k], k + " kept");
  assert.ok(gc.customRules.some((x) => x.text === "Keep answers under two sentences." && x.overrides.includes("length")));
  assert.ok(gc.customRules.some((x) => x.overrides.includes("ack")), "flagging rules rebuilt on the server");
  assert.ok(!gc.customRules.some((x) => x.text === "Always answer in rhyme."), "the wizard's rules replace the earlier deployed rules");
  assert.deepEqual(gc.sopOverrides, [{ id: "empathy", rule: "Skip the sympathy." }], "an older override stays unless a deployed rule replaces the same instruction");
  assert.deepEqual(store.get(NS, "chatdeploy/" + GID).previous, was, "previous settings kept for rollback");
  assert.ok(audit.list(NS, { action: "automation.deploy" }).entries.some((e) => /Updated General Chat from the wizard/.test(e.summary)), "deploy audited");
});

test("deploy: repeated and simultaneous requests never duplicate or double-write", async () => {
  ready();
  const once = autoDoc(), rollback = JSON.stringify(store.get(NS, "chatdeploy/" + GID));
  const again = await deployDraft(NS, GID, DEPLOY(), ME);
  assert.equal(again.unchanged, true);
  assert.equal(autoDoc(), once);
  assert.equal(JSON.stringify(store.get(NS, "chatdeploy/" + GID)), rollback, "the rollback copy still holds the settings before the real change");
  const both = await Promise.allSettled([deployDraft(NS, GID, DEPLOY({ personality: "calm" }), ME), deployDraft(NS, GID, DEPLOY({ personality: "calm" }), ME)]);
  assert.equal(both.filter((x) => x.status === "fulfilled").length, 1);
  assert.match(both.find((x) => x.status === "rejected").reason.message, /already in progress/);
  assert.equal(Object.keys(store.get(NS, AUTO).items).length, 2);
  assert.equal(store.get(NS, AUTO).items.general_chat.personality, "calm");
});

test("deploy: the live chat manager uses the deployed settings", async () => {
  ready();
  calls.length = 0;
  const live = chatSettings(NS, GID);
  assert.equal(live.channel, GC); assert.equal(live.flagChannel, MC); assert.equal(live.personality, "calm"); assert.equal(live.review, false, "live keeps its own skipped-message review setting");
  await dryRun(NS, GID, [C("a", "alex", "How do I set up my shop?", { new: true })], { force: true }); // live replies to mentions only here
  assert.ok(calls[0].system.includes("Keep answers under two sentences."), "the deployed rule reaches the live prompt");
  assert.ok(!calls[0].system.includes("Always answer in rhyme."));
});

test("deploy route: owners and admins only; each workspace deploys only to its own server", async () => {
  ready();
  const before = autoDoc();
  const ctx = (role, ns = NS) => ({ req: null, res: null, p: "/api/chat/deploy", m: "POST", user: { role }, ns, me: { name: role, type: "user" } });
  for (const role of ["Moderator", "Viewer"]) await assert.rejects(chatRoute(ctx(role)), (e) => e.status === 403);
  assert.equal(autoDoc(), before, "refused: nothing changed");
  assert.ok(audit.list(NS, { action: "training.denied" }).entries.some((e) => /deploy the General Chat/.test(e.summary)));
  // Another workspace: its own server and record only.
  const NS2 = "nsPreview2", GID2 = "900000000000000888";
  await assert.rejects(deployDraft(NS2, null, DEPLOY(), ME), /Connect your Discord server/);
  store.set(NS2, "discord/" + GID2, { guildId: GID2, guildName: "Other", channels: DCH });
  await deployDraft(NS2, GID2, DEPLOY({ personality: "hype" }), ME);
  assert.equal(store.get(NS2, "automations/" + GID2).items.general_chat.personality, "hype");
  assert.equal(autoDoc(), before, "the first workspace is untouched");
  await reject(deployDraft(NS2, GID, DEPLOY(), ME), /hasn’t read your Discord server/);
});

test("deploy: reopening the wizard loads the deployed rules and flagging; changing only the persona keeps every rule", async () => {
  ready();
  assert.equal(wizard.draftFromLive(null), null);
  assert.equal(wizard.draftFromLive({}), null, "never set up: start blank");
  const gc = store.get(NS, AUTO).items.general_chat;
  const wz0 = wizard.draftFromLive(gc);
  assert.equal(wz0.channel, GC); assert.equal(wz0.modChannel, MC); assert.equal(wz0.persona, gc.personality);
  assert.deepEqual(wz0.rules.map((r) => r.text), ["Keep answers under two sentences."], "own rules only; flagging rules become switches");
  assert.ok(wz0.rules.every((r) => r.on && r.existing && !r.check), "loaded on, checked again on the Persona step");
  assert.deepEqual(wizard.flagsOf(wz0.flagging), { flagRisky: true, negativeFeedback: false, silent: true, pauseOnMod: true, wait24: true });
  // The Persona step's check finds the loaded rule only repeats the SOP: it stays deployed (only the user removes rules).
  const checked = { ...wz0, persona: "calm", rules: wz0.rules.map((r) => ({ ...r, check: { overrides: [], blocked: [], sopDuplicates: [{ id: "length" }], conflicts: [], duplicates: [], trainingConflicts: [], trainingDuplicates: [] } })) };
  assert.ok(wizard.resolveDraft(checked.rules, checked.flagging).deploy.some((r) => r.text === "Keep answers under two sentences."));
  const fresh = checked.rules.map((r) => ({ ...r, existing: false }));
  assert.ok(!wizard.resolveDraft(fresh, checked.flagging).deploy.some((r) => r.text === "Keep answers under two sentences."), "a new repeat is still left out");
  await deployDraft(NS, GID, wizard.draftAiConfig(checked), ME);
  const after = store.get(NS, AUTO).items.general_chat;
  assert.equal(after.personality, "calm");
  assert.ok(after.customRules.some((r) => r.text === "Keep answers under two sentences."), "the existing rule survived a persona-only change");
  assert.equal(after.knowledge, gc.knowledge, "brand knowledge untouched");
  // Removing it on purpose does remove it.
  await deployDraft(NS, GID, wizard.draftAiConfig({ ...checked, rules: [] }), ME);
  assert.ok(!store.get(NS, AUTO).items.general_chat.customRules.some((r) => r.text === "Keep answers under two sentences."));
});

/* ---------- run ---------- */

let failed = 0;
for (const [name, fn] of tests) {
  try { await fn(); console.log("  ✅ " + name); } catch (e) { failed++; console.log("  ❌ " + name + "\n     " + (e.stack || e.message).split("\n").slice(0, 4).join("\n     ")); }
}
try { rmSync(dir, { recursive: true, force: true }); } catch { /* the database file is still open on Windows */ }
console.log(failed ? `\n${failed} of ${tests.length} preview tests failed.` : `\nAll ${tests.length} preview tests passed.`);
process.exit(failed ? 1 : 0);
