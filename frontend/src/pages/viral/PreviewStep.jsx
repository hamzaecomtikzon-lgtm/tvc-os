/*
 * Viral Hooks, step 5: run the research for each product (a background job), watch it, review the results,
 * and see the Discord report exactly as it would be posted. A test report goes to the moderators' channel only.
 */
import { useEffect, useState } from "react";
import { useApp } from "../../context/app.js";
import { Ico } from "../../components/ui.jsx";
import { errText, vh } from "./shared.jsx";
import Results, { RunProgress, useRun } from "./Results.jsx";

export function ReportPreview({ productKey, stamp }) {
  const [rep, setRep] = useState(null);
  useEffect(() => {
    let live = true;
    vh.preview(productKey).then((r) => live && setRep(r)).catch((e) => live && setRep({ error: errText(e) }));
    return () => { live = false; };
  }, [productKey, stamp]);
  if (!rep) return <div className="skel" style={{ height: 120 }} />;
  if (rep.error) return <p className="muted">{rep.error}</p>;
  return (
    <div className="vh-discord" aria-label="Report preview">
      {!rep.hooks && <p className="hint warn"><Ico name="flame" />No hooks to send yet: the report would be skipped.</p>}
      {rep.messages.map((m, i) => <div key={i} className="vh-dmsg">{m.text}</div>)}
    </div>
  );
}

export default function PreviewStep({ draft, ov, reload, onBack, onNext }) {
  const { isAdmin, toast } = useApp();
  const products = ov.config.products;
  const [sel, setSel] = useState(products[0]?.key);
  const p = products.find((x) => x.key === sel) || products[0];
  const [runId, setRunId] = useState(null);
  const [busy, setBusy] = useState(null);
  const [stamp, setStamp] = useState(0);
  const latest = p ? ov.latest[p.key] : null;
  const id = runId?.key === p?.key ? runId.id : latest?.id;
  const run = useRun(id, () => { reload(); setStamp(Date.now()); });

  const start = async () => {
    setBusy("start");
    try { const r = await vh.research(p.key); setRunId({ key: p.key, id: r.run.id }); }
    catch (e) { toast(errText(e)); } finally { setBusy(null); }
  };
  const test = async () => {
    setBusy("test");
    try { await vh.report(p.key, true); toast("Test report sent to your moderators’ channel"); }
    catch (e) { toast(errText(e)); } finally { setBusy(null); }
  };
  const active = run && (run.status === "queued" || run.status === "running");
  const anyDone = products.some((x) => ov.latest[x.key]?.status === "done") || run?.status === "done";

  return (
    <div className="vh-step">
      <div className="vh-head">
        <div><h3>Preview</h3><p className="muted">Run the research, check the results and see the report before anything is posted.</p></div>
      </div>
      {products.length > 1 && (
        <div className="vh-tabs" role="tablist">
          {products.map((x) => <button key={x.key} role="tab" type="button" aria-selected={x.key === p.key} className={x.key === p.key ? "on" : ""} onClick={() => setSel(x.key)}>{x.name}</button>)}
        </div>
      )}
      {!p && <p className="muted">Add a product first.</p>}
      {p && !p.approved && <p className="hint warn"><Ico name="flame" />Approve this product’s intelligence before researching it.</p>}
      {p && (
        <>
          <div className="tile vh-runbar">
            {run ? <RunProgress run={run} /> : <p className="muted">This product hasn’t been researched yet. Research collects up to {draft.criteria.target.toLocaleString("en-US")} relevant videos and runs in the background: you can leave this page.</p>}
            <div className="row-acts">
              {!active && <button className="btn primary sm" type="button" disabled={!isAdmin || !p.approved || busy === "start"} onClick={start}><Ico name="search" />{run ? "Research again" : "Start research"}</button>}
              {active && <button className="btn sm" type="button" disabled={!isAdmin} onClick={() => vh.act(run.id, "cancel").catch((e) => toast(errText(e)))}><Ico name="x" />Cancel</button>}
              {run?.status === "failed" && <button className="btn sm" type="button" disabled={!isAdmin} onClick={() => vh.act(run.id, "retry").then((r) => setRunId({ key: p.key, id: r.run.id })).catch((e) => toast(errText(e)))}><Ico name="redo" />Retry from where it stopped</button>}
            </div>
          </div>
          {run?.status === "done" && (
            <>
              <Results run={run} onChange={() => setStamp(Date.now())} />
              <div className="sec-t" style={{ marginTop: 20 }}>Report preview</div>
              <p className="muted small">Exactly what your bot would post. Creator handles and TikTok links are never included.</p>
              <ReportPreview productKey={p.key} stamp={stamp} />
              <div className="row-acts"><button className="btn sm" type="button" disabled={!isAdmin || busy === "test"} onClick={test}><Ico name="send" />{busy === "test" ? "Sending…" : "Send a test report to moderators"}</button></div>
            </>
          )}
        </>
      )}
      <div className="vh-foot">
        <button className="btn" type="button" onClick={onBack}><Ico name="back" />Back</button>
        <span className="muted">{anyDone ? "" : "Research before deploying, so the first report has results to send."}</span>
        <button className="btn primary" type="button" onClick={onNext}>Continue to Deploy<Ico name="arrow" /></button>
      </div>
    </div>
  );
}
