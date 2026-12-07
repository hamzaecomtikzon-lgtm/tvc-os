// Settings → Plan & billing: the brand's plan and status, usage against limits, included features,
// payment history and receipts, and plan changes. Owners manage; admins view; others see the plan.
import { useState } from "react";
import { useApp } from "../../context/app.js";
import { api } from "../../services/api.js";
import { Dialog, Empty, Ico, Skel } from "../../components/ui.jsx";
import { PAY_STATUS, Pill, SUB_STATUS, day, limitText, money, useBilling } from "../../components/billing/common.jsx";
import { ModeSwitch, demoView, usePlanActions } from "../../components/billing/actions.jsx";

const ENTITLED = ["trialing", "active", "past_due"];

export function Billing() {
  const { go, toast } = useApp();
  const { data, error, reload } = useBilling();
  const [demo, setDemo] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [receipt, setReceipt] = useState(null);
  const v = demo ? demoView(data) : data;
  const { dialogs, runDemo } = usePlanActions(v || {}, reload);

  if (error) return <section className="card2"><div className="h"><h3>Plan & billing</h3></div><Empty title="Couldn’t load billing">{error}</Empty></section>;
  if (!v) return <section className="card2"><Skel n={3} /></section>;

  const sub = v.subscription;
  const live = sub && ENTITLED.includes(sub.status) ? sub : null;
  const plan = v.plans.find((p) => p.key === v.effective.plan);
  const call = async (fn, done) => {
    setBusy(true);
    try { await fn(); await reload(); if (done) toast(done); } catch (e) { toast(e.message); }
    setBusy(false);
  };
  const cancel = () => call(async () => { if (v.isDemo) await runDemo("cancel", {}); else await api("POST", "/billing/cancel", { atPeriodEnd: true }); setConfirm(false); }, "Cancelled at the end of the billing period. Nothing is deleted.");
  const resume = () => call(() => (v.isDemo ? runDemo("resume") : api("POST", "/billing/resume", {})), "Your plan will renew as usual.");
  const refresh = () => call(() => api("POST", "/billing/sync", {}), "Refreshed from the payment provider.");
  const openReceipt = async (p) => {
    if (v.isDemo) return setReceipt(p);
    try { const r = await api("GET", "/billing/receipt/" + p.id); window.open(r.url, "_blank", "noopener"); } catch (e) { toast(e.message); }
  };

  return (
    <>
      <ModeSwitch data={data} demo={demo} setDemo={setDemo} />
      <section className="card2">
        <div className="h"><h3>Current plan</h3><p>{v.isDemo ? "DEMO data: simulated, never charged, never changes your real plan." : "One plan for the whole brand. Everyone on your team uses it."}</p></div>
        <div className="bl-cur">
          <div>
            <div className="bl-cur-name"><b>{v.effective.name}</b>{sub ? <Pill map={SUB_STATUS} value={sub.status} /> : <span className="pill line">No subscription</span>}{v.isDemo && <span className="pill rose">DEMO</span>}</div>
            <dl className="bl-dl">
              {live && <div><dt>Billing cycle</dt><dd>{live.cycle === "yearly" ? "Yearly" : "Monthly"}</dd></div>}
              {live && <div><dt>Amount</dt><dd>{money(live.amountCents, live.currency)} {live.cycle === "yearly" ? "/ year" : "/ month"}</dd></div>}
              {live && <div><dt>{live.cancelAtPeriodEnd ? "Ends on" : live.status === "trialing" ? "Trial ends" : "Renews on"}</dt><dd>{day(live.periodEnd)}</dd></div>}
              {v.effective.source === "override" && <div><dt>Set by</dt><dd>KREO team{v.effective.overrideUntil ? ` until ${day(v.effective.overrideUntil)}` : ""}</dd></div>}
              {!live && sub && <div><dt>Last subscription</dt><dd>{sub.plan} · {SUB_STATUS[sub.status]?.[1] || sub.status} {day(sub.endedAt || sub.updatedAt)}</dd></div>}
              {!v.provider && !v.isDemo && <div><dt>Payments</dt><dd>Not switched on yet: nothing is charged</dd></div>}
            </dl>
          </div>
          <div className="bl-cur-act">
            <button className="btn sm primary" type="button" onClick={() => go("pricing")}>{live ? "Change plan" : "See plans"}</button>
            {live?.manageUrl && !v.isDemo && v.canManage && <a className="btn sm ghost" href={live.manageUrl} target="_blank" rel="noopener noreferrer"><Ico name="external" />Payment method</a>}
            {live && v.canManage && !live.cancelAtPeriodEnd && <button className="btn sm ghost" type="button" disabled={busy} onClick={() => setConfirm(true)}>Cancel plan</button>}
            {live && v.canManage && live.cancelAtPeriodEnd && <button className="btn sm" type="button" disabled={busy} onClick={resume}>Resume plan</button>}
            {v.canView && sub && !v.isDemo && <button className="btn sm subtle" type="button" disabled={busy} onClick={refresh}><Ico name="redo" />Refresh</button>}
          </div>
        </div>
        {live?.status === "past_due" && <div className="hint warn" role="alert">The last payment failed. {v.effective.grace ? "Your plan stays on for a short grace period." : ""} Update the payment method{live.manageUrl ? " with the Payment method button" : " at the payment provider"} to keep it.</div>}
        {live?.cancelAtPeriodEnd && <div className="hint">Cancelled: the plan stays until {day(live.periodEnd)}, then the brand moves to Free. Nothing is deleted.</div>}
        {!v.canManage && <p className="muted bl-small">Only the workspace owner can change the plan or payment details.</p>}
      </section>

      <section className="card2">
        <div className="h"><h3>Usage this month</h3><p>{v.enforcement === "enforce" ? "Over a limit, new actions ask for an upgrade. Nothing existing is removed." : "Limits are shown for information only and aren’t enforced yet."}</p></div>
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

      {v.canView && (
        <section className="card2">
          <div className="h"><h3>Payment history</h3><p>{v.isDemo ? "Simulated payments (DEMO)." : "Payments, failed payments and refunds reported by the payment provider."}</p></div>
          {!v.payments.length ? <Empty title="No payments yet">{v.provider || v.isDemo ? "Payments appear here after the first checkout." : "Nothing has been charged."}</Empty> : (
            <div className="tblwrap">
              <table className="tbl bl-pay">
                <thead><tr><th>Date</th><th>Description</th><th className="r">Amount</th><th>Status</th><th /></tr></thead>
                <tbody>
                  {v.payments.map((p) => (
                    <tr key={p.id}>
                      <td>{day(p.paidAt || p.createdAt)}</td>
                      <td>{p.description || p.plan}{p.failureReason ? <small className="bl-fail">{p.failureReason}</small> : null}</td>
                      <td className="r">{money(p.amountCents, p.currency)}{p.refundedCents ? <small> (−{money(p.refundedCents, p.currency)})</small> : null}</td>
                      <td><Pill map={PAY_STATUS} value={p.status} /></td>
                      <td className="r">{p.status !== "failed" && <button className="btn sm subtle" type="button" onClick={() => openReceipt(p)}>{v.isDemo ? "Sample receipt" : "Receipt"}</button>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {v.isDemo && (
        <section className="card2">
          <div className="h"><h3>DEMO controls</h3><p>Simulate what the payment provider would report. Only demo data changes.</p></div>
          <div className="bl-demo-ctl">
            {[["renew", "Simulate renewal"], ["fail_payment", "Simulate failed payment"], ["refund", "Simulate refund"], ["expire", "Simulate expiry"], ["reset", "Reset demo data"]].map(([a, l]) => (
              <button key={a} className="btn sm" type="button" disabled={busy} onClick={() => call(() => runDemo(a), `DEMO: ${l.toLowerCase()}`)}>{l}</button>
            ))}
          </div>
        </section>
      )}

      {confirm && (
        <Dialog title="Cancel your plan?" onClose={() => setConfirm(false)} actions={<><button className="btn sm ghost" type="button" onClick={() => setConfirm(false)}>Keep plan</button><button className="btn sm primary" type="button" disabled={busy} onClick={cancel}>Cancel at period end</button></>}>
          <p>Your plan stays until {day(live?.periodEnd)}. After that the brand moves to Free. Your data, automations and creators are kept.</p>
        </Dialog>
      )}
      {receipt && (
        <Dialog title="Sample receipt (DEMO)" onClose={() => setReceipt(null)} actions={<button className="btn sm primary" type="button" onClick={() => setReceipt(null)}>Close</button>}>
          <div className="bl-demo-banner"><Ico name="eye" /> DEMO · not a real receipt. No payment was made.</div>
          <dl className="bl-dl">
            <div><dt>Description</dt><dd>{receipt.description}</dd></div>
            <div><dt>Amount</dt><dd>{money(receipt.amountCents, receipt.currency)}</dd></div>
            <div><dt>Status</dt><dd>{PAY_STATUS[receipt.status]?.[1]}</dd></div>
            <div><dt>Date</dt><dd>{day(receipt.paidAt || receipt.createdAt)}</dd></div>
            <div><dt>Reference</dt><dd>{receipt.id}</dd></div>
          </dl>
        </Dialog>
      )}
      {dialogs}
    </>
  );
}
