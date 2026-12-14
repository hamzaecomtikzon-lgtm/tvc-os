/*
 * KREO's inbox (KREO bot → Messages): every person KREO has talked to on the left, the chat on the right.
 * Pick a person to read and reply; no user id needed after the first message. "New message" starts a
 * conversation with someone new (pick a member, or paste a Discord user id).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useApp } from "../context/app.js";
import { api } from "../services/api.js";
import { Ico, Skel } from "./ui.jsx";
import { discordMd } from "../lib/discordMarkdown.js";
import { BRAND } from "../lib/brand.js";

const ID_RE = /^\d{17,20}$/;
const time = (iso) => {
  const d = new Date(iso), now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  return sameDay ? d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
};
const stamp = (iso) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const FILTERS = [["all", "All"], ["reply", "Needs reply"], ["creators", `Joined ${BRAND}`]];

function Av({ c, size = 40 }) {
  return <span className="ki-av" style={{ width: size, height: size }}>{c?.avatar ? <img src={c.avatar} alt="" /> : (c?.name || "?").slice(0, 1).toUpperCase()}</span>;
}

export default function KreoInbox({ guilds, botName, botAvatar }) {
  const { view, setView } = useApp();
  const [convs, setConvs] = useState(null);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState("all");
  const openId = view.kdm || null;
  const composing = view.kdm === "new";
  const open = (kdm) => setView({ kdm });

  const load = useCallback(() => api("GET", "/kreo/conversations").then((r) => setConvs(r.conversations)).catch(() => {}), []);
  useEffect(() => { load(); const t = setInterval(load, 6000); return () => clearInterval(t); }, [load]);

  const list = useMemo(() => {
    const t = q.trim().toLowerCase().replace(/^@/, "");
    // The open conversation stays in the list even after it stops matching the filter (e.g. once answered).
    return (convs || []).filter((c) => c.userId === openId || (
      (filter === "all" || (filter === "reply" ? c.needsReply : c.creatorStatus === "joined")) &&
      (!t || [c.name, c.user, c.tiktok, c.userId, c.last.text].some((x) => String(x || "").toLowerCase().includes(t)))));
  }, [convs, q, filter, openId]);
  const waiting = (convs || []).filter((c) => c.needsReply).length;
  const current = (convs || []).find((c) => c.userId === openId) || null;

  return (
    <section className={"ki" + (openId ? " has-open" : "")}>
      <aside className="ki-side">
        <div className="ki-head">
          <h3>Messages{waiting > 0 && <span className="pill rose">{waiting}</span>}</h3>
          <button className="btn primary sm" type="button" onClick={() => open("new")}><Ico name="plus" />New message</button>
        </div>
        <div className="ki-search"><Ico name="search" /><input className="input" placeholder="Search name, @tiktok or message" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search conversations" /></div>
        <div className="ki-filters" role="group" aria-label="Filter">
          {FILTERS.map(([k, l]) => <button key={k} type="button" className={"chip" + (filter === k ? " on" : "")} onClick={() => setFilter(k)}>{l}{k === "reply" && waiting ? <small>{waiting}</small> : null}</button>)}
        </div>
        <ul className="ki-list">
          {!convs ? <li className="ki-pad"><Skel n={4} /></li> : !list.length ? (
            <li className="ki-pad muted">{convs.length ? "No one matches." : "No conversations yet. Press New message to send the first one."}</li>
          ) : list.map((c) => (
            <li key={c.userId}>
              <button type="button" className={openId === c.userId ? "on" : ""} onClick={() => open(c.userId)}>
                <span className="ki-avwrap"><Av c={c} />{c.needsReply && <i className="ki-dot" aria-label="Needs a reply" />}</span>
                <span className="ki-meta">
                  <span className="ki-row1"><b>{c.name || c.userId}</b><small>{time(c.last.at)}</small></span>
                  <span className={"ki-prev" + (c.needsReply ? " unread" : "")}>{c.last.direction === "in" ? "" : c.last.status === "failed" ? "Not delivered · " : "You: "}{c.last.text}</span>
                  {c.tiktok && <span className="ki-tt">@{c.tiktok}</span>}
                </span>
                <Ico name="chevRight" />
              </button>
            </li>
          ))}
        </ul>
      </aside>
      <div className="ki-main">
        {composing ? <NewMessage guilds={guilds} botName={botName} botAvatar={botAvatar} onBack={() => open(null)} onSent={(id) => { load(); open(id); }} />
          : openId ? <Thread key={openId} userId={openId} conv={current} onBack={() => open(null)} onChange={load} />
          : <div className="ki-empty"><span className="ki-empty-i"><Ico name="chat" /></span><b>Select a conversation</b><span>Choose someone on the left to read and reply, or start a new one.</span><button className="btn sm" type="button" onClick={() => open("new")}><Ico name="plus" />New message</button></div>}
      </div>
    </section>
  );
}

function Thread({ userId, conv, onBack, onChange }) {
  const { toast } = useApp();
  const [msgs, setMsgs] = useState(null);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState("");
  const end = useRef(null);
  const box = useRef(null);
  const count = useRef(0);

  const load = useCallback(() => api("GET", `/kreo/conversations/${userId}`).then((r) => setMsgs(r.messages)).catch((e) => toast(e.message)), [userId, toast]);
  useEffect(() => { load(); const t = setInterval(load, 4000); return () => clearInterval(t); }, [load]);
  // Scroll to the newest message when new ones arrive.
  useEffect(() => { if (msgs && msgs.length !== count.current) { count.current = msgs.length; end.current?.scrollIntoView({ block: "end" }); } }, [msgs]);
  useEffect(() => { box.current?.focus(); }, [userId]);

  const send = async () => {
    const t = text.trim();
    if (!t || sending) return;
    setSending(true);
    setErr("");
    try {
      const r = await api("POST", `/kreo/conversations/${userId}/reply`, { text: t });
      if (r.ok) setText("");
      else setErr(r.result);
      await load();
      onChange?.();
    } catch (e) {
      setErr(e.message);
    } finally {
      setSending(false);
      box.current?.focus();
    }
  };
  const onKey = (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } };
  const who = conv || { name: msgs?.find((m) => m.direction === "in")?.name || userId };

  return (
    <div className="ki-thread">
      <header className="ki-th">
        <button className="iconbtn ki-back" type="button" aria-label="Back to conversations" onClick={onBack}><Ico name="back" /></button>
        <Av c={who} size={38} />
        <div style={{ minWidth: 0 }}>
          <b>{who.name || userId}</b>
          <span className="muted">{[who.user && "@" + who.user + " on Discord", who.tiktok && "TikTok @" + who.tiktok, who.creatorStatus === "joined" && `Joined ${BRAND}`].filter(Boolean).join(" · ") || "Discord id " + userId}</span>
        </div>
      </header>
      <div className="ki-msgs" aria-live="polite">
        {!msgs ? <Skel n={3} /> : !msgs.length ? <span className="muted">No messages yet.</span> : msgs.map((m) => (
          <div key={m.id} className={"ki-msg " + (m.direction === "in" ? "them" : "me") + (m.status === "failed" ? " failed" : "")}>
            <div className="ki-bub">
              {m.title && <b className="ki-title">{m.title}</b>}
              <span className="ki-text" dangerouslySetInnerHTML={{ __html: discordMd(m.text) }} />
              {m.buttonUrl && <a className="ki-linkbtn" href={m.buttonUrl} target="_blank" rel="noreferrer">Button: {m.buttonUrl.replace(/^https?:\/\//, "").slice(0, 40)}… <Ico name="external" /></a>}
            </div>
            <small>{stamp(m.at)}{m.direction === "out" ? (m.status === "failed" ? " · not delivered" : m.sentBy && m.sentBy !== "KREO" ? " · sent by " + m.sentBy.split("@")[0] : m.sentBy === "KREO" ? " · automatic" : "") : ""}</small>
            {m.error && <small className="ki-err">{m.error}</small>}
          </div>
        ))}
        <div ref={end} />
      </div>
      <footer className="ki-compose">
        {err && <p className="ki-err" role="alert">{err}</p>}
        <div className="ki-box">
          <textarea ref={box} rows={1} maxLength={2000} placeholder={`Message ${who.name || ""} from ${BRAND}…`} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} aria-label="Reply" />
          <button className="btn primary" type="button" disabled={sending || !text.trim()} onClick={send} aria-label="Send"><Ico name="send" />{sending ? "Sending…" : "Send"}</button>
        </div>
        <small className="muted">Enter to send · Shift+Enter for a new line. Sent from {BRAND}, in its own DM conversation.</small>
      </footer>
    </div>
  );
}

/** First message to someone new: pick a member (or paste a user id), write, send. */
function NewMessage({ guilds, botName, botAvatar, onBack, onSent }) {
  const { toast } = useApp();
  const [guildId, setGuildId] = useState(guilds[0].id);
  const [list, setList] = useState(undefined); // undefined loading · null no intent · [] members
  const [filter, setFilter] = useState("");
  const [userId, setUserId] = useState("");
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [btn, setBtn] = useState({ label: "", url: "" });
  const [card, setCard] = useState(false);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState(null);
  const [errField, setErrField] = useState(null);

  useEffect(() => {
    let live = true;
    setList(undefined);
    setUserId("");
    api("GET", `/kreo/guilds/${guildId}/members`).then((r) => live && setList(r.members)).catch((e) => { if (live) { setList(null); toast(e.message); } });
    return () => { live = false; };
  }, [guildId, toast]);

  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return (list || []).filter((m) => !f || m.name.toLowerCase().includes(f) || m.user.toLowerCase().includes(f)).slice(0, 60);
  }, [list, filter]);
  const picked = (list || []).find((m) => m.id === userId);

  const send = async () => {
    setSending(true);
    setResult(null);
    setErrField(null);
    try {
      const r = await api("POST", "/kreo/dm", { guildId, userId, text, title: card ? title : "", buttonLabel: card ? btn.label : "", buttonUrl: card ? btn.url : "" });
      if (r.ok) onSent(r.to.id);
      else setResult(r);
    } catch (e) {
      setErrField(e.field || null);
      setResult({ ok: false, result: e.message });
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="ki-thread">
      <header className="ki-th">
        <button className="iconbtn ki-back" type="button" aria-label="Back to conversations" onClick={onBack}><Ico name="back" /></button>
        <span className="ki-av" style={{ width: 38, height: 38 }}><Ico name="plus" /></span>
        <div><b>New message</b><span className="muted">Only the first message needs a person picked. After that, just reply in the conversation.</span></div>
      </header>
      <div className="ki-new">
        <div className="frow">
          <label className="field">Server
            <select className="input" value={guildId} onChange={(e) => setGuildId(e.target.value)}>{guilds.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
          </label>
          {list === null ? (
            <label className="field">Their Discord user id
              <input className={"input" + (errField === "userId" ? " bad" : "")} inputMode="numeric" placeholder="e.g. 712345678901234567" value={userId} onChange={(e) => setUserId(e.target.value.replace(/\D/g, ""))} />
              <small>{BRAND} can’t list members until Server Members Intent is on. In Discord: Developer Mode → right-click the member → Copy User ID.</small>
            </label>
          ) : (
            <label className="field">To
              <input className="input" placeholder={list === undefined ? "Loading members…" : `Search ${list.length} members`} value={filter} disabled={list === undefined} onChange={(e) => setFilter(e.target.value)} />
            </label>
          )}
        </div>
        {Array.isArray(list) && (
          <div className="kb-people" role="listbox" aria-label="Members">
            {shown.map((m) => (
              <button key={m.id} type="button" role="option" aria-selected={userId === m.id} className={userId === m.id ? "on" : ""} onClick={() => setUserId(m.id)}>
                <span className="kb-pa">{m.avatar ? <img src={m.avatar} alt="" /> : m.name.slice(0, 1).toUpperCase()}</span>
                <span><b>{m.name}</b><small>@{m.user}</small></span>
              </button>
            ))}
            {!shown.length && <span className="muted" style={{ padding: 8 }}>{list.length ? "No one matches." : "No members to show."}</span>}
          </div>
        )}
        <div className="kb-compose">
          <div style={{ display: "grid", gap: 12 }}>
            <label className="field">Message
              <textarea className={"input" + (errField === "text" ? " bad" : "")} rows={5} maxLength={card && title ? 4000 : 2000} placeholder="Write the first message…" value={text} onChange={(e) => setText(e.target.value)} />
            </label>
            <label className="cr-check"><input type="checkbox" checked={card} onChange={(e) => setCard(e.target.checked)} />Send as a card with a title and button</label>
            {card && (
              <>
                <label className="field">Title<input className="input" maxLength={256} placeholder={`e.g. Welcome to ${BRAND}`} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
                <div className="frow">
                  <label className="field">Button label<input className="input" maxLength={80} placeholder={`Open ${BRAND}`} value={btn.label} onChange={(e) => setBtn({ ...btn, label: e.target.value })} /></label>
                  <label className="field">Button link<input className={"input" + (errField === "buttonUrl" ? " bad" : "")} placeholder="https://…" value={btn.url} onChange={(e) => setBtn({ ...btn, url: e.target.value.trim() })} /></label>
                </div>
              </>
            )}
          </div>
          <div className="kb-preview" aria-label="Preview">
            <span className="kb-prev-l">Preview in {picked ? picked.name + "’s" : "their"} DMs</span>
            <div className="kb-msg">
              <span className="kb-mav">{botAvatar ? <img src={botAvatar} alt="" /> : "K"}</span>
              <div style={{ minWidth: 0 }}>
                <div className="kb-mh"><b>{botName}</b><span className="kb-app">APP</span><small>Today</small></div>
                {card && title ? <div className="kb-embed"><b>{title}</b><p>{text || "Your message…"}</p></div> : <p className="kb-txt">{text || "Your message…"}</p>}
                {card && btn.url && <span className="kb-btn">{btn.label || "Open"} <Ico name="external" /></span>}
              </div>
            </div>
          </div>
        </div>
        <div className="kb-row">
          <button className="btn primary" type="button" disabled={sending || !text.trim() || !ID_RE.test(userId)} onClick={send}><Ico name="send" />{sending ? "Sending…" : `Send from ${BRAND}`}</button>
          <button className="btn ghost" type="button" onClick={onBack}>Cancel</button>
          {result && !result.ok && <span className="kb-result bad" role="status"><Ico name="x" />{result.result}</span>}
        </div>
      </div>
    </div>
  );
}

