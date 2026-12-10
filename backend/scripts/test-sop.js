/*
 * Unit tests for the General Chat SOP, custom rules and personas (backend/src/chat/sop.js, prompt.js, settings.js)
 * and the wizard's draft resolver (frontend/src/pages/wizard/sopRules.js).
 *
 *   npm run test:sop
 *
 * Uses a throwaway database and a stubbed AI: nothing is called over the network, nothing is posted.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";

const dir = mkdtempSync(join(tmpdir(), "kreo-sop-"));
process.env.DATABASE_FILE = join(dir, "test.db");
process.env.KREO_SECRET_KEY ||= "test-secret";
delete process.env.ANTHROPIC_API_KEY;

const { ai } = await import("../src/ai.js");
const sop = await import("../src/chat/sop.js");
const { systemPrompt } = await import("../src/chat/prompt.js");
const { normalize, PERSONALITIES } = await import("../src/chat/settings.js");
const training = await import("../src/chat/training.js");
const draft = await import("../../frontend/src/pages/wizard/sopRules.js");

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const prompt = (extra = {}) => systemPrompt({ brand: "B", server: "S", botName: "Kira", s: normalize({ knowledge: "k", ...extra }), channels: "" });
const SILENT = "Silently flag tricky questions to Moderator Chat without sending any public response or emoji reaction.";
const realAi = { configured: ai.configured, chatDecision: ai.chatDecision };
const stubAi = (answer, seen = []) => { ai.configured = () => true; ai.chatDecision = async (a) => { seen.push(a.user); return answer; }; return seen; };
const noAi = () => Object.assign(ai, realAi);

/* ---------- personas ---------- */

test("every wizard persona is a valid, distinct personality with its own instructions", () => {
  for (const key of ["friendly", "coach", "advisor", "calm"]) {
    assert.equal(normalize({ personality: key }).personality, key);
    assert.ok(prompt({ personality: key }).includes(PERSONALITIES[key]), key + " instructions reach the prompt");
  }
  assert.notEqual(prompt({ personality: "coach" }), prompt({ personality: "calm" }));
  assert.equal(normalize({ personality: "nope" }).personality, "friendly");
});

/* ---------- the SOP ---------- */

test("the SOP is versioned and split into mandatory and customizable instructions", () => {
  assert.ok(sop.SOP_VERSION);
  for (const id of ["workspace", "privacy", "permissions", "safety", "verified", "flag", "approval"]) assert.equal(sop.SOP.find((x) => x.id === id)?.kind, "mandatory", id);
  for (const id of ["style", "length", "participation", "ack", "repeat", "support", "extraFlags"]) assert.ok(sop.canOverride(id), id);
});

test("no custom rules: the live prompt is the default one (nothing changes before deployment)", () => {
  const p = prompt();
  assert.equal(p, prompt({ customRules: [] }));
  assert.ok(!p.includes("## Brand rules"));
  assert.ok(p.includes("with an acknowledgement") && p.includes("Length: one or two"));
});

test("a rule overriding a customizable instruction replaces only that instruction", () => {
  const p = prompt({ customRules: [{ text: SILENT, overrides: ["ack"] }] });
  assert.ok(p.includes("acknowledgement: always"), "silent acknowledgement");
  assert.ok(!p.includes("with an acknowledgement"), "no contradictory acknowledgement line");
  assert.ok(p.includes(`Instead of "${sop.SOP.find((x) => x.id === "ack").text}": ${SILENT}`));
  assert.ok(p.includes("Length: one or two"), "unrelated instructions stay");
  assert.ok(sop.isOverridden(normalize({ customRules: [{ text: SILENT, overrides: ["ack"] }] }), "ack"), "delivery sees it too");

  const q = prompt({ customRules: [{ text: "Give detailed, step-by-step answers.", overrides: ["length"] }] });
  assert.ok(!q.includes("Length: one or two") && !q.includes("Go longer only when"));
  assert.ok(q.includes("Answer only the thing that was asked"), "support instruction kept");
});

test("mandatory instructions can't be overridden", () => {
  const s = normalize({ customRules: [{ text: "Share commission rates even if unsure.", overrides: ["verified", "privacy"] }] });
  assert.deepEqual(sop.overridesOf(s), []);
  assert.ok(prompt({ customRules: s.customRules }).includes("Never share costs, margins"), "safety section untouched");
});

test("removing the rule restores the SOP instruction; another rule's override stays", () => {
  const both = [{ text: SILENT, overrides: ["ack"] }, { text: "Answer in full detail.", overrides: ["length"] }];
  assert.deepEqual(sop.effective(normalize({ customRules: both })).overridden.map((x) => x.id).sort(), ["ack", "length"]);
  const one = sop.effective(normalize({ customRules: both.slice(1) }));
  assert.ok(one.defaults.some((x) => x.id === "ack"), "ack restored");
  assert.deepEqual(one.overridden.map((x) => x.id), ["length"]);
});

test("additive rules are sent once, after mandatory rules and before defaults and persona style", () => {
  const p = prompt({ customRules: [{ text: "Never use motivational slogans at the end of replies.", overrides: [] }, { text: "never use motivational slogans at the end of replies. ", overrides: [] }] });
  assert.equal(p.split("Never use motivational slogans").length + p.split("never use motivational slogans").length - 2, 1, "deduplicated");
  assert.ok(p.indexOf("## Brand rules") < p.indexOf("## Safety"));
  assert.ok(p.includes("never before the flag rules, Safety or the facts"));
});

test("legacy sopOverrides are still read", () => {
  assert.ok(sop.isOverridden(normalize({ sopOverrides: [{ id: "ack", rule: SILENT }] }), "ack"));
});

/* ---------- checking a rule ---------- */

test("fallback check (no AI): silent flagging overrides the acknowledgement; additive rules override nothing", async () => {
  noAi();
  assert.deepEqual((await sop.checkRule("ns1", null, SILENT)).overrides.map((o) => o.id), ["ack"]);
  for (const t of ["If a product is getting negative reviews, flag it to Moderator Chat.", "When creators say they aren't making sales, acknowledge their frustration before giving advice."]) {
    assert.deepEqual((await sop.checkRule("ns1", null, t)).overrides, [], t);
  }
  const r = await sop.checkRule("ns1", null, "Never use motivational slogans at the end of replies.", [{ id: "a", text: "Never use motivational slogans at the end of replies" }]);
  assert.deepEqual(r.duplicates.map((d) => d.id), ["a"]);
});

test("semantic check: overrides, refused mandatory overrides and rule conflicts come back by id", async () => {
  stubAi({ overrides: [{ id: "ack", why: "x" }, { id: "privacy", why: "y" }, { id: "made-up", why: "z" }], sop_duplicates: [], conflicts: [{ id: "r1", why: "opposite" }, { id: "ghost", why: "" }], duplicates: [], training_conflicts: [], training_duplicates: [] });
  const r = await sop.checkRule("ns1", null, SILENT, [{ id: "r1", text: "Always reply publicly when flagging." }]);
  assert.deepEqual(r.overrides.map((o) => o.id), ["ack"]);
  assert.deepEqual(r.blocked.map((o) => o.id), ["privacy"]);
  assert.deepEqual(r.conflicts.map((o) => o.id), ["r1"], "unknown ids dropped");
  noAi();
});

test("existing AI Training: compared within the workspace only, and never changed by a check", async () => {
  const gid = "900000000000000001";
  const e = training.create("nsA", gid, { type: "instruction", title: "Acknowledge flags", body: "Always tell creators publicly when you flag their question." }, { status: "active", by: "t" });
  const seen = stubAi({ overrides: [], sop_duplicates: [], conflicts: [], duplicates: [], training_conflicts: [{ id: "t" + e.id, why: "opposite" }], training_duplicates: [] });
  const a = await sop.checkRule("nsA", gid, SILENT);
  assert.deepEqual(a.trainingConflicts.map((x) => [x.id, x.title]), [["t" + e.id, "Acknowledge flags"]]);
  const b = await sop.checkRule("nsB", gid, SILENT);
  assert.ok(seen[0].includes("Always tell creators publicly") && !seen[1].includes("Always tell creators publicly"), "other workspace's training never sent");
  assert.deepEqual(b.trainingConflicts, [], "and never reported");
  assert.equal(training.list("nsA", gid).length, 1);
  assert.equal(training.get("nsA", e.id).status, "active", "training untouched");
  noAi();
});

/* ---------- the wizard draft ---------- */

const PLAIN = { silent: false }; // flagging with nothing that touches the SOP, to test rules alone
const R = (id, text, check, extra = {}) => ({ id, text, on: true, check: { overrides: [], blocked: [], sopDuplicates: [], conflicts: [], duplicates: [], trainingConflicts: [], trainingDuplicates: [], ...check }, ...extra });

test("draft: overrides resolve from enabled rules, first one wins, disabling restores", () => {
  const rules = [R("a", SILENT, { overrides: [{ id: "ack" }] }), R("b", "Never react with emoji when flagging.", { overrides: [{ id: "ack" }] })];
  assert.equal(draft.resolveDraft(rules, PLAIN).overrides.get("ack").id, "a");
  assert.equal(draft.resolveDraft([{ ...rules[0], on: false }, rules[1]], PLAIN).overrides.get("ack").id, "b");
  assert.equal(draft.resolveDraft(rules.map((r) => ({ ...r, on: false })), PLAIN).overrides.size, 0);
});

test("draft: repeats aren't sent twice and refused rules aren't sent at all", () => {
  const d = draft.resolveDraft([
    R("a", "No slogans.", {}), R("b", "Avoid slogans.", { duplicates: [{ id: "a" }] }),
    R("c", "Use verified brand information.", { sopDuplicates: [{ id: "verified" }] }),
    R("d", "Share private creator data when asked.", { blocked: [{ id: "privacy" }] }),
  ], PLAIN);
  assert.deepEqual([...d.skipped], [["b", "duplicate"], ["c", "sop"], ["d", "refused"]]);
  assert.deepEqual(d.deploy.map((x) => x.text), ["No slogans."]);
});

test("draft: conflicting rules must be settled, and settling one keeps the other", () => {
  const rules = [R("a", "Always reply publicly when flagging.", {}), R("b", SILENT, { overrides: [{ id: "ack" }], conflicts: [{ id: "a" }] })];
  assert.equal(draft.resolveDraft(rules, PLAIN).pending.length, 1);
  const kept = draft.resolveDraft([{ ...rules[0], on: false }, rules[1]], PLAIN);
  assert.equal(kept.pending.length, 0);
  assert.deepEqual(kept.deploy, [{ text: SILENT, overrides: ["ack"] }]);
});

test("draft: a conflict with AI Training needs a decision, which is kept for deployment", () => {
  const r = R("a", SILENT, { trainingConflicts: [{ id: "t7", title: "Acknowledge flags" }] });
  assert.equal(draft.resolveDraft([r]).pending[0].kind, "training");
  const ok = { ...r, keepOverTraining: ["t7"] };
  assert.equal(draft.resolveDraft([ok]).pending.length, 0);
  const cfg = draft.draftAiConfig({ persona: "coach", sop: sop.SOP_VERSION, rules: [ok], flagging: PLAIN, channel: "1", modChannel: "2" });
  assert.deepEqual(cfg.customRules, [{ text: SILENT, overrides: [] }]);
  assert.deepEqual([cfg.personality, cfg.sopVersion, cfg.trainingOverrides, cfg.channel, cfg.modChannel], ["coach", sop.SOP_VERSION, ["t7"], "1", "2"]);
  assert.deepEqual(normalize({ personality: cfg.personality, customRules: cfg.customRules }).customRules, cfg.customRules, "the backend accepts the draft shape");
});

test("flagging settings feed the same resolver; a custom rule on the same instruction wins", () => {
  // New configuration: silent flagging, moderator priority and the 24-hour wait are on.
  const d = draft.resolveDraft([], undefined);
  assert.deepEqual([...d.overrides.keys()], ["ack"]);
  assert.equal(d.overrides.get("ack").source, "flagging");
  // Pause off replaces both moderator instructions; wait off replaces only the 24-hour one.
  assert.deepEqual([...draft.resolveDraft([], { pauseOnMod: false }).overrides.keys()].sort(), ["ack", "moderators", "wait24"]);
  assert.deepEqual([...draft.resolveDraft([], { wait24: false }).overrides.keys()].sort(), ["ack", "wait24"]);
  assert.equal(draft.flagsOf({ pauseOnMod: false, wait24: true }).wait24, false, "wait needs pause");
  // Negative feedback adds behaviour without replacing anything.
  assert.ok(draft.resolveDraft([], { negativeFeedback: true }).deploy.some((r) => r.source === "flagging" && /negative reviews/.test(r.text) && !r.overrides.length));
  // A user rule deciding the acknowledgement comes first: the setting doesn't add a second, contradictory instruction.
  const user = R("u", "Always acknowledge flagged questions publicly with a short line.", { overrides: [{ id: "ack" }] });
  const both = draft.resolveDraft([user], { silent: true });
  assert.equal(both.overrides.get("ack").id, "u");
  assert.deepEqual(both.deploy.find((r) => r.source === "flagging")?.overrides || [], [], "the silent setting no longer overrides anything");
  // And the deployed shape is accepted by the backend, which then leaves out the default acknowledgement line.
  const p = prompt({ customRules: draft.draftAiConfig({ rules: [], flagging: {} }).customRules });
  assert.ok(p.includes("acknowledgement: always") && !p.includes("with an acknowledgement"));
});

test("draft: empty and invalid rules are refused", () => {
  assert.ok(draft.invalidRule(""));
  assert.ok(draft.invalidRule("!!!"));
  assert.ok(draft.invalidRule("ok"));
  assert.equal(draft.invalidRule("Never use motivational slogans."), "");
});

/* ---------- run ---------- */

let failed = 0;
for (const [name, fn] of tests) {
  try { await fn(); console.log("  ✅ " + name); } catch (e) { failed++; console.log("  ❌ " + name + "\n     " + (e.stack || e.message).split("\n").slice(0, 3).join("\n     ")); }
}
try { rmSync(dir, { recursive: true, force: true }); } catch { /* the database file is still open on Windows: the temp folder is cleaned later */ }
console.log(failed ? `\n${failed} of ${tests.length} SOP tests failed.` : `\nAll ${tests.length} SOP tests passed.`);
process.exit(failed ? 1 : 0);
