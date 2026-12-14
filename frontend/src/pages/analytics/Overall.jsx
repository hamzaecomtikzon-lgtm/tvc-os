// Analytics → Overall (CRM) tab: shop-wide KPIs, GMV chart, top creators and products.
import { useApp } from "../../context/app.js";
import { useCruva } from "../../hooks/useCruva.js";
import { initials, int } from "../../lib/format.js";
import { Chg, Empty, LineChart, Skel } from "../../components/ui.jsx";
import { micro } from "./shared.js";
import { creatorName } from "../../lib/identity.js";

/* ---------- overall (CRM) ---------- */
export const OVERALL = ["total_gmv", "orders", "affiliate_gmv", "ads_gmv", "videos_posted", "samples_delivered"];

export function Overall({ stats, creators, money }) {
  const { shop, range, crmName, openCreator } = useApp();
  const products = useCruva("topProducts", { shop_id: shop?.id, date_from: range.from, date_to: range.to }, !!shop);
  if (stats.loading) return <div className="tile"><Skel n={8} /></div>;
  if (stats.error || !stats.data) return <div className="tile"><Empty title="Couldn’t load CRM data">{stats.error?.message}</Empty></div>;
  const d = stats.data, gmv = d.total_gmv.v || 1, aff = d.affiliate_gmv.v;
  const comm = creators.rows.filter((c) => c.member && c.inCrm).reduce((n, c) => n + c.gmv, 0);
  const chip = (k) => <Chg pct={d[k].pct == null ? null : d[k].dir === "down" ? -d[k].pct : d[k].pct} />;
  const series = d.total_gmv.series.map((p, i) => ({ date: p.date, gmv: p.v, ads: d.ads_gmv.series[i]?.v || 0 }));
  const bar = (label, v, cls) => <div className="bar-r"><div className="t"><span>{label}</span><span>{money(Math.max(0, v), true)}</span></div><div className="track2"><i className={cls} style={{ width: Math.max(0, Math.min(100, (v / gmv) * 100)) + "%" }} /></div></div>;
  return (
    <>
      <div className="kpis6">
        <div className="kp"><div className="l">GMV {chip("total_gmv")}</div><div className="v">{money(d.total_gmv.v, true)}</div></div>
        <div className="kp"><div className="l">Orders {chip("orders")}</div><div className="v">{int(d.orders.v)}</div></div>
        <div className="kp"><div className="l">Affiliate GMV {chip("affiliate_gmv")}</div><div className="v">{money(aff, true)}</div></div>
        <div className="kp"><div className="l">Videos posted {chip("videos_posted")}</div><div className="v">{int(d.videos_posted.v)}</div></div>
        <div className="kp"><div className="l">Creators in CRM</div><div className="v">{int(creators.rows.filter((c) => c.inCrm).length)}</div></div>
        <div className="kp"><div className="l">Samples delivered {chip("samples_delivered")}</div><div className="v">{int(d.samples_delivered.v)}</div></div>
      </div>
      <div className="bento">
        <section className="tile s8"><div className="th"><h2>GMV by day</h2><div className="r legend"><span><i style={{ background: "var(--color-primary)" }} />Total</span><span><i style={{ background: "var(--color-accent)" }} />Paid ads</span></div></div><LineChart data={series} keys={[{ k: "gmv", c: "var(--color-primary)" }, { k: "ads", c: "var(--color-accent)" }]} h={210} money={money} /></section>
        <section className="tile s4"><div className="th"><h2>Where GMV came from</h2></div><div className="bars">
          {bar("Community creators", comm)}
          {bar("Creators not in Discord", aff - comm, "b")}
          {bar("Shop’s own page", gmv - aff, "c")}
          <p className="muted" style={micro}>Community creators (linked Discord members) drove {Math.round((comm / gmv) * 100)}% of GMV in this range.</p>
        </div></section>
        <section className="tile s6"><div className="th"><h2>Top creators (all of {crmName})</h2></div>
          {creators.rows.filter((c) => c.gmv > 0).slice(0, 8).map((c, i) => (
            <div key={c.key} className="lrow" style={{ cursor: "pointer" }} onClick={() => openCreator(c.key)}>
              <span style={{ display: "flex", gap: 8, alignItems: "center" }}><span className="rk">{i + 1}</span><span className="cav">{initials(creatorName(c))}</span></span>
              <div style={{ minWidth: 0 }}><b>{creatorName(c)}</b><span className="sub">{c.member ? "In your Discord" : "Not in Discord yet"}</span></div><span className="num">{money(c.gmv, true)}</span>
            </div>
          ))}
        </section>
        <section className="tile s6"><div className="th"><h2>Top products</h2></div>
          {(products.data || []).slice(0, 8).map((p, i) => (
            <div key={p.name} className="lrow"><span className="rk">{i + 1}</span><div style={{ minWidth: 0 }}><b>{p.name}</b><span className="sub">{int(p.orders)} orders from creator videos</span></div><span className="num">{money(p.gmv, true)}</span></div>
          ))}
          {products.loading && <Skel n={4} />}
        </section>
      </div>
    </>
  );
}
