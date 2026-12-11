/*
 * Learning from what the team says when nobody is talking to the bot (Phase 4).
 *
 * Any source (the community chat, the Moderator Chat, later another platform) hands a moderator's message to
 * `submitSignal`: plain data (who, how much authority, the text, a little context), nothing Discord-specific.
 * Nothing is sent to the AI then. Signals wait in `learning_signals` and are read in batches by `runDue`
 * (called from the chat engine's timer): a server's batch runs only when signals are waiting and either enough
 * have piled up or the oldest has waited long enough, at most once per cooldown and a few times a day. One AI
 * call then reads every conversation of the batch (teach.js `observeConversations`).
 *
 * What comes out is a suggestion in AI Training, the same as a lesson typed to the bot, and goes through the same
 * approval (training.js): validation against the SOP, brand rules and other training, grouping, revisions.
 * Only one narrow case may be turned on without a person: a dated, non-sensitive fact stated by a server manager,
 * when the workspace switched that on (`chatlearning/<guild>` → `autoTemporary`), and only if the same approval
 * check passes with nothing to review. Everything else waits for a person.
 *
 * Never learned: what members claim (only a moderator's message can be the source of an item), one moderator's
 * writing style as tone (tone from the community chat is dropped), one-time and member-specific talk.
 */
import { randomBytes } from "node:crypto";
import { sql, store } from "../store.js";
import { ai } from "../ai.js";
import * as audit from "../audit.js";
import { cfgOf } from "../jobs/shared.js";
import { SCALE } from "../chat/settings.js";
import * as training from "../chat/training.js";
import { observeConversations, suggest } from "../chat/teach.js";
import { checkContext } from "./context.js";
import { learningOn } from "../rollout.js";

sql.exec(`
  CREATE TABLE IF NOT EXISTS learning_signals (
    id INTEGER PRIMARY KEY AUTOINCREMENT, ns TEXT NOT NULL, guild_id TEXT NOT NULL, source TEXT NOT NULL, thread TEXT NOT NULL,
    ref TEXT NOT NULL, author TEXT NOT NULL, authority TEXT NOT NULL, text TEXT NOT NULL, context TEXT, at INTEGER NOT NULL,
    created INTEGER NOT NULL, run TEXT, claimed_at INTEGER, UNIQUE (ns, source, ref)
  );
  CREATE INDEX IF NOT EXISTS learning_signals_due ON learning_signals (run, ns, guild_id, created);
  CREATE TABLE IF NOT EXISTS learning_runs (ns TEXT NOT NULL, guild_id TEXT NOT NULL, day TEXT NOT NULL, runs INTEGER NOT NULL, last_at INTEGER NOT NULL, PRIMARY KEY (ns, guild_id));
`);

const MIN = 60_000 * SCALE;
export const LIMITS = { batch: 8, wait: 20 * MIN, cooldown: 10 * MIN, perDay: 24, take: 24, gap: 20 * MIN, stale: 10 * MIN, keep: 3 * 24 * 60 * MIN, autoDays: 30 };
export const SOURCES = ["general_chat", "moderator_chat"];
try { sql.exec("ALTER TABLE learning_signals ADD COLUMN author_id TEXT"); } catch { /* already there */ }

// How the platform confirms, right now, how much authority a person has (registered by the Discord side, assist.js):
// `(ns, gid, { id, name }) → "manager" | "moderator" | null`. Without one, nothing turns on by itself.
let authorize = null;
export const setAuthorizer = (fn) => { authorize = fn; };

const q = {
  add: sql.prepare("INSERT OR IGNORE INTO learning_signals (ns, guild_id, source, thread, ref, author, authority, text, context, at, created, author_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"),
  edit: sql.prepare("UPDATE learning_signals SET text = ? WHERE ns = ? AND ref = ? AND run IS NULL"),
  del: sql.prepare("DELETE FROM learning_signals WHERE ns = ? AND ref = ? AND run IS NULL"),
  waiting: sql.prepare("SELECT ns, guild_id, COUNT(*) AS n, MIN(created) AS oldest FROM learning_signals WHERE run IS NULL GROUP BY ns, guild_id"),
  claim: sql.prepare("UPDATE learning_signals SET run = ?, claimed_at = ? WHERE id IN (SELECT id FROM learning_signals WHERE ns = ? AND guild_id = ? AND run IS NULL ORDER BY at, id LIMIT ?)"),
  claimed: sql.prepare("SELECT * FROM learning_signals WHERE run = ? ORDER BY at, id"),
  release: sql.prepare("UPDATE learning_signals SET run = NULL, claimed_at = NULL WHERE run = ?"),
  done: sql.prepare("DELETE FROM learning_signals WHERE run = ?"),
  stale: sql.prepare("UPDATE learning_signals SET run = NULL, claimed_at = NULL WHERE run IS NOT NULL AND claimed_at < ?"),
  sweep: sql.prepare("DELETE FROM learning_signals WHERE run IS NULL AND created < ?"),
  runOf: sql.prepare("SELECT * FROM learning_runs WHERE ns = ? AND guild_id = ?"),
  ran: sql.prepare("INSERT INTO learning_runs (ns, guild_id, day, runs, last_at) VALUES (?, ?, ?, 1, ?) ON CONFLICT (ns, guild_id) DO UPDATE SET runs = CASE WHEN day = excluded.day THEN runs + 1 ELSE 1 END, day = excluded.day, last_at = excluded.last_at"),
  pending: sql.prepare("SELECT COUNT(*) AS n FROM learning_signals WHERE ns = ? AND guild_id = ?"),
};

/* ---------- intake: any platform ---------- */

/**
 * Hand a team member's message to learning. `source` general_chat | moderator_chat; `thread` the channel or thread
 * it belongs to; `ref` the message's own id (a message is taken once); `authority` manager | moderator;
 * `context` the few messages before it, `[{ id, from, role: member|moderator|bot, text, at }]`. No AI call.
 */
export function submitSignal(ns, gid, { source, thread, ref, author, authorId = "", authority, text, context = [], at = Date.now() }) {
  if (!learningOn(ns)) return false; // continuous learning starts in the rollout's test workspaces only (rollout.js)
  if (!SOURCES.includes(source) || !["manager", "moderator"].includes(authority) || !ref || !String(text || "").trim()) return false;
  const ctx = context.slice(-6).map((m) => ({ id: String(m.id), from: String(m.from || "").slice(0, 60), authorId: String(m.authorId || ""), role: ["moderator", "bot"].includes(m.role) ? m.role : "member", text: String(m.text || "").slice(0, 400), at: Number(m.at) || at }));
  return q.add.run(ns, gid, source, String(thread), String(ref), String(author || "A moderator").slice(0, 80), authority, String(text).slice(0, 800), JSON.stringify(ctx), at, Date.now(), String(authorId || "")).changes === 1;
}
/** An edit before the batch ran: the batch reads the new text. */
export const reviseSignal = (ns, ref, text) => q.edit.run(String(text || "").slice(0, 800), ns, String(ref));
/** Deleted before the batch ran: never read. */
export const dropSignal = (ns, ref) => q.del.run(ns, String(ref));
export const pendingSignals = (ns, gid) => q.pending.get(ns, gid).n;

/** The workspace's choice about turning dated facts on by themselves (off unless an owner or admin turned it on). */
export const learningPolicy = (ns, gid) => ({ autoTemporary: store.get(ns, "chatlearning/" + gid)?.autoTemporary === true });
export const setLearningPolicy = (ns, gid, p) => { store.set(ns, "chatlearning/" + gid, { autoTemporary: p.autoTemporary === true }); return learningPolicy(ns, gid); };

/* ---------- when a batch runs ---------- */

const dayOf = (now) => new Date(now).toISOString().slice(0, 10);
/** Servers whose batch is due now. Database only: no AI call unless a batch is due. */
export function dueGuilds(now = Date.now()) {
  q.stale.run(now - LIMITS.stale);
  q.sweep.run(now - LIMITS.keep);
  if (!ai.configured()) return [];
  return q.waiting.all().filter((w) => {
    if (w.n < LIMITS.batch && now - w.oldest < LIMITS.wait) return false;
    const r = q.runOf.get(w.ns, w.guild_id);
    return !r || (now - r.last_at >= LIMITS.cooldown && (r.day !== dayOf(now) || r.runs < LIMITS.perDay));
  }).map((w) => ({ ns: w.ns, gid: w.guild_id }));
}

/* ---------- one batch ---------- */

const similar = (a, b) => {
  const x = training.tokens(a), y = training.tokens(b);
  if (!x.size || !y.size) return String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return both / Math.max(x.size, y.size) > 0.85; // "on Monday" vs "on Wednesday" is a change, not a repeat
};
const textOf = (e) => e.body || e.text || e.data?.preferred || e.preferred || "";

/** Group the claimed signals into conversations: one place, no pause longer than `gap`. */
function conversations(rows) {
  const out = [];
  for (const r of rows) {
    const key = r.source + "|" + r.thread;
    const last = out.findLast((c) => c.key === key);
    if (last && r.at - last.end <= LIMITS.gap) { last.rows.push(r); last.end = r.at; } else out.push({ key, source: r.source, rows: [r], end: r.at });
  }
  return out.map((c, i) => {
    // Team members of this conversation, by their platform user id (a display name can be copied by anyone).
    const team = new Set(c.rows.map((r) => r.author_id).filter(Boolean));
    const seen = new Map();
    for (const r of c.rows) {
      for (const m of JSON.parse(r.context || "[]")) if (!seen.has(m.id)) seen.set(m.id, { ...m, role: m.role === "bot" ? "bot" : m.role === "moderator" || (m.authorId && team.has(m.authorId)) ? "moderator" : "member" });
      seen.set(r.ref, { id: r.ref, from: r.author, role: "moderator", text: r.text, at: r.at, signal: r });
    }
    const messages = [...seen.values()].sort((a, b) => a.at - b.at).slice(-24).map((m, k) => ({ ...m, short: "m" + (k + 1) }));
    return { ref: i + 1, source: c.source, messages };
  });
}

/**
 * Read one server's waiting signals: one AI call, then suggestions. Returns `{ read, created, auto }`
 * (`created` entries, `auto` the ids turned on by the workspace's policy). Nothing happens without the AI.
 */
export async function runBatch(ns, gid, now = Date.now()) {
  if (!ai.configured()) return { read: 0, created: [], auto: [] };
  const run = randomBytes(8).toString("hex");
  q.claim.run(run, now, ns, gid, LIMITS.take);
  const rows = q.claimed.all(run);
  if (!rows.length) return { read: 0, created: [], auto: [] };
  q.ran.run(ns, gid, dayOf(now), now);
  const convs = conversations(rows);
  const all = training.list(ns, gid);
  const ctx = checkContext(ns, gid, { query: rows.map((r) => r.text).join(" ").slice(0, 2000), types: ["knowledge", "instruction", "example"], limit: 25, parts: { sop: false } });
  const known = [...new Map([...ctx.entries, ...ctx.tone.slice(0, 8)].map((e) => [e.id, e])).values()];
  let answers;
  try {
    answers = await observeConversations(ns, convs.map((c) => ({ ref: c.ref, source: c.source, messages: c.messages.map((m) => ({ id: m.short, from: m.from, role: m.role, text: m.text })) })), known, { tz: cfgOf(ns, gid).timezone || "UTC" });
  } catch (err) {
    q.release.run(run); // read again after the cooldown
    throw err;
  }
  const policy = learningPolicy(ns, gid);
  const taken = []; // texts suggested in this batch
  const created = [], auto = [];
  for (const a of answers) {
    const c = convs.find((x) => x.ref === a.ref);
    if (!c || a.kind !== "learn") continue;
    const items = [];
    for (const it of a.items) {
      const m = c.messages.find((x) => x.short === it.from);
      if (!m?.signal) continue; // only a team member's own message can be learned from: never a member's claim
      if (it.type === "tone" && c.source === "general_chat") continue; // how one moderator writes is not the bot's tone
      const t = textOf(it);
      if (!t || all.some((e) => e.status !== "disabled" && e.type === it.type && !it.corrects.includes(e.id) && similar(textOf(e), t)) || taken.some((x) => similar(x, t))) continue;
      taken.push(t);
      items.push({ ...it, signal: m.signal });
    }
    if (!items.length) continue;
    const lead = items[0].signal;
    const entries = suggest(ns, gid, { items }, lead.author, {
      message: lead.text, via: c.source, source: "observed", origin: { authority: lead.authority, ref: lead.ref, ...(lead.author_id ? { byId: lead.author_id } : {}) },
      summary: c.source === "general_chat" ? "Learned from a moderator’s answer in the community chat (waiting for approval)" : "Learned from the Moderator Chat (waiting for approval)",
    });
    created.push(...entries);
    // The one case that may go live without a person, and only through the same approval check.
    const it = items[0];
    const e = entries[0];
    const days = e?.expiresAt ? (Date.parse(e.expiresAt) - now) / 86_400_000 : Infinity;
    if (policy.autoTemporary && entries.length === 1 && e.type === "knowledge" && days >= 0 && days <= LIMITS.autoDays && !it.sensitive && !(e.data.replaces || []).length && it.signal.authority === "manager") {
      try {
        // Authority as it is now, not as it was when the message was written.
        const still = authorize ? await authorize(ns, gid, { id: it.signal.author_id, name: it.signal.author }) : null;
        if (still !== "manager") throw new Error("authority not confirmed");
        const out = await training.approve(ns, e.id, { type: "system", name: `Auto-accepted: temporary fact from ${it.signal.author}`.slice(0, 80) });
        if (!out.needsReview && out.entry.status === "active") auto.push(e.id);
      } catch { /* refused or not checked: stays a suggestion */ }
    }
  }
  q.done.run(run);
  if (created.length) audit.log(ns, audit.SYSTEM, { category: "moderation", action: "training.added", target: "training", label: "Learning from conversations", summary: `Read ${rows.length} team message${rows.length === 1 ? "" : "s"} and suggested ${created.length} thing${created.length === 1 ? "" : "s"} to learn${auto.length ? ` (${auto.length} dated fact${auto.length === 1 ? "" : "s"} turned on by the workspace’s rule)` : ""}` });
  return { read: rows.length, created: created.map((e) => training.get(ns, e.id)), auto };
}
