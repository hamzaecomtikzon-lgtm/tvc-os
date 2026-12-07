// Settings → Plan & billing: the brand's plan and subscription, usage against limits, included
// features, payment methods and billing profile (DEMO), payment history and management actions.
// Owners manage; admins view; others see the plan. In DEMO everything is simulated and isolated.
import { useState } from "react";
import { useApp } from "../../context/app.js";
import { api } from "../../services/api.js";
import { Dialog, Empty, Ico, Skel } from "../../components/ui.jsx";
import { END_REASON, Pill, cycleText, day, limitText, money, per, subStatus, useBilling } from "../../components/billing/common.jsx";
import { ModeSwitch, demoView, useDemoMode, usePlanActions } from "../../components/billing/actions.jsx";
import { COUNTRIES } from "../../components/billing/Checkout.jsx";
import { PaymentHistory } from "../../components/billing/History.jsx";
import { DemoControls } from "../../components/billing/DemoControls.jsx";

const ENTITLED = ["trialing", "active", "past_due"];

export function Billing() {
  const { go, toast } = useApp();
  const { data, error, reload } = useBilling();
  const [demo, setDemo] = useDemoMode(data);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const v = demo ? demoView(data) : data;
  const { dialogs, open, demo: runner, onPick } = usePlanActions(v || {}, reload);

  if (error) return <section className="card2"><div className="h"><h3>Plan & billing</h3></div><Empty title="Couldn’t load billing">{error}</Empty></section>;
  if (!v) return <section className="card2"><Skel n={3} /></section>;

  const sub = v.subscription;
  const live = sub && ENTITLED.includes(sub.status) ? sub : null;
  const plan = v.plans.find((p) => p.key === v.effective.plan);
  const d = v.isDemo ? v.demo : null;
  const el = d?.eligibility;
  const call = async (fn, done) => {
    setBusy(true);
    try { await fn(); await reload(); if (done) toast(done); } catch (e) { toast(e.message); }
    setBusy(false);
  };
  // Real billing (unchanged behaviour): cancel at period end, resume, refresh from the provider.
  const realCancel = () => call(async () => { await api("POST", "/billing/cancel", { atPeriodEnd: true }); setConfirm(false); }, "Cancelled at the end of the billing period. Nothing is deleted.");
  const realResume = () => call(() => api("POST", "/billing/resume", {}), "Your plan will renew as usual.");
  const refresh = () => call(() => api("POST", "/billing/sync", {}), "Refreshed from the payment provider.");
  const switchCycle = () => { const p = v.plans.find((x) => x.key === live.plan); if (p) onPick(p, live.cycle === "yearly" ? "monthly" : "yearly", "switch"); };
  const method = d && (d.methods.find((m) => m.id === sub?.paymentMethodId) || d.methods.find((m) => m.isDefault));

  return (
    <>
      <ModeSwitch data={data} demo={demo} setDemo={setDemo} />

      {d && live?.status === "past_due" && (
        <div className="hint warn bl-banner" role="alert">
          <span><b>Payment failed.</b> Invoice {d.due?.invoiceNumber} for {money(d.due?.amountCents)} is unpaid. {live.planName} stays on until <b>{day(live.graceUntil)}</b>; after that the subscription expires.</span>
          <button className="btn sm primary" type="button" disabled={!el.retryPayment.allowed || Boolean(runner.busy)} onClick={() => open({ type: "retry" })}>Retry payment</button>
        </div>
      )}
      {d && live?.status === "trialing" && !live.cancelAtPeriodEnd && (
        <div className="hint bl-banner" role="status"><span><b>Free trial</b> until {day(live.trialEnd || live.periodEnd)}. Then {d.upcoming ? money(d.upcoming.total) : "the plan price"} {per(d.upcoming?.cycle || live.cycle)} is charged to {method ? `${method.brand} •••• ${method.last4}` : "your saved card"}.</span></div>
      )}
      {live?.cancelAtPeriodEnd && (
        <div className="hint bl-banner" role="status">
          <span><b>Cancellation scheduled.</b> {live.planName || v.effective.name} stays until {day(live.periodEnd)}, then the brand moves to Free. Nothing is deleted.</span>
          {d && <button className="btn sm" type="button" disabled={!el.resume.allowed || Boolean(runner.busy)} onClick={() => runner.run("resume", {}, { success: "Cancellation withdrawn. The subscription will renew." })}>{runner.busy === "resume" ? "Resuming…" : "Resume subscription"}</button>}
        </div>
      )}

      <section className="card2">
        <div className="h"><h3>Subscription</h3><p>{v.isDemo ? "DEMO data: simulated, never charged, never changes your real plan." : "One plan for the whole brand. Everyone on your team uses it."}</p></div>
        <div className="bl-cur">
          <div>
            <div className="bl-cur-name">
              <b>{v.effective.name}</b>
              {live ? (() => { const [c, l] = subStatus(live); return <span className={"pill " + c}>{l}</span>; })() : sub ? <Pill map={{ canceled: ["line", "Cancelled"], expired: ["line", "Expired"] }} value={sub.status} /> : <span className="pill line">No subscription</span>}
              {v.isDemo && <span className="pill rose">DEMO</span>}
            </div>
            <dl className="bl-dl bl-grid">
              {live && d && <div><dt>Reference</dt><dd>{live.reference}</dd></div>}
              {live && <div><dt>Billing frequency</dt><dd>{cycleText(live.cycle)}</dd></div>}
              {live && <div><dt>Price</dt><dd>{money(live.amountCents, live.currency)} {per(live.cycle)}{d ? " + tax" : ""}</dd></div>}
              {live && d && <div><dt>Current period</dt><dd>{day(live.periodStart)} – {day(live.periodEnd)}</dd></div>}
              {live && <div><dt>{live.cancelAtPeriodEnd ? "Ends on" : live.status === "trialing" ? "Trial ends" : live.status === "past_due" ? "Grace period ends" : "Next renewal"}</dt><dd>{day(live.status === "past_due" ? live.graceUntil || live.periodEnd : live.status === "trialing" ? live.trialEnd || live.periodEnd : live.periodEnd)}</dd></div>}
              {live && d && <div><dt>Auto-renew</dt><dd>{live.cancelAtPeriodEnd ? "Off (cancellation scheduled)" : live.status === "past_due" ? "Paused (payment failed)" : "On"}</dd></div>}
              {d?.upcoming && <div><dt>Upcoming payment</dt><dd>{money(d.upcoming.total)} on {day(d.upcoming.date)}<small className="muted bl-block">{d.upcoming.planName} · {cycleText(d.upcoming.cycle)} · incl. {money(d.upcoming.tax)} simulated tax</small></dd></div>}
              {live?.cancelAtPeriodEnd && <div><dt>Cancellation effective</dt><dd>{day(live.periodEnd)}</dd></div>}
              {live?.scheduledPlan && <div><dt>Scheduled change</dt><dd>{live.scheduledPlanName} · {cycleText(live.scheduledCycle || live.cycle)} from {day(live.periodEnd)} {d && <button className="linkish" type="button" disabled={!el.cancelScheduledChange.allowed || Boolean(runner.busy)} onClick={() => runner.run("cancelScheduledChange", {}, { success: "Scheduled change cancelled." })}>Cancel change</button>}</dd></div>}
              {!live?.scheduledPlan && live?.scheduledCycle && live.scheduledCycle !== live.cycle && <div><dt>Scheduled change</dt><dd>{cycleText(live.scheduledCycle)} billing from {day(live.periodEnd)}</dd></div>}
              {live && d && <div><dt>Payment method</dt><dd>{method ? `${method.brand} •••• ${method.last4}` : "None saved"}</dd></div>}
              {v.effective.source === "override" && <div><dt>Set by</dt><dd>KREO team{v.effective.overrideUntil ? ` until ${day(v.effective.overrideUntil)}` : ""}</dd></div>}
              {!live && sub && <div><dt>Last subscription</dt><dd>{sub.planName || sub.plan} · {END_REASON[sub.endReason] || sub.status} · {day(sub.endedAt || sub.updatedAt)}</dd></div>}
              {!v.provider && !v.isDemo && <div><dt>Payments</dt><dd>Not switched on yet: nothing is charged</dd></div>}
            </dl>
          </div>
          <div className="bl-cur-act">
            <button className="btn sm primary" type="button" onClick={() => go("pricing")}>{live ? "Change plan" : sub ? "Reactivate" : "See plans"}</button>
            {d && live && live.status !== "past_due" && !live.cancelAtPeriodEnd && <button className="btn sm ghost" type="button" disabled={Boolean(runner.busy)} onClick={switchCycle}>Switch to {live.cycle === "yearly" ? "monthly" : "yearly"}</button>}
            {d && live && (!live.cancelAtPeriodEnd || el.cancelNow.allowed) && <button className="btn sm ghost" type="button" disabled={Boolean(runner.busy)} onClick={() => open({ type: "cancel" })}>{live.status === "trialing" ? "Cancel trial" : "Cancel subscription"}</button>}
            {!d && live?.manageUrl && v.canManage && <a className="btn sm ghost" href={live.manageUrl} target="_blank" rel="noopener noreferrer"><Ico name="external" />Payment method</a>}
            {!d && live && v.canManage && !live.cancelAtPeriodEnd && <button className="btn sm ghost" type="button" disabled={busy} onClick={() => setConfirm(true)}>Cancel plan</button>}
            {!d && live && v.canManage && live.cancelAtPeriodEnd && <button className="btn sm" type="button" disabled={busy} onClick={realResume}>Resume plan</button>}
            {!d && v.canView && sub && <button className="btn sm subtle" type="button" disabled={busy} onClick={refresh}><Ico name="redo" />Refresh</button>}
          </div>
        </div>
        {!d && live?.status === "past_due" && <div className="hint warn" role="alert">The last payment failed. {v.effective.grace ? "Your plan stays on for a short grace period." : ""} Update the payment method{live.manageUrl ? " with the Payment method button" : " at the payment provider"} to keep it.</div>}
        {!d && live?.cancelAtPeriodEnd && <div className="hint">Cancelled: the plan stays until {day(live.periodEnd)}, then the brand moves to Free. Nothing is deleted.</div>}
        {!v.canManage && <p className="muted bl-small">Only the workspace owner can change the plan or payment details.</p>}
      </section>

      <section className="card2">
        <div className="h"><h3>Usage this month</h3><p>{v.enforcement === "enforce" && !v.isDemo ? "Over a limit, new actions ask for an upgrade. Nothing existing is removed." : "Limits are shown for information only and aren’t enforced."}</p></div>
        <div className="bl-usage">
          {v.usage.map((u) => {
            const pct = u.limit ? Math.min(100, Math.round((u.used / u.limit) * 100)) : u.limit === 0 ? 100 : 0;
            return (
              <div key={u.key} className={"bl-meter" + (u.limit !== null && u.used >= u.limit ? " full" : "")}>
                <div className="bl-meter-h"><span>{u.label}{u.per === "month" ? " (this month)" : ""}</span><b>{u.used.toLocaleString("en-US")} / {limitText(u.limit)}</b></div>
                <div className="prog" role="progressbar" aria-label={u.label} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}><i style={{ width: (u.limit === null ? 0 : pct) + "%" }} /></div>
              </div>
            );
          })}
        </div>
      </section>

      <section className="card2">
        <div className="h"><h3>Included in {plan?.name || v.effective.name}</h3></div>
        <ul className="bl-feats">
          {v.features.map((f) => <li key={f.key} className={f.included ? "on" : ""}><Ico name={f.included ? "check" : "x"} />{f.label}</li>)}
        </ul>
      </section>

      {d && <Methods d={d} live={live} runner={runner} onAdd={() => open({ type: "addCard" })} />}
      {d && <Profile d={d} runner={runner} />}
      {v.canView && <PaymentHistory view={v} refundBusy={runner.busy === "refund"} onRefund={(p, cents, reason) => runner.run("refund", { paymentId: p.id, amountCents: cents, reason }, { intent: "refund" })} />}
      {d && <DemoControls demo={d} run={runner.run} busy={runner.busy} />}

      {confirm && (
        <Dialog title="Cancel your plan?" onClose={() => setConfirm(false)} actions={<><button className="btn sm ghost" type="button" onClick={() => setConfirm(false)}>Keep plan</button><button className="btn sm primary" type="button" disabled={busy} onClick={realCancel}>Cancel at period end</button></>}>
          <p>Your plan stays until {day(live?.periodEnd)}. After that the brand moves to Free. Your data, automations and creators are kept.</p>
        </Dialog>
      )}
      {dialogs}
    </>
  );
}

function Methods({ d, live, runner, onAdd }) {
  const [remove, setRemove] = useState(null);
  const onlyForLive = live && !live.cancelAtPeriodEnd && d.methods.length === 1;
  return (
    <section className="card2">
      <div className="h"><h3>Payment methods</h3><p>DEMO test cards only. Card numbers never leave your browser; only a test-card id is stored.</p></div>
      {!d.methods.length ? <Empty title="No saved cards">A card is saved when you check out, or add one here.</Empty> : (
        <ul className="bl-methods">
          {d.methods.map((m) => (
            <li key={m.id}>
              <span className="co-brand">{m.brand}</span>
              <span><b>•••• {m.last4}</b><small className="muted bl-block">Expires {String(m.expMonth).padStart(2, "0")}/{m.expYear}{m.holder ? ` · ${m.holder}` : ""}{m.label ? ` · ${m.label}` : ""}</small></span>
              {m.isDefault ? <span className="pill good">Default</span> : <button className="btn sm subtle" type="button" disabled={Boolean(runner.busy)} onClick={() => runner.run("setDefaultMethod", { methodId: m.id }, { intent: "default:" + m.id })}>Make default</button>}
              <button className="btn sm ghost" type="button" disabled={Boolean(runner.busy) || onlyForLive} title={onlyForLive ? "Add another card before removing the only card of an active subscription." : ""} onClick={() => setRemove(m)}>Remove</button>
            </li>
          ))}
        </ul>
      )}
      {onlyForLive && <p className="muted bl-small">This is the only card for an active subscription. Add another card before removing it.</p>}
      <button className="btn sm" type="button" disabled={Boolean(runner.busy)} onClick={onAdd}><Ico name="plus" />Add test card</button>
      {remove && (
        <Dialog title={`Remove ${remove.brand} •••• ${remove.last4}?`} onClose={() => setRemove(null)} actions={<><button className="btn sm ghost" type="button" onClick={() => setRemove(null)}>Keep card</button><button className="btn sm primary" type="button" disabled={Boolean(runner.busy)} onClick={async () => { const r = await runner.run("removeMethod", { methodId: remove.id }, { intent: "remove:" + remove.id }); if (r?.ok !== false) setRemove(null); }}>{runner.busy ? "Removing…" : "Remove card"}</button></>}>
          <p>{remove.isDefault && d.methods.length > 1 ? "Another saved card becomes the default." : "Future renewals need a saved card."}</p>
        </Dialog>
      )}
    </section>
  );
}

const PROFILE_FIELDS = [["name", "Billing name"], ["email", "Billing email"], ["company", "Company"], ["taxId", "Tax ID (optional)"], ["line1", "Address"], ["line2", "Address line 2"], ["city", "City"], ["state", "State / region"], ["postal", "Postal code"]];

function Profile({ d, runner }) {
  const p = d.profile || {};
  const [edit, setEdit] = useState(null);
  const has = Object.values(p).some(Boolean);
  const save = async () => {
    const r = await runner.run("saveProfile", { profile: edit }, { intent: "profile" });
    if (r?.ok !== false) setEdit(null);
  };
  return (
    <section className="card2">
      <div className="h"><h3>Billing profile</h3><p>Shown on DEMO invoices and receipts. The country sets the simulated tax rate.</p></div>
      {edit ? (
        <div className="bl-profile-form">
          <div className="co-row">
            {PROFILE_FIELDS.map(([k, l]) => <label key={k} className="field"><span>{l}</span><input className="input" type={k === "email" ? "email" : "text"} value={edit[k] || ""} onChange={(e) => setEdit({ ...edit, [k]: e.target.value })} /></label>)}
            <label className="field"><span>Country</span><select className="input" value={edit.country || "US"} onChange={(e) => setEdit({ ...edit, country: e.target.value })}>{COUNTRIES.map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select></label>
          </div>
          <div className="co-acts left">
            <button className="btn sm ghost" type="button" onClick={() => setEdit(null)}>Cancel</button>
            <button className="btn sm primary" type="button" disabled={Boolean(runner.busy)} onClick={save}>{runner.busy === "profile" ? "Saving…" : "Save profile"}</button>
          </div>
        </div>
      ) : (
        <>
          {has ? (
            <dl className="bl-dl bl-grid">
              <div><dt>Name</dt><dd>{p.name || "—"}</dd></div>
              <div><dt>Email</dt><dd>{p.email || "—"}</dd></div>
              <div><dt>Company</dt><dd>{p.company || "—"}</dd></div>
              <div><dt>Address</dt><dd>{[p.line1, p.line2, p.city, p.state, p.postal].filter(Boolean).join(", ") || "—"}</dd></div>
              <div><dt>Country</dt><dd>{COUNTRIES.find((c) => c[0] === p.country)?.[1] || p.country || "—"} · {d.taxRates?.[p.country] ?? d.taxRates?.default ?? 0}% simulated tax</dd></div>
              {p.taxId && <div><dt>Tax ID</dt><dd>{p.taxId}</dd></div>}
            </dl>
          ) : <Empty title="No billing profile yet">It’s filled in at checkout, or add it now.</Empty>}
          <button className="btn sm" type="button" onClick={() => setEdit({ country: "US", ...p })}><Ico name="edit" />{has ? "Edit profile" : "Add profile"}</button>
        </>
      )}
    </section>
  );
}
