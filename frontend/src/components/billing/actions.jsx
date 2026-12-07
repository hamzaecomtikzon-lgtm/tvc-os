/*
 * What happens when someone picks a plan, shared by the Pricing page and Settings → Plan & billing.
 * Real mode: hosted checkout at the payment provider (the plan changes only after the provider's
 * webhook confirms it). DEMO mode: a simulated dialog that stores demo records only.
 */
import { useState } from "react";
import { useApp } from "../../context/app.js";
import { api } from "../../services/api.js";
import { Dialog, Ico } from "../ui.jsx";
import { DemoCheckout, day } from "./common.jsx";

const ENTITLED = ["trialing", "active", "past_due"];

/** The billing data as seen in DEMO view: the demo subscription and payments instead of the real ones. */
export function demoView(data) {
  if (!data?.demo) return data;
  const sub = data.demo.subscription;
  const plan = sub && ENTITLED.includes(sub.status) ? data.plans.find((p) => p.key === sub.plan) : data.plans.find((p) => p.key === "free");
  return {
    ...data, subscription: sub, payments: data.demo.payments, isDemo: true, canManage: true, provider: { id: "demo", label: "Demo (simulated)", ready: true },
    effective: { plan: plan?.key || "free", name: plan?.name || "Free", source: sub ? "demo" : "free", grace: sub?.status === "past_due" },
    features: data.features.map((f) => ({ ...f, included: Boolean(plan?.features[f.key]) })),
    usage: data.usage.map((u) => ({ ...u, limit: plan ? plan.limits[u.key] ?? null : u.limit })),
  };
}

/** Real billing / DEMO switch, only for accounts allowed to use demo billing. */
export function ModeSwitch({ data, demo, setDemo }) {
  if (!data?.demo) return null;
  return (
    <div className="bl-mode">
      <div className="seg" role="group" aria-label="Billing mode">
        <button type="button" className={!demo ? "on" : ""} aria-pressed={!demo} onClick={() => setDemo(false)}>Real billing</button>
        <button type="button" className={demo ? "on" : ""} aria-pressed={demo} onClick={() => setDemo(true)}>DEMO</button>
      </div>
      {demo && <span className="pill rose">DEMO MODE · simulated, nothing is charged</span>}
    </div>
  );
}

export function usePlanActions(view, reload) {
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState(null); // { type, plan, cycle }
  const [message, setMessage] = useState("");
  const [result, setResult] = useState(null);

  const runDemo = async (action, body = {}) => {
    try {
      const r = await api("POST", "/billing/demo/" + action, body);
      await reload();
      return r;
    } catch (e) { toast(e.message); return { ok: false, message: e.message }; }
  };

  const onPick = (plan, cycle, kind) => {
    if (kind === "contact") return setDialog({ type: "contact", plan });
    if (!view.canManage) return toast("Only the workspace owner can change the plan.");
    if (view.isDemo) {
      if (plan.key === "free") return setDialog({ type: "demo-free", plan });
      return setDialog({ type: "demo", plan, cycle });
    }
    if (!view.provider) return setDialog({ type: "off" });
    if (plan.key === "free") return setDialog({ type: "free", plan });
    return setDialog({ type: "checkout", plan, cycle, kind });
  };

  const checkout = async () => {
    setBusy(true);
    try {
      const r = await api("POST", "/billing/checkout", { plan: dialog.plan.key, cycle: dialog.cycle });
      window.location.assign(r.url); // the provider's secure checkout page
    } catch (e) { toast(e.message); setBusy(false); }
  };
  const cancelAtEnd = async () => {
    setBusy(true);
    try { await api("POST", "/billing/cancel", { atPeriodEnd: true }); await reload(); toast("Cancelled. Your plan stays until the end of the billing period."); setDialog(null); } catch (e) { toast(e.message); }
    setBusy(false);
  };
  const contact = async () => {
    setBusy(true);
    try { const r = await api("POST", "/billing/contact", { plan: dialog.plan.key, message }); setResult(r); setMessage(""); } catch (e) { toast(e.message); }
    setBusy(false);
  };

  const close = () => { setDialog(null); setResult(null); };
  const sub = view?.subscription;
  const dialogs = !dialog ? null : (
    <>
      {dialog.type === "demo" && <DemoCheckout plan={dialog.plan} cycle={dialog.cycle} run={runDemo} onClose={close} onDone={(r) => { close(); toast(r.ok ? "DEMO: plan activated (simulated)" : r.message); }} />}
      {dialog.type === "demo-free" && (
        <Dialog title="DEMO: move to Free" onClose={close} actions={<><button className="btn sm ghost" type="button" onClick={close}>Keep plan</button><button className="btn sm primary" type="button" onClick={async () => { await runDemo("cancel", { now: true }); close(); toast("DEMO: moved to Free"); }}>Cancel demo plan now</button></>}>
          <p>This cancels the simulated subscription. Nothing real changes.</p>
        </Dialog>
      )}
      {dialog.type === "off" && (
        <Dialog title="Payments aren’t switched on yet" onClose={close} actions={<button className="btn sm primary" type="button" onClick={close}>OK</button>}>
          <p>KREO hasn’t turned on paid plans yet, so there’s nothing to pay. Your workspace keeps working exactly as it does today.</p>
        </Dialog>
      )}
      {dialog.type === "free" && (
        <Dialog title="Move to the Free plan?" onClose={close} actions={<><button className="btn sm ghost" type="button" onClick={close}>Keep my plan</button><button className="btn sm primary" type="button" disabled={busy} onClick={cancelAtEnd}>Cancel at period end</button></>}>
          <p>Your current plan stays until {day(sub?.periodEnd)}, then the workspace moves to Free. Nothing is deleted: your data, automations and creators stay; only new usage above Free’s limits would need an upgrade.</p>
        </Dialog>
      )}
      {dialog.type === "checkout" && (
        <Dialog title={`${dialog.kind === "downgrade" ? "Downgrade" : dialog.kind === "upgrade" ? "Upgrade" : "Switch"} to ${dialog.plan.name} (${dialog.cycle})`} onClose={close} actions={<><button className="btn sm ghost" type="button" onClick={close}>Not now</button><button className="btn sm primary" type="button" disabled={busy} onClick={checkout}>{busy ? "Opening checkout…" : `Continue to ${view.provider.label}`}</button></>}>
          <p>You’ll pay on {view.provider.label}’s secure checkout page. KREO never sees your card details.</p>
          {sub && ENTITLED.includes(sub.status) && <p>Your current plan is cancelled automatically once the new one is confirmed. {view.provider.label} doesn’t prorate, so any unused time on the old plan isn’t credited automatically. Contact us if you need a refund.</p>}
          <p className="muted bl-small">The new plan turns on when {view.provider.label} confirms the payment to KREO, usually within a minute.</p>
        </Dialog>
      )}
      {dialog.type === "contact" && (
        <Dialog title={`Talk to us about ${dialog.plan.name}`} onClose={close} actions={result ? <button className="btn sm primary" type="button" onClick={close}>Done</button> : <><button className="btn sm ghost" type="button" onClick={close}>Cancel</button><button className="btn sm primary" type="button" disabled={busy} onClick={contact}>Send</button></>}>
          {result ? (
            <p><Ico name="check" /> Thanks, the KREO team has your request.{result.email && <> You can also email <a href={"mailto:" + result.email}>{result.email}</a>.</>}</p>
          ) : (
            <label className="ob-form">What do you need? (optional)<textarea rows={4} maxLength={1000} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Number of brands, creators, team size, anything custom" /></label>
          )}
        </Dialog>
      )}
    </>
  );
  return { onPick, dialogs, busy, runDemo };
}
