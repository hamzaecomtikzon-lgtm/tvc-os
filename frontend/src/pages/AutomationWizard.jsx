/*
 * Create a custom automation, step by step. Page 1 of 6: pick the automation type.
 * Only General Chat has a setup journey for now; the later steps are built and reviewed one at a time.
 * The choice is kept in the app's view state (view.wz) so the next page can pick it up.
 */
import { useState } from "react";
import { useApp } from "../context/app.js";
import { Ico, PageHead } from "../components/ui.jsx";

export const WIZARD_STEPS = ["Automation type", "Channel", "Persona & Rules", "Preview", "Flagging", "Deploy"];

const TYPES = [
  { key: "general_chat", icon: "chat", title: "General Chat", desc: "An AI community manager that answers creators in your general chat.", ready: true },
  { key: "onboarding", icon: "wave", title: "Creator Onboarding", desc: "Welcome new creators and walk them through their first steps." },
  { key: "content_alerts", icon: "bell", title: "Content Alerts", desc: "Post alerts when creators publish new content." },
  { key: "leaderboard", icon: "trophy", title: "Leaderboard Update", desc: "Share a regular leaderboard of your top creators." },
  { key: "sample_followup", icon: "send", title: "Sample Follow-up", desc: "Remind creators to post after they receive a sample." },
];

const DOES = [
  ["chat", "Answers creator questions when it’s useful."],
  ["eyeOff", "Stays silent when joining in isn’t needed."],
  ["book", "Follows a predefined SOP for your community."],
  ["users", "Supports different personas and your own custom rules."],
  ["play", "Lets you test it with several fake creators before going live."],
  ["shield", "Respects your human moderators and never talks over them."],
  ["flame", "Flags risky or tricky questions for a moderator."],
  ["spark", "Learns from moderator feedback once it’s approved."],
];

const HOW = [
  ["hash", "Choose channels", "Pick where the AI listens and replies, and where flagged messages go."],
  ["users", "Pick a persona", "Set its personality and tone, and add your community’s own rules."],
  ["play", "Test with fake creators", "Try realistic conversations and check its answers before deploying."],
];

export default function AutomationWizard() {
  const { view, setView, go, isAdmin } = useApp();
  const [type, setType] = useState(view.wz?.type || "general_chat");
  const chosen = TYPES.find((t) => t.key === type);

  const next = () => {
    if (!chosen?.ready) return;
    // Page 2 (Channel) is not built yet: the choice is saved for it.
    setView({ wz: { ...view.wz, type, step: 2 } });
  };

  return (
    <div className="wz">
      <PageHead title="Create a custom automation" desc="Set up your community automation step by step.">
        <button className="btn ghost" type="button" disabled={!isAdmin} onClick={() => go("automation-builder", { cb: null })}><Ico name="edit" />Describe it in your own words instead</button>
      </PageHead>

      <ol className="wz-steps" aria-label="Setup progress">
        {WIZARD_STEPS.map((s, i) => (
          <li key={s} className={i === 0 ? "cur" : ""} aria-current={i === 0 ? "step" : undefined}>
            <span className="sn">{i + 1}</span><span className="sl">{s}</span>
          </li>
        ))}
      </ol>

      <div className="wz-main">
        <section className="tile">
          <div className="sec-t">Choose automation type</div>
          <div className="wz-types" role="radiogroup" aria-label="Automation type">
            {TYPES.map((t) => (
              <button key={t.key} type="button" role="radio" aria-checked={type === t.key} className={"wz-type" + (type === t.key ? " on" : "")} onClick={() => setType(t.key)}>
                <span className="wz-ic"><Ico name={t.icon} /></span>
                <span className="wz-tx"><b>{t.title}</b><span>{t.desc}</span>{!t.ready && <small>Coming soon</small>}</span>
                <span className="wz-radio" aria-hidden="true">{type === t.key && <Ico name="check" />}</span>
              </button>
            ))}
          </div>
        </section>

        <section className="tile">
          <div className="sec-t">What this automation will do</div>
          {chosen?.ready ? (
            <ul className="wz-does">
              {DOES.map(([icon, text]) => <li key={text}><Ico name={icon} /><span>{text}</span></li>)}
            </ul>
          ) : (
            <p className="muted">{chosen?.title} will get its own step-by-step setup soon. For now you can set it up from the Automations page, or describe it in your own words.</p>
          )}
        </section>
      </div>

      <div className="sec-t" style={{ marginTop: 22 }}>How this setup works</div>
      <div className="wz-how">
        {HOW.map(([icon, title, text], i) => (
          <div key={title} className="tile">
            <span className="wz-ic"><Ico name={icon} /></span>
            <b>{i + 1}. {title}</b>
            <p className="muted">{text}</p>
          </div>
        ))}
      </div>

      <div className="wz-foot">
        <button className="btn" type="button" onClick={() => go("automations")}>Cancel</button>
        <button className="btn primary" type="button" disabled={!chosen?.ready || !isAdmin} onClick={next}>Continue<Ico name="arrow" /></button>
      </div>
    </div>
  );
}
