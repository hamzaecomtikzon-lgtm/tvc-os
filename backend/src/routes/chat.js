/*
 * Signed-in routes for the general chat manager's flagged messages.
 *
 *   GET  /api/chat/flags              open flags (most urgent first) and recent decisions, for this workspace's server
 *   POST /api/chat/flags/<id>         { action: "approve" | "edit" | "reject" | "dismiss" | "instruct", text? }
 *
 *   GET  /api/chat/training           this workspace's AI training, learning topics and AI usage
 *   POST /api/chat/training           add an entry { type, title?, body?, data?, scope?, startsAt?, expiresAt? }
 *   POST /api/chat/training/settings  { autoTemporary } (owners and admins): may dated facts from server managers turn on by themselves
 *   POST /api/chat/training/<id>      { action: "approve" | "update" | "disable" | "reject" | "restore" | "revert" | "remove", confirm?, ...fields }
 *   POST /api/chat/test               { messages: [{ author, text }], force?, draft?, clock? } → what the AI would do. Nothing is posted.
 *                                     With `draft` (the automation wizard preview, owners and admins) the unsaved wizard settings are used.
 *   POST /api/chat/test-session       { session, draft, real } → starts a preview session; `real` connects the real Moderator Chat
 *                                     (Preview Test alerts). A new session closes the old one’s open Preview Test flags.
 *   POST /api/chat/test-draft         { draft, creator, message, context, suggestion, instruction } → a sandbox reply draft. Nothing is stored.
 *   GET  /api/chat/sop                the predefined SOP (version, its five summaries, and the instructions custom rules may refer to)
 *   POST /api/chat/sop-check          { rule, rules?: [{ id, text }] } → SOP instructions the rule overrides or repeats, and
 *                                     clashes with the other draft rules and this workspace's active AI Training.
 *                                     Read-only: nothing is saved or changed.
 *   POST /api/chat/deploy             { draft } (owners and admins) → Save & deploy: the wizard draft, checked again here, updates the
 *                                     one existing General Chat record. Nothing changes when a check fails (chat/deploy.js).
 *
 * Training: Owners and Admins manage and approve. Moderators can add entries, which wait as suggestions.
 * Deciding needs the Owner, Admin or Moderator role: checked here from the session, never from the browser.
 * Flags are always looked up inside the signed-in user's own workspace.
 */
import { store } from "../store.js";
import { decide, listFlags } from "../chat/flags.js";
import { draftFor } from "../chat/assist.js";
import * as training from "../chat/training.js";
import { learningPolicy, pendingSignals, setLearningPolicy } from "../intelligence/observe.js";
import { dryRun } from "../chat/engine.js";
import { withDraft } from "../chat/draft.js";
import { deployDraft } from "../chat/deploy.js";
import { previewDraft } from "../chat/assist.js";
import { escalate, startSession } from "../chat/previewMod.js";
import { cfgOf } from "../jobs/shared.js";
import { learn } from "../chat/learn.js";
import { chatDb } from "../chat/db.js";
import { chatSettings } from "../chat/settings.js";
import { SOP, SOP_SUMMARIES, SOP_VERSION, checkRule } from "../chat/sop.js";
import * as audit from "../audit.js";
import { fail, readJson, send } from "./http.js";

const MANAGE = ["Owner", "Admin"], SUGGEST = ["Owner", "Admin", "Moderator"];

// The wizard preview calls the AI on every message, so it has its own limits per workspace.
const PREVIEW_LIMITS = { minute: 15, day: 300 };
const previewCalls = new Map(); // workspace → [timestamps]
function previewLimit(ns) {
  const now = Date.now(), list = (previewCalls.get(ns) || []).filter((t) => now - t < 864e5);
  if (list.filter((t) => now - t < 60_000).length >= PREVIEW_LIMITS.minute) throw fail(429, "That’s a lot of preview messages in a minute. Wait a moment and try again.", "rate_limited");
  if (list.length >= PREVIEW_LIMITS.day) throw fail(429, "The AI preview limit for today is used up. Try again tomorrow.", "rate_limited");
  list.push(now);
  previewCalls.set(ns, list);
}

async function trainingRoute({ req, res, p, m, user, ns, me }) {
  const gid = store.get(ns, "workspace/main")?.guildId;
  const refuse = (what) => {
    audit.log(ns, me, { category: "moderation", action: "training.denied", target: "training", label: "AI training", summary: `Tried to ${what} without permission. Nothing was changed` });
    throw fail(403, "Your role can’t do that. Ask an owner or admin.", "forbidden");
  };
  if (p === "/api/chat/sop" && m === "GET") return send(res, 200, { version: SOP_VERSION, items: SOP, summaries: SOP_SUMMARIES });
  if (p === "/api/chat/training" && m === "GET") {
    if (!gid) return send(res, 200, { entries: [], topics: [], usage: [], canManage: false, canSuggest: false });
    const s = chatSettings(ns, gid);
    const entries = training.list(ns, gid);
    const essential = entries.filter((e) => e.status === "active" && e.type === "instruction" && e.scope === "always" && !e.expired).reduce((n, e) => n + e.body.length, 0);
    return send(res, 200, {
      entries, topics: chatDb.topics(ns, gid), usage: chatDb.usageSince(ns, new Date(Date.now() - 6 * 864e5).toISOString().slice(0, 10)),
      brandFacts: s.knowledge, canManage: MANAGE.includes(user.role), canSuggest: SUGGEST.includes(user.role),
      essentialChars: essential, essentialWarn: essential > training.ESSENTIAL_WARN,
      learning: { ...learningPolicy(ns, gid), waiting: pendingSignals(ns, gid) },
    });
  }
  if (!gid) throw fail(409, "Connect your Discord server first.", "no_guild");
  if (p === "/api/chat/training" && m === "POST") {
    if (!SUGGEST.includes(user.role)) refuse("add AI training");
    const body = await readJson(req);
    const entry = training.create(ns, gid, body, { status: "suggested", source: "dashboard", by: me.name });
    audit.log(ns, me, { category: "moderation", action: "training.added", target: "training:" + entry.id, label: `${entry.type} · ${entry.title}`.slice(0, 120), summary: `Added AI training (waiting for approval): ${entry.title}` });
    // Someone who may approve adds and approves in one step (still checked against the existing training).
    if (MANAGE.includes(user.role) && body.approve !== false) return send(res, 200, await training.approve(ns, entry.id, me, { confirm: body.confirm === true }));
    return send(res, 200, { entry });
  }
  if (p === "/api/chat/training/settings" && m === "POST") {
    if (!MANAGE.includes(user.role)) refuse("change how the AI learns from conversations");
    const body = await readJson(req);
    const before = learningPolicy(ns, gid), after = setLearningPolicy(ns, gid, { autoTemporary: body.autoTemporary === true });
    if (before.autoTemporary !== after.autoTemporary) audit.log(ns, me, { category: "moderation", action: "training.settings", target: "training", label: "Learning from conversations", summary: after.autoTemporary ? "Allowed dated facts from server managers to turn on by themselves (still checked like any approval)" : "Every fact learned from conversations now waits for approval" });
    return send(res, 200, { learning: { ...after, waiting: pendingSignals(ns, gid) } });
  }
  // "Look for suggestions now": the same consolidation the backend runs by itself once a day.
  if (p === "/api/chat/training/learn" && m === "POST") {
    if (!MANAGE.includes(user.role)) refuse("ask the AI for training suggestions");
    try {
      return send(res, 200, { created: await learn(ns, gid, { manual: true, actor: me }) });
    } catch (e) {
      if (e.status) throw e;
      console.error("[chat learning]", e.message);
      throw fail(502, "The AI couldn’t be reached just now. Try again.", "ai_failed");
    }
  }
  const one = /^\/api\/chat\/training\/(\d{1,12})$/.exec(p);
  if (one && m === "POST") {
    const body = await readJson(req);
    const action = String(body.action || "");
    const entry = training.get(ns, one[1]);
    if (!entry || entry.guild !== gid) throw fail(404, "That training entry doesn’t exist.", "not_found");
    // A moderator may edit or withdraw what is still only a suggestion; everything else needs an owner or admin.
    const own = SUGGEST.includes(user.role) && entry.status === "suggested" && ["update", "reject"].includes(action);
    if (!MANAGE.includes(user.role) && !own) refuse(action + " AI training");
    if (action === "approve") return send(res, 200, await training.approve(ns, entry.id, me, { confirm: body.confirm === true }));
    // The parts suggested together from one moderator message, approved with one check.
    if (action === "approveGroup") {
      const ids = training.groupOf(ns, gid, entry.data.group).filter((e) => e.status === "suggested").map((e) => e.id);
      return send(res, 200, await training.approveMany(ns, ids.length ? ids : [entry.id], me, { confirm: body.confirm === true }));
    }
    if (action === "update") {
      const out = training.update(ns, entry.id, body, me);
      // A change of meaning to active training is checked before it replaces the approved version (which stays in
      // use meanwhile); the person editing is allowed to approve, so it is checked at once.
      return send(res, 200, out.data.pendingEdit && out.status === "active" ? await training.approve(ns, entry.id, me, { confirm: body.confirm === true }) : { entry: out });
    }
    if (action === "discardEdit") return send(res, 200, { entry: training.discardEdit(ns, entry.id, me) });
    if (action === "disable") return send(res, 200, { entry: training.setStatus(ns, entry.id, "disabled", me) });
    if (action === "reject") return send(res, 200, { entry: training.setStatus(ns, entry.id, "rejected", me) });
    // Switching something back on, or going back to a version that was in use, is checked like an approval.
    if (action === "restore") return send(res, 200, await training.restore(ns, entry.id, me, { confirm: body.confirm === true }));
    if (action === "revert") return send(res, 200, await training.revert(ns, entry.id, me, { confirm: body.confirm === true }));
    if (action === "remove") { training.remove(ns, entry.id, me); return send(res, 200, {}); }
    throw fail(400, "Unknown action.");
  }
  if (p === "/api/chat/sop-check" && m === "POST") {
    if (!MANAGE.includes(user.role)) refuse("check custom rules");
    const body = await readJson(req);
    return send(res, 200, await checkRule(ns, gid, body.rule, Array.isArray(body.rules) ? body.rules : []));
  }
  if (p === "/api/chat/test" && m === "POST") {
    if (!SUGGEST.includes(user.role)) refuse("test the AI");
    const body = await readJson(req);
    const draft = body.draft != null;
    if (draft && !MANAGE.includes(user.role)) refuse("preview an automation draft");
    if (!gid) throw fail(409, "Connect your Discord server first.", "no_server");
    const lines = (Array.isArray(body.messages) ? body.messages : []).filter((l) => l && typeof l.text === "string" && l.text.trim());
    if (!lines.length) throw fail(400, "Write at least one creator message.", "empty", "messages");
    if (draft && !lines.some((l) => l.new === true && (l.role || "creator") === "creator")) throw fail(400, "Send a creator message first.", "empty", "messages");
    if (draft) previewLimit(ns);
    try {
      const out = await dryRun(ns, gid, lines, { force: body.force === true, ...(draft ? { draft: body.draft, clock: body.clock } : {}) });
      // Connected to the real Moderator Chat: the AI’s hand-offs become Preview Test alerts there (never General Chat).
      if (draft && body.realMod === true && out.flags?.length) out.moderator = await escalate(ns, gid, { session: String(body.session || ""), draft: body.draft, res: out, lines }, me);
      return send(res, 200, out);
    } catch (e) {
      if (e.status) throw fail(e.status, e.message);
      console.error("[chat test]", e.message);
      throw fail(502, "The AI couldn’t be reached just now. Try again.", "ai_failed");
    }
  }
  if (p === "/api/chat/test-session" && m === "POST") {
    if (!MANAGE.includes(user.role)) refuse("preview an automation draft");
    if (!gid) throw fail(409, "Connect your Discord server first.", "no_server");
    const body = await readJson(req);
    return send(res, 200, await startSession(ns, gid, { session: body.session, draft: body.draft, real: body.real === true }, me));
  }
  if (p === "/api/chat/deploy" && m === "POST") {
    if (!MANAGE.includes(user.role)) refuse("deploy the General Chat automation");
    const body = await readJson(req);
    try { return send(res, 200, await deployDraft(ns, gid, body.draft, me)); } catch (e) { if (!e.status) console.error("[chat deploy]", e.message); throw fail(e.status || 500, e.status ? e.message : "The deployment failed. Nothing was changed.", e.code); }
  }
  if (p === "/api/chat/test-draft" && m === "POST") {
    if (!MANAGE.includes(user.role)) refuse("preview an automation draft");
    if (!gid) throw fail(409, "Connect your Discord server first.", "no_server");
    const body = await readJson(req);
    let s;
    try { s = { ...withDraft(chatSettings(ns, gid), body.draft, store.get(ns, "discord/" + gid)), timezone: cfgOf(ns, gid).timezone }; } catch (e) { throw fail(e.status || 400, e.message); }
    previewLimit(ns);
    return send(res, 200, await previewDraft(ns, s, { ...body, guildId: gid }));
  }
  return undefined;
}

export async function chatRoute(ctx) {
  const { req, res, p, m, user, ns, me } = ctx;
  if (p.startsWith("/api/chat/training") || p === "/api/chat/test" || p === "/api/chat/test-draft" || p === "/api/chat/test-session" || p === "/api/chat/sop-check" || p === "/api/chat/sop" || p === "/api/chat/deploy") return trainingRoute(ctx);
  if (p === "/api/chat/flags" && m === "GET") {
    const gid = store.get(ns, "workspace/main")?.guildId;
    return send(res, 200, gid ? listFlags(ns, gid) : { open: [], history: [] });
  }
  const one = /^\/api\/chat\/flags\/(\d{1,12})$/.exec(p);
  if (one && m === "POST") {
    if (!["Owner", "Admin", "Moderator"].includes(user.role)) {
      audit.log(ns, me, { category: "moderation", action: "flag.denied", target: "flag:" + one[1], label: "Flag #" + one[1], summary: "Tried to act on a flagged message without moderator permission. Nothing was changed" });
      throw fail(403, "Your role can’t act on flagged messages. Ask an owner, admin or moderator.", "forbidden");
    }
    const { action, text } = await readJson(req);
    // An instruction for the AI: it drafts a reply for this flag, which still has to be approved before it is posted.
    if (action === "instruct") return send(res, 200, { flag: (await draftFor(ns, one[1], typeof text === "string" ? text : "", { actor: me, via: "dashboard" })).flag });
    return send(res, 200, { flag: await decide(ns, one[1], String(action || ""), { text: typeof text === "string" ? text : "", actor: me, via: "dashboard" }) });
  }
}
