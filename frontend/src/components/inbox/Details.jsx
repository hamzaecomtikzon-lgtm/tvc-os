/* The creator details panel beside an open conversation. */
import { useEffect, useState } from "react";
import { useApp } from "../../context/app.js";
import { useCreators } from "../../hooks/useCommunity.js";
import { useCruva } from "../../hooks/useCruva.js";
import { ago, initials, int } from "../../lib/format.js";
import { Ico } from "../ui.jsx";
import { SAMPLE, clean } from "./shared.jsx";
import { BRAND } from "../../lib/brand.js";
import { creatorName, tiktokUrl } from "../../lib/identity.js";

/** The creator panel: brand performance from the CRM, their videos and samples, contact details and onboarding. */
function Details({ p }) {
  const { shop, range, money, crmName, crmLive, openCreator, requestWait, toast, canEdit, ob } = useApp();
  const { rows } = useCreators();
  const [linking, setLinking] = useState(null);
  const [busy, setBusy] = useState(false);
  const t = p.convs.discord?.raw;
  const cr = rows.find((r) => (p.tiktok && r.handle === p.tiktok) || (r.member && r.member.id === p.key)) || null;
  const handle = p.tiktok || cr?.handle || "";
  const vids = useCruva("searchVideos", { shop_id: shop?.id, date_from: range.from, date_to: range.to, handle, sort_by: "gmv", page_size: 5 }, !!shop && !!handle);
  const samples = useCruva("listSamples", { shop_id: shop?.id, statuses: ["Content Pending", "Overdue", "Posted"] }, !!shop && !!handle);
  const videos = (Array.isArray(vids.data) ? vids.data : vids.data?.videos || []).filter((x) => clean(x.handle) === handle).slice(0, 5);
  const mine = (samples.data || []).filter((s) => clean(s.handle) === handle);
  useEffect(() => setLinking(null), [p.key]);

  const saveLink = async () => {
    const h = (linking || "").trim();
    setBusy(true);
    const res = await requestWait("dm_link", { userId: t.userId, tiktok: h });
    setBusy(false);
    if (!res.ok) return toast(res.error || "Couldn’t save the handle.");
    toast(h ? "TikTok linked" : "TikTok unlinked");
    setLinking(null);
  };
  const kp = (l, v) => <div className="ux-kp"><span>{l}</span><b>{v}</b></div>;

  return (
    <aside className="ux-side" aria-label="Creator details">
      <div className="ux-prof">
        <span className="ux-av lg">{p.avatar || cr?.avatar ? <img src={p.avatar || cr.avatar} alt="" /> : initials(creatorName(p))}</span>
        <div style={{ minWidth: 0 }}><b>{creatorName(p)}</b>{handle && <a href={tiktokUrl(handle)} target="_blank" rel="noopener noreferrer">TikTok profile <Ico name="external" /></a>}</div>
      </div>
      <div className="ux-pbtn">
        <button className="btn sm primary" type="button" onClick={() => document.querySelector(".ux-compose textarea")?.focus()}><Ico name="chat" />Message</button>
        {cr ? <button className="btn sm" type="button" onClick={() => openCreator(cr.key)}>Open full profile <Ico name="external" /></button>
          : handle ? <a className="btn sm" href={tiktokUrl(handle)} target="_blank" rel="noopener noreferrer">View on TikTok <Ico name="external" /></a> : null}
      </div>

      <section>
        <div className="sec-t">Brand performance <span className="muted">· {range.from} – {range.to}</span></div>
        <div className="ux-kps">{kp("GMV", cr?.inCrm ? money(cr.gmv, true) : "—")}{kp("Sales", cr?.inCrm ? int(cr.sales) : "—")}{kp("Videos", cr?.inCrm ? int(cr.videos) : "—")}{kp("Commission", cr?.inCrm ? money(cr.commission, true) : "—")}</div>
        {!cr?.inCrm && <p className="muted ux-micro">{handle ? `${creatorName(p, "This creator")} has no sales in ${crmLive ? crmName : "your CRM (sample data until a CRM is connected)"} for these dates.` : "Link their TikTok handle to see sales from your CRM."}</p>}
      </section>

      {handle && (
        <section>
          <div className="sec-t">Top videos</div>
          {vids.loading ? <p className="muted ux-micro">Loading…</p> : videos.length ? (
            <ul className="ux-vids">{videos.map((x) => (
              <li key={x.video_id}><a href={x.video_link || "#"} target="_blank" rel="noopener noreferrer">{x.title || x.product || "Video"}</a><span>{x.post_time ? String(x.post_time).slice(0, 10) : ""} · {int(x.views || 0)} views · {money(x.gmv || 0, true)}</span></li>
            ))}</ul>
          ) : <p className="muted ux-micro">No videos for your shop in these dates.</p>}
        </section>
      )}

      {handle && (
        <section>
          <div className="sec-t">Sample status</div>
          {samples.loading ? <p className="muted ux-micro">Loading…</p> : mine.length ? (
            <ul className="ux-samples">{mine.slice(0, 5).map((s) => (
              <li key={s.applyId}><span>{s.product}</span><span className={"pill " + (s.status === "Posted" ? "good" : s.status === "Overdue" ? "rose" : "")}>{SAMPLE[s.status] || s.status}</span></li>
            ))}</ul>
          ) : <p className="muted ux-micro">No samples requested.</p>}
        </section>
      )}

      <section>
        <div className="sec-t">Contact</div>
        <div className="dl">
          <div><span className="k">Discord</span><span className="v">{p.user ? "In your server" : "—"}</span><span /></div>
          {linking === null ? (
            <div><span className="k">TikTok</span><span className="v">{handle ? "Linked" : <span className="muted">Not linked</span>}</span>{t && canEdit ? <button className="btn sm ghost" type="button" aria-label="Edit TikTok handle" onClick={() => setLinking(handle ? "@" + handle : "")}><Ico name="edit" /></button> : <span />}</div>
          ) : (
            <div style={{ gridTemplateColumns: "1fr" }}>
              <input className="input" style={{ height: 34 }} autoFocus aria-label="TikTok handle" placeholder="@handle" value={linking} disabled={busy} onChange={(e) => setLinking(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") saveLink(); if (e.key === "Escape") setLinking(null); }} />
              <div style={{ display: "flex", gap: 6 }}><button className="btn sm primary" type="button" disabled={busy} onClick={saveLink}>Save</button><button className="btn sm ghost" type="button" onClick={() => setLinking(null)}>Cancel</button></div>
            </div>
          )}
          <div><span className="k">Email</span><span className="v">{cr?.email || "—"}</span><span /></div>
          <div><span className="k">Phone</span><span className="v">{cr?.phone || "—"}</span><span /></div>
          <div><span className="k">WhatsApp</span><span className="v">{cr?.wa || t?.wa || "—"}</span>{(cr?.wa || t?.wa) ? <span className={"src" + (cr?.waSrc === "dm" || (!cr?.wa && t?.wa) ? " dm" : "")}>{cr?.waSrc === "dm" || (!cr?.wa && t?.wa) ? "DM" : "CRM"}</span> : <span />}</div>
        </div>
      </section>

      {t && (
        <section>
          <div className="sec-t">Onboarding</div>
          <div className="ob-steps">
            {ob.questions.map((q2, i) => { const ok = q2 in (t.answers || {}) || (t.status !== "progress" && t.status !== "closed" && i < t.step); return <div key={i}><span className={"s" + (ok ? " ok" : "")}>{ok && <Ico name="check" />}</span><span>{q2}{t.answers?.[q2] && <em className="ux-ans">{t.answers[q2]}</em>}</span></div>; })}
          </div>
          {t.roleError && <div className="hint warn" style={{ marginTop: 8 }}><Ico name="shield" /><div>{t.roleError}</div></div>}
        </section>
      )}
      {p.convs.kreo && <p className="muted ux-micro">Reached through {BRAND} {ago(p.convs.kreo.raw.createdAt || p.convs.kreo.raw.at)}{p.convs.kreo.raw.joinedServerAt ? ", then joined your server" : ""}.</p>}
    </aside>
  );
}

export default Details;
