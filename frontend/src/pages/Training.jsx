/* AI Training: what this workspace has taught its community manager, what the AI suggests learning, and a place to test it. */
import { useCallback, useEffect, useState } from "react";
import { useApp } from "../context/app.js";
import { api } from "../services/api.js";
import { fmtTime } from "../lib/format.js";
import { Empty, Ico, PageHead, Skel, Tabs } from "../components/ui.jsx";
import { BRAND } from "../lib/brand.js";

const TABS = [["instruction", "Instructions"], ["knowledge", "Knowledge"], ["tone", "Tone"], ["example", "Examples"], ["suggested", "Suggestions"], ["history", "History"], ["test", "Test the AI"]];
const KIND = { instruction: "Instruction", knowledge: "Knowledge", example: "Example", tone: "Tone" };
const STATE = { active: ["Active", "good"], suggested: ["Waiting for approval", "warn"], disabled: ["Disabled", "line"], rejected: ["Rejected", "line"] };
const SOURCE = { dashboard: "Added here", discord: "From Discord", correction: "From a moderator’s correction", ai: "Suggested by the AI", observed: "Learned from a conversation" };
const PURPOSE = { decision: "Chat replies", review: "Review of skipped messages", learning: "Learning suggestions", training: "Checking new training", draft: "Moderator instructions", teach: "Training from Discord", observe: "Learning from conversations", test: "Tests on this page" };
const dateIn = (iso) => (iso ? iso.slice(0, 10) : "");

export default function Training() {
  const { view, setView, toast, go } = useApp();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const tab = view.tr || "instruction";
  const load = useCallback(() => api("GET", "/chat/training").then(setData).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);

  /** Run an action on an entry; a conflict with existing training comes back as a question to confirm. */
  const act = async (id, body) => {
    try {
      let res = await api("POST", "/chat/training" + (id ? "/" + id : ""), body);
      if (res.needsReview) {
        const notes = [...res.conflicts.map((c) => "Conflicts with #" + c.id + ": " + c.why), ...res.duplicates.map((c) => "Similar to #" + c.id + ": " + c.why)];
        if (!window.confirm(notes.join("\n") + "\n\nTurn it on anyway? Where they differ, the new entry takes priority. The older entry is kept, and you can disable it afterwards.")) { await load(); return null; }
        res = await api("POST", "/chat/training/" + res.entry.id, { action: body?.action === "approveGroup" ? "approveGroup" : "approve", confirm: true });
      }
      await load();
      return res;
    } catch (e) {
      toast(e.message);
      await load(); // the reason is kept on the entry (a check that couldn't run, or what blocks it)
      return null;
    }
  };

  if (error && !data) return <div className="tile"><p className="err" role="alert">{error}</p></div>;
  if (!data) return <div className="tile"><Skel n={4} /></div>;
  const of = (type) => data.entries.filter((e) => e.type === type && (e.status === "active" || e.status === "disabled"));
  const waiting = data.entries.filter((e) => e.status === "suggested");
  return (
    <>
      <PageHead title="AI Training" desc="Teach your community manager in plain language. Changes apply to the next message it reads: no restart, no developer." />
      <Tabs value={tab} onChange={(tr) => setView({ tr })} tabs={TABS.map(([k, l]) => [k, l, k === "suggested" && waiting.length ? <span key="n" className="pill rose">{waiting.length}</span> : null])} />

      {tab === "instruction" && (
        <>
          {data.essentialWarn && <div className="tile"><p className="muted">Your always-on instructions are getting long ({data.essentialChars.toLocaleString()} characters). They are all still used, but shorter is cheaper and clearer: merge overlapping ones, or mark situation-specific ones as “Only when relevant”.</p></div>}
          <Composer type="instruction" can={data.canSuggest} manage={data.canManage} act={act} />
          <List items={of("instruction")} manage={data.canManage} act={act} empty="No instructions yet. Example: “When creators say their videos aren’t selling, ask whether the problem is views or conversions.”" />
        </>
      )}
      {tab === "knowledge" && (
        <>
          <div className="tile">
            <div className="sec-t">Brand facts</div>
            <p className="muted" style={{ whiteSpace: "pre-wrap" }}>{data.brandFacts || "Nothing written yet."}</p>
            <div className="acts"><button className="btn" type="button" onClick={() => go("automations")}>Edit in General chat settings</button></div>
            <p className="muted" style={{ fontSize: "var(--text-micro)", marginTop: 6 }}>Brand facts stay where they are and are always given to the AI. Add entries below for anything with a date (campaigns, schedules) or that only matters for some questions.</p>
          </div>
          <Composer type="knowledge" can={data.canSuggest} manage={data.canManage} act={act} />
          <List items={of("knowledge")} manage={data.canManage} act={act} empty="No knowledge entries yet. Example: “Coaching calls are every Tuesday at 6pm ET in #coaching.”" />
        </>
      )}
      {tab === "tone" && (
        <>
          <div className="tile"><p className="muted">How your community manager should sound, on top of the persona you picked. Tone preferences apply to every reply and moderator draft. Where one contradicts {BRAND}’s default style, it replaces it, or makes an exception to it; {BRAND}’s safety, privacy and flagging rules never change.</p></div>
          <Composer type="tone" can={data.canSuggest} manage={data.canManage} act={act} />
          <List items={of("tone")} manage={data.canManage} act={act} empty="No tone preferences yet. Example: “Acknowledge a creator’s frustration before giving advice.”" />
        </>
      )}
      {tab === "example" && (
        <>
          <Composer type="example" can={data.canSuggest} manage={data.canManage} act={act} />
          <List items={of("example")} manage={data.canManage} act={act} empty="No examples yet. Show the AI a creator message and the reply you would have wanted." />
        </>
      )}
      {tab === "suggested" && (
        <>
          {data.canManage && <div className="acts" style={{ marginBottom: 12 }}><button className="btn" type="button" onClick={async () => { try { const r = await api("POST", "/chat/training/learn"); toast(r.created.length ? r.created.length + " new suggestion" + (r.created.length === 1 ? "" : "s") : "Nothing new to suggest right now"); await load(); } catch (e) { toast(e.message); } }}><Ico name="spark" />Look for new suggestions</button><span className="muted" style={{ fontSize: "var(--text-small)" }}>The AI also checks by itself once a day, when a topic keeps going unanswered, and reads what moderators say in the chat and the Moderator Chat in batches.</span></div>}
          {data.canManage && data.learning && <label className="muted" style={{ display: "flex", gap: 8, alignItems: "flex-start", marginBottom: 12, fontSize: "var(--text-small)" }}><input type="checkbox" checked={data.learning.autoTemporary} onChange={async (ev) => { try { await api("POST", "/chat/training/settings", { autoTemporary: ev.target.checked }); await load(); } catch (e) { toast(e.message); } }} /><span>Turn on dated facts by themselves when a server admin states them (for example “the call moved to Wednesday this week”), if they pass the same check as an approval and expire within 30 days. Rules, tone, corrections and sensitive facts always wait for approval.</span></label>}
          <List items={waiting} manage={data.canManage} suggest={data.canSuggest} act={act} empty="Nothing waiting. Suggestions from moderators and from the AI’s own observations appear here for approval." />
          {data.topics.length > 0 && (
            <div className="tile" style={{ marginTop: 14 }}>
              <div className="sec-t">What the community asks about (last 30 days)</div>
              {data.topics.map((t) => (
                <div key={t.key} className="lrow">
                  <div><b>{t.label}</b>{t.missing && <span className="sub">Missing: {t.missing}</span>}</div>
                  <span className="num" style={{ fontFamily: "var(--font-sans)" }}>{t.asked} asked · {t.unanswered} unanswered · {t.escalated} sent to moderators · {t.corrected} corrected</span>
                </div>
              ))}
            </div>
          )}
        </>
      )}
      {tab === "history" && <History data={data} manage={data.canManage} act={act} />}
      {tab === "test" && <Playground can={data.canSuggest} act={act} />}
    </>
  );
}

/** The form for a new entry (also used to edit one). */
function Composer({ type, can, manage, act, entry, done }) {
  const [f, setF] = useState(() => ({ body: entry?.body || "", scope: entry?.scope || "always", expiresAt: dateIn(entry?.expiresAt), startsAt: dateIn(entry?.startsAt), ...(entry?.data || {}) }));
  const [busy, setBusy] = useState(false);
  const set = (patch) => setF((x) => ({ ...x, ...patch }));
  const ready = type === "example" ? f.message?.trim() && (f.preferred?.trim() || f.why?.trim()) : f.body.trim();
  const save = async () => {
    setBusy(true);
    const body = { type, body: f.body, scope: f.scope, expiresAt: f.expiresAt || null, startsAt: f.startsAt || null, data: { message: f.message, wrong: f.wrong, preferred: f.preferred, why: f.why } };
    const res = entry ? await act(entry.id, { action: "update", ...body }) : await act(null, body);
    setBusy(false);
    if (res) { if (!entry) setF({ body: "", scope: "always", expiresAt: "", startsAt: "" }); done?.(); }
  };
  if (!can) return null;
  return (
    <div className="tile">
      {!entry && <div className="sec-t">{type === "instruction" ? "Teach a behaviour" : type === "knowledge" ? "Add knowledge" : type === "tone" ? "Teach a tone preference" : "Add an example or correction"}</div>}
      {type === "example" ? (
        <>
          <label className="field">What the creator wrote<textarea className="input" value={f.message || ""} onChange={(e) => set({ message: e.target.value })} placeholder="My videos aren’t making sales" /></label>
          <label className="field">What the AI did (optional)<input className="input" value={f.wrong || ""} onChange={(e) => set({ wrong: e.target.value })} placeholder="Stayed silent" /></label>
          <label className="field">The reply you prefer<textarea className="input" value={f.preferred || ""} onChange={(e) => set({ preferred: e.target.value })} placeholder="Is it more that the views aren’t coming, or people watch but don’t buy?" /></label>
          <label className="field">Why (helps the AI apply it to similar messages)<input className="input" value={f.why || ""} onChange={(e) => set({ why: e.target.value })} placeholder="A creator describing a problem wants help even without a question" /></label>
        </>
      ) : (
        <label className="field">{type === "instruction" ? "Instruction, in your own words" : type === "tone" ? "How the AI should sound" : "The fact"}
          <textarea className="input" value={f.body} onChange={(e) => set({ body: e.target.value })} placeholder={type === "instruction" ? "Congratulate creators when they share a milestone, in one short line." : type === "tone" ? "Use fewer emojis and skip motivational slogans." : "The December incentive campaign starts on 22 Dec. Details will be posted in #announcements."} />
        </label>
      )}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12 }}>
        {type === "instruction" && <label className="field">When it applies<select className="input" value={f.scope} onChange={(e) => set({ scope: e.target.value })}><option value="always">Always</option><option value="conditional">Only when relevant to the message</option></select></label>}
        {type !== "example" && <label className="field">Stop using it after (optional)<input className="input" type="date" value={f.expiresAt} onChange={(e) => set({ expiresAt: e.target.value })} /></label>}
      </div>
      <div className="acts">
        <button className="btn primary" type="button" disabled={busy || !ready} onClick={save}>{busy ? "Checking…" : entry ? "Save changes" : manage ? "Add and turn on" : "Suggest to an admin"}</button>
        {entry && <button className="btn ghost" type="button" onClick={done}>Cancel</button>}
      </div>
    </div>
  );
}

function List({ items, manage, suggest, act, empty }) {
  if (!items.length) return <div className="tile"><Empty title="Nothing here yet">{empty}</Empty></div>;
  // Parts suggested together from one moderator message, and how many of them are listed here.
  const parts = (e) => (e.data.group ? items.filter((x) => x.data.group === e.data.group).length : 0);
  return items.map((e) => <Entry key={e.id + e.updatedAt} e={e} parts={parts(e)} manage={manage} suggest={suggest} act={act} />);
}

function Entry({ e, parts = 0, manage, suggest, act }) {
  const [edit, setEdit] = useState(false);
  const [label, cls] = e.expired ? ["Expired", "line"] : STATE[e.status];
  const issues = e.status === "suggested" ? [...(e.data.conflicts || []), ...(e.data.duplicates || [])] : [];
  const mayEdit = manage || (suggest && e.status === "suggested");
  if (edit) return <Composer type={e.type} can entry={e} manage={manage} act={act} done={() => setEdit(false)} />;
  return (
    <div className="tile">
      <div className="meta" style={{ marginTop: 0 }}>
        <span className={"pill " + cls}>{label}</span><span className="pill line">{KIND[e.type]} #{e.id}</span>
        {e.type === "instruction" && <span className="pill line">{e.scope === "always" ? "Always" : "Only when relevant"}</span>}
        <span className="pill line">{SOURCE[e.source] || e.source}</span>
        {e.expiresAt && !e.expired && <span className="pill line">Until {dateIn(e.expiresAt)}</span>}
        {e.state === "replaced" && <span className="pill line" title="Kept for history. It is not switched back on when its replacement ends.">Replaced by #{e.replacedBy}</span>}
        {e.state === "scheduled" && <span className="pill line">Starts {dateIn(e.startsAt)}</span>}
        {parts > 1 && <span className="pill line">1 of {parts} parts from one message</span>}
      </div>
      {e.type === "example" ? (
        <>
          <blockquote className="flag-q">{e.data.message}</blockquote>
          {e.data.wrong && <p style={{ fontSize: "var(--text-small)", marginTop: 6 }}><b>The AI did:</b> {e.data.wrong}</p>}
          {e.data.preferred && <p style={{ fontSize: "var(--text-small)", marginTop: 6 }}><b>Preferred:</b> {e.data.preferred}</p>}
          {e.data.why && <p style={{ fontSize: "var(--text-small)", marginTop: 6 }}><b>Why:</b> {e.data.why}</p>}
        </>
      ) : (
        <>
          {e.data.question && <p style={{ fontSize: "var(--text-small)" }}><b>{e.data.question}</b></p>}
          <p style={{ whiteSpace: "pre-wrap", marginTop: 6 }}>{e.body || <span className="muted">No answer yet. Edit this to add it, then approve.</span>}</p>
        </>
      )}
      {e.data.reason && <p className="muted" style={{ fontSize: "var(--text-small)", marginTop: 6 }}>Why: {e.data.reason}</p>}
      {e.data.origin?.message && <p className="muted" style={{ fontSize: "var(--text-small)", marginTop: 6 }}>{e.data.origin.preview ? "From a Preview Test, " : "From "}{e.data.origin.by || "a moderator"}’s message: “{e.data.origin.message}”</p>}
      {(e.data.overrides || []).map((o) => <p key={o.id} style={{ fontSize: "var(--text-small)", marginTop: 6 }}><b>{o.mode === "exception" ? `Exception to ${BRAND}’s default:` : `Replaces ${BRAND}’s default:`}</b> {o.text}{e.status === "active" ? "" : " (once approved)"}</p>)}
      {e.data.supersedes?.length > 0 && <p className="muted" style={{ fontSize: "var(--text-small)", marginTop: 6 }}>Takes priority over {e.data.supersedes.map((n) => "#" + n).join(", ")} where they differ.</p>}
      {e.status === "suggested" && (e.data.blocked || []).map((b) => <p key={b.id} className="err" style={{ fontSize: "var(--text-small)", marginTop: 6 }}>Can’t be approved: it would change “{b.text}”, which {b.locked ? "only a brand rule in the General Chat settings can change" : `${BRAND} always keeps`}.</p>)}
      {e.data.validation?.error && <p className="err" style={{ fontSize: "var(--text-small)", marginTop: 6 }}>Not checked yet: {e.data.validation.error}</p>}
      {(e.data.batchConflicts || []).length > 0 && e.status === "suggested" && <p className="err" style={{ fontSize: "var(--text-small)", marginTop: 6 }}>Contradicts another part of the same message. Edit or reject one of them.</p>}
      {e.data.pendingEdit && (
        <div className="hint warn" style={{ marginTop: 8 }}>
          <b>Proposed change{e.data.pendingEdit.by ? " by " + e.data.pendingEdit.by : ""}</b> (the approved version above stays in use until this is checked and approved):
          <p style={{ whiteSpace: "pre-wrap", marginTop: 4 }}>{e.data.pendingEdit.body || e.data.pendingEdit.data?.preferred}</p>
          {e.data.pendingEdit.validation?.error && <p className="err" style={{ fontSize: "var(--text-small)" }}>Not checked yet: {e.data.pendingEdit.validation.error}</p>}
          {[...(e.data.pendingEdit.check?.blocked || []).map((b) => "It would change “" + b.text + "”, which can’t be changed by training."), ...(e.data.pendingEdit.check?.ruleConflicts || []).map((r) => "It contradicts your brand rule “" + r.text + "”."), ...[...(e.data.pendingEdit.check?.conflicts || []), ...(e.data.pendingEdit.check?.duplicates || [])].map((c) => "Check against #" + c.id + ": " + c.why)].map((m, i) => <p key={i} className="muted" style={{ fontSize: "var(--text-small)" }}>{m}</p>)}
          {manage && <div className="acts"><button className="btn primary" type="button" onClick={() => act(e.id, { action: "approve" })}><Ico name="check" />Check and approve the change</button><button className="btn ghost" type="button" onClick={() => act(e.id, { action: "discardEdit" })}>Discard the change</button></div>}
        </div>
      )}
      {e.status === "suggested" && (e.data.ruleConflicts || []).map((r) => <p key={r.id} className="err" style={{ fontSize: "var(--text-small)", marginTop: 6 }}>Contradicts your brand rule “{r.text}”. Change that rule in the General Chat settings, or edit this entry.</p>)}
      {e.status === "suggested" && e.data.replaces?.length > 0 && <p style={{ fontSize: "var(--text-small)", marginTop: 6 }}><b>Approving this turns off {e.data.replaces.map((n) => "#" + n).join(", ")}</b> (they are kept, disabled, and can be turned back on). Check that no rule got lost first.</p>}
      {issues.map((c, i) => <p key={i} className="muted" style={{ fontSize: "var(--text-small)", marginTop: 6 }}>Check against #{c.id}: {c.why}</p>)}
      <p className="muted" style={{ fontSize: "var(--text-micro)", marginTop: 8 }}>{e.createdBy ? "By " + e.createdBy + " · " : ""}{e.approvedBy ? "approved by " + e.approvedBy + " · " : ""}updated {fmtTime(e.updatedAt)}</p>
      <div className="acts">
        {manage && e.status === "suggested" && parts > 1 && <button className="btn primary" type="button" onClick={() => act(e.id, { action: "approveGroup" })}><Ico name="check" />Approve all {parts}</button>}
        {manage && e.status === "suggested" && <button className={"btn" + (parts > 1 ? "" : " primary")} type="button" disabled={e.type !== "example" && !e.body} onClick={() => act(e.id, { action: "approve" })}><Ico name="check" />{parts > 1 ? "Approve this part" : "Approve"}</button>}
        {mayEdit && <button className="btn" type="button" onClick={() => setEdit(true)}>Edit</button>}
        {manage && e.status === "active" && <button className="btn" type="button" onClick={() => act(e.id, { action: "disable" })}>Disable</button>}
        {manage && e.status === "disabled" && <button className="btn" type="button" onClick={() => act(e.id, { action: "approve" })}>Turn on</button>}
        {mayEdit && e.status === "suggested" && <button className="btn ghost" type="button" onClick={() => act(e.id, { action: "reject" })}>Reject</button>}
        {manage && e.revisions.length > 0 && <button className="btn ghost" type="button" onClick={() => act(e.id, { action: "revert" })}>Undo last change</button>}
        {manage && e.status !== "active" && <button className="btn ghost" type="button" onClick={() => { if (window.confirm("Remove this entry for good?")) act(e.id, { action: "remove" }); }}>Remove</button>}
      </div>
    </div>
  );
}

function History({ data, manage, act }) {
  const rows = data.entries.flatMap((e) => [
    { at: e.createdAt, e, what: "Added" + (e.createdBy ? " by " + e.createdBy : "") },
    ...e.revisions.map((r) => ({ at: r.at, e, what: (r.what ? r.what[0].toUpperCase() + r.what.slice(1) : "Changed") + (r.by ? " by " + r.by : ""), was: r.body || r.data?.message || "" })),
  ]).sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 150);
  const off = data.entries.filter((e) => e.status === "rejected" || e.status === "disabled");
  const total = data.usage.reduce((n, u) => n + u.input + u.output + u.cacheRead + u.cacheWrite, 0);
  return (
    <>
      {off.length > 0 && <><div className="sec-t" style={{ margin: "4px 0 8px" }}>Rejected and disabled (not used by the AI)</div><List items={off} manage={manage} act={act} empty="" /></>}
      <div className="tile">
        <div className="sec-t">Changes</div>
        {rows.length ? rows.map((r, i) => (
          <div key={i} className="lrow">
            <div><b>{KIND[r.e.type]} #{r.e.id} · {r.e.title}</b><span className="sub">{r.what}{r.was ? " · before: " + r.was.slice(0, 140) : ""}</span></div>
            <span className="num" style={{ fontFamily: "var(--font-sans)" }}>{fmtTime(r.at)}</span>
          </div>
        )) : <p className="muted">No changes yet.</p>}
      </div>
      <div className="tile" style={{ marginTop: 14 }}>
        <div className="sec-t">AI usage, last 7 days</div>
        {data.usage.length ? data.usage.map((u) => (
          <div key={u.purpose} className="lrow">
            <div><b>{PURPOSE[u.purpose] || u.purpose}</b><span className="sub">{u.calls.toLocaleString()} calls</span></div>
            <span className="num" style={{ fontFamily: "var(--font-sans)" }}>{(u.input + u.cacheRead + u.cacheWrite).toLocaleString()} tokens in ({u.cacheRead.toLocaleString()} from cache) · {u.output.toLocaleString()} out</span>
          </div>
        )) : <p className="muted">No AI calls yet.</p>}
        {total > 0 && <p className="muted" style={{ fontSize: "var(--text-micro)", marginTop: 6 }}>Tokens read from cache cost about a tenth of normal input.</p>}
      </div>
    </>
  );
}

function Playground({ can, act }) {
  const [text, setText] = useState("");
  const [out, setOut] = useState(null);
  const [busy, setBusy] = useState(false);
  const { toast } = useApp();
  const lines = () => text.split("\n").map((l) => l.trim()).filter(Boolean).map((l, i) => { const m = /^([^:]{1,30}):\s*(.+)$/.exec(l); return m ? { author: m[1], text: m[2] } : { author: "Creator " + (i + 1), text: l }; });
  const run = async (force) => {
    setBusy(true);
    try { setOut(await api("POST", "/chat/test", { messages: lines(), force })); } catch (e) { toast(e.message); }
    setBusy(false);
  };
  const correct = async (r, m) => {
    const preferred = window.prompt("What should the AI have said (or done) instead?", "");
    if (!preferred) return;
    const res = await act(null, { type: "example", data: { message: m?.text || "", wrong: r ? r.text : "Stayed silent", preferred } });
    if (res) toast("Saved as an example");
  };
  if (!can) return <div className="tile"><p className="muted">Your role can’t run tests.</p></div>;
  return (
    <>
      <div className="tile">
        <label className="field">Creator messages, one per line
          <textarea className="input" style={{ minHeight: 110 }} value={text} onChange={(e) => setText(e.target.value)} placeholder={"Mia: My videos aren’t making sales\nLeo: is there coaching today?"} />
          <small>Start a line with a name and a colon to test several creators at once. Nothing is posted to Discord and nothing is saved.</small>
        </label>
        <div className="acts"><button className="btn primary" type="button" disabled={busy || !text.trim()} onClick={() => run(false)}>{busy ? "Thinking…" : "See what the AI would do"}</button></div>
      </div>
      {out && (
        <div className="tile" style={{ marginTop: 14 }}>
          <div className="sec-t">Result</div>
          {out.messages.map((m) => {
            const mine = out.replies.filter((r) => r.to === m.id);
            const flag = out.flags.find((f) => f.to === m.id);
            return (
              <div key={m.id} style={{ marginBottom: 14 }}>
                <blockquote className="flag-q"><b>{m.author}:</b> {m.text}</blockquote>
                {mine.map((r, i) => <p key={i} style={{ marginTop: 6 }}><span className={"pill " + (r.sent ? "good" : "line")}>{r.sent ? "Would reply" : "Would hold back"}</span> {r.text}{r.why && <span className="muted"> ({r.why})</span>} <button className="btn ghost" type="button" onClick={() => correct(r, m)}>Correct this</button></p>)}
                {flag && <p style={{ marginTop: 6 }}><span className="pill warn">Would go to moderators</span> {flag.reason}{flag.acknowledgement && <span className="muted"> Member is told: “{flag.acknowledgement}”</span>}</p>}
                {!mine.length && !flag && <p style={{ marginTop: 6 }}><span className="pill line">{out.asked ? "Would stay silent" : m.kind === "noise" ? "Ignored as small talk (no AI call)" : "Not looked at by the AI"}</span> <button className="btn ghost" type="button" onClick={() => correct(null, m)}>Correct this</button></p>}
              </div>
            );
          })}
          {out.replies.filter((r) => r.shared).map((r, i) => <p key={i}><span className="pill good">One shared reply to the channel</span> {r.text}</p>)}
          {!out.asked && <div className="acts"><button className="btn" type="button" disabled={busy} onClick={() => run(true)}>Ask the AI anyway</button></div>}
          {out.topics?.some((t) => t.missing) && <p className="muted" style={{ marginTop: 8 }}><b>Missing information:</b> {out.topics.filter((t) => t.missing).map((t) => t.missing).join(" · ")}</p>}
          {out.training?.length > 0 && <p className="muted" style={{ marginTop: 8 }}><b>Training given to the AI:</b> {out.training.map((t) => KIND[t.type] + " #" + t.id + (t.used ? " (used)" : "")).join(", ")}</p>}
        </div>
      )}
    </>
  );
}
