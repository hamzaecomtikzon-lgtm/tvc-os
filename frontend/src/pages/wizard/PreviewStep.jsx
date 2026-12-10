/*
 * Create a custom automation, page 5 of 6: an interactive preview with fake creators and the real AI.
 *
 * Every creator message goes to the existing chat manager through the AI Training test endpoint
 * (POST /api/chat/test) with the wizard draft: persona, effective SOP and rules, flagging and channels. The server
 * validates the draft and never stores, posts or flags anything. Moderator guidance on a sandbox flag uses
 * POST /api/chat/test-draft. With "Connect to real Moderator Chat" on, hand-offs become Preview Test alerts in the
 * draft’s Moderator Chat (POST /api/chat/test-session starts the session); moderators answer in Discord and the
 * approved answer arrives through the live store (previewSignal). Nothing reaches General Chat. The conversation lives in the wizard draft (view.wz.preview) so it survives
 * Back / Continue; Reset clears it but keeps the persona, rules and flagging.
 */
import { useEffect, useRef, useState } from "react";
import { useApp } from "../../context/app.js";
import { api } from "../../services/api.js";
import { BotAvatar, Ico, PageHead, Sw } from "../../components/ui.jsx";
import { WizardSteps } from "./WizardSteps.jsx";
import { DEFAULT_PERSONA, PERSONAS } from "./personaConfig.js";
import { ackText, draftAiConfig, flagsOf } from "./sopRules.js";
import { EXAMPLE_QUESTIONS, FAKE_CREATORS, MODERATOR, RISKY_EXAMPLE, SAME_QUESTION, SPANISH_QUESTIONS } from "./previewSim.js";
import { PREVIEW_EMPTY, STATUS, applyEvents, channelParts, configKey, itemsFrom, linesFor, newSession } from "./previewApi.js";

const SCENARIOS = [
  ["multi", "users", "Multiple creators", "A second creator asks the same thing in the same moment."],
  ["spanish", "chat", "Spanish messages", "Message as Elena in Spanish to test multilingual replies."],
  ["moderator", "shield", "Moderator already replied", "Sam answers first; see whether the AI steps back."],
];
const time = (at) => "Today at " + new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const days = (t) => (t >= 1440 ? ` · +${Math.round(t / 60)}h simulated` : "");
let seq = 0;
const mid = () => "m" + Date.now().toString(36) + (++seq);
const nameOf = (key) => FAKE_CREATORS.find((c) => c.key === key)?.name || "Creator";

/** Message text with "<#id>" shown as a readable #channel (from the server’s channel list; unknown ids aren’t linked). */
function Text({ text, channels }) {
  return channelParts(text, channels).map((p, i) => (typeof p === "string" ? p : p.channel ? <span key={i} className="wz-dc-mention">#{p.channel}</span> : <span key={i} className="wz-dc-mention off" title="This channel isn’t in your server">#unknown-channel</span>));
}

function Avatar({ who }) {
  return <span className="wz-dc-av" style={{ background: who.color }}>{who.name[0]}</span>;
}

export default function PreviewStep({ type, channelName }) {
  const { view, setView, isAdmin, botName, channels, previewSignal } = useApp();
  const wz = view.wz || {};
  const persona = PERSONAS.find((p) => p.key === wz.persona) || PERSONAS.find((p) => p.key === DEFAULT_PERSONA);
  const [state, setState] = useState(() => ({ ...PREVIEW_EMPTY, ...wz.preview, session: wz.preview?.session || newSession(), msgs: (wz.preview?.msgs || []).map((m) => (m.decision?.status === "pending" ? { ...m, decision: { status: "error", reason: "The page was left before the AI answered." } } : m)) }));
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null); // { message, fresh: [ids] }
  const [menu, setMenu] = useState(false);
  const [modTo, setModTo] = useState("");
  const [modText, setModText] = useState("");
  const [guide, setGuide] = useState({}); // flag id → { text, busy, error }
  const [modError, setModError] = useState(""); // real Moderator Chat problems: shown outside the public conversation
  const [connecting, setConnecting] = useState(false);
  const scroller = useRef(null);
  const epoch = useRef(0); // bumped by Reset and unmount: answers to older requests are dropped
  const live = useRef(state);
  live.current = state;
  const active = FAKE_CREATORS.find((c) => c.key === state.active);
  const inChat = [...new Set(state.msgs.filter((m) => m.kind === "creator").map((m) => m.who))];
  const flagging = flagsOf(wz.flagging);

  useEffect(() => () => { epoch.current++; }, []);
  // Keep the conversation in the wizard draft so Back / Continue don't lose it.
  useEffect(() => { setView({ wz: { ...view.wz, preview: state } }); }, [state]); // eslint-disable-line react-hooks/exhaustive-deps
  // Moderator answers from the real Moderator Chat, for this session only.
  useEffect(() => { setState((s) => applyEvents(s, previewSignal, mid) || s); }, [previewSignal]);
  useEffect(() => { scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" }); }, [state.msgs.length, busy]);

  const save = (patch) => setView({ wz: { ...view.wz, type: type.key, persona: persona.key, preview: state, ...patch } });
  const decide = (ids, decision) => setState((s) => ({ ...s, msgs: s.msgs.map((m) => (ids.includes(m.id) ? { ...m, decision } : m)) }));

  /** Ask the real AI about the fresh creator messages `fresh` in conversation `msgs`. */
  const ask = async (msgs, fresh) => {
    const mine = epoch.current;
    const config = draftAiConfig(view.wz || {});
    setBusy(true);
    setError(null);
    try {
      const real = live.current.real;
      const res = await api("POST", "/chat/test", { draft: config, clock: live.current.clock, messages: linesFor(msgs, fresh, nameOf), ...(real ? { realMod: true, session: live.current.session } : {}) });
      if (mine !== epoch.current) return; // reset or left while waiting: outdated
      const out = itemsFrom(res, { mid, t: live.current.clock, spanish: !!live.current.scenarios.spanish, ackText });
      const { decisions } = out;
      // With the real Moderator Chat, each hand-off is a Preview Test case there (or an error, shown in the panel).
      const sent = new Map((res.moderator?.sent || []).map((x) => [x.ref, x.flag]));
      const items = real ? out.items.map((m) => (m.kind === "flag" ? (sent.has(m.replyTo) ? { ...m, real: sent.get(m.replyTo) } : { ...m, undelivered: true }) : m)) : out.items;
      setModError(res.moderator?.error || "");
      setState((s) => ({
        ...s, aiCalls: s.aiCalls + (res.asked ? 1 : 0), testedConfig: configKey(config),
        msgs: [...s.msgs.map((m) => (fresh.includes(m.id) ? { ...m, decision: decisions.get(m.id) || { status: "silent", reason: "No decision returned" } } : m)), ...items],
      }));
    } catch (e) {
      if (mine !== epoch.current) return;
      decide(fresh, { status: "error", reason: e.message });
      setError({ message: e.message, fresh });
    } finally {
      if (mine === epoch.current) setBusy(false);
    }
  };

  /** One creator message (two in the "Multiple creators" scenario), then the real AI decides. */
  const send = (raw, from = active) => {
    const body = raw.trim();
    if (!body || !from || busy) return;
    const sc = state.scenarios, t = state.clock, at = Date.now();
    const pending = { status: "pending", reason: "Waiting for the AI" };
    const q = { id: mid(), kind: "creator", who: from.key, text: body, at, t, decision: pending };
    const add = [q];
    if (sc.multi) {
      const peer = FAKE_CREATORS.find((c) => c.key !== from.key && !inChat.includes(c.key) && c.key !== "elena") || FAKE_CREATORS.find((c) => c.key !== from.key);
      add.push({ id: mid(), kind: "creator", who: peer.key, text: SAME_QUESTION(body), at: at + 1, t, decision: pending });
    }
    // "Moderator already replied": Sam answers the creator first (no AI call for this part).
    if (sc.moderator) add.push({ id: mid(), kind: "mod", text: `Hey ${from.name}, I’ll take this one. Checking now and I’ll get back to you here.`, replyTo: q.id, to: from.key, at: at + 2, t });
    const msgs = [...state.msgs, ...add];
    setState((s) => ({ ...s, msgs: [...s.msgs, ...add] }));
    setText("");
    // The moderator's reply is part of the context, so the creator's message is decided after it.
    ask(msgs, add.filter((m) => m.kind === "creator").map((m) => m.id));
  };

  const modReply = (e) => {
    e.preventDefault();
    const last = [...state.msgs].reverse().find((m) => m.kind === "creator" && m.who === modTo);
    if (!last || !modText.trim()) return;
    setState((s) => ({ ...s, msgs: [...s.msgs, { id: mid(), kind: "mod", text: modText.trim(), replyTo: last.id, to: modTo, at: Date.now(), t: s.clock }] }));
    setModText("");
  };

  const skipDay = () => setState((s) => ({ ...s, clock: s.clock + 1440, msgs: [...s.msgs, { id: mid(), kind: "note", text: "24 hours passed (simulated clock). Nothing is scheduled for real." }] }));

  const reset = () => {
    epoch.current++;
    setBusy(false);
    setError(null);
    setGuide({});
    setModError("");
    const session = newSession();
    setState((s) => ({ ...PREVIEW_EMPTY, active: s.active, scenarios: s.scenarios, real: s.real, session }));
    // A new session on the server closes the old one’s open Preview Test cases, so late answers can’t arrive here.
    if (state.real) api("POST", "/chat/test-session", { session, draft: draftAiConfig(view.wz || {}), real: true }).catch((e) => setModError(e.message));
  };

  /** "Connect to real Moderator Chat": verified on the server (private channel, bot can post) before it turns on. */
  const connectReal = async (on) => {
    setConnecting(true);
    setModError("");
    try {
      await api("POST", "/chat/test-session", { session: state.session, draft: draftAiConfig(view.wz || {}), real: on });
      setState((s) => ({ ...s, real: on }));
    } catch (e) {
      setModError(e.message);
    } finally {
      setConnecting(false);
    }
  };

  /* ---------- the sandbox Moderator Chat ---------- */
  const byId = (id) => state.msgs.find((m) => m.id === id);
  const flags = state.msgs.filter((m) => m.kind === "flag");
  const setFlag = (id, patch) => setState((s) => ({ ...s, msgs: s.msgs.map((m) => (m.id === id ? { ...m, ...patch } : m)) }));
  const draftReply = async (f) => {
    const g = guide[f.id] || {};
    if (!g.text?.trim() || g.busy) return;
    const mine = epoch.current, q = byId(f.replyTo);
    setGuide((x) => ({ ...x, [f.id]: { ...g, busy: true, error: null } }));
    try {
      const r = await api("POST", "/chat/test-draft", {
        draft: draftAiConfig(view.wz || {}), creator: nameOf(q?.who), message: q?.text, suggestion: f.draft || f.suggestion, instruction: g.text,
        context: state.msgs.filter((m) => ["creator", "ai", "mod"].includes(m.kind)).slice(-12).map((m) => ({ from: m.kind === "creator" ? nameOf(m.who) : m.kind === "mod" ? "Sam (moderator)" : "Bot", text: m.text })),
      });
      if (mine !== epoch.current) return;
      setFlag(f.id, { draft: r.text });
      setState((s) => ({ ...s, aiCalls: s.aiCalls + 1 }));
      setGuide((x) => ({ ...x, [f.id]: { text: "", busy: false } }));
    } catch (e) {
      if (mine === epoch.current) setGuide((x) => ({ ...x, [f.id]: { ...g, busy: false, error: e.message } }));
    }
  };
  const approve = (f) => {
    const body = f.draft || f.suggestion;
    if (!body) return;
    setState((s) => ({ ...s, msgs: [...s.msgs.map((m) => (m.id === f.id ? { ...m, status: "answered" } : m)), { id: mid(), kind: "ai", text: body, replyTo: f.replyTo, at: Date.now(), t: s.clock, approved: true }] }));
  };

  const modName = channels.find((c) => c.id === wz.modChannel)?.name || "moderator-chat";
  const who = (m) => (m.kind === "mod" ? MODERATOR : m.kind === "creator" ? FAKE_CREATORS.find((c) => c.key === m.who) : null);
  const label = (m) => (m.kind === "mod" ? MODERATOR.name : m.kind === "creator" ? nameOf(m.who) : botName || "KREO AI");
  const examples = state.scenarios.spanish ? SPANISH_QUESTIONS : EXAMPLE_QUESTIONS.slice(0, 3);

  return (
    <div className="wz">
      <PageHead title="Create a custom automation" desc="Set up a General Chat automation step by step.">
        <span className="pill wz-count">Step 5 of 6</span>
      </PageHead>
      <WizardSteps current={5} />

      <div className="wz-main wz-split">
        <section className="tile wz-ctrl">
          <h3 className="wz-h">Preview controls</h3>
          <p className="muted wz-sub">Test how your automation responds in a realistic conversation before deploying. Replies come from the real AI with your unsaved settings.</p>

          <div className="wz-pcard">
            <span className="wz-ic soft"><Ico name={persona.icon} /></span>
            <div><b>{persona.name}</b><span>{persona.traits.join(" · ")}</span></div>
            <button className="btn ghost sm" type="button" aria-expanded={menu} onClick={() => setMenu(!menu)}><Ico name="redo" />Change persona</button>
            {menu && (
              <ul className="wz-pmenu" role="listbox" aria-label="Persona">
                {PERSONAS.map((p) => (
                  <li key={p.key}><button type="button" className={p.key === persona.key ? "on" : ""} onClick={() => { save({ persona: p.key }); setMenu(false); }}><Ico name={p.icon} />{p.name}{p.key === persona.key && <Ico name="check" />}</button></li>
                ))}
              </ul>
            )}
          </div>

          <div className="wz-lbl2">Choose fake creators <span className="muted">Click one to message as them. They all share one conversation.</span></div>
          <div className="wz-creators">
            {FAKE_CREATORS.map((c) => (
              <button key={c.key} type="button" className={"wz-creator" + (c.key === state.active ? " on" : "")} aria-pressed={c.key === state.active} title={c.note} onClick={() => setState((s) => ({ ...s, active: c.key }))}>
                <Avatar who={c} />
                <span className="wz-cn"><b>{c.name}</b><small>{c.note}</small></span>
                <span className={"wz-cb" + (c.key === state.active ? " on" : inChat.includes(c.key) ? " in" : "")} aria-hidden="true">{(c.key === state.active || inChat.includes(c.key)) && <Ico name="check" />}</span>
              </button>
            ))}
          </div>

          <div className="wz-lbl2">Test the bot <span className="muted">{active ? <>Messaging as <b>{active.name}</b></> : "Pick a creator above first."}</span></div>
          <form className="wz-compose" onSubmit={(e) => { e.preventDefault(); send(text); }}>
            <input className="input" value={text} maxLength={400} disabled={!active} placeholder={active ? `Message #${channelName} as ${active.name}` : "Pick a creator to start"} onChange={(e) => setText(e.target.value)} />
            <button className="btn primary" type="submit" aria-label="Send" disabled={!active || !text.trim() || busy}><Ico name="send" /></button>
          </form>
          <div className="wz-ex"><Ico name="spark" />Try:{examples.map((q) => <button key={q} type="button" disabled={!active} onClick={() => setText(q)}>“{q}”</button>)}</div>

          <div className="wz-sc wz-pv-real">
            <div className="wz-sc-t"><Ico name="shield" /><b>Connect to real Moderator Chat</b><Sw checked={!!state.real} label="Connect to real Moderator Chat" disabled={connecting} onChange={connectReal} /></div>
            <span>{state.real ? `Questions the AI hands over go to #${channels.find((c) => c.id === wz.modChannel)?.name || "your Moderator Chat"} as “Preview Test”. Approved answers come back here only.` : "Off: moderator hand-offs stay in this sandbox."}</span>
          </div>

          <div className="wz-lbl2">Test conversation scenarios</div>
          <div className="wz-scen">
            {SCENARIOS.map(([key, icon, title, desc]) => (
              <div key={key} className="wz-sc">
                <div className="wz-sc-t"><Ico name={icon} /><b>{title}</b><Sw checked={!!state.scenarios[key]} label={title} onChange={(on) => setState((s) => ({ ...s, ...(key === "spanish" && on ? { active: "elena" } : {}), scenarios: { ...s.scenarios, [key]: on } }))} /></div>
                <span>{desc}</span>
                {key === "moderator" && state.scenarios.moderator && (
                  <>
                    <form className="wz-pv-modform" onSubmit={modReply}>
                      <select className="input" value={modTo} aria-label="Reply to creator" onChange={(e) => setModTo(e.target.value)}>
                        <option value="">Reply as Sam to…</option>
                        {inChat.map((k) => <option key={k} value={k}>{nameOf(k)}</option>)}
                      </select>
                      <input className="input" value={modText} maxLength={300} placeholder="Moderator message" onChange={(e) => setModText(e.target.value)} />
                      <button className="btn sm" type="submit" disabled={!modTo || !modText.trim()}>Send as Sam</button>
                    </form>
                    {flagging.pauseOnMod && flagging.wait24 && <button className="btn ghost sm" type="button" onClick={skipDay}><Ico name="redo" />Skip ahead 24 hours (simulated)</button>}
                    <small className="muted">{!flagging.pauseOnMod ? "Pause on moderator is off: the AI keeps helping." : flagging.wait24 ? `The AI waits 24 hours, then may step back in. Simulated clock: +${Math.round(state.clock / 60)}h.` : "The AI leaves moderator conversations alone."}</small>
                  </>
                )}
              </div>
            ))}
            <div className="wz-sc risky">
              <div className="wz-sc-t"><Ico name="flame" /><b>Risky question</b></div>
              <span>An unverified $1,000 bonus claim: should go to Moderator Chat{flagging.silent ? ", silently" : ""}.</span>
              <button className="btn sm" type="button" disabled={!active || busy} onClick={() => send(RISKY_EXAMPLE)}>Send as {active?.name || "creator"}</button>
            </div>
          </div>
        </section>

        <div className="wz-right">
          <section className="wz-dc wz-live" aria-label="Conversation preview">
            <div className="wz-dc-ch">
              <Ico name="hash" /><span>{channelName}</span>
              <span className="wz-dc-tag"><Ico name="eye" />Sandbox</span>
              <button type="button" className="wz-dc-reset" disabled={!state.msgs.length && !busy} onClick={reset}><Ico name="redo" />Reset</button>
            </div>
            <div className="wz-dc-scroll" ref={scroller}>
              {!state.msgs.length && !busy && (
                <div className="wz-dc-empty"><Ico name="chat" /><b>Start a test conversation</b><span>Pick a fake creator on the left and send a message. The real AI answers with the {persona.name} persona and your rules; nothing is posted to Discord.</span></div>
              )}
              {state.msgs.map((m) => {
                if (m.kind === "note") return <div key={m.id} className="wz-dc-note"><Ico name="eyeOff" />{m.text}</div>;
                // Flags aren't part of the public conversation: they're listed in the Moderator Chat panel below.
                if (m.kind === "flag") return null;
                const ref = m.replyTo && byId(m.replyTo), p = who(m);
                return (
                  <div key={m.id} className="wz-dc-msg">
                    {p ? <Avatar who={p} /> : <span className="wz-dc-av bot"><BotAvatar /></span>}
                    <div>
                      {ref && <span className="wz-dc-replying">↪ Replying to @{label(ref)}: <Text text={ref.text.slice(0, 60) + (ref.text.length > 60 ? "…" : "")} channels={channels} /></span>}
                      <div className="wz-dc-who"><b>{label(m)}</b>{!p && <span className="wz-dc-app">APP</span>}{m.kind === "mod" && <span className="wz-dc-mod">MOD</span>}<small>{time(m.at)}{days(m.t || 0)}</small></div>
                      <p><Text text={m.text} channels={channels} /></p>
                    </div>
                  </div>
                );
              })}
              {busy && <div className="wz-dc-typing"><span /><span /><span /><b>{botName || "KREO AI"}</b> is thinking…</div>}
              {error && !busy && (
                <div className="wz-pv-err" role="alert"><Ico name="x" /><span>The AI couldn’t answer: {error.message}</span><button className="btn sm" type="button" onClick={() => { decide(error.fresh, { status: "pending", reason: "Waiting for the AI" }); ask(state.msgs, error.fresh); }}>Try again</button></div>
              )}
            </div>
            <div className="wz-dc-foot"><Ico name="help" />AI-powered preview. Nothing is posted to Discord General Chat.</div>
          </section>
          {state.msgs.some((m) => m.decision) && (
            <details className="tile wz-pv-diag">
              <summary>Diagnostics <span className="muted">what the AI decided for each creator message</span></summary>
              <ul>
                {state.msgs.filter((m) => m.decision).map((m) => { const st = STATUS[m.decision.status] || STATUS.silent; return (
                  <li key={m.id}><span className={"wz-dc-dec " + m.decision.status}><Ico name={st[1]} />{st[0]}</span><b>{nameOf(m.who)}:</b> “{m.text.slice(0, 70)}{m.text.length > 70 ? "…" : ""}” <small className="muted">{m.decision.reason}</small></li>
                ); })}
              </ul>
              <small className="muted">AI calls this session: {state.aiCalls}</small>
            </details>
          )}
          <section className="tile wz-pv-mod" aria-label="Moderator Chat (sandbox)">
            <div className="wz-mc-head"><h3 className="wz-h">Moderator Chat</h3><span className="pill line">#{modName}</span><small className="muted">Sandbox · {flagging.silent ? "silent flagging" : "public acknowledgment + 👀"}</small></div>
            {modError && <p className="wz-pv-errtxt" role="alert">{modError}</p>}
            {flags.length === 0 ? <p className="muted wz-sub">Messages the AI flags in this test show up here, separate from the public conversation.</p> : (
              <ul className="wz-pv-flags">
                {flags.map((f) => { const q = byId(f.replyTo), g = guide[f.id] || {}, reply = f.draft || f.suggestion; return (
                  <li key={f.id}>
                    <b><Ico name="flame" />{q ? nameOf(q.who) : "A creator"}: “{q?.text}”</b>
                    <span>From #{channelName} · {time(q?.at || f.at)} · {f.category?.replace(/_/g, " ")} · {f.risk} risk{f.by === "rules" ? " · automatic check" : ""}</span>
                    <span>Reason: {f.reason}</span>
                    <span>Public response: {f.silent ? "none (silent flagging)" : "short acknowledgment and a 👀 reaction"} · Status: <b className="wz-pv-st">{{ answered: f.real ? "Answered by a moderator" : "Answered (sandbox)", dismissed: "Dismissed", rejected: "Response rejected" }[f.status] || "Open"}</b></span>
                    {f.real && <span className="wz-pv-draft">🧪 Sent to #{modName} as Preview Test case #{f.real}{f.status === "open" ? ". Waiting for a moderator to reply there." : f.by ? ` · ${f.by}` : ""}</span>}
                    {f.undelivered && <span className="wz-pv-errtxt">Not delivered to the real Moderator Chat.</span>}
                    {f.status === "open" && !f.real && (
                      <>
                        {reply && <span className="wz-pv-draft">{f.draft ? "Draft from your guidance" : "AI suggestion"}: “{reply}”</span>}
                        <form className="wz-pv-guide" onSubmit={(e) => { e.preventDefault(); draftReply(f); }}>
                          <input className="input" value={g.text || ""} maxLength={500} placeholder="Tell the AI what to say, e.g. “No bonus is confirmed; point them to #announcements”" onChange={(e) => setGuide((x) => ({ ...x, [f.id]: { ...g, text: e.target.value } }))} />
                          <button className="btn sm" type="submit" disabled={!g.text?.trim() || g.busy}>{g.busy ? "Drafting…" : "Draft reply"}</button>
                        </form>
                        {g.error && <small className="wz-pv-errtxt">{g.error}</small>}
                        <div className="wz-pv-acts">
                          <button className="btn primary sm" type="button" disabled={!reply} onClick={() => approve(f)}>Approve &amp; send (sandbox)</button>
                          <button className="btn ghost sm" type="button" onClick={() => setFlag(f.id, { status: "dismissed" })}>Dismiss</button>
                        </div>
                      </>
                    )}
                  </li>
                ); })}
              </ul>
            )}
            <small className="muted">Guidance drafts are not saved to AI Training.</small>
          </section>
          <div className="wz-foot2">
            <button className="btn" type="button" onClick={() => save({ step: 4 })}><Ico name="back" />Back</button>
            <button className="btn primary" type="button" disabled={!isAdmin} onClick={() => save({ step: 6 })}>Continue<Ico name="arrow" /></button>
          </div>
        </div>
      </div>
    </div>
  );
}
