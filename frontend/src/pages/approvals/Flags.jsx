// Approvals → Flagged: messages the general chat manager sent to the moderators, and what was decided.
import { useEffect, useState } from "react";
import { useApp } from "../../context/app.js";
import { api } from "../../services/api.js";
import { fmtTime } from "../../lib/format.js";
import { brandCopy } from "../../lib/brand.js";
import { Empty, Ico, Skel } from "../../components/ui.jsx";

const RISK = { low: ["Low risk", "line"], medium: ["Medium risk", "warn"], high: ["High risk", "danger"], critical: ["Critical", "danger solid"] };
const DONE = { approved: "Approved and sent", edited: "Edited and sent", rejected: "Response rejected", dismissed: "Dismissed" };

export function Flags() {
  const { flagSignal, canEdit, toast } = useApp();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");

  // The server changes a small document whenever a flag is raised or decided: that's the cue to read the list again.
  useEffect(() => {
    let live = true;
    api("GET", "/chat/flags").then((d) => { if (live) { setData(d); setError(""); } }).catch((e) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [flagSignal?.at]);

  const decide = async (flag, action, text) => {
    try {
      await api("POST", "/chat/flags/" + flag.id, { action, text });
      toast({ approve: "Reply sent", edit: "Your reply was sent", reject: "Response rejected. Nothing was sent", dismiss: "Flag dismissed" }[action]);
    } catch (e) {
      toast(e.message);
    }
    // Read the list again either way: someone else may have decided first.
    api("GET", "/chat/flags").then(setData).catch(() => {});
  };

  /** An instruction for the AI: it drafts the reply, which still has to be approved. Returns the new draft, or null. */
  const instruct = async (flag, text) => {
    try {
      const res = await api("POST", "/chat/flags/" + flag.id, { action: "instruct", text });
      toast("Draft updated. Nothing is sent until you approve");
      api("GET", "/chat/flags").then(setData).catch(() => {});
      return res.flag.suggestion;
    } catch (e) {
      toast(e.message);
      return null;
    }
  };

  if (error && !data) return <div className="tile"><p className="err" role="alert">{error}</p></div>;
  if (!data) return <div className="tile"><Skel n={3} /></div>;
  return (
    <>
      {data.open.length ? data.open.map((f) => <Flag key={f.id} f={f} canEdit={canEdit} decide={decide} instruct={instruct} />) : (
        <div className="tile"><Empty title="Nothing flagged">Messages the chat manager isn’t sure about, and anything that looks like spam, a scam or harassment, wait here for a moderator. The bot never deletes messages or bans anyone.</Empty></div>
      )}
      {data.history.length > 0 && (
        <div className="tile" style={{ marginTop: 14 }}>
          <div className="sec-t">Recent decisions</div>
          {data.history.map((f) => (
            <div key={f.id} className="lrow">
              <span className="cav">{(f.user.name || "?").slice(0, 1).toUpperCase()}</span>
              <div><b>{f.user.name} · {f.categoryLabel}</b><span className="sub">{f.content}</span></div>
              <span className="num" style={{ fontFamily: "var(--font-sans)" }}>{DONE[f.status] || f.status} by {f.decidedBy || "a moderator"} · {fmtTime(f.decidedAt)}</span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function Flag({ f, canEdit, decide, instruct }) {
  const [text, setText] = useState(f.suggestion);
  const [ask, setAsk] = useState("");
  // A new draft from the AI (asked for here or in Discord) replaces what is in the box.
  useEffect(() => { setText(f.suggestion); }, [f.suggestion]);
  const draft = async () => {
    setBusy("instruct");
    const next = await instruct(f, ask);
    if (next != null) { setText(next); setAsk(""); }
    setBusy("");
  };
  const [busy, setBusy] = useState("");
  const [label, cls] = RISK[f.risk] || RISK.medium;
  const edited = text.trim() !== f.suggestion.trim();
  const run = async (action) => {
    setBusy(action);
    await decide(f, action, text);
    setBusy("");
  };
  return (
    <article className="appr flag">
      <div style={{ minWidth: 0 }}>
        <div className="meta" style={{ marginTop: 0 }}><span className={"pill " + cls}>{label}</span><span className="pill line">{f.categoryLabel}</span>{f.source === "rules" && <span className="pill line">Caught by rules</span>}</div>
        <h3>{f.user.name} <span className="muted" style={{ fontWeight: 400 }}>@{f.user.username}</span></h3>
        <p className="muted" style={{ fontSize: "var(--text-small)" }}>Discord ID {f.user.id} · #{f.channelName || "general chat"} · {fmtTime(f.createdAt)} · <a href={f.messageUrl} target="_blank" rel="noopener noreferrer">Open in Discord <Ico name="external" /></a></p>
        {f.relatedTo && <div className="hint" style={{ margin: "10px 0" }}><Ico name="chat" /><div><b>Same question as case #{f.relatedTo}.</b> No separate alert was posted: the answer given there can answer this member too.</div></div>}
        {f.releasedFrom && <div className="hint" style={{ margin: "10px 0" }}><Ico name="chat" /><div><b>Was waiting on case #{f.releasedFrom}.</b> That case was handled, so this member’s question is its own case again{f.suggestion ? ", with the answer sent there as the suggested reply" : ""}.</div></div>}
        {f.alertError && <div className="hint warn" style={{ margin: "10px 0" }}><Ico name="shield" /><div><b>Not posted in the Moderator Chat.</b> {brandCopy(f.alertError)} The case is safe here: handle it from this page.</div></div>}
        <blockquote className="flag-q">{f.content}</blockquote>
        <p style={{ fontSize: "var(--text-small)", marginTop: 10 }}><b>Why it was flagged:</b> {f.reason}</p>
        {f.actionHint && <p style={{ fontSize: "var(--text-small)", marginTop: 6 }}><b>Recommended action:</b> {f.actionHint}</p>}
        {f.context.length > 0 && (
          <details className="flag-ctx">
            <summary>Conversation before it ({f.context.length})</summary>
            {f.context.map((c, i) => <p key={i}><b>{c.from}:</b> {c.text}</p>)}
          </details>
        )}
      </div>
      <div style={{ minWidth: 0 }}>
        {f.autoSent ? (
          <>
            <div className="sec-t">The bot replied</div>
            <blockquote className="flag-q">{f.responseText || f.suggestion}</blockquote>
            <p className="muted" style={{ fontSize: "var(--text-micro)", marginTop: 6 }}>Sent without approval because human approval is off for low-risk flags (Automations → General chat manager).</p>
            <div className="acts"><button className="btn" type="button" disabled={!canEdit || !!busy} onClick={() => run("dismiss")}>{busy ? "Saving…" : "Mark as reviewed"}</button></div>
          </>
        ) : (
          <>
            <label className="field">{f.suggestion ? "Suggested reply" : "Reply (optional)"}
              <textarea className="input" value={text} disabled={!canEdit} placeholder="Write what the bot should reply to this member, or leave empty and dismiss." onChange={(e) => setText(e.target.value)} />
              <small>Posted by the bot exactly as written, as a reply to the flagged message. Nothing is sent until you approve.</small>
            </label>
            <label className="field">Or tell the AI what to say
              <input className="input" value={ask} disabled={!canEdit || !!busy} placeholder="Tell her to request another sample. Reply in Spanish." onChange={(e) => setAsk(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && ask.trim()) draft(); }} />
              <small>An instruction is never posted. The AI writes a draft above for you to check.</small>
            </label>
            <div className="acts">
              {ask.trim() && <button className="btn" type="button" disabled={!canEdit || !!busy} onClick={draft}>{busy === "instruct" ? "Drafting…" : "Draft with AI"}</button>}
              <button className="btn primary" type="button" disabled={!canEdit || !!busy || !text.trim()} onClick={() => run(edited ? "edit" : "approve")}><Ico name="check" />{busy === "approve" || busy === "edit" ? "Sending…" : edited ? "Edit & send" : "Approve & send"}</button>
              {f.suggestion && <button className="btn" type="button" disabled={!canEdit || !!busy} onClick={() => run("reject")}>Reject response</button>}
              <button className="btn ghost" type="button" disabled={!canEdit || !!busy} onClick={() => run("dismiss")}>Dismiss flag</button>
            </div>
          </>
        )}
      </div>
    </article>
  );
}
