/*
 * Platform admins: payment integrations. Whop status, environment, webhook URL, setup checklist,
 * a real "Verify connection" call, the plan catalogue, brand overrides and the webhook log.
 * Secret values never reach the browser: the server only says whether each one is set.
 * "Configured" means the settings are present; only "Verify connection" shows it actually works.
 */
import { useCallback, useEffect, useState } from "react";
import { useApp } from "../context/app.js";
import { api } from "../services/api.js";
import { Dialog, Empty, Ico, Skel } from "./ui.jsx";
import { money } from "./billing/common.jsx";
import { brandCopy } from "../lib/brand.js";

const when = (iso) => (iso ? new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "—");
const EVENT = { processed: "good", ignored: "line", unmatched: "rose", failed: "rose", received: "line" };

function StatusPills({ s, cfg, verified }) {
  const out = [];
  if (s.planned) out.push(["line", "Planned"]);
  else {
    out.push(s.configured ? ["good", "Configured"] : ["line", "Not configured"]);
    if (s.configured) out.push(verified?.ok ? ["good", "Connected"] : ["rose", "Verification required"]);
    if (s.active && s.environment) out.push(s.environment === "production" ? ["rose", "Live mode"] : ["line", "Sandbox mode"]);
  }
  if (cfg?.demo && s.id === "demo") out.push(["rose", "Demo mode"]);
  return <span className="pi-pills">{out.map(([c, l]) => <span key={l} className={"pill " + c}>{l}</span>)}</span>;
}

export default function PaymentIntegrations() {
  const { toast } = useApp();
  const [st, setSt] = useState(null);
  const [error, setError] = useState("");
  const [verified, setVerified] = useState(null);
  const [busy, setBusy] = useState(false);
  const [events, setEvents] = useState(null);
  const [filter, setFilter] = useState("");
  const [plansText, setPlansText] = useState(null);
  const [planErr, setPlanErr] = useState("");
  const [ov, setOv] = useState(null); // override form

  const load = useCallback(async () => {
    try { setSt(await api("GET", "/admin/billing")); setError(""); } catch (e) { setError(e.message); }
  }, []);
  const loadEvents = useCallback(async () => {
    try { setEvents((await api("GET", "/admin/billing/events" + (filter ? "?status=" + filter : ""))).events); } catch (e) { toast(e.message); }
  }, [filter, toast]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { loadEvents(); }, [loadEvents]);

  if (error) return <Empty title="Couldn’t load payment settings">{error}</Empty>;
  if (!st) return <Skel n={4} />;
  const w = st.providers.whop;
  const d = w.details || {};
  const cfg = st.config;

  const verify = async () => {
    setBusy(true);
    try { setVerified(await api("POST", "/admin/billing/verify", { provider: "whop" })); } catch (e) { setVerified({ ok: false, message: e.message }); }
    setBusy(false);
  };
  const reconcile = async () => {
    setBusy(true);
    try { const r = await api("POST", "/admin/billing/reconcile", {}); toast(`Re-read ${r.results.length} subscription(s) from Whop`); load(); } catch (e) { toast(e.message); }
    setBusy(false);
  };
  const retry = async (id) => {
    try { const r = await api("POST", `/admin/billing/events/${id}/retry`, {}); toast(r.ok ? `Event ${r.status}` : r.message); loadEvents(); } catch (e) { toast(e.message); }
  };
  const savePlans = async () => {
    setPlanErr("");
    let plans;
    try { plans = JSON.parse(plansText); } catch { return setPlanErr("That isn’t valid JSON."); }
    try { await api("PUT", "/admin/billing/plans", { plans }); setPlansText(null); toast("Plans saved"); load(); } catch (e) { setPlanErr(e.message); }
  };
  const resetPlans = async () => {
    try { await api("DELETE", "/admin/billing/plans"); toast("Back to the provisional plans"); load(); } catch (e) { toast(e.message); }
  };

  return (
    <div className="pi">
      <section className="card2">
        <div className="h"><h3>Billing</h3><p>Set on the backend (Railway variables). Values are never shown here.</p></div>
        <dl className="bl-dl pi-grid">
          <div><dt>Active provider</dt><dd>{cfg.provider === "none" ? "None (billing off)" : cfg.provider}</dd></div>
          <div><dt>Environment</dt><dd>{cfg.provider === "whop" ? (w.environment === "production" ? "Live (production)" : "Sandbox (test)") : "—"}</dd></div>
          <div><dt>Records count as</dt><dd>{cfg.mode}</dd></div>
          <div><dt>Enforcement</dt><dd>{cfg.enforcement === "enforce" ? "Enforced" : cfg.enforcement === "observe" ? "Observe only (nothing blocked)" : "Off"}</dd></div>
          <div><dt>Demo billing</dt><dd>{cfg.demo ? `On · admins${cfg.demoAccounts ? ` + ${cfg.demoAccounts} account(s)` : ""}` : "Off"}</dd></div>
          <div><dt>Grace period</dt><dd>{cfg.graceDays} days</dd></div>
          <div><dt>App URL</dt><dd>{cfg.appUrl || <span className="muted">Not set</span>}</dd></div>
          <div><dt>Webhook events</dt><dd>{Object.entries(st.events).map(([k, n]) => `${n} ${k}`).join(" · ") || "None yet"}</dd></div>
        </dl>
      </section>

      <section className="card2">
        <div className="h pi-h"><div><h3>Whop</h3><p>Checkout, memberships, payments and refunds.</p></div><StatusPills s={{ ...w, id: "whop" }} cfg={cfg} verified={verified} /></div>
        <dl className="bl-dl pi-grid">
          <div><dt>API key</dt><dd>{d.apiKey ? "Set" : "Missing"}</dd></div>
          <div><dt>Account ID</dt><dd>{d.accountId || "Missing"}</dd></div>
          <div><dt>Product ID</dt><dd>{d.productId || "Not set (optional)"}</dd></div>
          <div><dt>Webhook secret</dt><dd>{d.webhookSecret ? (d.webhookSecretFormat === "ok" ? "Set" : "Set, but doesn’t start with ws_") : "Missing"}</dd></div>
          <div><dt>API version</dt><dd>{d.apiVersionDate}</dd></div>
          <div><dt>Last webhook</dt><dd>{w.lastEvent ? `${w.lastEvent.type} · ${w.lastEvent.status} · ${when(w.lastEvent.received_at)}` : "None received"}</dd></div>
        </dl>
        <div className="pi-url"><span>Webhook URL</span><code>{w.webhookUrl}</code><button className="btn sm subtle" type="button" onClick={() => navigator.clipboard?.writeText(w.webhookUrl).then(() => toast("Copied"))}>Copy</button></div>
        {w.missing.length > 0 && <div className="hint warn">Missing: {w.missing.join(", ")}</div>}
        <h4 className="pi-sub">Plan variants</h4>
        <div className="tblwrap"><table className="tbl pi-var"><thead><tr><th>Plan</th><th>Cycle</th><th>Variable</th><th>Status</th></tr></thead><tbody>
          {(d.variants || []).map((v) => {
            const check = verified?.details?.variants?.find((x) => x.env === v.env);
            return <tr key={v.env}><td>{v.plan}</td><td>{v.cycle}</td><td><code>{v.env}</code></td><td>{!v.set ? <span className="pill line">Not set</span> : check ? <span className={"pill " + (check.ok ? "good" : "rose")} title={check.note || ""}>{check.ok ? "Verified" : "Problem"}</span> : <span className="pill line">Set</span>}</td></tr>;
          })}
        </tbody></table></div>
        <div className="pi-act">
          <button className="btn sm primary" type="button" disabled={busy || !d.apiKey} onClick={verify}>{busy ? "Checking…" : "Verify connection"}</button>
          <button className="btn sm" type="button" disabled={busy || !w.configured} onClick={reconcile}>Reconcile subscriptions</button>
        </div>
        {verified && <div className={"hint" + (verified.ok ? "" : " warn")} role="status">{verified.message}</div>}
      </section>

      <section className="card2">
        <div className="h pi-h"><div><h3>Stripe</h3><p>Planned. The billing system is provider-independent, so Stripe plugs into the same plans, subscriptions and webhooks.</p></div><StatusPills s={st.providers.stripe} /></div>
      </section>

      <section className="card2">
        <div className="h"><h3>Setup checklist</h3></div>
        <ol className="pi-check">
          {st.checklist.map((c) => (
            <li key={c.key} className={c.done ? "ok" : c.partial ? "part" : ""}>
              <span className="kb-ck"><Ico name={c.done ? "check" : c.done === null ? "help" : "x"} /></span>
              <span>{brandCopy(c.label)}{c.key === "verify" && verified && <small>{verified.ok ? " · passed just now" : " · failed"}</small>}</span>
            </li>
          ))}
        </ol>
      </section>

      <section className="card2">
        <div className="h pi-h"><div><h3>Plans</h3><p>{st.plans.custom ? `Edited by ${st.plans.updatedBy || "an admin"} · ${when(st.plans.updatedAt)}` : "Provisional defaults: not approved yet."} Prices are in cents; null limits are unlimited.</p></div>
          <div className="pi-act">{plansText === null ? <button className="btn sm" type="button" onClick={() => setPlansText(JSON.stringify(st.plans.plans, null, 2))}><Ico name="edit" />Edit</button> : null}{st.plans.custom && <button className="btn sm ghost" type="button" onClick={resetPlans}>Reset to defaults</button>}</div></div>
        {plansText === null ? (
          <div className="tblwrap"><table className="tbl"><thead><tr><th>Plan</th><th>Monthly</th><th>Yearly</th><th>Trial</th><th>Creators</th><th>Team</th><th>Outreach/mo</th></tr></thead><tbody>
            {st.plans.plans.map((p) => <tr key={p.key}><td>{p.name}{p.recommended ? " ★" : ""}</td><td>{p.contact ? "Contact" : money(p.monthly)}</td><td>{p.contact ? "Contact" : money(p.yearly)}</td><td>{p.trialDays ? p.trialDays + " days" : "—"}</td><td>{p.limits.managedCreators ?? "∞"}</td><td>{p.limits.teamMembers ?? "∞"}</td><td>{p.limits.outreachPerMonth ?? "∞"}</td></tr>)}
          </tbody></table></div>
        ) : (
          <>
            <textarea className="pi-json" rows={18} value={plansText} onChange={(e) => setPlansText(e.target.value)} spellCheck={false} aria-label="Plans JSON" />
            {planErr && <div className="ob-err">{planErr}</div>}
            <div className="pi-act"><button className="btn sm ghost" type="button" onClick={() => { setPlansText(null); setPlanErr(""); }}>Cancel</button><button className="btn sm primary" type="button" onClick={savePlans}>Save plans</button></div>
          </>
        )}
      </section>

      <section className="card2">
        <div className="h pi-h"><div><h3>Brand overrides</h3><p>Give a brand a plan without payment (partners, support). Recorded in that brand’s audit log.</p></div><button className="btn sm" type="button" onClick={() => setOv({ q: "", brands: [], ns: "", plan: "growth", reason: "", until: "" })}><Ico name="plus" />Add override</button></div>
        {!st.overrides.length ? <Empty title="No overrides" /> : (
          <div className="tblwrap"><table className="tbl"><thead><tr><th>Brand</th><th>Plan</th><th>Reason</th><th>Until</th><th>By</th><th /></tr></thead><tbody>
            {st.overrides.map((o) => <tr key={o.ns}><td>{o.brand || o.ns}</td><td>{o.plan_key}</td><td>{o.reason}</td><td>{o.until ? when(o.until) : "No end"}</td><td>{o.by}</td><td className="r"><button className="btn sm subtle" type="button" onClick={async () => { await api("DELETE", "/admin/billing/overrides/" + o.ns); load(); }}>Remove</button></td></tr>)}
          </tbody></table></div>
        )}
        {st.observations.length > 0 && (
          <>
            <h4 className="pi-sub">Would have been blocked this month (observe mode)</h4>
            <div className="tblwrap"><table className="tbl"><thead><tr><th>Brand</th><th>Limit</th><th>Plan</th><th>Times</th><th>Last</th></tr></thead><tbody>
              {st.observations.map((o) => <tr key={o.ns + o.key}><td>{o.brand || o.ns}</td><td>{o.key}</td><td>{o.plan_key}</td><td>{o.count}</td><td>{when(o.last_at)}</td></tr>)}
            </tbody></table></div>
          </>
        )}
      </section>

      <section className="card2">
        <div className="h pi-h"><div><h3>Webhook log</h3><p>Every event received, once per event id. Unmatched events never touch a brand; failed ones can be retried.</p></div>
          <select value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter events"><option value="">All</option>{Object.keys(EVENT).map((k) => <option key={k} value={k}>{k}</option>)}</select></div>
        {!events ? <Skel n={2} /> : !events.length ? <Empty title="No webhook events" /> : (
          <div className="tblwrap"><table className="tbl"><thead><tr><th>Received</th><th>Event</th><th>Status</th><th>Brand</th><th>Note</th><th /></tr></thead><tbody>
            {events.map((e) => <tr key={e.id}><td>{when(e.received_at)}</td><td><code>{e.type}</code></td><td><span className={"pill " + (EVENT[e.status] || "line")}>{e.status}</span>{e.attempts > 1 ? <small> ×{e.attempts}</small> : null}</td><td>{e.ns ? e.ns.slice(0, 8) : "—"}</td><td className="muted">{e.error || ""}</td><td className="r">{["failed", "unmatched"].includes(e.status) && <button className="btn sm subtle" type="button" onClick={() => retry(e.id)}>Retry</button>}</td></tr>)}
          </tbody></table></div>
        )}
      </section>

      {ov && (
        <Dialog title="Plan override" onClose={() => setOv(null)} actions={<><button className="btn sm ghost" type="button" onClick={() => setOv(null)}>Cancel</button><button className="btn sm primary" type="button" disabled={!ov.ns || !ov.reason.trim()} onClick={async () => {
          try { await api("PUT", "/admin/billing/overrides", { ns: ov.ns, plan: ov.plan, reason: ov.reason, until: ov.until || null }); setOv(null); toast("Override saved"); load(); } catch (e) { toast(e.message); }
        }}>Save override</button></>}>
          <div className="ob-form">
            <label>Brand (name or owner email)<input value={ov.q} onChange={async (e) => {
              const q = e.target.value; setOv((o) => ({ ...o, q, ns: "" }));
              if (q.trim().length >= 2) { try { const r = await api("GET", "/admin/billing/brands?q=" + encodeURIComponent(q.trim())); setOv((o) => (o && o.q === q ? { ...o, brands: r.brands } : o)); } catch { /* keep typing */ } }
            }} /></label>
            {ov.brands.length > 0 && !ov.ns && <div className="pi-brands">{ov.brands.map((b) => <button key={b.ns} type="button" className="btn sm subtle" onClick={() => setOv((o) => ({ ...o, ns: b.ns, q: `${b.brand} (${b.email})` }))}>{b.brand} · {b.email} · {b.plan}</button>)}</div>}
            <label>Plan<select value={ov.plan} onChange={(e) => setOv((o) => ({ ...o, plan: e.target.value }))}>{st.plans.plans.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}</select></label>
            <label>Reason (goes in the brand’s audit log)<input value={ov.reason} maxLength={200} onChange={(e) => setOv((o) => ({ ...o, reason: e.target.value }))} /></label>
            <label>Until (optional)<input type="date" value={ov.until} onChange={(e) => setOv((o) => ({ ...o, until: e.target.value }))} /></label>
          </div>
        </Dialog>
      )}
    </div>
  );
}
