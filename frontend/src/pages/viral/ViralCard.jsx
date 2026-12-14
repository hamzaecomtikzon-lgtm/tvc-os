/* The Viral Hooks card on the Automations page, shown once it has been set up. Opens its dashboard. */
import { useEffect, useState } from "react";
import { useApp } from "../../context/app.js";
import { Ico, Sw } from "../../components/ui.jsx";
import { PROVIDER, errText, vh } from "./shared.jsx";

export default function ViralCard() {
  const { go, gid, isAdmin, chName, toast } = useApp();
  const [ov, setOv] = useState(null);
  useEffect(() => { let live = true; vh.overview().then((o) => live && setOv(o)).catch(() => {}); return () => { live = false; }; }, [gid]);
  if (!ov || !ov.config.products.length) return null;
  const cfg = ov.config, on = cfg.status === "active", d = cfg.delivery;
  const open = (vstep) => go("automation-new", { wz: { gid, flow: 2, type: "viral_research", step: 2, ...(vstep ? { vstep } : {}) } });
  const toggle = (v) => vh.save({ status: v ? "active" : "paused" }).then((o) => { setOv(o); toast(`Viral Hooks ${v ? "turned on" : "paused"}`); }).catch((e) => toast(errText(e)));
  return (
    <article className={"auto" + (on ? "" : " off")}>
      <div className="t">
        <span className="disc"><Ico name="flame" /></span>
        <div><h3>Viral Hooks</h3><span className={"pill " + (on ? "good" : "line")} style={{ marginTop: 4 }}>{on ? "On" : cfg.status === "draft" ? "Not deployed" : "Paused"}</span></div>
        {cfg.status !== "draft" && <Sw checked={on} disabled={!isAdmin} label="Turn Viral Hooks on or off" onChange={toggle} />}
      </div>
      <p>Researches TikTok Shop videos for {cfg.products.map((p) => p.name).slice(0, 3).join(", ")}{cfg.products.length > 3 ? ` and ${cfg.products.length - 3} more` : ""}, then posts product-specific hooks.</p>
      <div className="m">
        <span className="pill line"><Ico name="hash" />{d.channel ? chName(d.channel) : "No channel"}</span>
        <span className="pill line">{d.frequency === "daily" ? "Daily" : d.days.join(", ")} · {d.time}</span>
        {ov.provider.name && <span className="pill line">{PROVIDER[ov.provider.name]} Social Intelligence</span>}
        {d.approval && <span className="pill line">Needs approval</span>}
      </div>
      <div className="b">
        <button className="btn sm" type="button" onClick={() => open(cfg.status === "draft" ? 1 : "manage")}><Ico name="chart" />{cfg.status === "draft" ? "Continue setup" : "Open dashboard"}</button>
      </div>
    </article>
  );
}
