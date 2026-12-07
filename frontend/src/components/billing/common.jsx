/*
 * Shared billing pieces: the data hook, money/date formatting, status labels, plan cards with the
 * monthly/yearly toggle, the feature comparison table, and the DEMO checkout dialog.
 * Everything shown comes from GET /api/billing; no prices or limits are hardcoded here.
 */
import { useCallback, useEffect, useState } from "react";
import { api } from "../../services/api.js";
import { Dialog, Ico } from "../ui.jsx";

/** Billing state for the signed-in brand. `{ data, error, loading, reload }` */
export function useBilling() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const reload = useCallback(async () => {
    try {
      const d = await api("GET", "/billing");
      setData(d); setError("");
      window.dispatchEvent(new CustomEvent("kreo:billing", { detail: d })); // keeps the sidebar's plan card in step
    } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { reload(); }, [reload]);
  return { data, error, loading: !data && !error, reload };
}

export const money = (cents, currency = "usd") =>
  cents === null || cents === undefined ? "—" : new Intl.NumberFormat("en-US", { style: "currency", currency: currency.toUpperCase(), minimumFractionDigits: cents % 100 ? 2 : 0 }).format(cents / 100);
export const day = (iso) => (iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "—");
export const limitText = (v) => (v === null || v === undefined ? "Unlimited" : v.toLocaleString("en-US"));

export const SUB_STATUS = {
  trialing: ["good", "Trial"], active: ["good", "Active"], past_due: ["rose", "Payment failed"], incomplete: ["line", "Waiting for payment"],
  canceled: ["line", "Cancelled"], expired: ["line", "Expired"], replaced: ["line", "Replaced"],
};
export const PAY_STATUS = { paid: ["good", "Paid"], pending: ["line", "Pending"], failed: ["rose", "Failed"], refunded: ["line", "Refunded"], partially_refunded: ["line", "Partly refunded"] };
export const Pill = ({ map, value }) => { const [cls, label] = map[value] || ["line", value]; return <span className={"pill " + cls}>{label}</span>; };

export function CycleToggle({ cycle, setCycle }) {
  return (
    <div className="seg bl-cycle" role="group" aria-label="Billing cycle">
      <button type="button" className={cycle === "monthly" ? "on" : ""} aria-pressed={cycle === "monthly"} onClick={() => setCycle("monthly")}>Monthly</button>
      <button type="button" className={cycle === "yearly" ? "on" : ""} aria-pressed={cycle === "yearly"} onClick={() => setCycle("yearly")}>Yearly</button>
    </div>
  );
}

const rank = (plans, key) => plans.findIndex((p) => p.key === key);
const yearlySaving = (p) => (p.monthly && p.yearly ? Math.round((1 - p.yearly / (p.monthly * 12)) * 100) : 0);

/**
 * Plan cards. `onPick(plan, cycle, kind)` with kind: upgrade | downgrade | switch | contact.
 * `current` is the effective plan key; `currentCycle` the subscription's cycle (if any).
 */
export function PlanCards({ data, cycle, onPick, busy }) {
  const { plans, effective, subscription } = data;
  const current = effective.plan;
  const curCycle = subscription && ["trialing", "active", "past_due"].includes(subscription.status) ? subscription.cycle : null;
  return (
    <div className="bl-plans">
      {plans.map((p) => {
        const isCur = p.key === current && (!curCycle || curCycle === cycle || p.key === "free");
        const price = cycle === "yearly" ? p.yearly : p.monthly;
        let kind = rank(plans, p.key) > rank(plans, current) ? "upgrade" : rank(plans, p.key) < rank(plans, current) ? "downgrade" : "switch";
        if (p.contact) kind = "contact";
        const label = isCur ? "Current plan" : kind === "contact" ? "Contact sales" : kind === "upgrade" ? `Upgrade to ${p.name}` : kind === "downgrade" ? (p.key === "free" ? "Move to Free" : `Downgrade to ${p.name}`) : `Switch to ${cycle}`;
        const save = cycle === "yearly" ? yearlySaving(p) : 0;
        return (
          <div key={p.key} className={"bl-plan" + (isCur ? " cur" : "") + (p.recommended ? " rec" : "")}>
            <div className="bl-plan-top">
              <b>{p.name}</b>
              {isCur ? <span className="pill good">Current</span> : p.recommended ? <span className="pill rose">Recommended</span> : null}
            </div>
            <p className="bl-tag">{p.tagline}</p>
            <div className="bl-price">
              {p.contact ? <span>Custom</span> : <>{money(price)}<small>{price ? (cycle === "yearly" ? " /year" : " /month") : ""}</small></>}
            </div>
            <div className="bl-sub">
              {save > 0 && <span className="pill good">Save {save}%</span>}
              {p.trialDays > 0 && !p.contact && <span className="muted">{p.trialDays}-day trial</span>}
            </div>
            <ul>
              {[["managedCreators", "creators"], ["teamMembers", "team members"], ["outreachPerMonth", "outreach / month"], ["aiMessagesPerMonth", "AI generations / month"]].map(([k, l]) => (
                <li key={k}><b>{limitText(p.limits[k])}</b> {l}</li>
              ))}
            </ul>
            <button className={"btn sm" + (p.recommended && !isCur ? " primary" : "")} type="button" disabled={isCur || busy} onClick={() => onPick(p, cycle, kind)}>{label}</button>
          </div>
        );
      })}
    </div>
  );
}

/** Feature and limit comparison across every plan. */
export function Compare({ data }) {
  const { plans, usage, features } = data;
  return (
    <div className="tblwrap bl-compare">
      <table className="tbl">
        <thead><tr><th>Limits</th>{plans.map((p) => <th key={p.key} className={p.key === data.effective.plan ? "cur" : ""}>{p.name}</th>)}</tr></thead>
        <tbody>
          {usage.map((u) => (
            <tr key={u.key}><td>{u.label}{u.per === "month" ? " / month" : ""}</td>{plans.map((p) => <td key={p.key}>{limitText(p.limits[u.key])}</td>)}</tr>
          ))}
          <tr className="bl-sec"><td colSpan={plans.length + 1}>Features</td></tr>
          {features.map((f) => (
            <tr key={f.key}><td>{f.label}</td>{plans.map((p) => <td key={p.key}>{p.features[f.key] ? <Ico name="check" /> : <span className="muted">—</span>}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * DEMO checkout: clearly a simulation. Asks for no card details, charges nothing, grants nothing real.
 */
export function DemoCheckout({ plan, cycle, onClose, onDone, run }) {
  const [busy, setBusy] = useState(false);
  const [trial, setTrial] = useState(false);
  const go = async (outcome) => {
    setBusy(true);
    try { onDone(await run("checkout", { plan: plan.key, cycle, outcome, trial })); } finally { setBusy(false); }
  };
  return (
    <Dialog title="DEMO checkout (simulated)" onClose={onClose} actions={<>
      <button className="btn sm ghost" type="button" onClick={onClose}>Cancel</button>
      <button className="btn sm" type="button" disabled={busy} onClick={() => go("fail")}>Simulate a declined payment</button>
      <button className="btn sm primary" type="button" disabled={busy} onClick={() => go("success")}>Simulate a successful payment</button>
    </>}>
      <div className="bl-demo-banner"><Ico name="eye" /> DEMO MODE · nothing is charged, no card details are collected, and no real plan is activated.</div>
      <dl className="bl-dl">
        <div><dt>Plan</dt><dd>{plan.name} · {cycle}</dd></div>
        <div><dt>Simulated price</dt><dd>{money(cycle === "yearly" ? plan.yearly : plan.monthly)} {cycle === "yearly" ? "per year" : "per month"}</dd></div>
      </dl>
      {plan.trialDays > 0 && <label className="bl-check"><input type="checkbox" checked={trial} onChange={(e) => setTrial(e.target.checked)} /> Start with the {plan.trialDays}-day trial</label>}
      <p className="muted bl-small">In live mode this step opens the payment provider’s secure checkout page instead.</p>
    </Dialog>
  );
}
