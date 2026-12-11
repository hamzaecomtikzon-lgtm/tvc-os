/*
 * Flagged messages: the alert in the Moderator Chat, the moderator's decision, and the audit trail.
 *
 * The bot never deletes a message, warns, mutes or bans anyone. A flag only tells the moderators what was
 * seen and what the bot suggests; a person decides. Decisions can be made with the buttons under the alert
 * in Discord (interactions.js) or in the dashboard (routes/chat.js); both end up in decide() below, which
 * lets exactly one decision through per flag.
 */
import { isPreviewFlag, previewEvent, previewKey, previewLive } from "./previewDoc.js";
import { createHash } from "node:crypto";
import { store } from "../store.js";
import { discord, inWorkspace } from "../discord.js";
import * as audit from "../audit.js";
import { quietText } from "../jobs/shared.js";
import { fail } from "../routes/http.js";
import { chatDb } from "./db.js";
import { modChannelProblem } from "./modChannel.js";
import { CATEGORIES, hasPlaceholder } from "./prompt.js";
import { SCALE, chatSettings, riskRank } from "./settings.js";

const RISK_LABEL = { low: "🟢 Low", medium: "🟡 Medium", high: "🟠 High", critical: "🔴 Critical" };
const DONE = { approved: "✅ Approved", edited: "✏️ Edited and sent", rejected: "🚫 Response rejected", dismissed: "🗑️ Dismissed" };
const STATUS = { approve: "approved", edit: "edited", reject: "rejected", dismiss: "dismissed" };
/** Categories where the same text from the same person within a few minutes is one alert, not many. */
const FLOODS = new Set(["spam", "scam", "suspicious_link", "promotion"]);
const quote = (t, n) => quietText(String(t || "").slice(0, n)).split("\n").map((l) => "> " + l).join("\n");
/** Text that reads as an instruction to the AI ("tell him…", "make it shorter"), not as a message for the creator. */
const INSTRUCTION = /^\W*(please \s*)?((tell|ask|remind|inform|let) (him|her|them|the creator|this creator|the user)\b|(reply|respond|answer)( to (him|her|them))? in [a-z]+\b|make (it|this|the (response|reply|message)) (shorter|longer|friendlier|simpler)|(don'?t|do not) (mention|say|tell)\b|explain (to (him|her|them)|that)\b|(dile|digale|diles|preguntale|explicale) )/i;
const urlOf = (f) => `https://discord.com/channels/${f.guild_id}/${f.channel_id}/${f.message_id}`;

/** Tell open dashboards that the flag list changed (a tiny document; the flags themselves are fetched). */
function signal(ns, gid) {
  store.set(ns, "chatmod/" + gid, { guild: gid, open: chatDb.openFlags(ns, gid), at: new Date().toISOString() });
}

/** A flag as the dashboard shows it. */
export function flagView(f) {
  return {
    id: f.id, status: f.status === "deciding" ? "open" : f.status, risk: f.risk, category: f.category, categoryLabel: CATEGORIES[f.category] || f.category,
    reason: f.reason, suggestion: f.suggestion || "", actionHint: f.action_hint || "", autoSent: !!f.auto_sent, source: f.source,
    user: { id: f.user_id, username: f.username, name: f.display_name },
    content: f.content, context: JSON.parse(f.context || "[]"), channelId: f.channel_id, channelName: f.channel_name || "", messageUrl: urlOf(f),
    createdAt: f.created_at, decidedAt: f.decided_at, decidedBy: f.decided_by, decidedVia: f.decided_via, responseText: f.response_text || "",
    alertError: f.mod_message_id || f.related_to ? "" : f.alert_error || "",
    relatedTo: f.related_to || null, releasedFrom: f.released_from || null,
  };
}

/** The alert as posted in the Moderator Chat. */
function alertText(f) {
  const ctx = JSON.parse(f.context || "[]");
  if (isPreviewFlag(f)) return previewAlertText(f, ctx);
  const lines = [
    `🚩 **Flagged message in <#${f.channel_id}>** · ${RISK_LABEL[f.risk]} risk · ${CATEGORIES[f.category] || f.category}`,
    `**Member:** ${quietText(f.display_name)} (@${f.username} · ID \`${f.user_id}\`)`,
    `**Message:**\n${quote(f.content, 700)}`,
    `**Link:** ${urlOf(f)}`,
    `**Why it was flagged:** ${quietText(f.reason)}`,
    ctx.length ? `**Before it:**\n${ctx.map((c) => quote(`${c.from}: ${c.text}`, 160)).join("\n")}` : "",
    f.ask ? `**The AI asks:** ${quietText(f.ask)}` : "",
    f.action_hint ? `**Recommended action:** ${quietText(f.action_hint)}` : "",
    f.suggestion ? `**${f.auto_sent ? "The bot replied" : "Suggested reply"}:**\n${quote(f.suggestion, 900)}` : "",
  ];
  if (f.status === "open" || f.status === "deciding") lines.push(f.auto_sent ? "_Sent without approval because human approval is off for low-risk flags._" : "_Nothing was deleted and nobody was warned: what happens next is your call. To have me write the reply, use Discord’s Reply on this alert and tell me what to say (for example “tell her to request another sample”): I draft it, you approve it._");
  else lines.push(`**${DONE[f.status] || f.status}** by ${quietText(f.decided_by || "a moderator")}${f.decided_via === "dashboard" ? " (in the dashboard)" : ""}${f.response_text && f.status !== "approved" ? `\n${quote(f.response_text, 900)}` : ""}`);
  return lines.filter(Boolean).join("\n").slice(0, 1990);
}

/** A Preview Test alert: a simulated creator from the automation wizard. Nothing is ever posted in General Chat. */
function previewAlertText(f, ctx) {
  const k = previewKey(f) || {};
  const lines = [
    `🧪 **Preview Test** · case #${f.id} · ${RISK_LABEL[f.risk]} risk · ${CATEGORIES[f.category] || f.category}`,
    "_A simulated creator in the automation preview asked this. It is not a real member, and nothing is posted in Discord._",
    f.ask ? quietText(f.ask) : "",
    `**Creator (simulated):** ${quietText(f.display_name)}`,
    `**Message:**\n${quote(f.content, 700)}`,
    `**Why it needs a moderator:** ${quietText(f.reason)}`,
    ctx.length ? `**Before it:**\n${ctx.map((c) => quote(`${c.from}: ${c.text}`, 160)).join("\n")}` : "",
    f.action_hint ? `**What the AI needs:** ${quietText(f.action_hint)}` : "",
    f.suggestion ? `**Suggested reply:**\n${quote(f.suggestion, 900)}` : "",
    `**Preview session:** \`${String(k.session || "").slice(0, 8)}\` · message \`${quietText(k.ref || "")}\``,
  ];
  if (f.status === "open" || f.status === "deciding") lines.push("_Reply to this alert in your own words and I’ll draft the answer for the creator; you approve it, and it appears in the preview only._");
  else lines.push(`**${DONE[f.status] || f.status}** by ${quietText(f.decided_by || "a moderator")}${f.response_text && f.status !== "approved" ? `\n${quote(f.response_text, 900)}` : ""}`);
  return lines.filter(Boolean).join("\n").slice(0, 1990);
}

/** Post a flag’s alert in `channel` (the Moderator Chat). Returns { ok, error }. */
export async function postAlert(ns, id, channel) {
  const row = chatDb.flag(ns, id);
  try {
    const sent = await discord.send(channel, alertText(row), { mentions: "none", components: buttons(row) });
    if (!sent?.id) return { ok: false, error: "Discord didn’t confirm the message." };
    chatDb.flagPosted(ns, id, channel, sent.id);
    return { ok: true, messageId: sent.id };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function buttons(f) {
  // A moderator rewrote the AI's suggestion: offer to keep the correction as an example (teach.js, still needs approval).
  if (f.status === "edited" && f.suggestion && f.response_text && f.suggestion !== f.response_text) return [{ type: 1, components: [{ type: 2, style: 2, label: "Teach the AI this correction", custom_id: `kt:learn:${f.id}` }] }];
  if (f.status !== "open") return [];
  const b = (action, label, style) => ({ type: 2, style, label, custom_id: `kf:${action}:${f.id}` });
  const row = f.auto_sent ? [b("dismiss", "Mark as reviewed", 2)]
    : f.suggestion ? [b("approve", "Approve & send", 3), b("edit", "Edit & send", 1), b("instruct", "Tell the AI", 2), b("reject", "Reject response", 2), b("dismiss", "Dismiss flag", 2)]
    : [b("edit", "Write a response", 1), b("instruct", "Tell the AI", 2), b("dismiss", "Dismiss flag", 2)];
  return [{ type: 1, components: row }];
}

/** Bring the alert in Discord up to date with the flag (after a decision, or once the bot's reply went out). */
export async function refreshAlert(ns, id) {
  const f = chatDb.flag(ns, id);
  if (!f?.mod_message_id) return;
  // The alert repeats the creator's message: only re-written where the channel is still confirmed private. Otherwise
  // the details are taken out of the old alert too, and the case is handled from the dashboard.
  const g = store.get(ns, "discord/" + f.guild_id);
  const why = g ? await modChannelProblem(g, { ...chatSettings(ns, f.guild_id), flagChannel: f.mod_channel_id }, "live") : "The server isn’t connected.";
  const msg = why
    ? { content: `🚩 Flag #${f.id}: details hidden because this channel can’t be confirmed private right now (${why}). Handle it in the KREO dashboard under Approvals.`, components: [] }
    : { content: alertText(f), components: buttons(f) };
  await discord.edit(f.mod_channel_id, f.mod_message_id, { ...msg, allowed_mentions: { parse: [] } }).catch(() => null);
}

/**
 * Flag a message for the moderators. `m` is the stored message row; `f`: { category, risk, reason, suggestion,
 * action, source ("rules" | "ai"), autoSent }. Returns the flag row, or null when it isn't worth an alert at the
 * workspace's moderation sensitivity, or this message (or the same flood) is already flagged. Never throws.
 */
export async function raiseFlag(ns, g, s, m, f) {
  try {
    const always = f.category === "needs_human";
    if (!s.detect && !always && f.category !== "uncertain") return null;
    if (!always && riskRank(f.risk) < riskRank(s.minRisk)) return null;
    const before = chatDb.recent(ns, m.channel_id, m.at - 30 * 60_000, 12).filter((x) => x.at <= m.at && x.message_id !== m.message_id).slice(-5)
      .map((x) => ({ from: x.who === 2 ? "Bot" : x.author_name, text: x.content.slice(0, 200) }));
    const row = chatDb.addFlag(ns, {
      guild: g.guildId, channel: m.channel_id, channelName: g.channels?.find((c) => c.id === m.channel_id)?.name || "", messageId: m.message_id,
      userId: m.author_id, username: m.username || m.author_name, displayName: m.author_name, content: m.content, context: before,
      category: f.category, risk: f.risk, reason: f.reason, suggestion: f.suggestion, actionHint: f.action, source: f.source, autoSent: f.autoSent,
      dedupe: FLOODS.has(f.category) ? createHash("sha1").update(m.author_id + "|" + m.content.trim().toLowerCase()).digest("hex") : null,
    });
    if (!row) return null;
    // The same general question (a restock, a schedule) already waiting on the moderators: this case is kept, linked to
    // that one, and the moderators aren't asked again. Only when the AI names that open case as the same question (a
    // shared topic label is not enough); never for a member's own matter, a high risk or other categories.
    if (f.shared) chatDb.flagShared(ns, row.id);
    const twin = f.shared && f.sameAs && riskRank(f.risk) < riskRank("high") ? chatDb.sharedCase(ns, g.guildId, f.sameAs, row.id) : null;
    if (f.topic) chatDb.flagTopic(ns, row.id, f.topic);
    if (twin) chatDb.flagRelated(ns, row.id, twin);
    if (f.ask && !twin) chatDb.flagAsk(ns, row.id, f.ask);
    audit.log(ns, audit.BOT, {
      category: "moderation", action: "flag.raise", target: "flag:" + row.id, label: `${row.display_name} · ${CATEGORIES[row.category]}`,
      summary: `Flagged a message from ${row.display_name} in #${row.channel_name || "general chat"} for the moderators: ${row.reason}`,
      details: { risk: row.risk, category: row.category, userId: row.user_id, messageUrl: urlOf(row), source: row.source },
    });
    // The alert carries the creator's message: only to a Moderator Chat confirmed private right now (the same check as
    // Preview Test requests). Otherwise the case waits in Approvals with the reason, and nothing is posted.
    if (s.flagChannel && !twin) {
      const why = await modChannelProblem(g, s, "live");
      const posted = why ? { ok: false, error: why } : await postAlert(ns, row.id, s.flagChannel);
      if (!posted.ok) {
        chatDb.flagAlertError(ns, row.id, why || `Discord didn’t accept the alert: ${posted.error}`);
        console.error("[chat flags]", why || posted.error);
      }
    }
    signal(ns, g.guildId);
    return chatDb.flag(ns, row.id);
  } catch (e) {
    console.error("[chat flags]", e.message);
    return null;
  }
}

/** The bot's own reply to a low-risk flag went out (human approval is off): show it on the alert. */
export async function flagAnswered(ns, id, text, messageId) {
  chatDb.flagAutoSent(ns, id, text, messageId);
  await refreshAlert(ns, id);
}

/**
 * A moderator's decision on a flag: approve (send the suggested reply), edit (send `text` instead), reject (send
 * nothing) or dismiss (not a problem). `actor` is an audit actor; `via` is "discord" or "dashboard". The caller
 * has already checked that this person may moderate. Only the first decision on a flag goes through.
 */
export async function decide(ns, id, action, { text = "", actor, via }) {
  const f = chatDb.flag(ns, Number(id));
  if (!f) throw fail(404, "That flag doesn’t exist.", "not_found");
  if (!Object.hasOwn(STATUS, action)) throw fail(400, "Unknown action.");
  const taken = () => fail(409, `This flag was already handled${f.decided_by ? " by " + f.decided_by : ""}.`, "already_decided");
  if (f.status !== "open") throw taken();
  // A Preview Test flag answers a simulated creator: only while its preview session is still open, and never in Discord.
  const preview = isPreviewFlag(f);
  if (preview && !previewLive(ns, f)) throw fail(409, "This preview test was reset or closed, so nothing can be sent for it.", "preview_closed");
  let body = "";
  if (action === "approve") {
    if (f.auto_sent) throw fail(409, "The bot already replied to this one.", "already_sent");
    body = String(f.suggestion || "").trim();
    if (!body) throw fail(400, "There’s no suggested response to approve. Write one instead.", "no_suggestion");
  } else if (action === "edit") {
    body = String(text || "").trim().slice(0, 1900);
    if (!body) throw fail(400, "Write the response first.", "empty", "text");
    // "Edit & send" posts the text exactly as written. An instruction for the AI belongs in "Tell the AI".
    if (INSTRUCTION.test(body)) throw fail(400, "That reads like an instruction, and “Edit & send” posts your text word for word. Use “Tell the AI” to have a reply drafted from it, or write the exact message for the creator.", "looks_like_instruction", "text");
  }
  // "[products]", "[amount]": a moderator has to fill these in before anything is posted.
  if (body && hasPlaceholder(body)) throw fail(400, action === "approve" ? "The suggested response has a placeholder that needs filling in. Use “Edit & send” to complete it." : "The response still has a placeholder (like [amount]). Fill it in before sending.", "placeholder", "text");
  if (!chatDb.flagClaim(ns, f.id, actor.name)) throw taken();
  let sent = null;
  if (body && !preview) {
    try {
      sent = await discord.send(f.channel_id, body, { replyTo: f.message_id, mustExist: true, mentions: "none", nonce: "kf" + f.id });
    } catch (e) {
      chatDb.flagRelease(ns, f.id);
      // The member deleted their message: no reply out of nowhere. The moderator can dismiss the flag.
      if (e.code === 50035 || /unknown message/i.test(e.message)) throw fail(409, "The original message was deleted, so there’s nothing to reply to. Dismiss the flag instead.", "message_deleted");
      throw fail(502, "Couldn’t post the response in Discord: " + e.message, "discord_failed");
    }
    // The bot's context for later conversations includes what a moderator had it say.
    if (sent?.id) chatDb.addMessage(ns, { id: sent.id, channel: f.channel_id, authorId: "bot", author: "Bot", who: 2, text: body.slice(0, 800), replyTo: f.message_id, replyName: f.display_name, at: Date.now() });
  }
  const status = STATUS[action];
  chatDb.flagDone(ns, f.id, status, via, body, sent?.id);
  if (preview) previewEvent(ns, f, { status, text: body, by: actor.name });
  const did = { approved: "Approved the suggested reply to", edited: "Edited and sent a reply to", rejected: "Rejected the suggested reply to", dismissed: "Dismissed the flag on" }[status];
  audit.log(ns, actor, {
    category: "moderation", action: "flag." + status, target: "flag:" + f.id, label: `${f.display_name} · ${CATEGORIES[f.category] || f.category}`,
    summary: `${did} ${f.display_name}’s flagged message in #${f.channel_name || "general chat"} (${f.risk} risk)`,
    details: { risk: f.risk, category: f.category, userId: f.user_id, messageUrl: urlOf(f), reason: f.reason, ...(body ? { response: body.slice(0, 600) } : {}) },
    ...(via === "dashboard" ? {} : { platform: "Discord" }),
  });
  // The AI's draft was rewritten or thrown out: counted on the topic, so repeated corrections surface as a suggestion.
  if (!preview && f.topic && f.suggestion && (status === "rejected" || (status === "edited" && body !== f.suggestion))) chatDb.topicCorrected(ns, f.guild_id, f.topic);
  await refreshAlert(ns, f.id);
  if (!preview) await releaseLinked(ns, f, status, body);
  signal(ns, f.guild_id);
  return flagView(chatDb.flag(ns, f.id));
}

/**
 * The case other members' identical questions were waiting on was decided: they are never left behind. Each becomes
 * a case of its own again, with the answer that was sent as its suggested reply, and gets its alert now.
 */
async function releaseLinked(ns, f, status, body) {
  const linked = chatDb.linkedTo(ns, f.id);
  if (!linked.length) return;
  const g = store.get(ns, "discord/" + f.guild_id), s = chatSettings(ns, f.guild_id);
  for (const x of linked) {
    chatDb.release(ns, x.id, f.id, status === "approved" || status === "edited" ? body : "");
    const what = status === "waiting" ? `Case #${f.id} has waited too long` : `Case #${f.id} was ${status}`;
    audit.log(ns, audit.BOT, { category: "moderation", action: "flag.raise", target: "flag:" + x.id, label: `${x.display_name} · ${CATEGORIES[x.category] || x.category}`, summary: `${what}: the same question from ${x.display_name} is now its own case${body ? ", with that answer as the suggested reply" : ""}` });
    if (!g || !s.flagChannel) continue;
    const why = await modChannelProblem(g, s, "live");
    const posted = why ? { ok: false, error: why } : await postAlert(ns, x.id, s.flagChannel);
    if (!posted.ok) chatDb.flagAlertError(ns, x.id, why || `Discord didn’t accept the alert: ${posted.error}`);
  }
}

/** How long a linked case may wait on an open original before it gets its own alert (background, engine tick). */
export const LINK_WAIT_MS = 2 * 3600_000 * SCALE;
/** Release linked cases whose original was decided (any way) or is still open after LINK_WAIT_MS. */
export async function releaseStaleLinks(now = Date.now()) {
  const byCase = new Map();
  for (const r of chatDb.staleLinks(new Date(now - LINK_WAIT_MS).toISOString())) byCase.set(r.ns + "|" + r.related_to, r);
  for (const r of byCase.values()) {
    const o = chatDb.flag(r.ns, r.related_to);
    if (!o) continue;
    await inWorkspace(r.ns, () => releaseLinked(r.ns, o, o.status === "open" || o.status === "deciding" ? "waiting" : o.status, o.status === "approved" || o.status === "edited" ? o.response_text || "" : ""));
  }
}

/** Someone without the right to moderate tried to act on a flag: refused, and written down. */
export function deniedAttempt(ns, f, name) {
  audit.log(ns, audit.discordActor(name), {
    category: "moderation", action: "flag.denied", target: "flag:" + f.id, label: `${f.display_name} · ${CATEGORIES[f.category] || f.category}`,
    summary: `Tried to act on a flagged message without moderator permission. Nothing was changed`,
  });
}

/** Open flags (most urgent first) and the recent decisions, for the dashboard. */
export function listFlags(ns, gid) {
  return { open: chatDb.flags(ns, gid, false).map(flagView), history: chatDb.flags(ns, gid, true).map(flagView) };
}
