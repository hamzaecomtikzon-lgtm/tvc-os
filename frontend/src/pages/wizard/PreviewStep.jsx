/*
 * Create a custom automation, page 4 of 6: an interactive preview with fake creators.
 * Replies are simulated (previewSim.js), never sent to Discord, and the whole conversation lives in the wizard
 * draft (view.wz.preview) so it survives Back / Continue.
 */
import { useEffect, useRef, useState } from "react";
import { useApp } from "../../context/app.js";
import { BotAvatar, Ico, PageHead, Sw } from "../../components/ui.jsx";
import { WizardSteps } from "./WizardSteps.jsx";
import { DEFAULT_PERSONA, PERSONAS } from "./personaConfig.js";
import { activeOverrides, ackText } from "./sopRules.js";
import { EXAMPLE_QUESTIONS, FAKE_CREATORS, MODERATOR, RISKY_EXAMPLE, getPreviewReply } from "./previewSim.js";

const SCENARIOS = [
  ["multi", "users", "Multiple creators", "Another creator asks the same thing; one shared answer."],
  ["spanish", "chat", "Spanish messages", "Replies in Spanish to test multilingual chat."],
  ["moderator", "shield", "Moderator already replied", "A mod answers first; the AI stays quiet."],
];
const EMPTY = { active: "", msgs: [], scenarios: {} };
const time = (at) => "Today at " + new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
let seq = 0;
const mid = () => "m" + Date.now().toString(36) + (++seq);

function Avatar({ who }) {
  return <span className="wz-dc-av" style={{ background: who.color }}>{who.name[0]}</span>;
}

export default function PreviewStep({ type, channelName }) {
  const { view, setView, isAdmin, botName } = useApp();
  const wz = view.wz || {};
  const persona = PERSONAS.find((p) => p.key === wz.persona) || PERSONAS.find((p) => p.key === DEFAULT_PERSONA);
  const [state, setState] = useState(() => ({ ...EMPTY, ...wz.preview }));
  const [text, setText] = useState("");
  const [typing, setTyping] = useState(false);
  const [menu, setMenu] = useState(false);
  const scroller = useRef(null);
  const alive = useRef(true);
  const active = FAKE_CREATORS.find((c) => c.key === state.active);
  const inChat = new Set(state.msgs.filter((m) => m.kind === "creator").map((m) => m.who));

  useEffect(() => () => { alive.current = false; }, []);
  // Keep the conversation in the wizard draft so Back / Continue don't lose it.
  useEffect(() => { setView({ wz: { ...view.wz, preview: state } }); }, [state]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" }); }, [state.msgs.length, typing]);

  const push = (...msgs) => setState((s) => ({ ...s, msgs: [...s.msgs, ...msgs] }));
  const save = (patch) => setView({ wz: { ...view.wz, type: type.key, persona: persona.key, preview: state, ...patch } });

  /** One creator message, then what the (simulated) community manager does with it. */
  const send = async (raw, from = active) => {
    const body = raw.trim();
    if (!body || !from || typing) return;
    const q = { id: mid(), kind: "creator", who: from.key, text: body, at: Date.now() };
    push(q);
    setText("");
    const sc = state.scenarios;
    if (sc.moderator) {
      push({ id: mid(), kind: "mod", text: `Hey ${from.name}, I’ll take this one — checking now and I’ll get back to you here.`, replyTo: q.id, at: Date.now() + 1 },
        { id: mid(), kind: "note", text: "The AI stayed quiet: a moderator is already helping.", at: Date.now() + 2 });
      return;
    }
    let other = null;
    if (sc.multi) {
      const peer = FAKE_CREATORS.find((c) => c.key !== from.key && c.key !== "elena") || FAKE_CREATORS[0];
      other = { id: mid(), kind: "creator", who: peer.key, text: "Same question here! 🙏", at: Date.now() + 1 };
      push(other);
    }
    setTyping(true);
    const out = await getPreviewReply({ text: body, persona: persona.key, rules: wz.rules || [], spanish: !!sc.spanish, shared: !!other });
    if (!alive.current) return;
    setTyping(false);
    if (out.flag) {
      // Draft overrides apply here: by default the SOP posts a short public acknowledgment; a custom rule can make it silent.
      const silent = activeOverrides(wz.rules).has("ack");
      push({ id: mid(), kind: "flag", reason: out.flag.reason, replyTo: q.id, silent, at: Date.now() });
      if (!silent) push({ id: mid(), kind: "ai", text: ackText(!!sc.spanish), replyTo: q.id, at: Date.now() + 1 });
    }
    else if (out.quiet) push({ id: mid(), kind: "note", text: out.quiet, at: Date.now() });
    else push({ id: mid(), kind: "ai", text: out.reply, replyTo: other ? null : q.id, shared: !!other, at: Date.now() });
  };

  const byId = (id) => state.msgs.find((m) => m.id === id);
  const nameOf = (m) => (m.kind === "mod" ? MODERATOR.name : FAKE_CREATORS.find((c) => c.key === m.who)?.name || "Creator");

  return (
    <div className="wz">
      <PageHead title="Create a custom automation" desc="Set up a General Chat automation step by step.">
        <span className="pill wz-count">Step 4 of 6</span>
      </PageHead>
      <WizardSteps current={4} />

      <div className="wz-main wz-split">
        <section className="tile wz-ctrl">
          <h3 className="wz-h">Preview controls</h3>
          <p className="muted wz-sub">Test how your automation responds in a realistic conversation before deploying.</p>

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
                <span className={"wz-cb" + (c.key === state.active ? " on" : inChat.has(c.key) ? " in" : "")} aria-hidden="true">{(c.key === state.active || inChat.has(c.key)) && <Ico name="check" />}</span>
              </button>
            ))}
          </div>

          <div className="wz-lbl2">Test the bot tone <span className="muted">{active ? <>Messaging as <b>{active.name}</b></> : "Pick a creator above first."}</span></div>
          <form className="wz-compose" onSubmit={(e) => { e.preventDefault(); send(text); }}>
            <input className="input" value={text} maxLength={400} disabled={!active} placeholder={active ? `Message #${channelName} as ${active.name}` : "Pick a creator to start"} onChange={(e) => setText(e.target.value)} />
            <button className="btn primary" type="submit" aria-label="Send" disabled={!active || !text.trim() || typing}><Ico name="send" /></button>
          </form>
          <div className="wz-ex"><Ico name="spark" />Try:{EXAMPLE_QUESTIONS.slice(0, 3).map((q) => <button key={q} type="button" disabled={!active} onClick={() => setText(q)}>“{q}”</button>)}</div>

          <div className="wz-lbl2">Test conversation scenarios</div>
          <div className="wz-scen">
            {SCENARIOS.map(([key, icon, title, desc]) => (
              <div key={key} className="wz-sc">
                <div className="wz-sc-t"><Ico name={icon} /><b>{title}</b><Sw checked={!!state.scenarios[key]} label={title} onChange={(on) => setState((s) => ({ ...s, scenarios: { ...s.scenarios, [key]: on } }))} /></div>
                <span>{desc}</span>
              </div>
            ))}
            <div className="wz-sc risky">
              <div className="wz-sc-t"><Ico name="flame" /><b>Risky question</b></div>
              <span>An unverified bonus claim: flagged privately, no public reply.</span>
              <button className="btn sm" type="button" disabled={!active || typing} onClick={() => send(RISKY_EXAMPLE)}>Send as {active?.name || "creator"}</button>
            </div>
          </div>
        </section>

        <div className="wz-right">
          <section className="wz-dc wz-live" aria-label="Conversation preview">
            <div className="wz-dc-ch">
              <Ico name="hash" /><span>{channelName}</span>
              <span className="wz-dc-tag"><Ico name="eye" />Preview only</span>
              <button type="button" className="wz-dc-reset" disabled={!state.msgs.length || typing} onClick={() => setState((s) => ({ ...s, msgs: [] }))}><Ico name="redo" />Reset</button>
            </div>
            <div className="wz-dc-scroll" ref={scroller}>
              {!state.msgs.length && !typing && (
                <div className="wz-dc-empty"><Ico name="chat" /><b>Start a test conversation</b><span>Pick a fake creator on the left and send a message. Replies are simulated samples for the {persona.name} persona; nothing is posted to Discord.</span></div>
              )}
              {state.msgs.map((m) => {
                const ref = m.replyTo && byId(m.replyTo);
                if (m.kind === "note") return <div key={m.id} className="wz-dc-note"><Ico name="eyeOff" />{m.text}</div>;
                if (m.kind === "flag") return (
                  <div key={m.id} className="wz-flag wz-flag-live">
                    <span className="wz-dc-tag">Private · Moderator Chat only</span>
                    <b><Ico name="flame" />Flagged for moderator review</b>
                    <span>Message from {ref ? nameOf(ref) : "a creator"}: “{ref?.text}”</span>
                    <span>Reason: {m.reason}</span>
                    <span>Public AI response: {m.silent === false ? "a short acknowledgment only (SOP)" : m.silent ? "none · your custom rule overrides the SOP acknowledgment" : "none"}</span>
                  </div>
                );
                const who = m.kind === "ai" ? null : m.kind === "mod" ? MODERATOR : FAKE_CREATORS.find((c) => c.key === m.who);
                return (
                  <div key={m.id} className="wz-dc-msg">
                    {who ? <Avatar who={who} /> : <span className="wz-dc-av bot"><BotAvatar /></span>}
                    <div>
                      {ref && <span className="wz-dc-replying">↪ Replying to @{nameOf(ref)}: {ref.text.slice(0, 60)}{ref.text.length > 60 ? "…" : ""}</span>}
                      <div className="wz-dc-who"><b>{who ? who.name : botName || "KREO AI"}</b>{!who && <span className="wz-dc-app">APP</span>}{m.kind === "mod" && <span className="wz-dc-mod">MOD</span>}<small>{time(m.at)}</small>{m.kind === "ai" && <small className="wz-dc-sim">simulated</small>}</div>
                      <p>{m.text}</p>
                    </div>
                  </div>
                );
              })}
              {typing && <div className="wz-dc-typing"><span /><span /><span /><b>{botName || "KREO AI"}</b> is typing…</div>}
            </div>
            <div className="wz-dc-foot"><Ico name="help" />Sample replies for the selected persona, not live AI. The real AI will be connected here later.</div>
          </section>
          <div className="wz-foot2">
            <button className="btn" type="button" onClick={() => save({ step: 3 })}><Ico name="back" />Back</button>
            <button className="btn primary" type="button" disabled={!isAdmin} onClick={() => save({ step: 5 })}>Continue<Ico name="arrow" /></button>
          </div>
        </div>
      </div>
    </div>
  );
}
