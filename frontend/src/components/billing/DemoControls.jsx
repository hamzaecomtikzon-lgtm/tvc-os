/*
 * DEMO testing controls: move the simulated clock and simulate provider events. Each control shows
 * whether it's available right now (from the server's eligibility map), what it will do, asks for
 * confirmation, shows progress and reports the result. The server re-checks every action.
 */
import { useState } from "react";
import { Dialog, Ico } from "../ui.jsx";
import { cycleText, day, money } from "./common.jsx";

function describe(key, d) {
  const s = d.subscription;
  const up = d.upcoming;
  const m = d.methods.find((x) => x.isDefault);
  switch (key) {
    case "advancePeriod":
      if (!s) return "Moves the simulated clock to the end of the current period.";
      if (s.cancelAtPeriodEnd) return `The scheduled cancellation takes effect: the subscription ends on ${day(s.periodEnd)} and the brand moves to Free.`;
      return `${s.status === "trialing" ? "The trial ends and the first payment" : "The renewal"} of ${up ? money(up.total) : "the plan price"} is charged to ${m ? `${m.brand} •••• ${m.last4}` : "the saved card (none saved: it will fail)"}${s.scheduledPlan ? `, and the scheduled change to ${s.scheduledPlanName} (${cycleText(s.scheduledCycle || s.cycle).toLowerCase()}) takes effect` : ""}. A card that fails renewals puts the subscription past due.`;
    case "failRenewal":
      return `The renewal at ${day(s?.periodEnd)} is declined. The subscription becomes past due with a ${d.graceDays}-day grace period and an open invoice to retry.`;
    case "endGrace":
      return `The grace period ends without payment. The subscription expires (unpaid) and the brand moves to Free. Nothing is deleted.`;
    case "reset":
      return "Deletes every DEMO subscription, payment, saved test card and the demo billing profile for this brand. Real billing data isn’t touched.";
    default: return "";
  }
}

const CONTROLS = [
  ["advancePeriod", "Advance to period end", "redo", "Advance"],
  ["failRenewal", "Simulate failed renewal", "x", "Fail renewal"],
  ["endGrace", "End grace period", "calendar", "End grace period"],
  ["reset", "Reset demo data", "x", "Reset everything"],
];

export function DemoControls({ demo: d, run, busy }) {
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(null);
  const el = d.eligibility;
  const go = async () => {
    const [key] = confirm;
    const r = await run(key, {}, { success: key === "reset" ? "DEMO data cleared." : undefined });
    if (r) setConfirm(null);
  };
  return (
    <section className="card2 bl-ctl">
      <button className="bl-ctl-h" type="button" aria-expanded={open} aria-controls="bl-ctl-body" onClick={() => setOpen(!open)}>
        <span><b>Demo testing controls</b><small>Simulate time passing and payment events. Only DEMO data changes.</small></span>
        <Ico name="chev" className={"ico bl-chev" + (open ? " up" : "")} />
      </button>
      {open && (
        <div id="bl-ctl-body" className="bl-ctl-body">
          {CONTROLS.map(([key, label, icon]) => {
            const e = el[key];
            return (
              <div key={key} className={"bl-ctl-row" + (e.allowed ? "" : " off")}>
                <div>
                  <b>{label}</b>
                  <small>{e.allowed ? describe(key, d) : e.reason}</small>
                </div>
                <button className={"btn sm" + (key === "reset" ? " ghost" : "")} type="button" disabled={!e.allowed || Boolean(busy)} aria-disabled={!e.allowed} title={e.allowed ? "" : e.reason} onClick={() => setConfirm(CONTROLS.find((c) => c[0] === key))}>
                  <Ico name={icon} />{busy === key ? "Working…" : label}
                </button>
              </div>
            );
          })}
          <p className="muted bl-small">Other lifecycle actions (checkout, plan changes, cancel, resume, retry, refunds, cards) are on this page where a customer would find them; they’re equally simulated in DEMO.</p>
        </div>
      )}
      {confirm && (
        <Dialog title={`DEMO: ${confirm[1]}?`} onClose={() => setConfirm(null)} actions={<><button className="btn sm ghost" type="button" onClick={() => setConfirm(null)}>Cancel</button><button className="btn sm primary" type="button" disabled={Boolean(busy)} onClick={go}>{busy ? "Working…" : confirm[3]}</button></>}>
          <p>{describe(confirm[0], d)}</p>
          <p className="muted bl-small">Simulated. No money moves and your real plan doesn’t change.</p>
        </Dialog>
      )}
    </section>
  );
}
