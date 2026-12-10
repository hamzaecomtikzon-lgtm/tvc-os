/*
 * Create a custom automation, page 4 of 6: flagging and the hand-off to moderators.
 * Settings live in the wizard draft (view.wz.flagging) and feed the same resolver as the custom rules (sopRules.js),
 * so a setting never contradicts the effective SOP: where an enabled custom rule already decides something, the
 * setting shows that rule instead. Nothing is flagged, posted or saved from this page.
 */
import { useApp } from "../../context/app.js";
import { Ico, PageHead, Sw } from "../../components/ui.jsx";
import { WizardSteps } from "./WizardSteps.jsx";
import { FLAG_DEFAULTS, activeOverrides, flagsOf } from "./sopRules.js";

export { FLAG_DEFAULTS };

const SETTINGS = [
  { key: "flagRisky", icon: "flame", title: "Flag risky or tricky questions", desc: "Sensitive, suspicious or unverified questions that need a person go to Moderator Chat.", locked: true },
  { key: "negativeFeedback", icon: "chat", title: "Flag negative product feedback", desc: "Product complaints and negative reviews are sent for a moderator to look at." },
  { key: "silent", icon: "eyeOff", title: "Silent flagging", desc: "Flagged messages go privately to Moderator Chat, with no public acknowledgment or emoji reaction.", sop: "ack", ruleOn: true },
  { key: "pauseOnMod", icon: "shield", title: "Pause when a moderator replies", desc: "The AI stays quiet in that creator’s conversation and keeps helping everyone else.", sop: "moderators", ruleOn: false },
  { key: "wait24", icon: "calendar", title: "Wait 24 hours before reassessing", desc: "Moderators get 24 hours. The AI then reassesses only if it’s still unresolved, and still respects required approvals.", sop: "wait24", ruleOn: false, needs: "pauseOnMod" },
];

export default function FlaggingStep({ type }) {
  const { view, setView, channels, isAdmin } = useApp();
  const wz = view.wz || {};
  const f = flagsOf(wz.flagging);
  const mod = channels.find((c) => c.id === wz.modChannel && c.id !== wz.channel);
  // Only the user's own enabled rules count here (the settings themselves are the other source).
  const byRule = activeOverrides(wz.rules);
  const pausing = byRule.get("moderators") ? false : f.pauseOnMod;
  const save = (patch) => setView({ wz: { ...wz, type: type.key, flagging: { ...FLAG_DEFAULTS, ...wz.flagging, ...patch.flagging }, ...(patch.step ? { step: patch.step } : {}), ...(patch.returnTo ? { returnTo: patch.returnTo } : {}) } });
  const set = (key, on) => save({ flagging: { [key]: on, ...(key === "pauseOnMod" && !on ? { wait24: false } : {}) } });

  return (
    <div className="wz">
      <PageHead title="Create a custom automation" desc="Set up a General Chat automation step by step.">
        <span className="pill wz-count">Step 4 of 6</span>
      </PageHead>
      <WizardSteps current={4} />

      <section className="tile wz-flagpage">
        <h3 className="wz-h">Flagging &amp; moderator handoff</h3>
        <p className="muted wz-sub">Decide what goes to your moderators and how the AI behaves around them.</p>
        <ul className="wz-flags">
          {SETTINGS.map((s) => {
            const rule = s.sop && byRule.get(s.sop);
            const off = s.needs && !pausing && !rule;
            const checked = rule ? s.ruleOn : !!f[s.key] && !off;
            return (
              <li key={s.key} className={off ? "dim" : ""}>
                <span className="wz-ic soft"><Ico name={s.icon} /></span>
                <div>
                  <b>{s.title}{s.locked && <span className="wz-req"><Ico name="lock" />Required</span>}</b>
                  <span>{s.desc}</span>
                  {rule && <span className="wz-flag-rule">Set by your custom rule “{rule.text}” · <button type="button" className="wz-link" onClick={() => save({ step: 3, returnTo: 4 })}>Review in Persona &amp; Rules</button></span>}
                </div>
                <Sw checked={checked} disabled={s.locked || off || !!rule || !isAdmin} label={s.title + (s.locked ? " (required, always on)" : rule ? " (set by a custom rule)" : "")} onChange={(on) => set(s.key, on)} />
              </li>
            );
          })}
        </ul>
        <div className="wz-modch-line">
          <Ico name="lock" />
          <span>Flags go to <b>{mod ? "#" + mod.name : "your Moderator Chat"}</b>, chosen in the Channel step.</span>
          <button type="button" className="wz-link" onClick={() => save({ step: 2, returnTo: 4 })}>Change channel</button>
        </div>
      </section>

      <div className="wz-foot3">
        <button className="btn" type="button" onClick={() => save({ step: 3 })}><Ico name="back" />Back</button>
        <button className="btn primary" type="button" disabled={!mod || !isAdmin} title={mod ? "" : "Choose a Moderator Chat channel in the Channel step first"} onClick={() => save({ step: 5 })}>Continue to Preview<Ico name="arrow" /></button>
      </div>
    </div>
  );
}
