/**
 * The automation wizard preview, connected to the real Moderator Chat ("Connect to real Moderator Chat").
 *
 * Questions the AI hands to the moderators during the preview become Preview Test flags: the same flag records,
 * alerts, buttons, "reply to the alert" drafting and approvals as real cases (flags.js, assist.js), marked with
 * source "preview" so they never appear among real cases, and posted only in the draft's verified, private
 * Moderator Chat. An approved answer goes back to the preview (previewDoc.js), never to Discord General Chat.
 */

import { store } from "../store.js";
import { discord } from "../discord.js";
import * as audit from "../audit.js";
import { fail } from "../routes/http.js";
import { chatDb } from "./db.js";
import { chatSettings } from "./settings.js";
import { withDraft } from "./draft.js";
import { decide, postAlert } from "./flags.js";
import { PREVIEW_PATH, SESSION_RE, previewDoc } from "./previewDoc.js";

/** The draft settings for a preview, validated again (draft.js). */
export function previewSettings(ns, gid, draft) {
  const g = store.get(ns, "discord/" + gid);
  if (!g) throw fail(409, "Connect your Discord server first.", "no_server");
  try {
    return { g, s: withDraft(chatSettings(ns, gid), draft, g) };
  } catch (e) {
    throw fail(e.status || 400, e.message);
  }
}

const privacy = new Map(); // channel id → { at, result }: a confirmed-private channel is re-checked at most once a minute

/**
 * Why the bot may not post preview requests in the draft’s Moderator Chat, or "" when it may. Besides the stored
 * snapshot, the channel’s privacy is read fresh from Discord (roles, overwrites, members with individual access):
 * only moderators may see it. When that can’t be confirmed, nothing is sent.
 */
export async function modChannelProblem(g, s) {
  const c = (g.channels || []).find((x) => x.id === s.flagChannel);
  if (!c) return "The Moderator Chat channel isn’t in your server any more. Pick it again on the Channel step.";
  if (c.everyoneCanView !== false) return c.everyoneCanView === true ? `#${c.name} is visible to everyone, so preview requests can’t be sent there. Make it private first.` : `KREO hasn’t checked #${c.name}’s privacy yet. Refresh the channels on the Channel step.`;
  if (!c.perms?.view || !c.perms?.send) return `The bot can’t post in #${c.name}. Give it View Channel and Send Messages there.`;
  let hit = privacy.get(c.id);
  if (!hit || Date.now() - hit.at > 60_000) {
    let result;
    try { result = await discord.channelPrivacy(g.guildId, c.id); } catch (e) { result = { private: false, reasons: [`Discord couldn’t be asked (${e.message})`] }; }
    hit = { at: Date.now(), result };
    if (result?.private) privacy.set(c.id, hit); // a fixed permission counts at once; only a confirmed result is reused
  }
  if (!hit.result?.private) return `#${c.name} isn’t confirmed private to moderators, so no Preview Test messages are sent there: ${(hit.result?.reasons || ["it couldn’t be checked"]).slice(0, 3).join("; ")}. Fix its permissions, then try again.`;
  return "";
}

/** Close the open Preview Test flags of `session` (reset, or the real Moderator Chat switched off). */
export async function closeSession(ns, session, actor) {
  for (const f of chatDb.previewFlags(ns, session)) {
    try { await decide(ns, f.id, "dismiss", { actor, via: "dashboard" }); } catch { /* already handled */ }
  }
}

/**
 * Start (or update) the preview session. A new session id replaces the old one: the old one's open flags are
 * closed so a late moderator answer can't reach the new conversation. `real` connects the real Moderator Chat.
 */
export async function startSession(ns, gid, { session, draft, real }, actor) {
  if (!SESSION_RE.test(String(session || ""))) throw fail(400, "The preview session id isn’t valid.", "bad_session");
  const { g, s } = previewSettings(ns, gid, draft);
  if (real) { const why = await modChannelProblem(g, s); if (why) throw fail(409, why, "mod_channel"); }
  const old = previewDoc(ns, gid);
  // Closed first, while the old session is still the current one (decide() refuses flags of other sessions).
  const closing = old?.session && (old.session !== session || !real) ? old.session : null;
  if (closing && old.real) {
    store.set(ns, PREVIEW_PATH(gid), { ...old, real: true });
    const closer = { ...actor, name: (actor?.name || "Someone") + " (preview reset)" };
    await closeSession(ns, closing, closer);
  }
  const same = old?.session === session;
  store.set(ns, PREVIEW_PATH(gid), { session, real: !!real, draft, modChannel: s.flagChannel, startedBy: actor?.name || "", at: new Date().toISOString(), events: same ? old.events || [] : [] });
  return { session, real: !!real, modChannel: s.flagChannel };
}

/**
 * The flags of a preview turn (dryRun's result) as Preview Test alerts in the real Moderator Chat.
 * Returns `{ sent: [{ ref, flag }], error }`. A message is only ever flagged once per session.
 */
export async function escalate(ns, gid, { session, draft, res, lines }, actor) {
  const doc = previewDoc(ns, gid);
  if (!doc?.real || doc.session !== session) return { sent: [], error: "This preview was reset or the real Moderator Chat isn’t connected, so nothing was sent." };
  const { g, s } = previewSettings(ns, gid, draft);
  const why = await modChannelProblem(g, s);
  if (why) return { sent: [], error: why };
  // Drafting from a moderator’s reply uses the draft as it is now.
  if (JSON.stringify(doc.draft) !== JSON.stringify(draft)) store.set(ns, PREVIEW_PATH(gid), { ...doc, draft });
  const keyOf = new Map(lines.map((l) => [String(l.ref), String(l.key || l.author || "creator").toLowerCase().slice(0, 40)]));
  const sent = [], errors = [];
  for (const f of res.flags || []) {
    const i = (res.messages || []).findIndex((m) => m.id === f.to);
    const m = res.messages[i];
    if (!m || m.role !== "creator") continue;
    const messageId = `pv:${session}:${String(m.ref).slice(0, 40)}`;
    const context = res.messages.slice(Math.max(0, i - 5), i).map((x) => ({ from: x.role === "bot" ? "Bot" : x.role === "moderator" ? `${x.author} (moderator)` : x.author, text: x.text.slice(0, 200) }));
    const row = chatDb.addFlag(ns, {
      guild: gid, channel: s.channel, channelName: g.channels.find((c) => c.id === s.channel)?.name || "", messageId, userId: "preview:" + keyOf.get(String(m.ref)),
      username: m.author, displayName: m.author, content: m.text, context, category: f.category, risk: f.risk, reason: f.reason, suggestion: f.suggestion || "",
      actionHint: f.action || "", source: "preview", autoSent: false, dedupe: null,
    });
    if (!row) { const was = chatDb.flagByMessage(ns, messageId); if (was) sent.push({ ref: m.ref, flag: was.id }); continue; }
    if (f.ask) chatDb.flagAsk(ns, row.id, f.ask);
    const posted = await postAlert(ns, row.id, s.flagChannel);
    if (!posted.ok) {
      // Never pretend it was delivered: the flag is closed and the error shown in the wizard.
      try { await decide(ns, row.id, "dismiss", { actor: { ...actor, name: "KREO (not delivered)" }, via: "dashboard" }); } catch { /* ignore */ }
      errors.push(`Couldn’t post in the Moderator Chat: ${posted.error}`);
      continue;
    }
    audit.log(ns, actor, { category: "moderation", action: "flag.preview", target: "flag:" + row.id, label: `Preview Test · ${m.author}`, summary: `Sent a Preview Test question from a simulated creator (${m.author}) to the Moderator Chat` });
    sent.push({ ref: m.ref, flag: row.id });
  }
  return { sent, error: errors[0] || "" };
}

