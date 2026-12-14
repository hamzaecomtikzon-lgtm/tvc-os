import { useApp } from "../context/app.js";
import { useCruva } from "../hooks/useCruva.js";
import { useCreators } from "../hooks/useCommunity.js";
import { downloadCsv } from "../lib/format.js";
import { levelInfo } from "../lib/levels.jsx";
import { DateRange, Ico, PageHead, Tabs } from "../components/ui.jsx";
import { Community } from "./analytics/Community.jsx";
import { OVERALL, Overall } from "./analytics/Overall.jsx";
import { BRAND } from "../lib/brand.js";

export default function Analytics() {
  const { view, setView, crmName, range, money, shop, toast } = useApp();
  const tab = view.an || "community";
  const creators = useCreators();
  const overall = useCruva("getShopStats", { shop_id: shop?.id, date_from: range.from, date_to: range.to, stats: OVERALL, include_charts: true }, !!shop && tab === "overall");

  const exportCsv = () => {
    const name = `${BRAND}-${tab}-${range.from}-to-${range.to}.csv`;
    if (tab === "community") {
      downloadCsv(name, [["TikTok", "Name", "Email", "Phone", "WhatsApp", "Discord", "Level", "Followers", "GMV", "Orders", "Units sold", "Commission", "Videos", "LIVEs", "Views", "Likes", "Comments", "Messages", "Joined"],
        ...creators.rows.map((c) => [c.handle, c.name, c.email, c.phone, c.wa, c.member?.user || "", c.level == null ? "" : `L${c.level} ${levelInfo(c.level)?.badge || ""}`.trim(), c.followers ?? "", c.gmv, c.sales, c.units, c.commission, c.videos, c.lives, c.views, c.likes, c.comments, c.msgs, c.joined])]);
    } else if (overall.data) {
      const d = overall.data;
      downloadCsv(name, [["Date", ...OVERALL.map((k) => d[k].label)], ...d.total_gmv.series.map((p, i) => [p.date, ...OVERALL.map((k) => d[k].series[i]?.v ?? "")])]);
    } else return toast("Nothing to export yet.");
    toast("Exported " + name);
  };

  return (
    <>
      <PageHead title="Analytics" desc={tab === "community" ? "Creators in your Discord community and what they’re doing there." : `Everything in ${crmName}: your whole TikTok Shop creator program. Sample data until a live CRM connection exists.`}>
        <DateRange /><button className="btn" type="button" onClick={exportCsv}><Ico name="download" />Export</button>
      </PageHead>
      <Tabs value={tab} onChange={(an) => setView({ an })} tabs={[["community", <><Ico name="users" />Community analytics</>], ["overall", <><Ico name="chart" />Overall (CRM)</>]]} />
      {tab === "community" ? <Community creators={creators} /> : <Overall stats={overall} creators={creators} money={money} />}
    </>
  );
}
