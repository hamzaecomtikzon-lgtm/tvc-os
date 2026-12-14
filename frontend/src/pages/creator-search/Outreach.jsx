/* The Outreach tab: every message sent, its status and replies, with a TikTok reply box. */
import { Fragment, useState } from "react";
import { useApp } from "../../context/app.js";
import { api } from "../../services/api.js";
import { Empty, Ico } from "../../components/ui.jsx";
import { STATUS, HOW, FOUND } from "./constants.js";
import { ago } from "./format.js";
import { BRAND } from "../../lib/brand.js";
import { creatorName, tiktokUrl } from "../../lib/identity.js";

function Outreach({ rows }) {
  const { go, toast, user } = useApp();
  const [open, setOpen] = useState(null);
  const [checking, setChecking] = useState(false);
  if (!rows.length) return <Empty title="No outreach yet">Message a creator from the results. Every message, join and reply is tracked here.</Empty>;
  const counts = Object.fromEntries(Object.keys(STATUS).map((k) => [k, rows.filter((r) => r.status === k).length]));
  const viaEuka = rows.some((o) => o.via === "euka");
  const check = async () => {
    setChecking(true);
    try {
      const r = await api("POST", "/creator-search/tiktok/sync");
      toast(r.replied ? `${r.replied} new TikTok repl${r.replied === 1 ? "y" : "ies"}` : "No new TikTok replies yet");
    } catch (e) {
      toast(e.message);
    } finally {
      setChecking(false);
    }
  };
  return (
    <>
      {viaEuka && <div className="kb-row" style={{ marginBottom: 10 }}><span className="muted" style={{ marginRight: "auto", fontSize: "var(--text-small)" }}>TikTok replies (through Euka) are checked every 5 minutes.</span><button className="btn sm" type="button" disabled={checking} onClick={check}><Ico name="redo" />{checking ? "Checking…" : "Check TikTok replies"}</button></div>}
      <div className="kb-facts kcr-facts" style={{ marginBottom: 12 }}>
        <div><span>Reached out</span><b>{rows.length}</b></div>
        <div><span>Joined your server</span><b>{counts.joined + rows.filter((r) => r.status === "replied" && r.joinedServerAt).length}</b></div>
        <div><span>Replied</span><b>{counts.replied}</b></div>
        <div><span>Not delivered</span><b>{counts.failed}</b></div>
      </div>
      <div className="tblwrap"><table className="tbl" style={{ minWidth: 880 }}>
        <thead><tr><th>Creator</th><th>Status</th><th>Found in</th><th>How</th><th>Sent by</th><th>Last update</th><th>Latest reply</th></tr></thead>
        <tbody>
          {rows.map((o) => (
            <Fragment key={o.id}>
              <tr onClick={() => setOpen(open === o.id ? null : o.id)}>
                <td><div className="kcr-who"><span className="kb-pa">{o.avatar ? <img src={o.avatar} alt="" /> : creatorName(o).slice(0, 1).toUpperCase()}</span><span><b>{creatorName(o)}</b></span></div></td>
                <td><span className={"pill " + (STATUS[o.status]?.[0] || "")}>{STATUS[o.status]?.[1] || o.status}</span></td>
                <td>{FOUND[o.source] || BRAND}</td>
                <td>{HOW[o.via] || o.via}</td>
                <td>{o.by || "–"}</td>
                <td className="muted">{ago(o.updatedAt)}</td>
                <td className="cs-reply">{theirs(o) ? "“" + theirs(o).text + "”" : o.error ? <span className="muted">{o.error}</span> : <span className="muted">{o.via === "tiktok" ? "Replies arrive in your TikTok Shop inbox" : o.via === "euka" ? "Waiting for a reply on TikTok" : "–"}</span>}</td>
              </tr>
              {open === o.id && (
                <tr className="cs-hist"><td colSpan={7}>
                  <b>Your message</b><p>{o.text}</p>
                  <b>Timeline</b>
                  <ul>{(o.history || []).map((h, i) => <li key={i}><span className="muted">{new Date(h.at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span> {h.what}</li>)}</ul>
                  {o.replies?.length > 0 && <><b>{o.via === "euka" ? "Conversation" : "Replies"}</b><ul>{o.replies.map((r, i) => <li key={i}><span className="muted">{ago(r.at)} · {REPLY_TO[r.to] || "to your bot"}{r.by ? " · " + r.by : ""}</span> {r.text}</li>)}</ul></>}
                  {o.via === "euka" && o.eukaThreadId && user.role !== "Viewer" && <TiktokReply o={o} />}
                  {(o.via === "brand" || o.joinedServerAt || o.replies?.some((r) => r.to === "brand")) && <button className="btn sm" type="button" onClick={() => go("onboarding", { ob: "inbox", dm: o.id })}><Ico name="chat" />Open the conversation</button>}
                  {(o.via === "tiktok" || o.via === "euka") && <a className="btn sm" href={tiktokUrl(o.tiktok)} target="_blank" rel="noreferrer"><Ico name="external" />Open on TikTok</a>}
                </td></tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table></div>
    </>
  );
}

const REPLY_TO = { kreo: `to ${BRAND}`, brand: "to your bot", tiktok: "on TikTok", you: "you, on TikTok" };
/** The creator's latest message (not one of ours). */
const theirs = (o) => (o.replies || []).filter((r) => r.to !== "you").at(-1) || null;

/** Answer a creator on their TikTok DM thread (through Euka), right from the Outreach tab. */
function TiktokReply({ o }) {
  const { toast } = useApp();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const send = async () => {
    if (!text.trim()) return;
    setBusy(true);
    try {
      await api("POST", `/creator-search/tiktok/${o.tiktok}/reply`, { text });
      setText("");
      toast(`Replied to ${creatorName(o)} on TikTok`);
    } catch (e) {
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="cs-ttreply" onClick={(e) => e.stopPropagation()}>
      <textarea className="input" rows={2} maxLength={1500} placeholder={`Reply to ${creatorName(o)} on TikTok…`} value={text} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }} />
      <button className="btn primary sm" type="button" disabled={busy || !text.trim()} onClick={send}><Ico name="send" />{busy ? "Sending…" : "Reply"}</button>
    </div>
  );
}

export default Outreach;
