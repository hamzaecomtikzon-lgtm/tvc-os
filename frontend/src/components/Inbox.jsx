/*
 * Onboarding & DMs → Inbox: every creator conversation in one place, split into three channels:
 *   Discord  DMs with the brand's bot (welcome DM, onboarding answers, replies)      dms/<discordId>
 *   KREO     creators the brand reached through KREO (not in the brand's server yet)  outreach/<creatorId>, via "kreo"
 *   TikTok   TikTok Shop DMs, sent through Euka (send + replies) or Cruva (send only) outreach/tt-<handle>
 * One row per person: someone who answered on TikTok and later joined the server is one creator with two
 * channels. Left: folders. Middle: conversations. Then the thread with a Reply / Note box, and the creator's
 * details (sales from the CRM, videos, samples, contact, onboarding). Stars and notes: inbox/<personKey>.
 * Every Discord message sent from here goes out from the brand's OWN bot (Settings → Bot & server), never the
 * KREO bot or the shared bot (/api/inbox/discord/<id>/message enforces it). KREO conversations are history:
 * once the creator joins the brand's server, the reply goes from the brand's bot.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useApp } from "../context/app.js";
import { db, useDb } from "../services/db.js";
import { api } from "../services/api.js";
import { useCommunity, useCreators } from "../hooks/useCommunity.js";
import { useCruva } from "../hooks/useCruva.js";
import { useEuka } from "./EukaConnect.jsx";
import { ago, fmtTime, initials, int } from "../lib/format.js";
import { Dialog, Empty, Ico } from "./ui.jsx";
import { NO_BOT } from "./OwnBot.jsx";

export const CHANNELS = {
  discord: { name: "Discord", short: "D" },
  kreo: { name: "KREO", short: "K" },
  tiktok: { name: "TikTok Shop DM", short: "T" },
};
const ORDER = ["discord", "kreo", "tiktok"];
const PHONE_RE = /(\+?\d[\d\s().-]{7,}\d)/;
const STATUS = { done: ["Onboarded", "good"], needs: ["Needs reply", "rose"], progress: ["Onboarding", ""], closed: ["DM not delivered", "line"] };
const SAMPLE = { "Content Pending": "Waiting for content", Overdue: "Overdue", Posted: "Posted" };
const keyOk = (k) => /^[A-Za-z0-9_.-]{1,80}$/.test(k);
const clean = (h) => String(h || "").trim().replace(/^@/, "").toLowerCase();
const count = (n) => (n > 99 ? "99+" : String(n));

/** KREO and TikTok conversations with a reply nobody has opened (Discord threads carry their own `unread`). */
export const unreadOutreach = () => db.list("outreach", (o) => {
  const to = o.via === "kreo" ? "kreo" : o.via === "euka" || o.via === "tiktok" ? "tiktok" : null;
  const last = to && (o.replies || []).filter((r) => r.to === to).at(-1);
  return !!last && (!o.readAt || last.at > o.readAt);
}).length;

/** True on screens wide enough to show the list and the thread side by side. */
function useWide() {
  const q = "(min-width: 761px)";
  const [wide, setWide] = useState(() => typeof matchMedia === "undefined" || matchMedia(q).matches);
  useEffect(() => {
    const m = matchMedia(q);
    const on = () => setWide(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return wide;
}

export function ChannelBadge({ ch, size }) {
  return <span className={"ux-ch is-" + ch + (size ? " " + size : "")} title={CHANNELS[ch].name} aria-label={CHANNELS[ch].name}>{CHANNELS[ch].short}</span>;
}

/** Turn the stored documents into channel conversations and group them by person. */
function useInbox(botName) {
  const { dms } = useApp();
  const v = useDb();
  return useMemo(() => {
    const outreach = db.list("outreach");
    const conv = [];
    for (const t of dms) {
      const msgs = (t.msgs || []).map((m) => ({ me: m.from === "bot", text: m.text, at: m.at, by: m.from === "bot" ? (m.by === "team" ? "your team" : botName) : null }));
      const last = msgs.at(-1);
      conv.push({ ch: "discord", id: t.userId, name: t.name, user: t.user, tiktok: clean(t.tiktok), msgs, raw: t, updatedAt: t.updatedAt || last?.at || t.startedAt,
        unread: !!t.unread, needs: t.status === "needs" || (!!last && !last.me && t.status !== "progress"), error: !msgs.length ? t.error || "The welcome DM wasn’t delivered" : null });
    }
    for (const o of outreach) {
      const tt = o.id.startsWith("tt-");
      if (!tt && o.via !== "kreo") continue; // brand-bot outreach is already in the Discord thread
      const mine = tt ? "you" : "kreo_you", theirs = tt ? "tiktok" : "kreo";
      const msgs = [
        ...(o.text ? [{ me: true, text: o.text, at: o.at || o.createdAt, by: o.by, failed: o.status === "failed" }] : []),
        ...(o.replies || []).filter((r) => r.to === mine || r.to === theirs).map((r) => ({ me: r.to === mine, text: r.text, at: r.at, by: r.by })),
      ].sort((a, b) => String(a.at).localeCompare(String(b.at)));
      const lastIn = msgs.filter((m) => !m.me).at(-1);
      conv.push({ ch: tt ? "tiktok" : "kreo", id: o.id, name: o.name || (tt ? "@" + o.tiktok : "Creator"), tiktok: clean(o.tiktok), avatar: o.avatar, msgs, raw: o,
        updatedAt: o.updatedAt || o.at, unread: !!lastIn && (!o.readAt || lastIn.at > o.readAt), needs: !!msgs.length && !msgs.at(-1).me, error: o.status === "failed" ? o.error : null });
    }
    // One person per Discord id (Discord and KREO share it); a TikTok thread joins whoever has that handle.
    const people = new Map();
    const byHandle = new Map();
    for (const c of conv) if (c.ch !== "tiktok" && c.tiktok) byHandle.set(c.tiktok, c.id);
    for (const c of conv) {
      const key = c.ch === "tiktok" ? byHandle.get(c.tiktok) || c.id : c.id;
      const p = people.get(key) || { key, convs: {}, name: c.name, tiktok: "", avatar: null, user: "" };
      p.convs[c.ch] = c;
      p.name = (p.convs.discord || p.convs.kreo || c).name; // the Discord name over a bare @handle
      p.tiktok ||= c.tiktok;
      p.avatar ||= c.avatar || null;
      p.user ||= c.user || "";
      people.set(key, p);
    }
    for (const p of people.values()) {
      const cs = Object.values(p.convs);
      p.latest = cs.reduce((a, b) => (String(b.updatedAt) > String(a.updatedAt) ? b : a));
      p.updatedAt = p.latest.updatedAt;
      p.unread = cs.some((c) => c.unread);
      p.needs = cs.some((c) => c.needs);
      const meta = db.get("inbox/" + p.key);
      p.starred = !!meta?.starred;
      p.notes = meta?.notes || [];
    }
    return [...people.values()];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dms, v, botName]);
}

export default function Inbox() {
  const app = useApp();
  const { view, setView, botName, request, canEdit, conn } = app;
  const people = useInbox(botName);
  const euka = useEuka();
  const folder = view.box || "all";
  const [tab, setTab] = useState("all");
  const [q, setQ] = useState("");
  const [oldest, setOldest] = useState(false);
  const [compose, setCompose] = useState(false);
  const wide = useWide();
  const ownBot = useOwnBotInfo();

  const inFolder = (p) => folder === "all" || (folder === "starred" ? p.starred : !!p.convs[folder]);
  const unreadIn = (f) => people.filter((p) => (f === "all" ? p.unread : f === "starred" ? p.starred && p.unread : p.convs[f]?.unread)).length;
  const ql = clean(q);
  const list = people
    .filter(inFolder)
    .filter((p) => tab === "all" || (tab === "unread" ? p.unread : p.needs) || p.key === view.dm)
    .filter((p) => !ql || [p.name, p.user, p.tiktok].join(" ").toLowerCase().includes(ql) || Object.values(p.convs).some((c) => c.msgs.some((m) => m.text?.toLowerCase().includes(ql))))
    .sort((a, b) => (oldest ? 1 : -1) * String(a.updatedAt).localeCompare(String(b.updatedAt)));
  // Wide screens open the newest conversation; on a phone the list comes first.
  const cur = people.find((p) => p.key === view.dm) || (view.dm || !wide ? null : list[0]) || null;
  const ch = (cur && (view.ch && CHANNELS[view.ch] ? view.ch : folder in CHANNELS && cur.convs[folder] ? folder : cur.latest.ch)) || "discord";
  const conv = cur?.convs[ch] || null;

  // Opening a conversation marks it read.
  const readId = conv?.unread ? conv.ch + ":" + conv.id : null;
  useEffect(() => {
    if (!readId || !canEdit) return;
    const [c, id] = [readId.slice(0, readId.indexOf(":")), readId.slice(readId.indexOf(":") + 1)];
    if (c === "discord") request("dm_read", { userId: id });
    else api("POST", "/inbox/read", { id }).catch(() => {});
  }, [readId, request, canEdit]);

  const open = (p) => setView({ dm: p.key, ch: null });
  const tiktokOff = !euka.on && conn.crm !== "cruva";

  return (
    <div className={"ux" + (cur ? " has-open" : "")}>
      <nav className="ux-rail" aria-label="Inboxes">
        <button className="btn primary ux-new" type="button" disabled={!canEdit} onClick={() => setCompose(true)}><Ico name="send" />New message</button>
        {[["all", "All inboxes", <Ico key="i" name="inbox" />], ...ORDER.map((k) => [k, CHANNELS[k].name, <ChannelBadge key="b" ch={k} />])].map(([k, l, icon]) => (
          <button key={k} type="button" className={"ux-fold" + (folder === k ? " on" : "")} onClick={() => setView({ box: k, dm: null, ch: null })}>
            {icon}<span>{l}</span>{unreadIn(k) > 0 && <small>{count(unreadIn(k))}</small>}
          </button>
        ))}
        <hr />
        <button type="button" className={"ux-fold" + (folder === "starred" ? " on" : "")} onClick={() => setView({ box: "starred", dm: null, ch: null })}>
          <span className="ux-star on" aria-hidden="true">★</span><span>Starred</span>{people.filter((p) => p.starred).length > 0 && <small className="n">{people.filter((p) => p.starred).length}</small>}
        </button>
        {tiktokOff && <p className="ux-railnote">TikTok Shop DMs go through Euka (send and read replies) or Cruva (send only). KREO has no TikTok API of its own. Connect one in Settings → CRM &amp; data.</p>}
      </nav>

      <div className="ux-list">
        <div className="ux-lh">
          <b>{folder === "all" ? "All inboxes" : folder === "starred" ? "Starred" : CHANNELS[folder].name}</b>
          <button className="iconbtn" type="button" aria-label={oldest ? "Newest first" : "Oldest first"} title={oldest ? "Oldest first" : "Newest first"} onClick={() => setOldest(!oldest)}><Ico name="arrow" className={"ico" + (oldest ? "" : " flip")} /></button>
        </div>
        <div className="ux-search"><Ico name="search" /><input className="input" placeholder="Search name, @handle or message" aria-label="Search conversations" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <div className="ux-tabs" role="tablist">
          {[["all", "All"], ["needs", "Need reply"], ["unread", "Unread"]].map(([k, l]) => {
            const n = people.filter(inFolder).filter((p) => (k === "all" ? false : k === "unread" ? p.unread : p.needs)).length;
            return <button key={k} role="tab" aria-selected={tab === k} type="button" className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{l}{n > 0 && <small>{count(n)}</small>}</button>;
          })}
        </div>
        <div className="ux-convs">
          {list.map((p) => {
            const c = folder in CHANNELS ? p.convs[folder] : p.latest;
            const last = c.msgs.at(-1);
            return (
              <button key={p.key} type="button" className={"ux-conv" + (cur?.key === p.key ? " on" : "") + (p.unread ? " unread" : "")} onClick={() => open(p)}>
                <span className="ux-av">{p.avatar ? <img src={p.avatar} alt="" /> : initials(p.name)}{p.unread && <i />}</span>
                <span className="ux-cm">
                  <span className="ux-r1"><b>{p.name}</b><small>{ago(p.updatedAt)}</small></span>
                  <span className="ux-r2"><span className="pv">{last ? (last.me ? "You: " : "") + last.text : c.error || "No messages yet"}</span>
                    <span className="ux-chs">{ORDER.filter((k) => p.convs[k]).map((k) => <ChannelBadge key={k} ch={k} size="sm" />)}</span></span>
                </span>
              </button>
            );
          })}
          {!list.length && <Empty title={people.length ? "No conversations match" : "No conversations yet"}>{people.length ? "Try another folder or filter." : "Welcome DMs, KREO introductions and TikTok Shop DMs all land here. Press New message to start one."}</Empty>}
        </div>
      </div>

      {cur ? <Thread key={cur.key} p={cur} ch={ch} conv={conv} onChannel={(c) => setView({ ch: c })} onBack={() => setView({ dm: null, ch: null })} tiktokOff={tiktokOff} ownBot={ownBot} />
        : <div className="ux-none"><span className="ux-none-i"><Ico name="chat" /></span><b>Select a conversation</b><span>Pick someone on the left, or start a new message.</span></div>}
      {cur && <Details p={cur} />}
      {compose && <NewMessage people={people} tiktokOff={tiktokOff} ownBot={ownBot} onClose={() => setCompose(false)} onSent={(key, c) => { setCompose(false); setView({ dm: key, ch: c, box: "all" }); }} />}
    </div>
  );
}

/**
 * The bot the inbox sends Discord messages from: the workspace's own connected bot, never another one.
 * { ready, on, name, msg }: msg says why sending is off (no bot connected, or its actual token problem).
 */
function useOwnBotInfo() {
  const [info, setInfo] = useState(null);
  useEffect(() => {
    let live = true;
    api("GET", "/bot").then((r) => live && setInfo(r), () => live && setInfo({ own: false }));
    return () => { live = false; };
  }, []);
  const on = !!(info?.own && info.bot && info.status === "connected");
  return { ready: !!info, on, name: (info?.own && info.bot?.name) || "your bot", msg: on ? "" : info?.own ? info.error || NO_BOT : NO_BOT };
}


/** Where a person can be reached on each channel, for starting a conversation there. */
function reach(p, members) {
  const member = /^\d{17,20}$/.test(p.key) && members.find((m) => m.id === p.key && !m.left);
  return {
    discord: member ? { ok: true } : { ok: false, why: "Not in your Discord server. Discord only lets your bot DM people who share a server with it." },
    // A KREO creator is answered from the brand's own bot, which needs them in the brand's server.
    kreo: member ? { ok: true } : { ok: false, why: `${p.name} isn’t in your Discord server yet. Discord only lets your bot DM people who share a server with it, and the inbox never sends from the KREO bot. Once they join with the invite KREO sent, reply here from your bot.` },
    tiktok: p.tiktok ? { ok: true } : { ok: false, why: "No TikTok handle linked yet. Link one in the details panel (Discord) to message them on TikTok." },
  };
}

function Thread({ p, ch, conv, onChannel, onBack, tiktokOff, ownBot }) {
  const { requestWait, toast, canEdit, user, cfg, shop, go } = useApp();
  const { members } = useCommunity();
  const euka = useEuka();
  const [mode, setMode] = useState("reply");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState("");
  const box = useRef(null);
  const input = useRef(null);
  const r = reach(p, members);
  const t = p.convs.discord?.raw;

  const items = useMemo(() => [
    ...(conv?.msgs || []).map((m) => ({ ...m, kind: "msg" })),
    ...p.notes.filter((n) => !n.ch || n.ch === ch).map((n) => ({ ...n, kind: "note" })),
  ].sort((a, b) => String(a.at).localeCompare(String(b.at))), [conv, p.notes, ch]);
  useEffect(() => { if (box.current) box.current.scrollTop = box.current.scrollHeight; }, [items.length, ch]);
  useEffect(() => { setText(""); setMode("reply"); }, [ch]);

  // What sending does on this channel, or why it can't.
  const o = conv?.raw;
  const viaBot = ch !== "tiktok"; // Discord and KREO replies both go from the brand's own bot, as a Discord DM
  const from = viaBot ? ownBot.name : euka.on ? (euka.conn?.brandName || "your shop") + " · Euka" : shop?.name ? shop.name + " · Cruva" : "your TikTok Shop";
  let blocked = null;
  if (!canEdit) blocked = "Your role can read conversations but not reply.";
  else if (viaBot && ownBot.ready && !ownBot.on) blocked = ownBot.msg;
  else if (ch === "discord" && !conv && !r.discord.ok) blocked = r.discord.why;
  else if (ch === "kreo" && !r.kreo.ok) blocked = r.kreo.why;
  else if (ch === "tiktok") {
    if (!p.tiktok) blocked = r.tiktok.why;
    else if (tiktokOff) blocked = "KREO has no TikTok API of its own. Connect Euka (send and read replies) or Cruva (send only) in Settings → CRM & data to message on TikTok.";
    else if (conv && !o.eukaThreadId) blocked = o.via === "tiktok" ? "Sent through Cruva: their replies arrive in your TikTok Shop / Cruva inbox. KREO can’t read or answer them there yet." : "Waiting for their reply on TikTok. You can answer here once they reply (checked every 5 minutes).";
  }
  const send = async () => {
    const v = text.trim();
    if (!v || busy) return;
    if (mode === "note") {
      if (!keyOk(p.key)) return toast("Notes can’t be saved for this conversation.");
      const meta = db.get("inbox/" + p.key) || {};
      setBusy("send");
      try {
        await db.set("inbox/" + p.key, { ...meta, notes: [...(meta.notes || []), { text: v.slice(0, 2000), by: user?.name || "Team", at: new Date().toISOString(), ch }].slice(-100) });
        setText("");
        toast("Note added. Only your team sees it.");
      } catch (e) {
        toast(e.message);
      }
      setBusy("");
      return;
    }
    setBusy("send");
    try {
      if (viaBot) {
        // From the brand's own bot only: the server refuses if the workspace has none.
        const res = await api("POST", `/inbox/discord/${p.key}/message`, { text: v });
        if (!res.ok) throw new Error(res.result);
      } else if (conv) {
        await api("POST", `/creator-search/tiktok/${p.tiktok}/reply`, { text: v });
      } else {
        const res = await api("POST", `/creator-search/tiktok/${p.tiktok}/message`, { text: v, name: p.name, avatar: p.avatar });
        if (!res.ok) throw new Error(res.result);
      }
      setText("");
      toast(`Sent from ${from}`);
      if (ch === "kreo") onChannel("discord"); // the conversation carries on in their Discord DMs
    } catch (e) {
      toast(e.message || "Couldn’t send. Try again.");
    }
    setBusy("");
    input.current?.focus();
  };
  const act = async (type, payload, ok) => {
    setBusy(type);
    const res = await requestWait(type, { userId: t.userId, ...payload });
    setBusy("");
    toast(res.ok ? ok : res.error || "That didn’t work. Try again.");
  };
  const star = () => keyOk(p.key) && db.set("inbox/" + p.key, { ...(db.get("inbox/" + p.key) || {}), starred: !p.starred }).catch((e) => toast(e.message));
  const mark = (s) => {
    if (cfg.waDetect === false) return s;
    const m = String(s).match(PHONE_RE);
    return m ? <>{s.slice(0, m.index)}<mark>{m[1]}</mark>{s.slice(m.index + m[1].length)}</> : s;
  };
  const sub = [p.user && "@" + p.user, p.tiktok && "TikTok @" + p.tiktok].filter(Boolean).join(" · ");
  const disabled = mode === "reply" && !!blocked;

  return (
    <section className="ux-thread">
      <header className="ux-th">
        <button className="iconbtn ux-back" type="button" aria-label="Back to conversations" onClick={onBack}><Ico name="back" /></button>
        <span className="ux-av">{p.avatar ? <img src={p.avatar} alt="" /> : initials(p.name)}</span>
        <div className="ux-who"><b>{p.name}</b>{sub && <span>{sub}</span>}</div>
        <div className="ux-acts">
          {ch === "discord" && t?.status === "needs" && <button className="btn sm ghost" type="button" disabled={!canEdit || !!busy} onClick={() => act("dm_status", { status: "done" }, "Marked as resolved")}><Ico name="check" />Resolve</button>}
          {ch === "discord" && t?.status === "done" && t.msgs?.some((m) => m.from === "c") && <button className="btn sm ghost" type="button" disabled={!canEdit || !!busy} onClick={() => act("dm_status", { status: "needs" }, "Reopened")}>Reopen</button>}
          {ch === "discord" && t?.status === "closed" && <button className="btn sm" type="button" disabled={!canEdit || !!busy} onClick={() => act("welcome", {}, "Welcome DM sent again")}><Ico name="redo" />{busy === "welcome" ? "Sending…" : "Retry welcome DM"}</button>}
          {ch === "discord" && t && <span className={"pill " + STATUS[t.status][1]}>{STATUS[t.status][0]}</span>}
          <button className={"iconbtn ux-star" + (p.starred ? " on" : "")} type="button" aria-pressed={p.starred} aria-label={p.starred ? "Unstar" : "Star"} disabled={!canEdit || !keyOk(p.key)} onClick={star}>★</button>
        </div>
      </header>
      <div className="ux-chtabs" role="tablist" aria-label="Channel">
        {ORDER.map((k) => (
          <button key={k} type="button" role="tab" aria-selected={ch === k} className={(ch === k ? "on" : "") + (p.convs[k] ? "" : " none")} onClick={() => onChannel(k)}>
            <ChannelBadge ch={k} size="sm" />{CHANNELS[k].name}{p.convs[k]?.unread && <i className="dot" />}
          </button>
        ))}
      </div>
      <div className="ux-msgs" ref={box} aria-live="polite">
        {items.map((m, i) => m.kind === "note" ? (
          <div key={"n" + i} className="ux-note"><b>Note · {m.by}</b>{m.text}<span>{fmtTime(m.at)}</span></div>
        ) : (
          <div key={i} className={"bubrow" + (m.me ? " me" : "")}>
            <div className={"bub " + (m.me ? "me" : "ai") + (m.failed ? " failed" : "")}>{m.me ? m.text : mark(m.text)}<span className="when">{fmtTime(m.at)}{m.me && m.by ? " · " + m.by : ""}{m.failed ? " · not delivered" : ""}</span></div>
          </div>
        ))}
        {conv?.error && <div className="ux-err"><Ico name="x" />{conv.error}</div>}
        {!conv && !items.length && (
          <div className="ux-start"><ChannelBadge ch={ch} /><b>No {CHANNELS[ch].name} conversation with {p.name} yet</b>
            <span>{blocked || (ch === "discord" ? `Your first message goes from ${ownBot.name}. Replies land here.` : ch === "kreo" ? `They’re in your server: your reply goes as a Discord DM from ${ownBot.name}.` : `It goes as a TikTok Shop DM from ${from}.`)}</span></div>
        )}
      </div>
      <form className="ux-compose" onSubmit={(e) => { e.preventDefault(); send(); }}>
        <div className="ux-ch-row">
          <div className="ux-mode" role="tablist">{[["reply", "Reply"], ["note", "Note"]].map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={mode === k} className={mode === k ? "on" : ""} onClick={() => setMode(k)}>{l}</button>)}</div>
          <span className="ux-from">{mode === "note" ? "Only your team sees notes" : <>From: <ChannelBadge ch={viaBot ? "discord" : ch} size="sm" /> {from}</>}</span>
        </div>
        {disabled ? <p className="ux-blocked">{blocked}{viaBot && !ownBot.on && <> <button className="btn sm" type="button" onClick={() => go("workspace", { set: "bot" })}>Open Bot &amp; server</button></>}</p> : (
          <textarea ref={input} className={"input" + (mode === "note" ? " note" : "")} maxLength={mode === "note" ? 2000 : ch === "discord" ? 1900 : 1500} aria-label={mode === "note" ? "Note" : "Reply"}
            placeholder={mode === "note" ? "Add an internal note…" : conv ? `Reply on ${CHANNELS[ch].name}…` : `Write your first message on ${CHANNELS[ch].name}…`}
            value={text} disabled={!!busy} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }} />
        )}
        <div className="ux-send">
          <small className="muted">{disabled ? "" : "Enter to send · Shift+Enter for a new line"}</small>
          <button className="btn primary" type="submit" disabled={disabled || !!busy || !text.trim()}><Ico name={mode === "note" ? "edit" : "send"} />{busy === "send" ? "Saving…" : mode === "note" ? "Add note" : "Send reply"}</button>
        </div>
      </form>
    </section>
  );
}

/** The creator panel: brand performance from the CRM, their videos and samples, contact details and onboarding. */
function Details({ p }) {
  const { shop, range, money, crmName, crmLive, openCreator, requestWait, toast, canEdit, ob } = useApp();
  const { rows } = useCreators();
  const [linking, setLinking] = useState(null);
  const [busy, setBusy] = useState(false);
  const t = p.convs.discord?.raw;
  const cr = rows.find((r) => (p.tiktok && r.handle === p.tiktok) || (r.member && r.member.id === p.key)) || null;
  const handle = p.tiktok || cr?.handle || "";
  const vids = useCruva("searchVideos", { shop_id: shop?.id, date_from: range.from, date_to: range.to, handle, sort_by: "gmv", page_size: 5 }, !!shop && !!handle);
  const samples = useCruva("listSamples", { shop_id: shop?.id, statuses: ["Content Pending", "Overdue", "Posted"] }, !!shop && !!handle);
  const videos = (Array.isArray(vids.data) ? vids.data : vids.data?.videos || []).filter((x) => clean(x.handle) === handle).slice(0, 5);
  const mine = (samples.data || []).filter((s) => clean(s.handle) === handle);
  useEffect(() => setLinking(null), [p.key]);

  const saveLink = async () => {
    const h = (linking || "").trim();
    setBusy(true);
    const res = await requestWait("dm_link", { userId: t.userId, tiktok: h });
    setBusy(false);
    if (!res.ok) return toast(res.error || "Couldn’t save the handle.");
    toast(h ? `Linked to @${clean(h)}` : "TikTok unlinked");
    setLinking(null);
  };
  const kp = (l, v) => <div className="ux-kp"><span>{l}</span><b>{v}</b></div>;

  return (
    <aside className="ux-side" aria-label="Creator details">
      <div className="ux-prof">
        <span className="ux-av lg">{p.avatar || cr?.avatar ? <img src={p.avatar || cr.avatar} alt="" /> : initials(p.name)}</span>
        <div style={{ minWidth: 0 }}><b>{p.name}</b>{handle && <a href={"https://www.tiktok.com/@" + handle} target="_blank" rel="noopener noreferrer">@{handle} <Ico name="external" /></a>}</div>
      </div>
      <div className="ux-pbtn">
        <button className="btn sm primary" type="button" onClick={() => document.querySelector(".ux-compose textarea")?.focus()}><Ico name="chat" />Message</button>
        {cr ? <button className="btn sm" type="button" onClick={() => openCreator(cr.key)}>Open full profile <Ico name="external" /></button>
          : handle ? <a className="btn sm" href={"https://www.tiktok.com/@" + handle} target="_blank" rel="noopener noreferrer">View on TikTok <Ico name="external" /></a> : null}
      </div>

      <section>
        <div className="sec-t">Brand performance <span className="muted">· {range.from} – {range.to}</span></div>
        <div className="ux-kps">{kp("GMV", cr?.inCrm ? money(cr.gmv, true) : "—")}{kp("Sales", cr?.inCrm ? int(cr.sales) : "—")}{kp("Videos", cr?.inCrm ? int(cr.videos) : "—")}{kp("Commission", cr?.inCrm ? money(cr.commission, true) : "—")}</div>
        {!cr?.inCrm && <p className="muted ux-micro">{handle ? `@${handle} has no sales in ${crmLive ? crmName : "your CRM (sample data until a CRM is connected)"} for these dates.` : "Link their TikTok handle to see sales from your CRM."}</p>}
      </section>

      {handle && (
        <section>
          <div className="sec-t">Top videos</div>
          {vids.loading ? <p className="muted ux-micro">Loading…</p> : videos.length ? (
            <ul className="ux-vids">{videos.map((x) => (
              <li key={x.video_id}><a href={x.video_link || "#"} target="_blank" rel="noopener noreferrer">{x.title || x.product || "Video"}</a><span>{x.post_time ? String(x.post_time).slice(0, 10) : ""} · {int(x.views || 0)} views · {money(x.gmv || 0, true)}</span></li>
            ))}</ul>
          ) : <p className="muted ux-micro">No videos for your shop in these dates.</p>}
        </section>
      )}

      {handle && (
        <section>
          <div className="sec-t">Sample status</div>
          {samples.loading ? <p className="muted ux-micro">Loading…</p> : mine.length ? (
            <ul className="ux-samples">{mine.slice(0, 5).map((s) => (
              <li key={s.applyId}><span>{s.product}</span><span className={"pill " + (s.status === "Posted" ? "good" : s.status === "Overdue" ? "rose" : "")}>{SAMPLE[s.status] || s.status}</span></li>
            ))}</ul>
          ) : <p className="muted ux-micro">No samples requested.</p>}
        </section>
      )}

      <section>
        <div className="sec-t">Contact</div>
        <div className="dl">
          <div><span className="k">Discord</span><span className="v">{p.user ? "@" + p.user : "—"}</span><span /></div>
          {linking === null ? (
            <div><span className="k">TikTok</span><span className="v">{handle ? "@" + handle : <span className="muted">Not linked</span>}</span>{t && canEdit ? <button className="btn sm ghost" type="button" aria-label="Edit TikTok handle" onClick={() => setLinking(handle ? "@" + handle : "")}><Ico name="edit" /></button> : <span />}</div>
          ) : (
            <div style={{ gridTemplateColumns: "1fr" }}>
              <input className="input" style={{ height: 34 }} autoFocus aria-label="TikTok handle" placeholder="@handle" value={linking} disabled={busy} onChange={(e) => setLinking(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") saveLink(); if (e.key === "Escape") setLinking(null); }} />
              <div style={{ display: "flex", gap: 6 }}><button className="btn sm primary" type="button" disabled={busy} onClick={saveLink}>Save</button><button className="btn sm ghost" type="button" onClick={() => setLinking(null)}>Cancel</button></div>
            </div>
          )}
          <div><span className="k">Email</span><span className="v">{cr?.email || "—"}</span><span /></div>
          <div><span className="k">Phone</span><span className="v">{cr?.phone || "—"}</span><span /></div>
          <div><span className="k">WhatsApp</span><span className="v">{cr?.wa || t?.wa || "—"}</span>{(cr?.wa || t?.wa) ? <span className={"src" + (cr?.waSrc === "dm" || (!cr?.wa && t?.wa) ? " dm" : "")}>{cr?.waSrc === "dm" || (!cr?.wa && t?.wa) ? "DM" : "CRM"}</span> : <span />}</div>
        </div>
      </section>

      {t && (
        <section>
          <div className="sec-t">Onboarding</div>
          <div className="ob-steps">
            {ob.questions.map((q2, i) => { const ok = q2 in (t.answers || {}) || (t.status !== "progress" && t.status !== "closed" && i < t.step); return <div key={i}><span className={"s" + (ok ? " ok" : "")}>{ok && <Ico name="check" />}</span><span>{q2}{t.answers?.[q2] && <em className="ux-ans">{t.answers[q2]}</em>}</span></div>; })}
          </div>
          {t.roleError && <div className="hint warn" style={{ marginTop: 8 }}><Ico name="shield" /><div>{t.roleError}</div></div>}
        </section>
      )}
      {p.convs.kreo && <p className="muted ux-micro">Reached through KREO {ago(p.convs.kreo.raw.createdAt || p.convs.kreo.raw.at)}{p.convs.kreo.raw.joinedServerAt ? ", then joined your server" : ""}.</p>}
    </aside>
  );
}

/** Start a conversation: pick the channel, the person, write, send. */
function NewMessage({ people, tiktokOff, ownBot, onClose, onSent }) {
  const { toast, go } = useApp();
  const { members } = useCommunity();
  const [ch, setCh] = useState("discord");
  const [find, setFind] = useState("");
  const [to, setTo] = useState(null); // { id, name, sub }
  const [handle, setHandle] = useState("");
  const [kreoHits, setKreoHits] = useState(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const f = find.trim().toLowerCase();

  useEffect(() => {
    if (ch !== "kreo") return undefined;
    let live = true;
    const tm = setTimeout(() => {
      api("GET", "/creator-search?samples=0" + (f ? "&text=" + encodeURIComponent(f) : "")).then((r) => live && setKreoHits(r.creators || r.results || []), () => live && setKreoHits([]));
    }, 250);
    return () => { live = false; clearTimeout(tm); };
  }, [ch, f]);
  useEffect(() => { setTo(null); setErr(""); setFind(""); }, [ch]);

  const options = ch === "discord"
    ? members.filter((m) => !m.left && !m.bot && (!f || [m.name, m.user, m.tiktok].join(" ").toLowerCase().includes(f))).slice(0, 40).map((m) => ({ id: m.id, name: m.name, sub: "@" + m.user + (m.tiktok ? " · TikTok @" + m.tiktok : "") }))
    : ch === "kreo" ? (kreoHits || []).filter((c) => !c.sample).slice(0, 40).map((c) => ({ id: c.id, name: c.name, sub: [c.tiktok && "@" + c.tiktok, c.niche, c.inServer ? "in your server" : "not in your server yet"].filter(Boolean).join(" · "), off: !c.inServer }))
      : [];
  const h = clean(handle);
  const botOff = ch !== "tiktok" && ownBot.ready && !ownBot.on;
  const ready = text.trim().length >= 10 && (ch === "tiktok" ? /^[a-z0-9._]{2,30}$/.test(h) && !tiktokOff : !!to && !botOff);

  const send = async () => {
    setBusy(true);
    setErr("");
    try {
      // Discord and KREO creators get a Discord DM from the brand's own bot; TikTok goes through Euka or Cruva.
      const path = ch === "tiktok" ? `/creator-search/tiktok/${h}/message` : `/inbox/discord/${to.id}/message`;
      const r = await api("POST", path, ch === "tiktok" ? { text: text.trim(), name: "@" + h } : { text: text.trim() });
      if (!r.ok) throw new Error(r.result);
      toast(r.result || "Sent");
      const id = ch === "tiktok" ? "tt-" + h : to.id;
      const p = people.find((x) => x.key === id || Object.values(x.convs).some((c) => c.id === id));
      onSent(p?.key || id, ch === "tiktok" ? "tiktok" : "discord");
    } catch (e) {
      setErr(e.message || "Couldn’t send.");
    }
    setBusy(false);
  };

  return (
    <Dialog title="New message" onClose={onClose} actions={<>
      <button className="btn ghost" type="button" onClick={onClose}>Cancel</button>
      <button className="btn primary" type="button" disabled={!ready || busy} onClick={send}><Ico name="send" />{busy ? "Sending…" : "Send"}</button>
    </>}>
      <div className="ux-nm">
        <div className="ux-seg" role="tablist" aria-label="Channel">
          {ORDER.map((k) => <button key={k} type="button" role="tab" aria-selected={ch === k} className={ch === k ? "on" : ""} onClick={() => setCh(k)}><ChannelBadge ch={k} size="sm" />{CHANNELS[k].name}</button>)}
        </div>
        <p className="muted ux-micro">{botOff ? <>{ownBot.msg} <button className="btn sm" type="button" onClick={() => { onClose(); go("workspace", { set: "bot" }); }}>Open Bot &amp; server</button></> : ch === "discord" ? `From ${ownBot.name} to someone in your Discord server.` : ch === "kreo" ? `To a KREO creator who’s in your Discord server, as a DM from ${ownBot.name}. Discord only lets your bot DM people who share a server with it.` : tiktokOff ? "KREO has no TikTok API of its own. Connect Euka or Cruva in Settings → CRM & data to send TikTok Shop DMs." : "A TikTok Shop DM from your shop, through Euka (replies show up here) or Cruva."}</p>
        {ch === "tiktok" ? (
          <label className="field">TikTok handle<input className="input" placeholder="@creator" value={handle} disabled={tiktokOff} onChange={(e) => setHandle(e.target.value)} /></label>
        ) : to ? (
          <div className="ux-to"><span className="ux-av">{initials(to.name)}</span><div><b>{to.name}</b><span>{to.sub}</span></div><button className="btn sm ghost" type="button" onClick={() => setTo(null)}>Change</button></div>
        ) : (
          <>
            <label className="field">To<input className="input" autoFocus placeholder={ch === "discord" ? `Search ${members.length} members` : "Search KREO creators"} value={find} onChange={(e) => setFind(e.target.value)} /></label>
            <div className="ux-pick" role="listbox" aria-label="People">
              {options.map((o) => <button key={o.id} type="button" role="option" aria-selected="false" disabled={o.off || botOff} onClick={() => setTo(o)}><span className="ux-av">{initials(o.name)}</span><span><b>{o.name}</b><small>{o.sub}</small></span></button>)}
              {!options.length && <span className="muted ux-micro" style={{ padding: 8 }}>{ch === "kreo" && kreoHits === null ? "Searching…" : "No one matches."}</span>}
            </div>
          </>
        )}
        <label className="field">Message<textarea className="input" rows={5} maxLength={1500} placeholder="Write your message (at least 10 characters)…" value={text} disabled={ch === "tiktok" && tiktokOff} onChange={(e) => setText(e.target.value)} /></label>
        {err && <p className="err" role="alert">{err}</p>}
      </div>
    </Dialog>
  );
}
