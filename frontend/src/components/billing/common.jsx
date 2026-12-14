/*
 * Shared billing pieces: the data hook, formatting, status labels, plan cards with the monthly/yearly
 * toggle and the feature comparison. Everything shown comes from GET /api/billing; no prices or
 * limits are hardcoded here.
 */
import { useCallback, useEffect, useState } from "react";
import { api } from "../../services/api.js";
import { Ico } from "../ui.jsx";
import { brandCopy } from "../../lib/brand.js";

/** Billing state for the signed-in brand. `{ data, error, loading, reload }` */
export function useBilling() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const reload = useCallback(async () => {
    try {
      const d = await api("GET", "/billing");
      setData(d); setError("");
      window.dispatchEvent(new CustomEvent("kreo:billing", { detail: d })); // keeps the sidebar's plan card in step
      return d;
    } catch (e) { setError(e.message); return null; }
  }, []);
  useEffect(() => {
    reload();
    // Another screen (checkout, sidebar, another billing panel) changed billing: refresh this one too.
    const on = (e) => { if (e.detail?.source === "action") reload(); };
    window.addEventListener("kreo:billing-changed", on);
    return () => window.removeEventListener("kreo:billing-changed", on);
  }, [reload]);
  return { data, error, loading: !data && !error, reload };
}

/** Tell every billing screen that something changed (they reload). */
export const billingChanged = () => window.dispatchEvent(new CustomEvent("kreo:billing-changed", { detail: { source: "action" } }));
/** A fresh id per user intent: the server never runs the same id twice (double clicks, retries). */
export const requestId = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

export const money = (cents, currency = "usd") =>
  cents === null || cents === undefined ? "—" : new Intl.NumberFormat("en-US", { style: "currency", currency: String(currency || "usd").toUpperCase(), minimumFractionDigits: 2 }).format(cents / 100);
export const moneyShort = (cents) => (cents === null || cents === undefined ? "—" : "$" + (cents / 100).toLocaleString("en-US", { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 }));
export const day = (iso) => (iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "—");
export const dateTime = (iso) => (iso ? new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : "—");
export const limitText = (v) => (v === null || v === undefined ? "Unlimited" : v.toLocaleString("en-US"));
export const cycleText = (c) => (c === "yearly" ? "Yearly" : c === "monthly" ? "Monthly" : "—");
export const per = (c) => (c === "yearly" ? "/ year" : "/ month");

export const SUB_STATUS = {
  trialing: ["good", "Trial"], active: ["good", "Active"], past_due: ["rose", "Past due"], incomplete: ["line", "Incomplete"],
  canceled: ["line", "Cancelled"], expired: ["line", "Expired"], replaced: ["line", "Replaced"],
};
export const PAY_STATUS = { paid: ["good", "Paid"], pending: ["line", "Pending"], failed: ["rose", "Failed"], refunded: ["line", "Refunded"], partially_refunded: ["line", "Partially refunded"] };
export const END_REASON = { canceled: "Cancelled", unpaid: "Unpaid (grace period ended)", trial_canceled: "Trial cancelled" };
export const Pill = ({ map, value }) => { const [cls, label] = map[value] || ["line", value]; return <span className={"pill " + cls}>{label}</span>; };

/** The status line shown next to the plan: "Active", "Active · cancels Jan 7", "Past due", … */
export function subStatus(sub) {
  if (!sub) return ["line", "No subscription"];
  if (sub.cancelAtPeriodEnd && ["active", "trialing"].includes(sub.status)) return ["rose", `${sub.status === "trialing" ? "Trial" : "Active"} · cancels ${day(sub.periodEnd)}`];
  return SUB_STATUS[sub.status] || ["line", sub.status];
}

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

/** Plan cards. `onPick(plan, cycle, kind)` with kind: upgrade | downgrade | switch | contact. */
export function PlanCards({ data, cycle, onPick, busy }) {
  const { plans, effective, subscription } = data;
  const current = effective.plan;
  const live = subscription && ["trialing", "active", "past_due"].includes(subscription.status) ? subscription : null;
  return (
    <div className="bl-plans">
      {plans.map((p) => {
        const isCur = p.key === current && (!live || live.cycle === cycle || p.key === "free");
        const scheduled = live?.scheduledPlan === p.key && (live.scheduledCycle || live.cycle) === cycle;
        const price = cycle === "yearly" ? p.yearly : p.monthly;
        let kind = rank(plans, p.key) > rank(plans, current) ? "upgrade" : rank(plans, p.key) < rank(plans, current) ? "downgrade" : "switch";
        if (p.contact) kind = "contact";
        const label = isCur ? "Current plan" : scheduled ? "Scheduled" : kind === "contact" ? "Contact sales" : kind === "upgrade" ? `Upgrade to ${p.name}` : kind === "downgrade" ? (p.key === "free" ? "Move to Free" : `Downgrade to ${p.name}`) : `Switch to ${cycle}`;
        const save = cycle === "yearly" ? yearlySaving(p) : 0;
        return (
          <div key={p.key} className={"bl-plan" + (isCur ? " cur" : "") + (p.recommended ? " rec" : "")}>
            <div className="bl-plan-top">
              <b>{p.name}</b>
              {isCur ? <span className="pill good">Current</span> : scheduled ? <span className="pill line">Scheduled</span> : p.recommended ? <span className="pill rose">Recommended</span> : null}
            </div>
            <p className="bl-tag">{brandCopy(p.tagline)}</p>
            <div className="bl-price">
              {p.contact ? <span>Custom</span> : <>{moneyShort(price)}<small>{price ? (cycle === "yearly" ? " /year" : " /month") : ""}</small></>}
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
            <button className={"btn sm" + (p.recommended && !isCur ? " primary" : "")} type="button" disabled={isCur || scheduled || busy} onClick={() => onPick(p, cycle, kind)}>{label}</button>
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
            <tr key={f.key}><td>{brandCopy(f.label)}</td>{plans.map((p) => <td key={p.key}>{p.features[f.key] ? <Ico name="check" /> : <span className="muted">—</span>}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
