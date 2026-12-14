/* Search results: the source info line and the creator card. */
import { Ico, Pop } from "../../components/ui.jsx";
import { LevelPill } from "../../lib/levels.jsx";
import { useEuka } from "../../components/EukaConnect.jsx";
import { DiscordMark, KreoMark, TikTokMark } from "./marks.jsx";
import { STATUS, FOUND } from "./constants.js";
import { compact, usd, country } from "./format.js";
import { BRAND, brandCopy } from "../../lib/brand.js";
import { creatorName } from "../../lib/identity.js";

/** One line above the results: what this source searched and anything to fix. */
function SourceInfo({ src, data, go }) {
  const euka = useEuka();
  if (src === "discord") {
    if (data.setup) return <p className="cs-info warn"><Ico name="server" /><span>{data.setup}</span></p>;
    return (
      <p className="cs-info"><DiscordMark /><span><b>{data.members}</b> {data.members === 1 ? "person" : "people"} in <b>{data.server || "your server"}</b> · {data.linked} linked to TikTok. People without a linked TikTok only match name searches.{data.note ? " " + brandCopy(data.note) : ""}</span></p>
    );
  }
  if (src === "tiktok") {
    const sender = euka.on ? <>Messages go out as TikTok Shop DMs through <b>Euka</b> ({euka.conn.brandName}).</> : data.provider === "reacher" ? "Sending TikTok Shop DMs needs Euka connected; Reacher is used for search only." : data.live ? "Messages go out as TikTok Shop DMs from that shop." : null;
    return data.live
      ? <p className="cs-info"><TikTokMark /><span>Searching all of TikTok Shop through {data.provider === "reacher" ? "Reacher" : "Cruva"}{data.shop ? <>, from <b>{data.shop}</b>{data.region ? ` (${data.region.toUpperCase()})` : ""}</> : ""}. {sender}{data.note ? " " + brandCopy(data.note) : ""}</span>{!euka.on && <button className="btn sm" type="button" onClick={() => go("workspace", { set: "crm" })}><Ico name="send" />Send DMs with Euka</button>}</p>
      : <p className="cs-info warn"><TikTokMark /><span><b>Sample TikTok creators.</b> Connect Cruva to search every creator on TikTok Shop.{euka.on ? <> DMs will go out through Euka ({euka.conn.brandName}).</> : " Connect Euka to send them TikTok Shop DMs."}</span><button className="btn sm" type="button" onClick={() => go("workspace", { set: "crm" })}><Ico name="plug" />Connect</button></p>;
  }
  return !data.real && data.creators.length ? <p className="cs-info"><KreoMark /><span>No real creators match yet: these are sample creators, so you can see how search works. Real creators appear as they join {BRAND}.</span></p> : null;
}

function Card({ c, lists, onSave, onMessage, picked, onPick }) {
  const o = c.outreach;
  const saved = lists.filter((l) => l.creators.includes(c.id));
  const third = c.source === "discord" ? ["Sales for you", usd(c.yourGmv)] : ["Engagement", c.engagement != null ? c.engagement + "%" : "–"];
  const cats = (c.categories || []).filter((x) => x !== c.niche);
  const covers = (c.videos || []).filter((v) => v.cover);
  const Mark = { discord: DiscordMark, kreo: KreoMark, tiktok: TikTokMark }[c.source] || KreoMark;
  return (
    <article className={"cs-card" + (c.sample ? " sample" : "") + (picked ? " picked" : "")}>
      {picked !== undefined && <input className="cs-pick" type="checkbox" checked={picked} onChange={onPick} aria-label={`Select ${creatorName(c)}`} />}
      <div className="cs-top">
        <span className="cs-av">{c.avatar ? <img src={c.avatar} alt="" loading="lazy" /> : creatorName(c).slice(0, 1).toUpperCase()}<i className={"cs-from cs-s-" + c.source} title={"Found on " + FOUND[c.source]}><Mark /></i></span>
        <div style={{ minWidth: 0 }}>
          <b>{creatorName(c)}</b>
        </div>
        <LevelPill level={c.level} />
      </div>
      <div className="cs-tags">
        {c.niche && <span className="pill line">{c.niche}</span>}
        {c.source !== "tiktok" && country(c.country) && <span className="pill line">{country(c.country)}</span>}
        {c.source === "tiktok" && cats[0] && <span className="pill line">{cats[0]}</span>}
        {c.source === "discord" && (c.roles || []).slice(0, 2).map((r) => <span key={r} className="pill line">{r}</span>)}
        {c.sample && <span className="pill line">Sample</span>}
        {c.source !== "kreo" && c.onKreo && <span className="pill good">On {BRAND}</span>}
        {c.source !== "discord" && c.inServer && <span className="pill good">In your server</span>}
        {c.email && <span className="pill line">Has email</span>}
        {o && <span className={"pill " + (STATUS[o.status]?.[0] || "")}>{STATUS[o.status]?.[1] || o.status}</span>}
      </div>
      <dl className="cs-stats">
        <div><dt>Followers</dt><dd>{compact(c.followers)}</dd></div>
        {/* A CRM that labels its GMV (Reacher: overall, no stated period) shows its own label, never "30-day". */}
        {c.gmvLabel && c.gmv30 == null ? <div><dt>{c.gmvLabel}</dt><dd>{usd(c.platformGmv)}</dd></div> : <div><dt>30-day GMV</dt><dd>{usd(c.gmv30)}</dd></div>}
        <div><dt>{third[0]}</dt><dd>{third[1]}</dd></div>
      </dl>
      {covers.length > 0 && (
        <div className="cs-vids">{covers.map((v) => <a key={v.url} href={v.url} target="_blank" rel="noreferrer" title={v.views != null ? compact(v.views) + " views" : "Watch on TikTok"}><img src={v.cover} alt="" loading="lazy" />{v.views != null && <span>{compact(v.views)}</span>}</a>)}</div>
      )}
      {c.source !== "tiktok" && cats.length > 0 && <p className="cs-cats">{cats.slice(0, 3).join(" · ")}</p>}
      {c.source === "discord" && !c.tiktok && <p className="cs-cats">No TikTok linked yet. They can share it with your onboarding bot.</p>}
      <div className="cs-acts">
        {onMessage && <button className="btn primary sm" type="button" disabled={c.sample} title={c.sample ? "Sample creators can’t be messaged" : ""} onClick={onMessage}><Ico name="send" />{o ? "Message again" : "Message"}</button>}
        <Pop button={(toggle) => <button className="btn sm" type="button" onClick={toggle}><Ico name="plus" />{saved.length ? `Saved (${saved.length})` : "Save"}</button>}>
          {(close) => (
            <>
              <div className="ph2"><b>Save to a shortlist</b></div>
              {lists.map((l) => <button key={l.id} className="pi" type="button" onClick={() => { close(); onSave(l, c); }}><Ico name={l.creators.includes(c.id) ? "check" : "plus"} />{l.name} <small className="muted">({l.creators.length})</small></button>)}
              <button className="pi" type="button" onClick={() => { close(); onSave("new", c); }}><Ico name="plus" />New shortlist…</button>
            </>
          )}
        </Pop>
        {c.tiktok && <a className="iconbtn" href={`https://www.tiktok.com/@${c.tiktok}`} target="_blank" rel="noreferrer" title="Open on TikTok" aria-label="Open on TikTok"><Ico name="external" /></a>}
      </div>
    </article>
  );
}

export { SourceInfo, Card };
