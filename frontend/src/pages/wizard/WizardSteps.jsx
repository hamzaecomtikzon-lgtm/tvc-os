/* The six-step progress indicator shared by every page of "Create a custom automation". */
import { Ico } from "../../components/ui.jsx";

export const WIZARD_STEPS = ["Automation type", "Channel", "Persona & Rules", "Preview", "Flagging", "Deploy"];

/** `current` is 1-based. Earlier steps show as done. */
export function WizardSteps({ current }) {
  return (
    <ol className="wz-steps" aria-label="Setup progress">
      {WIZARD_STEPS.map((s, i) => {
        const n = i + 1, state = n < current ? "done" : n === current ? "cur" : "";
        return (
          <li key={s} className={state} aria-current={n === current ? "step" : undefined}>
            <span className="sn">{n < current ? <Ico name="check" /> : n}</span><span className="sl">{s}</span>
          </li>
        );
      })}
    </ol>
  );
}
