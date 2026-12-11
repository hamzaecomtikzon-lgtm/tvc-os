/*
 * Storage for the general chat manager. Everything is keyed by workspace (`ns`) and every query filters on it,
 * so one workspace can never read or answer another's messages.
 *
 *   chat_messages  the last hours of the chat channel: the bot's conversation context. A message is stored once
 *                  (primary key), which is also how a second backend instance knows it was already handled.
 *   chat_pending   replies the bot is waiting to give. One open row per channel; workers claim a row by changing
 *                  its status in a single UPDATE, so a restart or a second instance never answers twice.
 *   chat_flags     messages sent to the moderators, their decision and who made it. One flag per message.
 *   chat_training  what each workspace taught its AI: instructions, knowledge, examples (training.js).
 *   chat_topics    counters of what the community asks about and what went unanswered (learn.js). No names, no messages.
 *   chat_usage     AI tokens per day and purpose, so the cost of each feature can be seen.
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
  CREATE INDEX IF NOT EXISTS chat_messages_kind ON chat_messages (kind, at);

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

sql.exec(`
  CREATE TABLE IF NOT EXISTS chat_training (
    id INTEGER PRIMARY KEY AUTOINCREMENT, ns TEXT NOT NULL, guild_id TEXT NOT NULL,
    type TEXT NOT NULL, status TEXT NOT NULL, scope TEXT NOT NULL DEFAULT 'always',
    title TEXT NOT NULL, body TEXT NOT NULL, data TEXT, keywords TEXT, topic TEXT, source TEXT NOT NULL,
    starts_at TEXT, expires_at TEXT, created_by TEXT, approved_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, revisions TEXT
  );
  CREATE INDEX IF NOT EXISTS chat_training_ns ON chat_training (ns, guild_id, status);
  CREATE TABLE IF NOT EXISTS chat_topics (
    ns TEXT NOT NULL, guild_id TEXT NOT NULL, key TEXT NOT NULL, label TEXT NOT NULL,
    asked INTEGER NOT NULL DEFAULT 0, unanswered INTEGER NOT NULL DEFAULT 0, escalated INTEGER NOT NULL DEFAULT 0, corrected INTEGER NOT NULL DEFAULT 0,
    noted INTEGER NOT NULL DEFAULT 0, missing TEXT, first_at INTEGER NOT NULL, last_at INTEGER NOT NULL,
    PRIMARY KEY (ns, guild_id, key)
  );
  CREATE TABLE IF NOT EXISTS chat_usage (
    ns TEXT NOT NULL, day TEXT NOT NULL, purpose TEXT NOT NULL, calls INTEGER NOT NULL DEFAULT 0,
    input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0, cache_read INTEGER NOT NULL DEFAULT 0, cache_write INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (ns, day, purpose)
  );
`);
// Added after the first release: the topic a flagged message was about (for learning from corrections).
try { sql.exec("ALTER TABLE chat_flags ADD COLUMN topic TEXT"); } catch { /* already there */ }
// Added for natural moderator requests: the AI’s own question to the moderators ("Daniel is asking … can you confirm …").
try { sql.exec("ALTER TABLE chat_flags ADD COLUMN ask TEXT"); } catch { /* already there */ }
// Why the alert wasn't posted in the Moderator Chat (not confirmed private, or Discord refused): the case stays in Approvals.
try { sql.exec("ALTER TABLE chat_flags ADD COLUMN alert_error TEXT"); } catch { /* already there */ }
// A general question another open case already asks the moderators about (that case's id): no second request.
try { sql.exec("ALTER TABLE chat_flags ADD COLUMN related_to INTEGER"); } catch { /* already there */ }
try { sql.exec("ALTER TABLE chat_flags ADD COLUMN shared INTEGER NOT NULL DEFAULT 0"); } catch { /* already there */ }
try { sql.exec("ALTER TABLE chat_flags ADD COLUMN released_from INTEGER"); } catch { /* already there */ }
try { sql.exec("ALTER TABLE chat_messages ADD COLUMN team INTEGER NOT NULL DEFAULT 0"); } catch { /* already there */ }
// Moderator hand-off (SOP "moderators" / "wait24"): a creator a team member replied to or mentioned, and when.
// Kept apart from the messages, which are only kept for a few hours.
sql.exec("CREATE TABLE IF NOT EXISTS chat_holds (ns TEXT NOT NULL, channel_id TEXT NOT NULL, user_id TEXT NOT NULL, by_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (ns, channel_id, user_id))");

const OPEN = "('waiting', 'thinking', 'typing', 'sending')";
const q = {
  hold: sql.prepare("INSERT INTO chat_holds (ns, channel_id, user_id, by_id, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (ns, channel_id, user_id) DO UPDATE SET by_id = excluded.by_id, at = MAX(at, excluded.at)"),
  held: sql.prepare("SELECT user_id FROM chat_holds WHERE ns = ? AND channel_id = ? AND at >= ?"),
  holdPrune: sql.prepare("DELETE FROM chat_holds WHERE at < ?"),
  staleLinks: sql.prepare("SELECT l.ns, l.id, l.related_to FROM chat_flags l JOIN chat_flags o ON o.ns = l.ns AND o.id = l.related_to WHERE l.status = 'open' AND (o.status NOT IN ('open', 'deciding') OR o.created_at < ?) LIMIT 50"),
  markTeam: sql.prepare("UPDATE chat_messages SET team = 1 WHERE ns = ? AND message_id = ?"),
  addMsg: sql.prepare("INSERT OR IGNORE INTO chat_messages (ns, message_id, channel_id, author_id, author_name, username, who, content, reply_to, reply_name, kind, signals, at, team) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"),
  editMsg: sql.prepare("UPDATE chat_messages SET content = ? WHERE ns = ? AND message_id = ?"),
  delMsg: sql.prepare("DELETE FROM chat_messages WHERE ns = ? AND message_id = ?"),
  msg: sql.prepare("SELECT * FROM chat_messages WHERE ns = ? AND message_id = ?"),
  recent: sql.prepare("SELECT * FROM (SELECT * FROM chat_messages WHERE ns = ? AND channel_id = ? AND at >= ? ORDER BY at DESC, message_id DESC LIMIT ?) ORDER BY at, message_id"),
  // seq: the storage order (rowid), which says what a decision had already read; a message's own time can't (see followUp).
  since: sql.prepare("SELECT rowid AS seq, * FROM chat_messages WHERE ns = ? AND channel_id = ? AND at > ? ORDER BY at, message_id"),
  talkChannels: sql.prepare("SELECT DISTINCT ns, channel_id FROM chat_messages WHERE who = 0 AND kind = 'talk' AND at >= ?"),
  talk: sql.prepare("SELECT * FROM chat_messages WHERE ns = ? AND channel_id = ? AND who = 0 AND kind = 'talk' AND at >= ? ORDER BY at, message_id"),
  setKind: sql.prepare("UPDATE chat_messages SET kind = ? WHERE ns = ? AND message_id = ? AND kind = ?"),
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
  flagByAlert: sql.prepare("SELECT * FROM chat_flags WHERE ns = ? AND mod_channel_id = ? AND mod_message_id = ?"),
  flagSuggest: sql.prepare("UPDATE chat_flags SET suggestion = ? WHERE ns = ? AND id = ? AND status = 'open' AND auto_sent = 0"),
  flagByMsg: sql.prepare("SELECT * FROM chat_flags WHERE ns = ? AND message_id = ?"),
  flagTwin: sql.prepare("SELECT id FROM chat_flags WHERE ns = ? AND dedupe = ? AND status = 'open' AND created_at >= ? LIMIT 1"),
  flagPosted: sql.prepare("UPDATE chat_flags SET mod_channel_id = ?, mod_message_id = ? WHERE ns = ? AND id = ?"),
  flagClaim: sql.prepare("UPDATE chat_flags SET status = 'deciding', decided_by = ?, decided_at = ? WHERE ns = ? AND id = ? AND status = 'open'"),
  flagRelease: sql.prepare("UPDATE chat_flags SET status = 'open', decided_by = NULL, decided_at = NULL WHERE ns = ? AND id = ? AND status = 'deciding'"),
  flagDone: sql.prepare("UPDATE chat_flags SET status = ?, decided_via = ?, response_text = ?, response_message_id = ? WHERE ns = ? AND id = ? AND status = 'deciding'"),
  flagAutoSent: sql.prepare("UPDATE chat_flags SET response_text = ?, response_message_id = ? WHERE ns = ? AND id = ?"),
  flagsStale: sql.prepare("UPDATE chat_flags SET status = 'open', decided_by = NULL, decided_at = NULL WHERE status = 'deciding' AND decided_at < ?"),
  flagsOpen: sql.prepare("SELECT * FROM chat_flags WHERE ns = ? AND guild_id = ? AND status IN ('open', 'deciding') AND source IS NOT 'preview' ORDER BY CASE risk WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, id DESC LIMIT 200"),
  flagsClosed: sql.prepare("SELECT * FROM chat_flags WHERE ns = ? AND guild_id = ? AND status NOT IN ('open', 'deciding') AND source IS NOT 'preview' ORDER BY decided_at DESC LIMIT 100"),
  flagsCount: sql.prepare("SELECT COUNT(*) AS n FROM chat_flags WHERE ns = ? AND guild_id = ? AND status IN ('open', 'deciding') AND source IS NOT 'preview'"),
  flagAsk: sql.prepare("UPDATE chat_flags SET ask = ? WHERE ns = ? AND id = ?"),
  flagAlertError: sql.prepare("UPDATE chat_flags SET alert_error = ? WHERE ns = ? AND id = ?"),
  flagRelated: sql.prepare("UPDATE chat_flags SET related_to = ? WHERE ns = ? AND id = ?"),
  openShared: sql.prepare("SELECT id, ask, reason FROM chat_flags WHERE ns = ? AND guild_id = ? AND status = 'open' AND auto_sent = 0 AND shared = 1 AND related_to IS NULL AND category IN ('needs_human', 'uncertain') AND source = 'ai' AND created_at >= ? ORDER BY id DESC LIMIT 5"),
  sharedCase: sql.prepare("SELECT id FROM chat_flags WHERE ns = ? AND guild_id = ? AND id = ? AND id != ? AND status = 'open' AND auto_sent = 0 AND shared = 1 AND related_to IS NULL AND category IN ('needs_human', 'uncertain') AND source = 'ai' AND created_at >= ?"),
  flagShared: sql.prepare("UPDATE chat_flags SET shared = 1 WHERE ns = ? AND id = ?"),
  linkedTo: sql.prepare("SELECT * FROM chat_flags WHERE ns = ? AND related_to = ? AND status = 'open' ORDER BY id"),
  release: sql.prepare("UPDATE chat_flags SET related_to = NULL, released_from = ?, suggestion = CASE WHEN COALESCE(suggestion, '') = '' THEN ? ELSE suggestion END WHERE ns = ? AND id = ?"),
  previewFlags: sql.prepare("SELECT * FROM chat_flags WHERE ns = ? AND source = 'preview' AND message_id LIKE ? AND status IN ('open', 'deciding')"),
  pruneFlags: sql.prepare("DELETE FROM chat_flags WHERE status NOT IN ('open', 'deciding') AND created_at < ?"),
  usage: sql.prepare(`INSERT INTO chat_usage (ns, day, purpose, calls, input, output, cache_read, cache_write) VALUES (?, ?, ?, 1, ?, ?, ?, ?)
    ON CONFLICT (ns, day, purpose) DO UPDATE SET calls = calls + 1, input = input + excluded.input, output = output + excluded.output, cache_read = cache_read + excluded.cache_read, cache_write = cache_write + excluded.cache_write`),
  usageSince: sql.prepare("SELECT purpose, SUM(calls) AS calls, SUM(input) AS input, SUM(output) AS output, SUM(cache_read) AS cacheRead, SUM(cache_write) AS cacheWrite FROM chat_usage WHERE ns = ? AND day >= ? GROUP BY purpose ORDER BY purpose"),
  usageToday: sql.prepare("SELECT COALESCE(SUM(calls), 0) AS n FROM chat_usage WHERE ns = ? AND day = ? AND purpose = ?"),
  flagTopic: sql.prepare("UPDATE chat_flags SET topic = ? WHERE ns = ? AND id = ?"),
  topicBump: sql.prepare(`INSERT INTO chat_topics (ns, guild_id, key, label, asked, unanswered, escalated, missing, first_at, last_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (ns, guild_id, key) DO UPDATE SET asked = asked + excluded.asked, unanswered = unanswered + excluded.unanswered, escalated = escalated + excluded.escalated,
      missing = COALESCE(excluded.missing, missing), last_at = excluded.last_at`),
  topicHas: sql.prepare("SELECT 1 FROM chat_topics WHERE ns = ? AND guild_id = ? AND key = ?"),
  topicCount: sql.prepare("SELECT COUNT(*) AS n FROM chat_topics WHERE ns = ? AND guild_id = ?"),
  topicCorrected: sql.prepare("UPDATE chat_topics SET corrected = corrected + 1, last_at = ? WHERE ns = ? AND guild_id = ? AND key = ?"),
  topicNoted: sql.prepare("UPDATE chat_topics SET noted = unanswered + escalated + corrected WHERE ns = ? AND guild_id = ? AND key = ?"),
  topics: sql.prepare("SELECT key, label, asked, unanswered, escalated, corrected, noted, missing, last_at FROM chat_topics WHERE ns = ? AND guild_id = ? AND last_at >= ? ORDER BY (unanswered + escalated + corrected) DESC, asked DESC LIMIT 40"),
  topicLabels: sql.prepare("SELECT label FROM chat_topics WHERE ns = ? AND guild_id = ? ORDER BY last_at DESC LIMIT 30"),
  learnable: sql.prepare("SELECT ns, guild_id FROM chat_topics WHERE unanswered + escalated + corrected - noted >= 3 GROUP BY ns, guild_id"),
  topicPrune: sql.prepare("DELETE FROM chat_topics WHERE last_at < ?"),
  wipe: ["chat_messages", "chat_pending", "chat_flags", "chat_training", "chat_topics", "chat_usage"].map((t) => sql.prepare(`DELETE FROM ${t} WHERE ns = ?`)),
};

export const chatDb = {
  /* ---------- messages ---------- */
  /** Store a channel message. False when it was already stored (seen before, or by another instance). */
  addMessage(ns, m) {
    return q.addMsg.run(ns, m.id, m.channel, m.authorId, m.author, m.username || null, m.who || 0, m.text, m.replyTo || null, m.replyName || null, m.kind || "talk", m.signals?.length ? m.signals.join(",") : null, m.at, m.team ? 1 : 0).changes === 1;
  },
  editMessage: (ns, id, text) => q.editMsg.run(text, ns, id),
  markTeam: (ns, id) => q.markTeam.run(ns, id),
  hold: (ns, channel, userId, byId, at) => q.hold.run(ns, channel, String(userId), String(byId), at),
  /** Creators in this channel a team member replied to or mentioned since `since`. */
  heldSince: (ns, channel, since) => new Set(q.held.all(ns, channel, since).map((r) => r.user_id)),
  /** Linked cases whose original was decided, or has been open since before `before` (ISO). */
  staleLinks: (before) => q.staleLinks.all(before),
  removeMessage: (ns, id) => q.delMsg.run(ns, id),
  message: (ns, id) => q.msg.get(ns, id) || null,
  /** The channel's latest messages (oldest first), no older than `since`. */
  recent: (ns, channel, since, limit = 20) => q.recent.all(ns, channel, since, limit),
  since: (ns, channel, at) => q.since.all(ns, channel, at),
  /** Channels with member messages the quick filter let go (for the periodic review). */
  talkChannels: (since) => q.talkChannels.all(since),
  talk: (ns, channel, since) => q.talk.all(ns, channel, since),
  /** Move a message from one kind to another. False when it was not of kind `from` any more (another instance got there first). */
  setKind: (ns, id, from, to) => q.setKind.run(to, ns, id, from).changes === 1,
  repeats: (ns, channel, authorId, text, since) => q.repeats.get(ns, channel, authorId, text, since).n,

  /* ---------- AI usage ---------- */
  /** Count one model call. `u` is the API's usage object. Never throws. */
  addUsage(ns, purpose, u) {
    try {
      if (ns) q.usage.run(ns, new Date().toISOString().slice(0, 10), purpose, u?.input_tokens || 0, u?.output_tokens || 0, u?.cache_read_input_tokens || 0, u?.cache_creation_input_tokens || 0);
    } catch { /* counting must never break a reply */ }
  },
  usageSince: (ns, day) => q.usageSince.all(ns, day),
  usageToday: (ns, purpose) => q.usageToday.get(ns, new Date().toISOString().slice(0, 10), purpose).n,
  /**
   * Count one question on a topic. Only a label and numbers are kept. A workspace holds at most 200 topics:
   * past that, new labels are ignored until old ones age out (90 days).
   */
  bumpTopic(ns, gid, label, { unanswered = false, escalated = false, missing = "" } = {}) {
    const key = String(label).replace(/\s+/g, "-").slice(0, 40);
    if (!key) return null;
    if (!q.topicHas.get(ns, gid, key) && q.topicCount.get(ns, gid).n >= 200) return null;
    const now = Date.now();
    q.topicBump.run(ns, gid, key, String(label).slice(0, 40), 1, unanswered ? 1 : 0, escalated ? 1 : 0, missing ? String(missing).slice(0, 200) : null, now, now);
    return key;
  },
  topicCorrected: (ns, gid, key) => q.topicCorrected.run(Date.now(), ns, gid, key),
  topicNoted: (ns, gid, key) => q.topicNoted.run(ns, gid, key),
  topicLabels: (ns, gid) => q.topicLabels.all(ns, gid).map((r) => r.label),
  topics: (ns, gid, since = Date.now() - 30 * 864e5) => q.topics.all(ns, gid, since),
  /** Workspaces with a topic that has piled up enough open questions for a suggestion. */
  learnable: () => q.learnable.all(),
  pruneTopics: (now) => q.topicPrune.run(now - 90 * 864e5),
  flagTopic: (ns, id, topic) => q.flagTopic.run(topic, ns, id),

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
  /** The flag whose alert in the Moderator Chat is this message. */
  flagByAlert: (ns, channel, messageId) => q.flagByAlert.get(ns, channel, messageId) || null,
  /** A new draft reply for an open flag (from a moderator's instruction to the AI). */
  flagSuggest: (ns, id, text) => q.flagSuggest.run(text, ns, id).changes === 1,
  flagByMessage: (ns, messageId) => q.flagByMsg.get(ns, messageId) || null,
  flagPosted: (ns, id, channel, message) => q.flagPosted.run(channel, message, ns, id),
  flagClaim: (ns, id, by) => q.flagClaim.run(by, new Date().toISOString(), ns, id).changes === 1,
  flagRelease: (ns, id) => q.flagRelease.run(ns, id),
  flagDone: (ns, id, status, via, text, messageId) => q.flagDone.run(status, via, text || null, messageId || null, ns, id).changes === 1,
  flagAutoSent: (ns, id, text, messageId) => q.flagAutoSent.run(text, messageId || null, ns, id),
  flags: (ns, guild, closed) => (closed ? q.flagsClosed : q.flagsOpen).all(ns, guild),
  openFlags: (ns, guild) => q.flagsCount.get(ns, guild).n,
  flagAsk: (ns, id, text) => q.flagAsk.run(text || null, ns, id),
  flagAlertError: (ns, id, why) => q.flagAlertError.run(why || null, ns, id),
  flagRelated: (ns, id, to) => q.flagRelated.run(to, ns, id),
  /** An open AI case on the same general topic in this server from the last day, already asked in the Moderator Chat. */
  /** Open general questions already with the moderators (the newest five of the last day), for the AI to match against. */
  openShared: (ns, gid, since = Date.now() - 864e5) => q.openShared.all(ns, gid, new Date(since).toISOString()),
  /** `caseId` if it is still such an open general question (and not `notId`), otherwise null. */
  sharedCase: (ns, gid, caseId, notId, since = Date.now() - 864e5) => q.sharedCase.get(ns, gid, Number(caseId), notId, new Date(since).toISOString())?.id || null,
  flagShared: (ns, id) => q.flagShared.run(ns, id),
  linkedTo: (ns, id) => q.linkedTo.all(ns, id),
  release: (ns, id, from, suggestion) => q.release.run(from, suggestion || null, ns, id),
  /** Open Preview Test flags of one wizard preview session (their message ids are "pv:<session>:<message>"). */
  previewFlags: (ns, session) => q.previewFlags.all(ns, "pv:" + session + ":%"),

  /** Drop what is no longer needed: old context, finished replies, long-decided flags. */
  prune(now = Date.now()) {
    q.pruneMsg.run(now - 6 * 36e5);
    q.holdPrune.run(now - 7 * 864e5);
    q.prunePending.run(now - 7 * 864e5);
    q.pruneFlags.run(new Date(now - 180 * 864e5).toISOString());
  },
  wipe: (ns) => q.wipe.forEach((s) => s.run(ns)),
};

// Resetting a workspace deletes its chat history and flags too (the audit log keeps the decisions).
store.subscribe((ns, path) => { if (ns && path === null) chatDb.wipe(ns); });
