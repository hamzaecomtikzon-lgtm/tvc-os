/*
 * The Viral Hooks automation (internal key "viral_research"): a six-step setup, then a dashboard to manage it.
 * The setup is kept in this tab until Preview (saved there, so research can start) and Deploy (switched on).
 * The older weekly "Viral hooks" automation (key "viral_hooks") is separate and unchanged.
 */
import { useCallback, useEffect, useState } from "react";
import { useApp } from "../../context/app.js";
import { Ico, PageHead, Skel } from "../../components/ui.jsx";
import { PROVIDER, VhSteps, errText, vh } from "./shared.jsx";
import ProductsStep from "./ProductsStep.jsx";
import IntelStep from "./IntelStep.jsx";
import CriteriaStep from "./CriteriaStep.jsx";
import DeliveryStep from "./DeliveryStep.jsx";
import PreviewStep from "./PreviewStep.jsx";
import DeployStep from "./DeployStep.jsx";
import Manage from "./Manage.jsx";

const draftOf = (cfg) => ({ products: cfg.products, criteria: cfg.criteria, delivery: cfg.delivery, budgets: cfg.budgets });

export default function ViralWizard() {
  const { view, setView, go, isAdmin, toast } = useApp();
  const wz = view.wz;
  const [ov, setOv] = useState(null);
  const [error, setError] = useState(null);
  const [draft, setDraft] = useState(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => vh.overview().then((o) => { setOv(o); setDraft((d) => d || draftOf(o.config)); setError(null); return o; }).catch((e) => setError(errText(e))), []);
  useEffect(() => { load(); }, [load]);

  // A deployed automation opens on its dashboard unless a step was asked for.
  const vstep = wz.vstep ?? (ov && ov.config.status !== "draft" ? "manage" : 1);
  const to = (n) => setView({ wz: { ...wz, vstep: n } });
  const save = async (extra = {}) => {
    setSaving(true);
    try { const o = await vh.save({ ...draft, ...extra }); setOv(o); setDraft(draftOf(o.config)); return o; }
    catch (e) { toast(errText(e)); return null; }
    finally { setSaving(false); }
  };

  if (error) return <div className="wz"><PageHead title="Viral Hooks" /><div className="tile"><p className="err">{error}</p><button className="btn sm" type="button" onClick={load}><Ico name="redo" />Try again</button></div></div>;
  if (!ov || !draft) return <div className="wz"><PageHead title="Viral Hooks" /><div className="vh-load"><Skel n={4} /></div></div>;

  const provider = ov.provider;
  const head = (
    <PageHead title="Viral Hooks" desc="Discover winning content trends and generate product-specific viral hooks using Social Intelligence.">
      {provider.name && <span className="pill line" title="Where the research data comes from"><Ico name="plug" />{PROVIDER[provider.name]} Social Intelligence</span>}
      {vstep !== "manage" && ov.config.status !== "draft" && <button className="btn" type="button" onClick={() => to("manage")}><Ico name="chart" />Dashboard</button>}
      <button className="btn ghost" type="button" onClick={() => go("automations", { wz: null })}>Close</button>
    </PageHead>
  );

  if (!provider.name) {
    return (
      <div className="wz vh">{head}
        <div className="tile vh-noprov">
          <span className="wz-ic"><Ico name="plug" /></span>
          <div>
            <b>Connect a CRM with Social Intelligence to research videos</b>
            <p className="muted">{provider.reason || "Viral Hooks researches TikTok Shop videos through your CRM’s Social Intelligence."} It works with Reacher, Euka or Cruva (with market data): connect the one you already use. No sample data is shown instead of real research.</p>
            <button className="btn primary sm" type="button" onClick={() => go("workspace", { set: "crm" })}>Open CRM &amp; data</button>
          </div>
        </div>
      </div>
    );
  }

  if (vstep === "manage") return <div className="wz vh">{head}<Manage ov={ov} reload={load} onEdit={(n) => { setDraft(draftOf(ov.config)); to(n); }} /></div>;

  const common = { draft, setDraft, provider, aiReady: ov.aiReady };
  const step = Number(vstep) || 1;
  const body = {
    1: <ProductsStep {...common} onNext={() => to(2)} />,
    2: <IntelStep {...common} onBack={() => to(1)} onNext={() => to(3)} />,
    3: <CriteriaStep {...common} onBack={() => to(2)} onNext={() => to(4)} />,
    4: <DeliveryStep {...common} onBack={() => to(3)} onNext={async () => { if (await save()) to(5); }} />,
    5: <PreviewStep {...common} ov={ov} reload={load} onBack={() => to(4)} onNext={() => to(6)} />,
    6: <DeployStep {...common} ov={ov} saving={saving} onBack={() => to(5)} onDeploy={async () => { const o = await save({ status: "active" }); if (o) { toast("Viral Hooks deployed"); setView({ wz: { ...wz, vstep: "manage" } }); } }} />,
  }[step];

  return (
    <div className="wz vh">{head}
      {!isAdmin && <p className="hint"><Ico name="lock" />Only owners and admins can change Viral Hooks. You can look around.</p>}
      <VhSteps current={step} onPick={to} />
      {saving && step === 4 ? <div className="vh-load"><Skel n={2} /></div> : body}
    </div>
  );
}
