/*
 * The general chat manager: an AI community manager that decides when to speak, waits like a person would,
 * and hands anything risky to the moderators.
 *
 * A message's path:
 *   1. onMessage()  stores it as channel context and sorts it with plain rules (prefilter.js). Noise and members
 *                   talking to each other stop here: no AI call. Conclusive scams and threats are flagged at once.
 *   2. schedule()   a message worth answering opens (or joins) the channel's one pending reply, due after a random
 *                   delay for its tier. Messages that arrive while it waits are answered together.
 *   3. think()      when due, one model call sees the recent conversation and decides: reply, stay quiet, flag.
 *   4. deliver()    "typing…", then the reply, unless the conversation moved on meanwhile: then the bot looks
 *                   once more (someone may have answered already) or lets it go.
 *
 * Pending replies live in SQLite (db.js) and are claimed with a single UPDATE, so they survive a restart and two
 * backend instances never send the same reply. All limits (cooldowns, hourly and daily caps) are counted from
 * the same table, so they hold across restarts and instances too.
 */
import { randomBytes } from "node:crypto";
import { store } from "../store.js";
import { discord, inWorkspace } from "../discord.js";
import { botReady } from "../brandBots.js";
import { ai } from "../ai.js";
import { cfgOf } from "../jobs/shared.js";
import { chatDb } from "./db.js";
import { SCALE, TIERS, chatSettings, pickDelay, riskRank } from "./settings.js";
import { kindOf, linksIn, riskOf, tierOf } from "./prefilter.js";
import { SCHEMA, cleanReply, systemPrompt, tidyDecision, userPrompt } from "./prompt.js";
import { flagAnswered, raiseFlag } from "./flags.js";

const WORKER = randomBytes(6).toString("hex"); // this backend instance, for claiming rows
const TRIGGERS = new Set(["candidate", "addressed", "urgent"]);
/** With human approval off, low and medium flags of these kinds still get the bot's own reply. */
const SOFT = new Set(["needs_human", "uncertain", "brand_complaint"]);
const EXPIRE_MS = 10 * 60_000; // a question this old is not answered any more (e.g. after downtime)
const STALE_MS = 2 * 60_000; // a replayed old message is context, not something to answer
const CONTEXT_MS = 45 * 60_000;
const TYPING_MS = 4000 * SCALE; // the model is asked this long before the reply is due
const higher = (a, b) => (TIERS.indexOf(b) > TIERS.indexOf(a) ? b : a);
const dayStart = () => new Date().setUTCHours(0, 0, 0, 0);
const hostsIn = (t) => linksIn(t).map((u) => { try { return new URL(/^https?:/i.test(u) ? u : "https://" + u).hostname; } catch { return ""; } }).filter(Boolean);

/* ---------- 1. every message in the chat channel ---------- */

/** A gateway message as a stored row. Mentions become readable names; the text is capped. */
function rowOf(d, meId, botName, roleNames) {
  const names = new Map((d.mentions || []).map((u) => [u.id, u.global_name || u.username]));
  const ref = d.referenced_message;
  return {
    id: d.id, channel: d.channel_id, authorId: d.author.id, username: d.author.username,
    author: d.member?.nick || d.author.global_name || d.author.username,
    text: String(d.content || "").replace(/<@!?(\d+)>/g, (_, id) => "@" + (id === meId ? botName : names.get(id) || "member")).replace(/<@&(\d+)>/g, (_, id) => "@" + (roleNames?.[id] || "role")).slice(0, 800),
    replyTo: ref?.id || d.message_reference?.message_id || null,
    replyName: ref?.author ? (ref.author.id === meId ? "you (the bot)" : ref.author.global_name || ref.author.username) : null,
    at: Math.min(Date.now(), Date.parse(d.timestamp) || Date.now()),
  };
}

/** Called for every message in a server (bots included). Does nothing outside the general chat channel. */
export async function onMessage(ns, g, d) {
  const s = chatSettings(ns, g.guildId);
  if (!s.enabled || !s.channel || s.channel !== d.channel_id || !d.content || !d.author) return;
  if (s.channel === s.flagChannel) return; // the Moderator Chat is never treated as the public chat
  if (!store.get(ns, "workspace/main")?.done) return;
  const meId = (await discord.info()).bot?.id;
  if (!meId) return;
  const botName = cfgOf(ns, g.guildId).botName || g.botName || "Bot";
  const row = rowOf(d, meId, botName, g.roleNames);

  // Bots and webhooks (this bot included) are context only: they can never trigger a reply, so no bot-to-bot loops.
  if (d.author.bot || d.webhook_id) return void chatDb.addMessage(ns, { ...row, who: d.author.id === meId ? 2 : 1, kind: "talk" });

  const ref = d.referenced_message;
  // "@Bot" typed as the bot's own role (same name in Discord's picker) is still a message for the bot.
  const same = (a, b) => !!a && String(a).toLowerCase() === String(b || "").toLowerCase();
  const botRole = (id) => (g.botRoleId ? id === g.botRoleId : same(g.roleNames?.[id], g.botName) || same(g.roleNames?.[id], botName));
  const toBot = (d.mentions || []).some((u) => u.id === meId) || ref?.author?.id === meId || (d.mention_roles || []).some(botRole);
  const kind = kindOf({
    text: d.content, toBot,
    replyToHuman: !!ref?.author && ref.author.id !== meId,
    mentionsOthers: (d.mentions || []).some((u) => u.id !== meId),
  }, { mode: s.replyTo, botName });

  // Moderators (the role picked in the settings) are never scanned.
  const scanned = s.detect && !(s.modRole && (d.member?.roles || []).includes(s.modRole));
  const risk = scanned
    ? riskOf(d.content, { everyone: !!d.mention_everyone, repeats: chatDb.repeats(ns, row.channel, row.authorId, row.text, row.at - STALE_MS) + 1, trusted: hostsIn(s.knowledge) })
    : { signals: [], score: 0, verdict: null };
  const urgent = !risk.verdict && risk.score >= 2;
  const stored = risk.verdict ? "flagged" : urgent ? "urgent" : kind;
  if (!chatDb.addMessage(ns, { ...row, kind: stored, signals: risk.signals })) return; // already handled (a replay, or another instance)

  // The rules alone are sure: straight to the moderators, with no reply delay and no AI call.
  if (risk.verdict) return void (await raiseFlag(ns, g, s, chatDb.message(ns, row.id), { ...risk.verdict, source: "rules" }));
  if (!ai.configured() || Date.now() - row.at > STALE_MS) return;
  if (kind === "addressed" || kind === "candidate" || urgent) schedule(ns, g.guildId, s, row, { addressed: kind === "addressed", urgent });
}

/** A message was edited: keep the stored context in step. */
export function onEdit(ns, d) {
  if (d?.id && typeof d.content === "string") chatDb.editMessage(ns, d.id, d.content.slice(0, 800));
}
/** A message was deleted: it leaves the context, and a reply still waiting on it is dropped when it comes due. */
export function onDelete(ns, d) {
  if (d?.id) chatDb.removeMessage(ns, d.id);
}

/* ---------- 2. open or extend the channel's pending reply ---------- */

function schedule(ns, gid, s, m, { addressed, urgent }) {
  const now = Date.now();
  const lead = (delay) => Math.max(0, delay - TYPING_MS);
  const open = chatDb.open(ns, m.channel);
  if (open) {
    // Being thought about or typed right now: followUp() picks this message up once that reply is settled.
    if (open.status !== "waiting") return;
    // More messages while waiting: one answer for all of them, a little later, but never postponed forever.
    const tier = higher(open.tier, tierOf(m.text, 2));
    const delay = pickDelay(s, tier);
    const due = urgent || open.urgent ? now : Math.min(now + lead(delay), open.first_at + s.delayMax * 1000 * SCALE + TYPING_MS);
    return void chatDb.extend(open.id, { addressed, urgent, tier, delay, at: now, due });
  }
  // Limits, all before any AI call: a runaway channel, one member hammering the bot, and how often it joins uninvited.
  if (chatDb.createdSince(ns, now - 60_000) >= 30) return;
  if (chatDb.byAuthorSince(ns, m.authorId, now - 10 * 60_000) >= 6) return;
  if (!addressed && !urgent) {
    if (now - chatDb.lastUnprompted(ns, m.channel) < s.pace.cooldownMs * SCALE) return;
    if (chatDb.unpromptedSince(ns, m.channel, now - 36e5) >= s.pace.perHour) return;
  }
  const tier = tierOf(m.text);
  const delay = pickDelay(s, tier);
  // Risky-looking messages are reviewed straight away; a reply to them (if any) still waits its normal delay.
  chatDb.addPending(ns, { guild: gid, channel: m.channel, authorId: m.authorId, addressed, urgent, tier, delay, first: m.at, at: now, due: urgent ? now : now + lead(delay) });
}

/** After a pending reply is settled: messages that arrived too late to join it get a pending reply of their own. */
function followUp(ns, row, snapshot) {
  if (!snapshot) return;
  const late = chatDb.since(ns, row.channel_id, snapshot).filter((m) => m.who === 0 && TRIGGERS.has(m.kind) && Date.now() - m.at < STALE_MS);
  if (!late.length) return;
  const s = chatSettings(ns, row.guild_id);
  if (!s.enabled || s.channel !== row.channel_id) return;
  const m = late[late.length - 1];
  schedule(ns, row.guild_id, s, { channel: m.channel_id, authorId: m.author_id, text: m.content, at: late[0].at }, { addressed: late.some((x) => x.kind === "addressed"), urgent: late.some((x) => x.kind === "urgent") });
}

/* ---------- 3. decide (one model call) ---------- */

async function think(row) {
  const { ns, guild_id: gid } = row;
  const s = chatSettings(ns, gid);
  const g = store.get(ns, "discord/" + gid);
  const end = (status, outcome, snapshot = null) => { chatDb.finish(row.id, WORKER, status, outcome, { snapshot }); followUp(ns, row, snapshot); };
  if (!g || !s.enabled || s.channel !== row.channel_id || !ai.configured()) return end("cancelled", "the chat manager was switched off");
  const snapshot = Date.now();
  if (snapshot - row.last_at > EXPIRE_MS) return end("cancelled", "too old to answer");

  const fresh = chatDb.since(ns, row.channel_id, row.first_at - 1);
  const triggers = fresh.filter((m) => m.who === 0 && TRIGGERS.has(m.kind));
  if (!triggers.length) return end("cancelled", "the message was deleted", snapshot);
  const recent = chatDb.recent(ns, row.channel_id, snapshot - CONTEXT_MS, 18);
  const context = [...new Map([...recent, ...triggers].map((m) => [m.message_id, m])).values()].sort((a, b) => a.at - b.at);
  const capped = chatDb.repliesSince(ns, gid, dayStart()) >= s.dailyCap;
  if (capped && !row.urgent) return end("cancelled", "daily reply limit reached", snapshot);

  const cfg = cfgOf(ns, gid);
  const owner = store.owner(ns);
  let dec;
  try {
    const out = await ai.chatDecision({
      system: systemPrompt({
        brand: owner?.brand || g.guildName, server: g.guildName, botName: cfg.botName || g.botName || "Bot", tone: cfg.tone || "", s,
        channels: (g.channels || []).filter((c) => c.id !== s.flagChannel && c.id !== cfg.modChannel).slice(0, 30).map((c) => `#${c.name} = <#${c.id}>`).join(", "),
      }),
      user: userPrompt({ channel: g.channels?.find((c) => c.id === row.channel_id)?.name || "general", context, triggers }),
      schema: SCHEMA,
    });
    dec = tidyDecision(out, new Set(triggers.map((m) => m.message_id)), new Set(context.filter((m) => m.who === 0).map((m) => m.message_id)));
  } catch (e) {
    console.error("[chat manager]", e.message);
    return end("cancelled", "the AI call failed", snapshot);
  }
  if (!dec) return end("done", "the model declined", snapshot);

  // Flags first: they go to the moderators now, whatever happens to the reply.
  const isTrigger = (id) => triggers.some((m) => m.message_id === id);
  let blocked = false, auto = null;
  for (const f of dec.flags) {
    const m = context.find((x) => x.message_id === f.messageId);
    const suggestion = f.suggestion || (isTrigger(f.messageId) && dec.action === "reply" ? dec.text : "");
    const soft = !s.approval && riskRank(f.risk) < riskRank("high") && SOFT.has(f.category) && !!suggestion && isTrigger(f.messageId);
    const raised = await raiseFlag(ns, g, s, m, { ...f, suggestion, source: "ai", autoSent: soft });
    const flagged = raised || chatDb.flagByMessage(ns, f.messageId);
    if (!flagged || !isTrigger(f.messageId)) continue; // below the workspace's moderation sensitivity, or about older context
    if (raised && soft) auto ||= { id: raised.id, text: suggestion, to: f.messageId };
    else blocked = true;
    // The member sees that a person will follow up (never on spam or abuse: nobody is tipped off).
    if (raised && !soft && f.category === "needs_human") await discord.react(row.channel_id, f.messageId, ["👀"]);
  }

  let text = "", why = "";
  if (blocked) why = "sent to the moderators instead";
  else if (capped) why = "daily reply limit reached";
  else if (auto) text = auto.text;
  else if (dec.action !== "reply") why = "no reply needed";
  else if (!row.addressed && dec.confidence < s.threshold) why = `not sure enough to join in (${dec.confidence} of ${s.threshold})`;
  else text = dec.text;
  if (text) ({ text, why } = cleanReply(text, s.knowledge + " " + s.voice));
  if (!text) return end("done", why, snapshot);

  // Longer answers take longer to "write".
  const tier = higher(row.tier, text.length > 320 ? "complex" : text.length > 120 ? "normal" : "simple");
  const delay = tier === row.tier ? row.delay_ms : pickDelay(s, tier);
  const typing = Math.max(1200, Math.min(7000, text.length * 40)) * SCALE;
  const due = Math.max(Date.now() + typing, row.last_at + delay);
  chatDb.toTyping(row.id, WORKER, { decision: { text, replyTo: auto?.to || dec.replyTo || triggers[triggers.length - 1].message_id, flag: auto?.id || null }, snapshot, due, tier });
}

/* ---------- 4. send, unless the conversation moved on ---------- */

async function deliver(row) {
  const { ns, guild_id: gid } = row;
  const s = chatSettings(ns, gid);
  const snapshot = row.snapshot_at;
  const end = (status, outcome, extra = {}) => { chatDb.finish(row.id, WORKER, status, outcome, { snapshot, ...extra }); followUp(ns, row, snapshot); };
  if (!s.enabled || s.channel !== row.channel_id) return end("cancelled", "the chat manager was switched off");
  if (Date.now() - row.last_at > EXPIRE_MS) return end("cancelled", "too old to answer");
  const dec = JSON.parse(row.decision);
  const target = chatDb.message(ns, dec.replyTo);
  if (!target) return end("cancelled", "the message was deleted");

  const since = chatDb.since(ns, row.channel_id, snapshot);
  if (since.some((m) => m.who === 2)) return end("cancelled", "already answered");
  if (since.some((m) => m.who === 0 && m.kind !== "noise" && m.kind !== "flagged")) {
    // Someone spoke while the bot was "typing". Look once more with the new messages (they may have answered it);
    // after that, an uninvited reply is dropped and a requested one is sent.
    if (row.tries < 1) return void chatDb.again(row.id, WORKER, Date.now());
    if (!row.addressed) return end("cancelled", "the conversation moved on");
  }
  let sent;
  try {
    // A reply arrow only when other messages came in between; otherwise it reads like the next line of the chat.
    const between = chatDb.since(ns, row.channel_id, target.at).length > 0;
    sent = await discord.send(row.channel_id, dec.text, { ...(between ? { replyTo: target.message_id } : {}), mentions: "none", nonce: `kc${row.id}t${row.tries}` });
  } catch (e) {
    console.error("[chat manager] send", e.message);
    return end("cancelled", "Discord refused the reply");
  }
  if (sent?.id) chatDb.addMessage(ns, { id: sent.id, channel: row.channel_id, authorId: "bot", author: "Bot", who: 2, text: dec.text.slice(0, 800), replyTo: target.message_id, replyName: target.author_name, at: Date.now() });
  if (dec.flag) await flagAnswered(ns, dec.flag, dec.text, sent?.id);
  end("done", "replied", { repliedAt: Date.now(), replyId: sent?.id || null });
}

/* ---------- the worker ---------- */

const busy = new Set();
let pruned = 0, recovered = 0;

/** One pass: recover rows a crashed worker left behind, show "typing…", and run every reply that is due. */
export async function tick() {
  const now = Date.now();
  if (now - recovered > 15_000 * SCALE) { recovered = now; chatDb.recover(now); }
  if (now - pruned > 10 * 60_000) { pruned = now; chatDb.prune(now); }
  const jobs = [];
  const typed = new Set(); // "typing…" shows for at least one pass before the message appears
  for (const row of chatDb.typingSoon(now + 8000 * SCALE)) {
    if (!botReady(row.ns) || !chatDb.markTyped(row.id)) continue;
    typed.add(row.id);
    jobs.push(inWorkspace(row.ns, () => discord.typing(row.channel_id)).catch(() => null));
  }
  for (const row of chatDb.due(now)) {
    if (busy.has(row.id) || typed.has(row.id) || busy.size >= 8) continue;
    const step = row.status === "waiting" ? think : deliver;
    const to = row.status === "waiting" ? "thinking" : "sending";
    // A workspace whose bot is disconnected waits; what is still waiting after ten minutes is dropped, never sent late.
    if (!botReady(row.ns)) {
      if (now - row.last_at > EXPIRE_MS && chatDb.claim(row.id, row.status, to, WORKER)) chatDb.finish(row.id, WORKER, "cancelled", "the bot was disconnected");
      continue;
    }
    if (!chatDb.claim(row.id, row.status, to, WORKER)) continue; // another instance took it
    busy.add(row.id);
    jobs.push(inWorkspace(row.ns, () => step(row)).catch((e) => console.error("[chat manager]", e)).finally(() => busy.delete(row.id)));
  }
  await Promise.all(jobs);
}

export function startChatWorker() {
  setInterval(() => tick().catch((e) => console.error("[chat manager]", e)), Math.max(100, 1000 * SCALE)).unref();
}
