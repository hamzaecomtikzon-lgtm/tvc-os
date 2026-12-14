/*
 * The deployed Viral Hooks dashboard: status, pause/resume, run research or a report now, send a test,
 * edit any step, the latest results per product, research history, and delivery history with failures.
 */
import { useEffect, useState } from "react";
import { useApp } from "../../context/app.js";
import { Ico, Tabs } from "../../components/ui.jsx";
import { PROVIDER, RUN_STATE, errText, full, vh, when } from "./shared.jsx";
import Results, { RunProgress, useRun } from "./Results.jsx";
import { ReportPreview } from "./PreviewStep.jsx";

const DRAFT = { pending: ["warn", "Waiting for approval"], approved: ["good", "Approved"], posted: ["good", "Posted"], sent: ["good", "Posted"], rejected: ["rose", "Rejected"], failed: ["rose", "Failed"] };
const DELIVERY = { posted: ["good", "Posted"], awaiting_approval: ["warn", "Waiting for approval"], failed: ["rose", "Failed"], claimed: ["line", "In progress"] };

function History({ product, onOpen }) {
  const [runs, setRuns] = useState(null);
  useEffect(() => { vh.runs(product).then((r) => setRuns(r.runs)).catch(() => setRuns([])); }, [product]);
  if (!runs) return <div className="skel" style={{ height: 120 }} />;
  if (!runs.length) return <p className="muted">No research yet.</p>;
  return (
    <table className="vh-table">
      <thead><tr><th>Started</th><th>Kind</th><th>Status</th><th>Researched</th><th>Qualifying</th><th>Requests</th><th>AI tokens</th><th /></tr></thead>
      <tbody>{runs.map((r) => {
        const [tone, label] = RUN_STATE[r.status] || ["line", r.status];
        const t = Object.values(r.usage || {}).reduce((a, s) => a + (s.input || 0) + (s.output || 0), 0);
        return <tr key={r.id}><td>{when(r.createdAt)}</td><td>{r.kind === "incremental" ? "Refresh" : "Full"}</td><td><span className={"pill " + tone}>{label}</span></td><td>{full(r.researched)}</td><td>{full(r.qualifying)}</td><td>{full(r.apiCalls)}</td><td>{full(t)}</td><td>{r.status === "done" && <button className="btn sm ghost" type="button" onClick={() => onOpen(r.id)}>Open</button>}</td></tr>;
      })}</tbody>
    </table>
  );
}

function Deliveries({ names }) {
  const [data, setData] = useState(null);
  useEffect(() => { vh.deliveries().then(setData).catch(() => setData({ deliveries: [], drafts: [] })); }, []);
  if (!data) return <div className="skel" style={{ height: 120 }} />;
  return (
    <>
      <div className="sec-t">Reports</div>
      {!data.drafts.length ? <p className="muted">No reports yet.</p> : (
        <table className="vh-table">
          <thead><tr><th>Created</th><th>Report</th><th>Channel</th><th>Status</th><th>Note</th></tr></thead>
          <tbody>{data.drafts.map((d) => { const [tone, label] = DRAFT[d.status] || ["line", d.status]; return <tr key={d.id}><td>{when(d.createdAt)}</td><td>{d.name}{d.test ? " · test" : ""}</td><td>{d.channelName ? "#" + d.channelName : "–"}</td><td><span className={"pill " + tone}>{label}</span></td><td className="muted">{d.error || (d.postedAt ? "Posted " + when(d.postedAt) : "")}</td></tr>; })}</tbody>
        </table>
      )}
      <div className="sec-t" style={{ marginTop: 18 }}>Scheduled deliveries</div>
      {!data.deliveries.length ? <p className="muted">No scheduled deliveries yet.</p> : (
        <table className="vh-table">
          <thead><tr><th>Day</th><th>Product</th><th>Status</th><th>Failure</th></tr></thead>
          <tbody>{data.deliveries.map((d) => { const [tone, label] = DELIVERY[d.status] || ["line", d.status]; return <tr key={d.productKey + d.day}><td>{d.day}</td><td>{names[d.productKey] || d.productKey}</td><td><span className={"pill " + tone}>{label}</span></td><td className="err">{d.error || ""}</td></tr>; })}</tbody>
        </table>
      )}
    </>
  );
}

export default function Manage({ ov, reload, onEdit }) {
  const { isAdmin, toast, chName } = useApp();
  const cfg = ov.config;
  const [sel, setSel] = useState(cfg.products[0]?.key);
  const [tab, setTab] = useState("results");
  const [open, setOpen] = useState(null);
  const [busy, setBusy] = useState(null);
  const [stamp, setStamp] = useState(0);
  const p = cfg.products.find((x) => x.key === sel) || cfg.products[0];
  const runId = open || (p && ov.latest[p.key]?.id);
  const run = useRun(runId, () => reload());
  const act = async (what, fn, ok) => { setBusy(what); try { await fn(); if (ok) toast(ok); await reload(); setStamp(Date.now()); } catch (e) { toast(errText(e)); } finally { setBusy(null); } };
  const paused = cfg.status === "paused";
  const active = run && (run.status === "queued" || run.status === "running");
  const spent = ov.spent.input + ov.spent.output;

  return (
    <div className="vh-manage">
      <div className="tile vh-status">
        <div>
          <span className={"pill " + (paused ? "line" : "good")}>{paused ? "Paused" : "On"}</span>
          <span className="muted small">{cfg.products.length} product{cfg.products.length === 1 ? "" : "s"} · {cfg.delivery.frequency === "daily" ? "daily" : cfg.delivery.days.join(", ")} at {cfg.delivery.time} · #{chName(cfg.delivery.channel)} · {cfg.delivery.approval ? "needs approval" : "posts automatically"} · {PROVIDER[ov.provider.name]}</span>
          <span className="muted small">This month: {full(spent)} of {full(cfg.budgets.monthTokens)} AI tokens, {full(ov.spent.apiCalls)} of {full(cfg.budgets.monthApiCalls)} provider requests.</span>
        </div>
        <div className="row-acts">
          <button className="btn sm" type="button" disabled={!isAdmin || !!busy} onClick={() => act("pause", () => vh.save({ status: paused ? "active" : "paused" }), paused ? "Viral Hooks resumed" : "Viral Hooks paused")}>{paused ? "Resume" : "Pause"}</button>
          <button className="btn sm" type="button" disabled={!isAdmin} onClick={() => onEdit(1)}><Ico name="edit" />Edit setup</button>
        </div>
      </div>

      {cfg.products.length > 1 && (
        <div className="vh-tabs" role="tablist">
          {cfg.products.map((x) => <button key={x.key} role="tab" type="button" aria-selected={x.key === p.key} className={x.key === p.key ? "on" : ""} onClick={() => { setSel(x.key); setOpen(null); }}>{x.name}</button>)}
        </div>
      )}

      {p && (
        <div className="tile vh-runbar">
          {run ? <RunProgress run={run} /> : <p className="muted">{p.name} hasn’t been researched yet.</p>}
          <div className="row-acts">
            {!active && <button className="btn sm primary" type="button" disabled={!isAdmin || !p.approved || !!busy} onClick={() => act("research", async () => { const r = await vh.research(p.key); setOpen(r.run.id); }, "Research started")}><Ico name="search" />Run research now</button>}
            {active && <button className="btn sm" type="button" disabled={!isAdmin} onClick={() => act("cancel", () => vh.act(run.id, "cancel"), "Research cancelled")}><Ico name="x" />Cancel</button>}
            {run?.status === "failed" && <button className="btn sm" type="button" disabled={!isAdmin || !!busy} onClick={() => act("retry", async () => { const r = await vh.act(run.id, "retry"); setOpen(r.run.id); })}><Ico name="redo" />Retry</button>}
            <button className="btn sm" type="button" disabled={!isAdmin || !!busy} onClick={() => act("test", () => vh.report(p.key, true), "Test report sent to your moderators’ channel")}><Ico name="send" />Send test report</button>
            <button className="btn sm" type="button" disabled={!isAdmin || !!busy || paused} title={paused ? "Resume first" : ""} onClick={() => act("send", async () => { const r = await vh.report(p.key, false); toast(r.waitingApproval ? "Report sent for approval" : r.posted ? "Report posted" : r.error || "The report wasn’t posted"); })}><Ico name="bolt" />Send report now</button>
          </div>
        </div>
      )}

      <Tabs tabs={[["results", "Results"], ["report", "Report preview"], ["research", "Research history"], ["deliveries", "Delivery history"]]} value={tab} onChange={setTab} />
      {tab === "results" && (run?.status === "done" ? <Results key={run.id} run={run} onChange={() => setStamp(Date.now())} /> : <p className="muted">Results show here when research finishes.</p>)}
      {tab === "report" && p && <ReportPreview productKey={p.key} stamp={stamp} />}
      {tab === "research" && p && <History product={p.key} onOpen={(id) => { setOpen(id); setTab("results"); }} />}
      {tab === "deliveries" && <Deliveries names={Object.fromEntries(cfg.products.map((x) => [x.key, x.name]))} />}
    </div>
  );
}
