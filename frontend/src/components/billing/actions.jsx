/*
 * What happens when someone picks a plan or manages the subscription, shared by the Pricing page and
 * Settings → Plan & billing.
 * Real mode: hosted checkout at the payment provider (the plan changes only after the provider's
 * webhook confirms it). DEMO mode: KREO's simulated checkout and lifecycle (demo records only; the
 * server validates every action, refuses repeats and never touches the real plan).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useApp } from "../../context/app.js";
import { api } from "../../services/api.js";
import { Dialog, Ico } from "../ui.jsx";
import Checkout from "./Checkout.jsx";
import { billingChanged, cycleText, day, money, requestId } from "./common.jsx";
import { BRAND } from "../../lib/brand.js";

const ENTITLED = ["trialing", "active", "past_due"];
// Subscription actions carry the version the screen was showing, so a stale screen can't act on old state.
const VERSIONED = new Set(["scheduleChange", "cancelScheduledChange", "cancel", "resume", "advancePeriod", "failRenewal", "retryPayment", "endGrace"]);

/** The billing data as seen in DEMO view: the demo subscription, payments and plan instead of the real ones. */
export function demoView(data) {
  if (!data?.demo) return data;
  const d = data.demo;
  const sub = d.subscription;
  const live = sub && ENTITLED.includes(sub.status) ? sub : null;
  const plan = data.plans.find((p) => p.key === (live ? sub.plan : "free"));
  return {
    ...data, subscription: sub, payments: d.payments, isDemo: true, canManage: true, canView: true, demo: d,
    provider: { id: "demo", label: `${BRAND} Demo Checkout`, ready: true },
    effective: { plan: plan?.key || "free", name: plan?.name || "Free", source: live ? "demo" : "free", grace: sub?.status === "past_due" },
    features: data.features.map((f) => ({ ...f, included: Boolean(plan?.features[f.key]) })),
    usage: data.usage.map((u) => ({ ...u, limit: plan ? plan.limits[u.key] ?? null : u.limit })),
  };
}

/** DEMO is the default view for demo accounts when no real payment provider is configured. */
// The choice is kept for the browser session, so it survives navigation between Pricing and Settings.
export function useDemoMode(data) {
  const [demo, setDemoState] = useState(() => { try { const v = sessionStorage.getItem("kreo:billing-demo"); return v === null ? null : v === "1"; } catch { return null; } });
  const setDemo = useCallback((v) => { setDemoState(v); try { sessionStorage.setItem("kreo:billing-demo", v ? "1" : "0"); } catch { /* private mode */ } }, []);
  const on = demo === null ? Boolean(data?.demo && !data?.provider) : demo && Boolean(data?.demo);
  return [on, setDemo];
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

/**
 * Runs DEMO actions safely: one request id per user intent (a double click or a retry after a network
 * error can't charge twice), the subscription version for stale-screen protection, a busy key for
 * loading states, and a refresh of every billing screen afterwards.
 */
export function useDemoRunner(view) {
  const { toast } = useApp();
  const [busy, setBusy] = useState("");
  const intents = useRef({});
  const running = useRef(false); // state updates lag a same-tick double click; the ref doesn't
  const run = useCallback(async (action, body = {}, { success, intent = action } = {}) => {
    if (running.current) return null;
    running.current = true;
    const rid = intents.current[intent] || (intents.current[intent] = requestId());
    setBusy(intent);
    try {
      const version = VERSIONED.has(action) ? view?.demo?.subscription?.updatedAt : undefined;
      const r = await api("POST", "/billing/demo/" + action, { ...body, requestId: rid, version });
      delete intents.current[intent];
      if (r.ok === false) toast(r.message || "That didn’t work.");
      else if (success !== false) toast(typeof success === "string" ? success : r.message || "Done.");
      billingChanged();
      return r;
    } catch (e) {
      // A refusal is final for this intent; only a network failure keeps the id for a safe retry.
      if (e.code !== "offline") delete intents.current[intent];
      toast(e.code === "stale" ? "This page was out of date. It has been refreshed; check and try again." : e.message);
      if (e.code === "stale" || e.code === "not_allowed") billingChanged();
      return { ok: false, code: e.code, message: e.message };
    } finally { running.current = false; setBusy(""); }
  }, [view, toast]);
  return { run, busy };
}

export function usePlanActions(view, reload) {
  const { toast, user } = useApp();
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState(null); // { type, plan, cycle, quote }
  const [message, setMessage] = useState("");
  const [result, setResult] = useState(null);
  const demo = useDemoRunner(view);
  const d = view?.demo;
  const sub = view?.subscription;
  const live = sub && ENTITLED.includes(sub.status) ? sub : null;

  const onPick = async (plan, cycle, kind) => {
    if (kind === "contact") return setDialog({ type: "contact", plan });
    if (!view.canManage) return toast("Only the workspace owner can change the plan.");
    if (view.isDemo) {
      if (plan.key === "free") return live ? setDialog({ type: "cancel" }) : toast("You’re already on Free.");
      setBusy(true);
      try {
        const qt = await api("POST", "/billing/demo/quote", { plan: plan.key, cycle });
        setDialog(qt.effective === "period_end" ? { type: "schedule", plan, cycle, quote: qt } : { type: "checkout", plan, cycle });
      } catch (e) { toast(e.message); if (e.code === "past_due") setDialog({ type: "retry" }); }
      setBusy(false);
      return null;
    }
    if (!view.provider) return setDialog({ type: "off" });
    if (plan.key === "free") return setDialog({ type: "free", plan });
    return setDialog({ type: "real", plan, cycle, kind });
  };

  const realCheckout = async () => {
    setBusy(true);
    try {
      const r = await api("POST", "/billing/checkout", { plan: dialog.plan.key, cycle: dialog.cycle });
      window.location.assign(r.url); // the provider's secure checkout page
    } catch (e) { toast(e.message); setBusy(false); }
  };
  const realCancel = async () => {
    setBusy(true);
    try { await api("POST", "/billing/cancel", { atPeriodEnd: true }); await reload(); toast("Cancelled. Your plan stays until the end of the billing period."); setDialog(null); } catch (e) { toast(e.message); }
    setBusy(false);
  };
  const contact = async () => {
    setBusy(true);
    try { const r = await api("POST", "/billing/contact", { plan: dialog.plan.key, message }); setResult(r); setMessage(""); } catch (e) { toast(e.message); }
    setBusy(false);
  };

  const close = useCallback(() => { setDialog(null); setResult(null); }, []);
  const open = setDialog;
  const dialogs = !dialog ? null : (
    <>
      {dialog.type === "checkout" && <Checkout demo={d} purpose="subscribe" plan={dialog.plan} cycle={dialog.cycle} user={user} version={d?.subscription?.updatedAt} onClose={close} />}
      {dialog.type === "retry" && <Checkout demo={d} purpose="retry" user={user} version={d?.subscription?.updatedAt} onClose={close} />}
      {dialog.type === "addCard" && <Checkout demo={d} purpose="addCard" user={user} onClose={close} />}
      {dialog.type === "schedule" && <ScheduleDialog sub={live} q={dialog.quote} plan={dialog.plan} cycle={dialog.cycle} busy={demo.busy === "scheduleChange"} onClose={close}
        onConfirm={async () => { const r = await demo.run("scheduleChange", { plan: dialog.plan.key, cycle: dialog.cycle }); if (r?.ok !== false) close(); }} />}
      {dialog.type === "cancel" && <CancelDialog view={view} busy={demo.busy === "cancel"} onClose={close}
        onConfirm={async (body) => { const r = await demo.run("cancel", body); if (r?.ok !== false) close(); }} />}
      {dialog.type === "off" && (
        <Dialog title="Payments aren’t switched on yet" onClose={close} actions={<button className="btn sm primary" type="button" onClick={close}>OK</button>}>
          <p>{BRAND} hasn’t turned on paid plans yet, so there’s nothing to pay. Your workspace keeps working exactly as it does today.</p>
        </Dialog>
      )}
      {dialog.type === "free" && (
        <Dialog title="Move to the Free plan?" onClose={close} actions={<><button className="btn sm ghost" type="button" onClick={close}>Keep my plan</button><button className="btn sm primary" type="button" disabled={busy} onClick={realCancel}>Cancel at period end</button></>}>
          <p>Your current plan stays until {day(sub?.periodEnd)}, then the workspace moves to Free. Nothing is deleted: your data, automations and creators stay; only new usage above Free’s limits would need an upgrade.</p>
        </Dialog>
      )}
      {dialog.type === "real" && (
        <Dialog title={`${dialog.kind === "downgrade" ? "Downgrade" : dialog.kind === "upgrade" ? "Upgrade" : "Switch"} to ${dialog.plan.name} (${dialog.cycle})`} onClose={close} actions={<><button className="btn sm ghost" type="button" onClick={close}>Not now</button><button className="btn sm primary" type="button" disabled={busy} onClick={realCheckout}>{busy ? "Opening checkout…" : `Continue to ${view.provider.label}`}</button></>}>
          <p>You’ll pay on {view.provider.label}’s secure checkout page. {BRAND} never sees your card details.</p>
          {live && <p>Your current plan is cancelled automatically once the new one is confirmed. {view.provider.label} doesn’t prorate, so any unused time on the old plan isn’t credited automatically. Contact us if you need a refund.</p>}
          <p className="muted bl-small">The new plan turns on when {view.provider.label} confirms the payment to {BRAND}, usually within a minute.</p>
        </Dialog>
      )}
      {dialog.type === "contact" && (
        <Dialog title={`Talk to us about ${dialog.plan.name}`} onClose={close} actions={result ? <button className="btn sm primary" type="button" onClick={close}>Done</button> : <><button className="btn sm ghost" type="button" onClick={close}>Cancel</button><button className="btn sm primary" type="button" disabled={busy} onClick={contact}>Send</button></>}>
          {result ? (
            <p><Ico name="check" /> Thanks, the {BRAND} team has your request.{result.email && <> You can also email <a href={"mailto:" + result.email}>{result.email}</a>.</>}</p>
          ) : (
            <label className="ob-form">What do you need? (optional)<textarea rows={4} maxLength={1000} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Number of brands, creators, team size, anything custom" /></label>
          )}
        </Dialog>
      )}
    </>
  );
  return { onPick, dialogs, busy: busy || Boolean(demo.busy), open, demo };
}

function ScheduleDialog({ sub, q, plan, cycle, busy, onClose, onConfirm }) {
  const what = q.kind === "cycle_change" ? `Switch to ${cycleText(cycle).toLowerCase()} billing` : `Downgrade to ${plan.name}`;
  return (
    <Dialog title={`DEMO: ${what}`} onClose={onClose} actions={<><button className="btn sm ghost" type="button" onClick={onClose}>Keep current plan</button><button className="btn sm primary" type="button" disabled={busy} onClick={onConfirm}>{busy ? "Scheduling…" : "Schedule change"}</button></>}>
      <p>You keep <b>{sub?.planName}</b> ({cycleText(sub?.cycle).toLowerCase()}) and everything it includes until <b>{day(q.startsAt)}</b>. From then on you’ll be on <b>{plan.name}</b> ({cycleText(cycle).toLowerCase()}) at <b>{money(q.recurring)}</b> {cycle === "yearly" ? "per year" : "per month"} including simulated tax.</p>
      <p>Nothing is charged today and nothing is deleted. You can cancel the scheduled change any time before it takes effect.</p>
    </Dialog>
  );
}

function CancelDialog({ view, busy, onClose, onConfirm }) {
  const d = view.demo;
  const sub = d.subscription;
  const el = d.eligibility;
  const trial = sub?.status === "trialing";
  const [when, setWhen] = useState(el.cancelAtPeriodEnd.allowed ? "period_end" : "now");
  const [refund, setRefund] = useState(false);
  useEffect(() => { if (when === "period_end") setRefund(false); }, [when]);
  return (
    <Dialog title={trial ? "DEMO: Cancel the trial?" : "DEMO: Cancel the subscription?"} onClose={onClose}
      actions={<><button className="btn sm ghost" type="button" onClick={onClose}>Keep subscription</button><button className="btn sm primary" type="button" disabled={busy} onClick={() => onConfirm({ when, refund: refund ? "prorated" : undefined })}>{busy ? "Cancelling…" : when === "now" ? "Cancel now" : "Cancel at period end"}</button></>}>
      <div className="bl-radio" role="radiogroup" aria-label="When to cancel">
        <label className={!el.cancelAtPeriodEnd.allowed ? "off" : ""}>
          <input type="radio" name="when" checked={when === "period_end"} disabled={!el.cancelAtPeriodEnd.allowed} onChange={() => setWhen("period_end")} />
          <span><b>At the end of the {trial ? "trial" : "billing period"}</b> · {day(sub?.periodEnd)}<small>{el.cancelAtPeriodEnd.allowed ? `You keep ${sub?.planName} until then; no further payments. You can resume before that date.` : el.cancelAtPeriodEnd.reason}</small></span>
        </label>
        <label>
          <input type="radio" name="when" checked={when === "now"} onChange={() => setWhen("now")} />
          <span><b>Immediately</b><small>The subscription ends now and the brand moves to Free.</small></span>
        </label>
      </div>
      {when === "now" && !trial && sub?.status === "active" && (
        <label className="bl-check"><input type="checkbox" checked={refund} onChange={(e) => setRefund(e.target.checked)} /> Refund the unused part of the current period (prorated, simulated)</label>
      )}
      <p className="muted bl-small">Nothing is deleted: data, automations and creators are kept. DEMO only; your real plan doesn’t change.</p>
    </Dialog>
  );
}
