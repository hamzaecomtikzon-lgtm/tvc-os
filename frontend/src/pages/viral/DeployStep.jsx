/* Viral Hooks, step 6: a summary of everything that goes live, then switch it on. */
import { useApp } from "../../context/app.js";
import { Ico } from "../../components/ui.jsx";
import { full, num, PROVIDER } from "./shared.jsx";

export default function DeployStep({ draft, ov, provider, saving, onBack, onDeploy }) {
  const { isAdmin, chName } = useApp();
  const d = draft.delivery, c = draft.criteria, b = draft.budgets;
  const ready = draft.products.some((p) => p.approved) && !!d.channel;
  const researched = draft.products.filter((p) => ov.latest[p.key]?.status === "done").length;
  const when = d.frequency === "daily" ? "Every day" : (d.days.join(", ") || "No days");
  const Row = ({ k, v }) => <div className="vh-sum-r"><span className="muted">{k}</span><span>{v}</span></div>;
  return (
    <div className="vh-step">
      <div className="vh-head"><div><h3>Deploy</h3><p className="muted">Check the summary, then switch Viral Hooks on. You can pause it or change anything later.</p></div></div>
      <div className="tile vh-sum">
        <Row k="Products" v={draft.products.map((p) => p.name + (p.approved ? "" : " (not approved: skipped)")).join(", ")} />
        <Row k="Researched" v={`${researched} of ${draft.products.length} products`} />
        <Row k="Data source" v={`${PROVIDER[provider.name]} Social Intelligence`} />
        <Row k="Viral means" v={`${num(c.minViews)}+ views${c.minGmv ? `, $${num(c.minGmv)}+ GMV` : ""}${c.minEngagement ? `, ${c.minEngagement}%+ engagement` : ""}, ${c.dateFrom ? `${c.dateFrom} to ${c.dateTo}` : `last ${c.days} days`}`} />
        <Row k="Research size" v={`Up to ${full(c.target)} videos a product; ${c.analyse} analysed in depth`} />
        <Row k="Report" v={`${d.hooks} hooks · ${when} at ${d.time}${d.timezone ? " " + d.timezone : ""} · #${chName(d.channel) || "no channel"}`} />
        <Row k="Approval" v={d.approval ? "A moderator approves each report first" : "Posted automatically"} />
        <Row k="Refresh" v={`Recent videos every ${d.refreshDays} day${d.refreshDays > 1 ? "s" : ""}`} />
        <Row k="Budgets" v={`${full(b.runTokens)} AI tokens a run, ${full(b.monthTokens)} a month; ${full(b.runApiCalls)} provider requests a run, ${full(b.monthApiCalls)} a month`} />
        <Row k="Privacy" v="No creator handles, TikTok links or video ids in reports or on screen" />
      </div>
      {!researched && <p className="hint warn"><Ico name="flame" />No product has been researched yet. The first scheduled report starts the research and is skipped if it doesn’t finish in time.</p>}
      <div className="vh-foot">
        <button className="btn" type="button" onClick={onBack}><Ico name="back" />Back</button>
        <span />
        <button className="btn primary" type="button" disabled={!isAdmin || !ready || saving} title={!ready ? "Approve a product and pick a channel first" : ""} onClick={onDeploy}><Ico name="bolt" />{saving ? "Deploying…" : ov.config.status === "draft" ? "Deploy Viral Hooks" : "Save changes"}</button>
      </div>
    </div>
  );
}
