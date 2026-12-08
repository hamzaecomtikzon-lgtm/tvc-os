/*
 * Storage for the general chat manager. Everything is keyed by workspace (`ns`) and every query filters on it,
 * so one workspace can never read or answer another's messages.
 *
 *   chat_messages  the last hours of the chat channel: the bot's conversation context. A message is stored once
 *                  (primary key), which is also how a second backend instance knows it was already handled.
 *   chat_pending   replies the bot is waiting to give. One open row per channel; workers claim a row by changing
 *                  its status in a single UPDATE, so a restart or a second instance never answers twice.
 *   chat_flags     messages sent to the moderators, their decision and who made it. One flag per message.
 */
import { sql, store } from "../store.js";

sql.exec(`
  CREATE TABLE IF NOT EXISTS chat_messages (
    ns TEXT NOT NULL, message_id TEXT NOT NULL, channel_id TEXT NOT NULL, author_id TEXT NOT NULL, author_name TEXT NOT NULL, username TEXT,
    who INTEGER NOT NULL DEFAULT 0, content TEXT NOT NULL, reply_to TEXT, reply_name TEXT,
    kind TEXT NOT NULL DEFAULT 'talk', signals TEXT, at INTEGER NOT NULL,
    PRIMARY KEY (ns, message_id)
  );
  CREATE INDEX IF NOT EXISTS chat_messages_ch ON chat_messages (ns, channel_id, at);

  CREATE TABLE IF NOT EXISTS chat_pending (
    id INTEGER PRIMARY KEY AUTOINCREMENT, ns TEXT NOT NULL, guild_id TEXT NOT NULL, channel_id TEXT NOT NULL,
    author_id TEXT NOT NULL, status TEXT NOT NULL, addressed INTEGER NOT NULL DEFAULT 0, urgent INTEGER NOT NULL DEFAULT 0,
    tier TEXT NOT NULL, delay_ms INTEGER NOT NULL, first_at INTEGER NOT NULL, last_at INTEGER NOT NULL, due_at INTEGER NOT NULL,
    snapshot_at INTEGER, decision TEXT, typed INTEGER NOT NULL DEFAULT 0, tries INTEGER NOT NULL DEFAULT 0,
    claimed_by TEXT, claimed_at INTEGER, replied_at INTEGER, reply_id TEXT, outcome TEXT, created_at INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS chat_pending_open ON chat_pending (ns, channel_id) WHERE status IN ('waiting', 'thinking', 'typing', 'sending');
  CREATE INDEX IF NOT EXISTS chat_pending_due ON chat_pending (status, due_at);
  CREATE INDEX IF NOT EXISTS chat_pending_ns ON chat_pending (ns, created_at);

  CREATE TABLE IF NOT EXISTS chat_flags (
    id INTEGER PRIMARY KEY AUTOINCREMENT, ns TEXT NOT NULL, guild_id TEXT NOT NULL, channel_id TEXT NOT NULL, channel_name TEXT,
    message_id TEXT NOT NULL, user_id TEXT NOT NULL, username TEXT NOT NULL, display_name TEXT NOT NULL,
    content TEXT NOT NULL, context TEXT, category TEXT NOT NULL, risk TEXT NOT NULL, reason TEXT NOT NULL,
    suggestion TEXT, action_hint TEXT, source TEXT NOT NULL, auto_sent INTEGER NOT NULL DEFAULT 0, dedupe TEXT,
    status TEXT NOT NULL DEFAULT 'open', mod_channel_id TEXT, mod_message_id TEXT,
    created_at TEXT NOT NULL, decided_at TEXT, decided_by TEXT, decided_via TEXT, response_text TEXT, response_message_id TEXT,
    UNIQUE (ns, message_id)
  );
  CREATE INDEX IF NOT EXISTS chat_flags_ns ON chat_flags (ns, guild_id, status, id);
`);

const OPEN = "('waiting', 'thinking', 'typing', 'sending')";
const q = {
  addMsg: sql.prepare("INSERT OR IGNORE INTO chat_messages (ns, message_id, channel_id, author_id, author_name, username, who, content, reply_to, reply_name, kind, signals, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"),
  editMsg: sql.prepare("UPDATE chat_messages SET content = ? WHERE ns = ? AND message_id = ?"),
  delMsg: sql.prepare("DELETE FROM chat_messages WHERE ns = ? AND message_id = ?"),
  msg: sql.prepare("SELECT * FROM chat_messages WHERE ns = ? AND message_id = ?"),
  recent: sql.prepare("SELECT * FROM (SELECT * FROM chat_messages WHERE ns = ? AND channel_id = ? AND at >= ? ORDER BY at DESC, message_id DESC LIMIT ?) ORDER BY at, message_id"),
  since: sql.prepare("SELECT * FROM chat_messages WHERE ns = ? AND channel_id = ? AND at > ? ORDER BY at, message_id"),
  repeats: sql.prepare("SELECT COUNT(*) AS n FROM chat_messages WHERE ns = ? AND channel_id = ? AND author_id = ? AND content = ? AND at >= ?"),
  pruneMsg: sql.prepare("DELETE FROM chat_messages WHERE at < ?"),

  open: sql.prepare(`SELECT * FROM chat_pending WHERE ns = ? AND channel_id = ? AND status IN ${OPEN}`),
  addPending: sql.prepare("INSERT INTO chat_pending (ns, guild_id, channel_id, author_id, status, addressed, urgent, tier, delay_ms, first_at, last_at, due_at, created_at) VALUES (?, ?, ?, ?, 'waiting', ?, ?, ?, ?, ?, ?, ?, ?)"),
  extend: sql.prepare("UPDATE chat_pending SET addressed = MAX(addressed, ?), urgent = MAX(urgent, ?), tier = ?, delay_ms = ?, last_at = ?, due_at = ? WHERE id = ? AND status = 'waiting'"),
  pending: sql.prepare("SELECT * FROM chat_pending WHERE id = ?"),
  due: sql.prepare("SELECT * FROM chat_pending WHERE status IN ('waiting', 'typing') AND due_at <= ? ORDER BY due_at LIMIT 25"),
  typingSoon: sql.prepare("SELECT * FROM chat_pending WHERE status = 'typing' AND typed = 0 AND due_at <= ?"),
  markTyped: sql.prepare("UPDATE chat_pending SET typed = 1 WHERE id = ? AND typed = 0 AND status = 'typing'"),
  claim: sql.prepare("UPDATE chat_pending SET status = ?, claimed_by = ?, claimed_at = ? WHERE id = ? AND status = ?"),
  toTyping: sql.prepare("UPDATE chat_pending SET status = 'typing', decision = ?, snapshot_at = ?, due_at = ?, tier = ?, typed = 0 WHERE id = ? AND status = 'thinking' AND claimed_by = ?"),
  retry: sql.prepare("UPDATE chat_pending SET status = 'waiting', tries = tries + 1, due_at = ?, claimed_by = NULL WHERE id = ? AND status = 'thinking' AND claimed_by = ?"),
  talkedWith: sql.prepare("SELECT 1 AS y FROM chat_messages b JOIN chat_messages m ON m.ns = b.ns AND m.message_id = b.reply_to WHERE b.ns = ? AND b.channel_id = ? AND b.who = 2 AND b.at >= ? AND m.author_id = ? LIMIT 1"),
  again: sql.prepare("UPDATE chat_pending SET status = 'waiting', tries = tries + 1, due_at = ?, decision = NULL WHERE id = ? AND status = 'sending' AND claimed_by = ?"),
  finish: sql.prepare("UPDATE chat_pending SET status = ?, outcome = ?, snapshot_at = COALESCE(snapshot_at, ?), replied_at = ?, reply_id = ? WHERE id = ? AND status IN ('thinking', 'sending') AND claimed_by = ?"),
  staleThinking: sql.prepare("UPDATE chat_pending SET status = 'waiting', claimed_by = NULL WHERE status = 'thinking' AND claimed_at < ?"),
  staleSending: sql.prepare("UPDATE chat_pending SET status = 'typing', claimed_by = NULL WHERE status = 'sending' AND claimed_at < ?"),
  repliesSince: sql.prepare("SELECT COUNT(*) AS n FROM chat_pending WHERE ns = ? AND guild_id = ? AND replied_at >= ?"),
  lastUnprompted: sql.prepare("SELECT MAX(replied_at) AS at FROM chat_pending WHERE ns = ? AND channel_id = ? AND addressed = 0 AND replied_at IS NOT NULL"),
  createdSince: sql.prepare("SELECT COUNT(*) AS n FROM chat_pending WHERE ns = ? AND created_at >= ?"),
  unpromptedSince: sql.prepare("SELECT COUNT(*) AS n FROM chat_pending WHERE ns = ? AND channel_id = ? AND addressed = 0 AND urgent = 0 AND created_at >= ?"),
  byAuthorSince: sql.prepare("SELECT COUNT(*) AS n FROM chat_pending WHERE ns = ? AND author_id = ? AND created_at >= ?"),
  prunePending: sql.prepare(`DELETE FROM chat_pending WHERE status NOT IN ${OPEN} AND created_at < ?`),

  addFlag: sql.prepare(`INSERT OR IGNORE INTO chat_flags (ns, guild_id, channel_id, channel_name, message_id, user_id, username, display_name, content, context, category, risk, reason, suggestion, action_hint, source, auto_sent, dedupe, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  flag: sql.prepare("SELECT * FROM chat_flags WHERE ns = ? AND id = ?"),
  flagByMsg: sql.prepare("SELECT * FROM chat_flags WHERE ns = ? AND message_id = ?"),
  flagTwin: sql.prepare("SELECT id FROM chat_flags WHERE ns = ? AND dedupe = ? AND status = 'open' AND created_at >= ? LIMIT 1"),
  flagPosted: sql.prepare("UPDATE chat_flags SET mod_channel_id = ?, mod_message_id = ? WHERE ns = ? AND id = ?"),
  flagClaim: sql.prepare("UPDATE chat_flags SET status = 'deciding', decided_by = ?, decided_at = ? WHERE ns = ? AND id = ? AND status = 'open'"),
  flagRelease: sql.prepare("UPDATE chat_flags SET status = 'open', decided_by = NULL, decided_at = NULL WHERE ns = ? AND id = ? AND status = 'deciding'"),
  flagDone: sql.prepare("UPDATE chat_flags SET status = ?, decided_via = ?, response_text = ?, response_message_id = ? WHERE ns = ? AND id = ? AND status = 'deciding'"),
  flagAutoSent: sql.prepare("UPDATE chat_flags SET response_text = ?, response_message_id = ? WHERE ns = ? AND id = ?"),
  flagsStale: sql.prepare("UPDATE chat_flags SET status = 'open', decided_by = NULL, decided_at = NULL WHERE status = 'deciding' AND decided_at < ?"),
  flagsOpen: sql.prepare("SELECT * FROM chat_flags WHERE ns = ? AND guild_id = ? AND status IN ('open', 'deciding') ORDER BY CASE risk WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, id DESC LIMIT 200"),
  flagsClosed: sql.prepare("SELECT * FROM chat_flags WHERE ns = ? AND guild_id = ? AND status NOT IN ('open', 'deciding') ORDER BY decided_at DESC LIMIT 100"),
  flagsCount: sql.prepare("SELECT COUNT(*) AS n FROM chat_flags WHERE ns = ? AND guild_id = ? AND status IN ('open', 'deciding')"),
  pruneFlags: sql.prepare("DELETE FROM chat_flags WHERE status NOT IN ('open', 'deciding') AND created_at < ?"),
  wipe: ["chat_messages", "chat_pending", "chat_flags"].map((t) => sql.prepare(`DELETE FROM ${t} WHERE ns = ?`)),
};

export const chatDb = {
  /* ---------- messages ---------- */
  /** Store a channel message. False when it was already stored (seen before, or by another instance). */
  addMessage(ns, m) {
    return q.addMsg.run(ns, m.id, m.channel, m.authorId, m.author, m.username || null, m.who || 0, m.text, m.replyTo || null, m.replyName || null, m.kind || "talk", m.signals?.length ? m.signals.join(",") : null, m.at).changes === 1;
  },
  editMessage: (ns, id, text) => q.editMsg.run(text, ns, id),
  removeMessage: (ns, id) => q.delMsg.run(ns, id),
  message: (ns, id) => q.msg.get(ns, id) || null,
  /** The channel's latest messages (oldest first), no older than `since`. */
  recent: (ns, channel, since, limit = 20) => q.recent.all(ns, channel, since, limit),
  since: (ns, channel, at) => q.since.all(ns, channel, at),
  repeats: (ns, channel, authorId, text, since) => q.repeats.get(ns, channel, authorId, text, since).n,

  /* ---------- pending replies ---------- */
  open: (ns, channel) => q.open.get(ns, channel) || null,
  pending: (id) => q.pending.get(id) || null,
  /** Open a pending reply. Null when the channel already has one (the unique index refuses a second). */
  addPending(ns, p) {
    try {
      return Number(q.addPending.run(ns, p.guild, p.channel, p.authorId, p.addressed ? 1 : 0, p.urgent ? 1 : 0, p.tier, p.delay, Math.min(p.first ?? p.at, p.at), p.at, p.due, Date.now()).lastInsertRowid);
    } catch (e) {
      if (/UNIQUE/i.test(e.message)) return null;
      throw e;
    }
  },
  extend: (id, p) => q.extend.run(p.addressed ? 1 : 0, p.urgent ? 1 : 0, p.tier, p.delay, p.at, p.due, id).changes === 1,
  due: (now) => q.due.all(now),
  typingSoon: (before) => q.typingSoon.all(before),
  markTyped: (id) => q.markTyped.run(id).changes === 1,
  /** Take a row for this worker. True only for the one worker whose UPDATE changed it. */
  claim: (id, from, to, worker) => q.claim.run(to, worker, Date.now(), id, from).changes === 1,
  toTyping: (id, worker, p) => q.toTyping.run(JSON.stringify(p.decision), p.snapshot, p.due, p.tier, id, worker).changes === 1,
  /** The model call failed: back in the queue for one more go. */
  retry: (id, worker, due) => q.retry.run(due, id, worker).changes === 1,
  /** Has the bot replied to this member in this channel since `at`? (They are mid-conversation with it.) */
  talkedWith: (ns, channel, authorId, at) => !!q.talkedWith.get(ns, channel, at, authorId),
  again: (id, worker, due) => q.again.run(due, id, worker).changes === 1,
  finish: (id, worker, status, outcome, { snapshot = null, repliedAt = null, replyId = null } = {}) => q.finish.run(status, outcome, snapshot, repliedAt, replyId, id, worker).changes === 1,
  /** Rows a crashed worker left half done go back in the queue. */
  recover(now) {
    return q.staleThinking.run(now - 120_000).changes + q.staleSending.run(now - 60_000).changes + q.flagsStale.run(new Date(now - 120_000).toISOString()).changes;
  },
  repliesSince: (ns, guild, at) => q.repliesSince.get(ns, guild, at).n,
  lastUnprompted: (ns, channel) => q.lastUnprompted.get(ns, channel).at || 0,
  createdSince: (ns, at) => q.createdSince.get(ns, at).n,
  unpromptedSince: (ns, channel, at) => q.unpromptedSince.get(ns, channel, at).n,
  byAuthorSince: (ns, authorId, at) => q.byAuthorSince.get(ns, authorId, at).n,

  /* ---------- flags ---------- */
  /** Record a flag. Returns its row, or null when this message (or the same spam from the same person) is already flagged. */
  addFlag(ns, f) {
    if (f.dedupe && q.flagTwin.get(ns, f.dedupe, new Date(Date.now() - 15 * 60_000).toISOString())) return null;
    const r = q.addFlag.run(ns, f.guild, f.channel, f.channelName || null, f.messageId, f.userId, f.username, f.displayName, f.content, JSON.stringify(f.context || []),
      f.category, f.risk, f.reason, f.suggestion || null, f.actionHint || null, f.source, f.autoSent ? 1 : 0, f.dedupe || null, new Date().toISOString());
    return r.changes === 1 ? q.flag.get(ns, Number(r.lastInsertRowid)) : null;
  },
  flag: (ns, id) => q.flag.get(ns, id) || null,
  flagByMessage: (ns, messageId) => q.flagByMsg.get(ns, messageId) || null,
  flagPosted: (ns, id, channel, message) => q.flagPosted.run(channel, message, ns, id),
  flagClaim: (ns, id, by) => q.flagClaim.run(by, new Date().toISOString(), ns, id).changes === 1,
  flagRelease: (ns, id) => q.flagRelease.run(ns, id),
  flagDone: (ns, id, status, via, text, messageId) => q.flagDone.run(status, via, text || null, messageId || null, ns, id).changes === 1,
  flagAutoSent: (ns, id, text, messageId) => q.flagAutoSent.run(text, messageId || null, ns, id),
  flags: (ns, guild, closed) => (closed ? q.flagsClosed : q.flagsOpen).all(ns, guild),
  openFlags: (ns, guild) => q.flagsCount.get(ns, guild).n,

  /** Drop what is no longer needed: old context, finished replies, long-decided flags. */
  prune(now = Date.now()) {
    q.pruneMsg.run(now - 6 * 36e5);
    q.prunePending.run(now - 7 * 864e5);
    q.pruneFlags.run(new Date(now - 180 * 864e5).toISOString());
  },
  wipe: (ns) => q.wipe.forEach((s) => s.run(ns)),
};

// Resetting a workspace deletes its chat history and flags too (the audit log keeps the decisions).
store.subscribe((ns, path) => { if (ns && path === null) chatDb.wipe(ns); });
