// Plans & pricing: plan cards with a monthly/yearly toggle, current and recommended plans, the full
// comparison, and what happens after a checkout (the plan turns on only when the provider confirms it).
import { useEffect, useState } from "react";
import { useApp } from "../context/app.js";
import { Empty, Ico, PageHead, Skel } from "../components/ui.jsx";
import { Compare, CycleToggle, PlanCards, day, useBilling } from "../components/billing/common.jsx";
import { ModeSwitch, demoView, useDemoMode, usePlanActions } from "../components/billing/actions.jsx";
import { BRAND } from "../lib/brand.js";

export default function Pricing() {
  const { view, setView, go } = useApp();
  const { data, error, reload } = useBilling();
  const [cycle, setCycle] = useState("monthly");
  const [demo, setDemo] = useDemoMode(data);
  const shown = demo ? demoView(data) : data;
  const { onPick, dialogs, busy } = usePlanActions(shown, reload);
  const returning = Boolean(view.billingReturn);

  // Back from checkout: poll briefly until the provider's confirmation arrives (never assume it did).
  useEffect(() => {
    if (!returning) return undefined;
    let n = 0;
    const t = setInterval(() => { n += 1; reload(); if (n >= 10) clearInterval(t); }, 3000);
    return () => clearInterval(t);
  }, [returning, reload]);
  const curCycle = shown?.subscription?.cycle;
  useEffect(() => { if (curCycle) setCycle(curCycle); }, [curCycle]);

  if (error) return <><PageHead title="Plans & pricing" /><Empty title="Couldn’t load plans">{error}</Empty></>;
  if (!shown) return <><PageHead title="Plans & pricing" /><Skel n={3} /></>;
  const confirmed = returning && shown.subscription && ["trialing", "active"].includes(shown.subscription.status) && !shown.pendingCheckout;

  return (
    <>
      <PageHead title="Plans & pricing" desc={`One plan per brand. Everyone on your team shares it; creators joining through ${BRAND} are always free.`}>
        <button className="btn sm ghost" type="button" onClick={() => go("workspace", { set: "billing" })}><Ico name="card" />Billing & usage</button>
      </PageHead>
      <ModeSwitch data={data} demo={demo} setDemo={setDemo} />
      {returning && (
        <div className={"hint" + (confirmed ? "" : " warn")} role="status">
          {confirmed ? <>Your {shown.effective.name} plan is active. <button className="btn sm subtle" type="button" onClick={() => setView({ billingReturn: false })}>Dismiss</button></>
            : <>Waiting for the payment provider to confirm your payment. Your plan changes as soon as it does; this usually takes under a minute. If you cancelled the checkout, nothing changed.</>}
        </div>
      )}
      {!shown.provider && !shown.isDemo && <div className="hint">Paid plans aren’t switched on yet. Nothing is charged and your workspace keeps working as it does today.</div>}
      {shown.provisional && <p className="muted bl-small">Plans, prices and limits shown are provisional and may change before launch.</p>}
      <div className="bl-bar">
        <CycleToggle cycle={cycle} setCycle={setCycle} />
        <span className="muted bl-small">You’re on <b>{shown.effective.name}</b>{shown.effective.source === "override" ? ` (set by ${BRAND})` : ""}{shown.isDemo ? " (DEMO)" : ""}.
          {shown.subscription?.scheduledPlan && <> {shown.subscription.scheduledPlanName} starts on {day(shown.subscription.periodEnd)}.</>}</span>
      </div>
      <PlanCards data={shown} cycle={cycle} onPick={onPick} busy={busy} />
      <h3 className="bl-h">Compare plans</h3>
      <Compare data={shown} />
      {dialogs}
    </>
  );
}
