/*
 * Create a custom automation, page 3 of 6: persona, the fixed SOP and custom rules.
 * Everything here is wizard draft state (view.wz): nothing is saved to the server or to AI Training yet.
 * The tone preview uses predefined sample replies, not live AI output (the interactive preview is page 4).
 */
import { useEffect, useRef, useState } from "react";
import { useApp } from "../../context/app.js";
import { BotAvatar, Ico, PageHead, Sw } from "../../components/ui.jsx";
import { WizardSteps } from "./WizardSteps.jsx";
import { DEFAULT_PERSONA, PERSONAS, RULE_EXAMPLES, RULE_PREVIEW, SAMPLE_QUESTION, SOP } from "./personaConfig.js";
import { checkRule, invalidRule, resolveDraft, useSop } from "./sopRules.js";
import { BRAND } from "../../lib/brand.js";

const norm = (t) => t.trim().replace(/\s+/g, " ").toLowerCase();
let ruleSeq = 0;
const newId = () => "r" + Date.now().toString(36) + (++ruleSeq);

function RuleEditor({ initial = "", onSave, onCancel, taken, label }) {
  const [text, setText] = useState(initial);
  const clean = text.trim().replace(/\s+/g, " ");
  const dup = !!clean && taken(clean);
  const bad = clean ? invalidRule(clean) : "";
  const blocked = !clean || dup || !!bad;
  return (
    <div className="wz-rule-edit">
      <textarea className="input" rows={2} autoFocus maxLength={500} value={text} placeholder={`For example: “${RULE_EXAMPLES[0]}”`} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !blocked) { e.preventDefault(); onSave(clean); } if (e.key === "Escape") onCancel(); }} />
      {dup && <small className="wz-err">You already have this rule.</small>}
      {!dup && bad && <small className="wz-err">{bad}</small>}
      <div className="wz-rule-btns">
        <button className="btn primary sm" type="button" disabled={blocked} onClick={() => onSave(clean)}>{label}</button>
        <button className="btn sm" type="button" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

function Msg({ avatar, name, app, time, children }) {
  return (
    <div className="wz-dc-msg">
      <span className={"wz-dc-av" + (app ? " bot" : "")}>{avatar}</span>
      <div><div className="wz-dc-who"><b>{name}</b>{app && <span className="wz-dc-app">APP</span>}<small>{time}</small></div>{children}</div>
    </div>
  );
}

export default function PersonaStep({ type, channelName }) {
  const { view, setView, isAdmin, botName } = useApp();
  const wz = view.wz || {};
  const persona = PERSONAS.find((p) => p.key === wz.persona) || PERSONAS.find((p) => p.key === DEFAULT_PERSONA);
  const rules = wz.rules || [];
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState(null);
  const [sopOpen, setSopOpen] = useState(false);

  const save = (patch) => setView({ wz: { ...wz, type: type.key, persona: persona.key, rules, ...patch } });
  const setRules = (next) => save({ rules: next });
  const taken = (text, except) => rules.some((r) => r.id !== except && norm(r.text) === norm(text));
  const ruleHit = rules.find((r) => r.on && RULE_PREVIEW.matches.test(r.text));

  // Every new or edited rule is checked once against the SOP and the other rules (by meaning, read-only).
  const latest = useRef(wz);
  latest.current = wz;
  const inFlight = useRef(new Set());
  useEffect(() => {
    for (const r of rules) {
      const key = r.id + "|" + r.text;
      if (r.check || inFlight.current.has(key)) continue;
      inFlight.current.add(key);
      checkRule(r, rules).then((check) => {
        inFlight.current.delete(key);
        const cur = latest.current;
        if (!(cur.rules || []).some((x) => x.id === r.id && x.text === r.text)) return; // edited or deleted meanwhile
        setView({ wz: { ...cur, rules: cur.rules.map((x) => (x.id === r.id && x.text === r.text ? { ...x, check } : x)) } });
      });
    }
  }, [rules, setView]);
  const sop = useSop();
  const { overrides, skipped, pending } = resolveDraft(rules, wz.flagging);
  const textOf = (id) => sop.items.find((i) => i.id === id)?.text || id;
  const ruleText = (id) => rules.find((x) => x.id === id)?.text || "another rule";
  const setRule = (id, patch) => setRules(rules.map((x) => (x.id === id ? { ...x, ...patch } : x)));
  // Editing a rule re-checks it, and the rules whose check pointed at it (their conflict or duplicate may be gone).
  const editRule = (id, text) => setRules(rules.map((x) => (x.id === id ? { ...x, text, check: undefined }
    : [...(x.check?.conflicts || []), ...(x.check?.duplicates || [])].some((d) => d.id === id) ? { ...x, check: undefined } : x)));
  const pendingFor = (id) => pending.filter((c) => c.a === id || c.b === id).filter((c, i, all) => c.kind === "training" || all.findIndex((o) => o.kind === "rule" && [o.a, o.b].sort().join() === [c.a, c.b].sort().join()) === i);
  const checking = rules.some((r) => r.on && !r.check);
  const SKIP = { refused: "Not used: it conflicts with a required SOP instruction, which can’t be overridden.", duplicate: "Not sent to the AI twice: an earlier rule already says this.", sop: "Already covered by the SOP, so it isn’t sent separately.", training: "Already in your AI Training, so it isn’t sent separately." };

  return (
    <div className="wz">
      <PageHead title="Create a custom automation" desc="Set up a General Chat automation step by step.">
        <span className="pill wz-count">Step 3 of 6</span>
      </PageHead>
      <WizardSteps current={3} />

      <div className="wz-main wz-main-wide">
        <div className="wz-left wz-stack">
          <section className="tile">
            <h3 className="wz-h">Choose a personality</h3>
            <p className="muted wz-sub">Pick how your AI community manager talks. You can change it later.</p>
            <div className="wz-personas" role="radiogroup" aria-label="Persona">
              {PERSONAS.map((p) => (
                <button key={p.key} type="button" role="radio" aria-checked={p.key === persona.key} className={"wz-type" + (p.key === persona.key ? " on" : "")} onClick={() => save({ persona: p.key })}>
                  <span className="wz-top">
                    <span className="wz-ic"><Ico name={p.icon} /></span>
                    <span className="wz-radio" aria-hidden="true" style={{ marginLeft: "auto" }}>{p.key === persona.key && <Ico name="check" />}</span>
                  </span>
                  <b>{p.name}</b>
                  <span className="wz-d">{p.desc}</span>
                </button>
              ))}
            </div>
          </section>

          <section className="tile">
            <div className="wz-sop-head">
              <span className="wz-ic soft"><Ico name="lock" /></span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <h3 className="wz-h">Fixed SOP <span className="pill line wz-ro"><Ico name="lock" />Predefined · read-only</span></h3>
                <p className="muted wz-sub" style={{ marginBottom: 0 }}>{SOP.summary}</p>
              </div>
            </div>
            <button className="btn sm" type="button" aria-expanded={sopOpen} onClick={() => setSopOpen(!sopOpen)} style={{ marginTop: 12 }}><Ico name={sopOpen ? "eyeOff" : "eye"} />{sopOpen ? "Hide SOP" : "View SOP"}</button>
            {sopOpen && (
              <div className="wz-sop" aria-label="SOP overview (read-only)">
                <div className="wz-sop-t"><b>{SOP.title}</b><span className="muted">Version {sop.version}{sop.offline ? " · offline copy" : ""}</span></div>
                <ol>{sop.summaries.map((g) => {
                  const by = [...new Map(g.items.map((id) => overrides.get(id)).filter(Boolean).map((x) => [x.text, x])).values()];
                  const fixed = g.items.every((id) => sop.items.find((i) => i.id === id)?.kind === "mandatory");
                  return <li key={g.id} className={by.length ? "over" : ""}><span><b>{g.title}.</b> {g.text}</span>{fixed && <span className="wz-req"><Ico name="lock" />Always applies</span>}{by.length > 0 && <span className="wz-over" title={by.map((x) => x.text).join("\n")}>{by.every((x) => x.source === "flagging") ? "Adjusted on the Flagging step" : "Adjusted by your rules"}</span>}</li>;
                })}</ol>
                <p className="muted"><Ico name="lock" />Managed by {BRAND}. It can’t be edited or removed. A custom rule can take priority over a customizable instruction for your workspace only; required safety, privacy and permission instructions always apply.</p>
              </div>
            )}
          </section>

          <section className="tile">
            <div className="wz-rules-head">
              <div>
                <h3 className="wz-h">Custom rules</h3>
                <p className="muted wz-sub" style={{ marginBottom: 0 }}>Add your own rules to customize how the AI behaves in your community. They work alongside the predefined SOP, and take priority where they conflict with a customizable instruction.</p>
              </div>
              {!adding && <button className="btn primary" type="button" onClick={() => { setAdding(true); setEditing(null); }}><Ico name="plus" />Add rule</button>}
            </div>

            {adding && <RuleEditor label="Add rule" taken={(t) => taken(t)} onCancel={() => setAdding(false)} onSave={(text) => { setRules([...rules, { id: newId(), text, on: true }]); setAdding(false); }} />}

            {rules.length > 0 && (
              <ul className="wz-rules">
                {rules.map((r) => (
                  <li key={r.id} className={r.on ? "" : "off"}>
                    {editing === r.id ? (
                      <RuleEditor initial={r.text} label="Save" taken={(t) => taken(t, r.id)} onCancel={() => setEditing(null)} onSave={(text) => { editRule(r.id, text); setEditing(null); }} />
                    ) : (
                      <>
                        <span className="wz-rule-t">
                          {r.text}{!r.on && <small> · off</small>}
                          {[...overrides].some(([, x]) => x.id === r.id) && <span className="wz-over" title={"Takes priority over: " + [...overrides].filter(([, x]) => x.id === r.id).map(([id]) => textOf(id)).join(" · ")}>Overrides SOP</span>}
                          {!r.check && <small className="muted"> · checking against the SOP…</small>}
                          {r.on && skipped.has(r.id) && <small className={"wz-rule-note" + (skipped.get(r.id) === "refused" ? " warn" : "")}>{SKIP[skipped.get(r.id)]}</small>}
                          {r.on && !skipped.has(r.id) && r.check?.blocked?.length > 0 && <small className="wz-rule-note warn">Refused for: {r.check.blocked.map((b) => textOf(b.id)).join(" · ")}. Mandatory instructions can’t be overridden; the rest of the rule applies.</small>}
                          {r.on && pendingFor(r.id).map((c) => c.kind === "rule" ? (
                            <small key={"c" + c.a + c.b} className="wz-rule-note warn">Conflicts with “{ruleText(c.a === r.id ? c.b : c.a)}”. Which one should apply?{" "}
                              <button type="button" className="btn ghost sm" onClick={() => setRule(c.a === r.id ? c.b : c.a, { on: false })}>Keep this rule</button>
                              <button type="button" className="btn ghost sm" onClick={() => setRule(r.id, { on: false })}>Keep the other</button>
                            </small>
                          ) : (
                            <small key={"t" + c.t.id} className="wz-rule-note warn">Conflicts with your AI Training “{c.t.title || "instruction"}”.{" "}
                              <button type="button" className="btn ghost sm" onClick={() => setRule(r.id, { keepOverTraining: [...(r.keepOverTraining || []), c.t.id] })}>Keep this rule</button>
                              <button type="button" className="btn ghost sm" onClick={() => setRule(r.id, { on: false })}>Turn this rule off</button>
                            </small>
                          ))}
                        </span>
                        <Sw checked={r.on} label={r.on ? "Turn this rule off" : "Turn this rule on"} onChange={(on) => setRules(rules.map((x) => (x.id === r.id ? { ...x, on } : x)))} />
                        <button className="btn ghost sm" type="button" aria-label="Edit rule" onClick={() => { setEditing(r.id); setAdding(false); }}><Ico name="edit" /></button>
                        <button className="btn ghost sm" type="button" aria-label="Delete rule" onClick={() => setRules(rules.filter((x) => x.id !== r.id))}><Ico name="x" /></button>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            )}

            <div className="wz-examples">
              <span className="muted">Ideas{rules.length ? "" : " (none are active until you add them)"}:</span>
              {RULE_EXAMPLES.filter((ex) => !taken(ex)).map((ex) => (
                <button key={ex} type="button" className="chip" onClick={() => setRules([...rules, { id: newId(), text: ex, on: true }])}><Ico name="plus" />{ex}</button>
              ))}
            </div>
          </section>
        </div>

        <aside className="wz-side wz-stack">
          <section className="tile">
            <h3 className="wz-h">Tone preview</h3>
            <p className="muted wz-sub">See how your AI community manager will communicate using the selected persona.</p>
            <div className="wz-persona-sel">
              <span className="wz-ic on"><Ico name={persona.icon} /></span>
              <div><b>{persona.name}</b><span>{persona.traits.join(" · ")}</span></div>
            </div>
            <div className="wz-dc">
              <div className="wz-dc-ch"><Ico name="hash" />{channelName || "general-chat"}<span className="wz-dc-tag">Preview only</span></div>
              <Msg avatar={SAMPLE_QUESTION.initial} name={SAMPLE_QUESTION.author} time="Today at 2:14 PM"><p>{SAMPLE_QUESTION.text}</p></Msg>
              <Msg avatar={<BotAvatar />} name={botName || `${BRAND} AI`} app time="Today at 2:15 PM">
                <div className="wz-dc-reply"><span className="wz-dc-replying">Replying to @{SAMPLE_QUESTION.author.split(" ")[0]}</span><p>{persona.sample}</p></div>
              </Msg>
            </div>
            <p className="muted wz-small"><Ico name="help" />Sample response written for this persona, not generated live. You’ll chat with the real AI in the next step.</p>
          </section>

          <section className="tile">
            <h3 className="wz-h">Custom rule preview</h3>
            <p className="muted wz-sub">{ruleHit ? <>Illustrates your rule: <b>“{ruleHit.text}”</b></> : <>Example of how a rule like <b>“{RULE_PREVIEW.rule}”</b> changes what the AI does.</>}</p>
            <div className="wz-dc">
              <Msg avatar={RULE_PREVIEW.initial} name={RULE_PREVIEW.author} time="Today at 3:02 PM"><p>{RULE_PREVIEW.message}</p></Msg>
              <div className="wz-flag">
                <span className="wz-dc-tag">Preview annotation</span>
                <b><Ico name="flame" />{RULE_PREVIEW.outcome}</b>
                <span>Reason: {RULE_PREVIEW.reason}</span>
                <span>Public AI response: {RULE_PREVIEW.reply}</span>
              </div>
            </div>
            <p className="muted wz-small"><Ico name="help" />Illustration only. Rules aren’t evaluated by the AI on this page, and nothing is sent to Discord.</p>
          </section>

          <div className="tile wz-acts">
            <button className="btn primary" type="button" disabled={!isAdmin || pending.length > 0 || checking} title={pending.length ? "Settle the rule conflicts first" : checking ? "Checking your rules…" : ""} onClick={() => save({ step: 4, sop: sop.version })}>Continue<Ico name="arrow" /></button>
            <button className="btn" type="button" onClick={() => save({ step: 2 })}><Ico name="back" />Back</button>
            {pending.length > 0 && <p className="muted wz-hint">Some rules conflict. Choose which one applies to continue.</p>}
          </div>
        </aside>
      </div>
    </div>
  );
}
