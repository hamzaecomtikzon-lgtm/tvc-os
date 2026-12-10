/*
 * Step 5 (Interactive Preview): turning the sandbox conversation into a request for the real chat manager
 * (POST /api/chat/test with the wizard draft) and its answer back into conversation items. No React here, so the
 * backend tests can check it too.
 *
 * Conversation items (kept in view.wz.preview.msgs):
 *   creator { id, who, text, at, t, decision? }   ai { id, text, replyTo?, shared?, at, t }
 *   mod { id, text, replyTo, to, at, t }          flag { id, replyTo, reason, category, risk, by, silent, status, suggestion }
 *   note { id, text }
 * `t` is the simulated clock in minutes (the 24-hour moderator wait).
 */

export const PREVIEW_EMPTY = { active: "", msgs: [], scenarios: {}, clock: 0, testedConfig: null, aiCalls: 0, session: "", real: false, applied: [] };
/** A preview session id (the server ties Preview Test cases in the real Moderator Chat to it). */
export const newSession = () => (globalThis.crypto?.randomUUID?.() || Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 12)).toLowerCase();
const ROLE = { creator: "creator", ai: "bot", mod: "moderator" };

/** The request lines: every public message in order; the ids in `fresh` are the ones to decide on. */
export function linesFor(msgs, fresh, names) {
  const ids = new Set(fresh);
  return msgs.filter((m) => ROLE[m.kind]).map((m) => ({
    ref: m.id, role: ROLE[m.kind], key: m.kind === "creator" ? m.who : m.kind === "mod" ? "sam" : "bot",
    author: m.kind === "creator" ? names(m.who) : m.kind === "mod" ? "Sam" : "Bot", text: m.text,
    ...(m.replyTo ? { replyTo: m.replyTo } : {}), t: m.t || 0, ...(ids.has(m.id) ? { new: true } : {}),
  }));
}

/** A stable fingerprint of the draft the AI was tested with (Step 6 compares it with the current draft). */
export const configKey = (config) => JSON.stringify(config);

/**
 * The server's answer as new conversation items, plus each fresh creator message's decision.
 * `mid()` makes ids; `t` is the current simulated clock.
 */
export function itemsFrom(res, { mid, t, now = Date.now(), spanish = false, ackText }) {
  const refOf = new Map((res.messages || []).map((m) => [m.id, m.ref]));
  const decisions = new Map((res.decisions || []).map((d) => [d.ref, { status: d.status, reason: d.reason }]));
  const out = [];
  let k = 0;
  for (const f of res.flags || []) {
    const replyTo = refOf.get(f.to);
    if (!replyTo) continue;
    const silent = res.silentFlags !== false;
    out.push({ id: mid(), kind: "flag", replyTo, reason: f.reason, category: f.category, risk: f.risk, by: f.by || "ai", silent, status: "open", suggestion: f.suggestion || "", at: now + k++, t });
    // Without silent flagging the SOP posts a short public acknowledgment (the 👀 reaction is noted on the flag).
    if (!silent && f.by !== "rules") out.push({ id: mid(), kind: "ai", text: f.acknowledgement || ackText(spanish), replyTo, at: now + k++, t, ack: true });
  }
  for (const r of res.replies || []) {
    if (!r.sent) continue;
    out.push({ id: mid(), kind: "ai", text: r.text, ...(r.shared ? { shared: true } : { replyTo: refOf.get(r.to) }), at: now + k++, t });
  }
  return { items: out, decisions };
}

/**
 * Moderator answers from the real Moderator Chat (the server’s chatpreview/<guild> document) applied to this
 * preview: only events of this session, and only for flags this preview raised. Returns the new state, or null
 * when nothing changed. Each event is applied once.
 */
export function applyEvents(st, doc, mid) {
  if (!doc || !st.session || doc.session !== st.session) return null;
  const done = new Set(st.applied || []);
  let msgs = st.msgs, changed = false;
  for (const e of doc.events || []) {
    const key = e.flag + ":" + e.status;
    const flag = msgs.find((m) => m.kind === "flag" && m.real === e.flag);
    if (done.has(key) || !flag) continue;
    done.add(key);
    changed = true;
    const answered = e.status === "approved" || e.status === "edited";
    msgs = msgs.map((m) => (m === flag ? { ...m, status: answered ? "answered" : e.status, by: e.by } : m));
    if (answered && e.text) msgs = [...msgs, { id: mid(), kind: "ai", text: e.text, replyTo: flag.replyTo, at: Date.parse(e.at) || Date.now(), t: st.clock, approved: true }];
  }
  return changed ? { ...st, msgs, applied: [...done] } : null;
}

/** "<#123>" channel mentions as readable parts: strings, or { channel: name | null } (null: not in this server). */
export const channelParts = (text, channels = []) => String(text || "").split(/(<#\d{5,25}>)/).filter(Boolean).map((p) => {
  const m = /^<#(\d{5,25})>$/.exec(p);
  return m ? { channel: channels.find((c) => c.id === m[1])?.name || null } : p;
});

export const STATUS = {
  replied: ["Replied", "check"], shared: ["Shared reply", "users"], silent: ["Stayed silent", "eyeOff"],
  flagged: ["Flagged", "flame"], moderator: ["Moderator handling", "shield"], error: ["AI error", "x"], pending: ["Thinking…", "spark"],
};
