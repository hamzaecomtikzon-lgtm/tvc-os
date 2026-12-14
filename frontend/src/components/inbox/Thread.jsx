/* The open conversation: messages and notes on one channel, with the Reply / Note box. */
import { useEffect, useMemo, useRef, useState } from "react";
import { useApp } from "../../context/app.js";
import { db } from "../../services/db.js";
import { api } from "../../services/api.js";
import { useCommunity } from "../../hooks/useCommunity.js";
import { useEuka } from "../EukaConnect.jsx";
import { fmtTime, initials } from "../../lib/format.js";
import { Ico } from "../ui.jsx";
import { CHANNELS, ORDER, PHONE_RE, STATUS, keyOk, ChannelBadge } from "./shared.jsx";
import { BRAND } from "../../lib/brand.js";
import { creatorName, hideHandles } from "../../lib/identity.js";

/** Where a person can be reached on each channel, for starting a conversation there. */
function reach(p, members) {
  const member = /^\d{17,20}$/.test(p.key) && members.find((m) => m.id === p.key && !m.left);
  return {
    discord: member ? { ok: true } : { ok: false, why: "Not in your Discord server. Discord only lets your bot DM people who share a server with it." },
    // A KREO creator is answered from the brand's own bot, which needs them in the brand's server.
    kreo: member ? { ok: true } : { ok: false, why: `${creatorName(p)} isn’t in your Discord server yet. Discord only lets your bot DM people who share a server with it, and the inbox never sends from the ${BRAND} bot. Once they join with the invite ${BRAND} sent, reply here from your bot.` },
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
    else if (tiktokOff) blocked = `${BRAND} has no TikTok API of its own. Connect Euka (send and read replies) or Cruva (send only) in Settings → CRM & data to message on TikTok.`;
    else if (conv && !o.eukaThreadId) blocked = o.via === "tiktok" ? `Sent through Cruva: their replies arrive in your TikTok Shop / Cruva inbox. ${BRAND} can’t read or answer them there yet.` : "Waiting for their reply on TikTok. You can answer here once they reply (checked every 5 minutes).";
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
        if (!res.ok) throw new Error(hideHandles(res.result, { [p.tiktok]: creatorName(p) }));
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
  const sub = [p.user && "On Discord", p.tiktok && "TikTok linked"].filter(Boolean).join(" · ");
  const disabled = mode === "reply" && !!blocked;

  return (
    <section className="ux-thread">
      <header className="ux-th">
        <button className="iconbtn ux-back" type="button" aria-label="Back to conversations" onClick={onBack}><Ico name="back" /></button>
        <span className="ux-av">{p.avatar ? <img src={p.avatar} alt="" /> : initials(creatorName(p))}</span>
        <div className="ux-who"><b>{creatorName(p)}</b>{sub && <span>{sub}</span>}</div>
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
          <div className="ux-start"><ChannelBadge ch={ch} /><b>No {CHANNELS[ch].name} conversation with {creatorName(p)} yet</b>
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

export default Thread;
