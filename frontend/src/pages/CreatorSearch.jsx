import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { useApp } from "../context/app.js";
import { api } from "../services/api.js";
import { db, useDb } from "../services/db.js";
import { Dialog, Empty, Ico, PageHead, Pop, Skel } from "../components/ui.jsx";
import { LEVELS, LevelPill } from "../lib/levels.jsx";
import { useEuka } from "../components/EukaConnect.jsx";

const NICHES = ["Health & wellness", "Beauty & skincare", "Fashion", "Fitness", "Food & drink", "Home & kitchen", "Tech & gadgets", "Pets", "Baby & kids", "Lifestyle", "Other"];
const COUNTRIES = [["US", "United States"], ["GB", "United Kingdom"], ["CA", "Canada"], ["AU", "Australia"], ["DE", "Germany"], ["FR", "France"], ["IT", "Italy"], ["ES", "Spain"], ["MX", "Mexico"], ["BR", "Brazil"], ["PH", "Philippines"], ["MY", "Malaysia"], ["ID", "Indonesia"], ["TH", "Thailand"], ["VN", "Vietnam"], ["SG", "Singapore"], ["PK", "Pakistan"], ["IN", "India"], ["AE", "United Arab Emirates"], ["SA", "Saudi Arabia"]];
const EMPTY = { levels: [], niches: [], countries: [], minFollowers: "", maxFollowers: "", minGmv: "", maxGmv: "", text: "", sort: "gmv", samples: true };
const STATUS = {
  messaged: ["", "Messaged"], invited: ["", "Introduced by KREO"], joined: ["good", "Joined your server"], replied: ["good", "Replied"], failed: ["rose", "Not delivered"],
};

/* Small platform marks for the source switch (identify the platform only). */
const DiscordMark = () => <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M19.3 5.3A16.6 16.6 0 0 0 15.2 4l-.5 1a15.4 15.4 0 0 0-5.4 0l-.5-1a16.5 16.5 0 0 0-4.1 1.3C2.1 9.2 1.4 13 1.7 16.7a16.7 16.7 0 0 0 5 2.6l1.1-1.7a10.8 10.8 0 0 1-1.7-.8l.4-.3a11.9 11.9 0 0 0 11 0l.4.3c-.5.3-1.1.6-1.7.8l1.1 1.7a16.6 16.6 0 0 0 5-2.6c.4-4.3-.7-8-3-11.4ZM8.5 14.5c-1 0-1.8-.9-1.8-2s.8-2 1.8-2 1.8.9 1.8 2-.8 2-1.8 2Zm7 0c-1 0-1.8-.9-1.8-2s.8-2 1.8-2 1.8.9 1.8 2-.8 2-1.8 2Z" /></svg>;
const KreoMark = () => <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="2" width="20" height="20" rx="6" fill="currentColor" /><path d="M9 7v10M9 12l6-5M10.5 11l4.5 6" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" fill="none" /></svg>;
const TikTokMark = () => <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M16.6 2h-3.3v13.3a2.9 2.9 0 1 1-2.1-2.8V9.1a6.2 6.2 0 1 0 5.4 6.2V8.6a7.7 7.7 0 0 0 4.4 1.4V6.7a4.4 4.4 0 0 1-4.4-4.4Z" /></svg>;

/** Where to search, in order: [key, label, mark, what it searches]. */
const SOURCES = [
  ["discord", "Discord", DiscordMark, "People in your Discord server"],
  ["kreo", "KREO", KreoMark, "Creators who joined KREO"],
  ["tiktok", "TikTok", TikTokMark, "Every creator on TikTok Shop"],
];
const EXAMPLES = {
  discord: ["L2+ members", "Members with 10k+ followers", "Gold creators in my server", "Members over $5k GMV"],
  kreo: ["L1–L2 health creators in the US", "Gold beauty creators with 10k+ followers", "L3+ fitness creators", "Supplement creators over $5k GMV"],
  tiktok: ["Skincare routine creators with 10k+ followers", "Supplement reviews L2+", "Home gym workout creators over $5k GMV", "Unboxing tech gadgets"],
};
const PLACEHOLDER = {
  discord: "Search your server, e.g. “L2+ members with 10k+ followers”",
  kreo: "e.g. L1 or L2 health creators in the US with 10k+ followers",
  tiktok: "Describe their videos, e.g. “woman applying skincare in a bathroom, 10k+ followers”",
};

const compact = (n) => (n == null ? "–" : n >= 1e6 ? +(n / 1e6).toFixed(1) + "M" : n >= 1e3 ? +(n / 1e3).toFixed(1) + "k" : String(Math.round(n)));
const usd = (n) => (n == null ? "–" : "$" + compact(n));
const ago = (iso) => {
  if (!iso) return "";
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return m < 1 ? "just now" : m < 60 ? m + " min ago" : m < 1440 ? Math.round(m / 60) + " h ago" : Math.round(m / 1440) + " d ago";
};
const country = (c) => COUNTRIES.find(([x]) => x === c)?.[1] || c || "";
const toQuery = (f) => new URLSearchParams(Object.entries({ ...f, levels: f.levels.join(","), niches: f.niches.join(","), countries: f.countries.join(","), samples: f.samples ? "1" : "0" }).filter(([, v]) => v !== "" && v != null));
const PER_LIST = 48;
const HOW = { brand: "Your bot", kreo: "KREO intro", tiktok: "TikTok DM", euka: "TikTok DM (Euka)" };
const FOUND = { discord: "Discord", tiktok: "TikTok", kreo: "KREO" };

/**
 * AI creator search (#creator-search), across three places: the brand's Discord server, KREO's creator
 * database and all of TikTok Shop (through Cruva). Save anyone to shortlists and message them from here.
 */
export default function CreatorSearch() {
  const { toast, user, view, setView, go } = useApp();
  useDb();
  const src = SOURCES.some(([k]) => k === view.src) ? view.src : "discord";
  const [query, setQuery] = useState("");
  const [f, setF] = useState(EMPTY);
  const [content, setContent] = useState(""); // what their videos show (TikTok's video search)
  const [summary, setSummary] = useState(null); // { text, source }
  const [res, setRes] = useState(null); // { src, data }
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState("results");
  const [msgFor, setMsgFor] = useState(null);
  const [openList, setOpenList] = useState(null);
  const [picked, setPicked] = useState({}); // id → creator, ticked on the page
  const [adding, setAdding] = useState(false);
  const canMessage = user.role !== "Viewer";
  const canEdit = user.role !== "Viewer";

  const lists = db.list("shortlists").sort((a, b) => (a.createdAt || "").localeCompare(b.createdAt || ""));
  const outreach = db.list("outreach").sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));

  const load = useCallback(async (source, filters, phrase, pg) => {
    try {
      let data;
      if (source === "discord") data = await api("GET", "/creator-search/discord?" + toQuery(filters));
      else if (source === "tiktok") data = await api("POST", "/creator-search/tiktok", { filters: { ...filters, levels: filters.levels, niches: filters.niches, countries: filters.countries }, content: phrase, page: pg });
      else {
        data = await api("GET", "/creator-search?" + toQuery(filters));
        data = { ...data, creators: data.creators.map((c) => ({ ...c, source: "kreo", onKreo: true })) };
      }
      setRes({ src: source, data, key: JSON.stringify([source, filters, phrase, pg]) });
    } catch (e) {
      setRes({ src: source, error: e.message, key: JSON.stringify([source, filters, phrase, pg]) });
    }
  }, []);
  useEffect(() => {
    const t = setTimeout(() => load(src, f, content, page), src === "tiktok" ? 400 : 250);
    return () => clearTimeout(t);
  }, [src, f, content, page, load]);
  const reload = () => load(src, f, content, page);
  const data = res?.src === src ? res.data : null;
  const loading = !res || res.key !== JSON.stringify([src, f, content, page]);

  const setSrc = (k) => { setPage(1); setTab("results"); setPicked({}); setView({ src: k }); };
  const setFilters = (next) => { setPage(1); setPicked({}); setF(next); };
  const pick = (c) => setPicked((p) => { const n = { ...p }; if (n[c.id]) delete n[c.id]; else n[c.id] = c; return n; });
  const pickedList = Object.values(picked);
  const pageAll = data?.creators || [];
  const allOnPage = pageAll.length > 0 && pageAll.every((c) => picked[c.id]);
  const pickPage = () => setPicked((p) => {
    const n = { ...p };
    for (const c of pageAll) { if (allOnPage) delete n[c.id]; else n[c.id] = c; }
    return n;
  });

  const ask = async (q = query) => {
    if (!q.trim()) return;
    setQuery(q);
    setBusy(true);
    try {
      const r = await api("POST", "/creator-search/parse", { query: q });
      const x = r.filters;
      setFilters({ ...EMPTY, samples: f.samples, levels: x.levels, niches: x.niches, countries: x.countries, minFollowers: x.minFollowers || "", maxFollowers: x.maxFollowers || "", minGmv: x.minGmv || "", maxGmv: x.maxGmv || "", text: x.text || "", sort: x.sort });
      setContent(x.content || "");
      setSummary({ text: x.summary, source: r.source });
      setTab("results");
    } catch (e) {
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };
  // Arriving from quick find (⌘K → "Find creators: …"): run that search once.
  useEffect(() => {
    if (!view.csq) return;
    const q = view.csq;
    setView({ csq: undefined });
    ask(q);
  }, [view.csq]); // eslint-disable-line react-hooks/exhaustive-deps
  const reset = () => { setFilters({ ...EMPTY, samples: f.samples }); setContent(""); setSummary(null); setQuery(""); };
  const toggle = (key, v) => setFilters({ ...f, [key]: f[key].includes(v) ? f[key].filter((x) => x !== v) : [...f[key], v] });

  const saveTo = async (list, c) => {
    const snap = { ...c, outreach: undefined };
    try {
      if (list === "new") {
        const name = prompt("Name the new shortlist", "Shortlist " + (lists.length + 1));
        if (!name?.trim()) return;
        const id = Date.now().toString(36);
        await db.set("shortlists/" + id, { name: name.trim().slice(0, 60), creators: [c.id], items: { [c.id]: snap }, createdAt: new Date().toISOString(), by: user.name });
        toast(`Saved ${c.name} to “${name.trim()}”`);
      } else {
        const cur = db.get("shortlists/" + list.id) || list;
        const has = cur.creators.includes(c.id);
        const items = { ...(cur.items || {}) };
        if (has) delete items[c.id]; else items[c.id] = snap;
        await db.set("shortlists/" + list.id, { ...cur, creators: has ? cur.creators.filter((x) => x !== c.id) : [...cur.creators, c.id], items });
        toast(has ? `Removed ${c.name} from “${list.name}”` : `Saved ${c.name} to “${list.name}”`);
      }
    } catch (e) {
      toast(e.message);
    }
  };

  const active = f.levels.length + f.niches.length + f.countries.length + ["minFollowers", "maxFollowers", "minGmv", "maxGmv", "text"].filter((k) => f[k] !== "").length + (content ? 1 : 0);
  const replies = outreach.filter((o) => o.status === "replied").length;
  const totalN = data ? (src === "tiktok" ? data.total ?? null : data.total) : null;
  const total = data ? (totalN != null ? totalN.toLocaleString("en-US") : `${data.creators.length}${data.more ? "+" : ""}`) : null;
  const first = src === "tiktok" ? (page - 1) * (data?.perPage || 24) + 1 : 1;

  return (
    <>
      <PageHead title="Creator search" desc="Find creators on Discord, KREO and TikTok in one place. Ask in plain words, save them to shortlists and message them from here." />
      <section className="cs-ask card2">
        <div className="cs-bar">
          <div className="cs-src" role="tablist" aria-label="Where to search">
            {SOURCES.map(([k, label, Mark, about]) => (
              <button key={k} type="button" role="tab" aria-selected={src === k} className={"cs-s-" + k + (src === k ? " on" : "")} title={about} onClick={() => setSrc(k)}><Mark />{label}</button>
            ))}
          </div>
          <form className="cs-askrow" onSubmit={(e) => { e.preventDefault(); ask(); }}>
            <Ico name="spark" />
            <input className="input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={PLACEHOLDER[src]} aria-label="Describe the creators you want" />
            <button className="btn primary" type="submit" disabled={busy || !query.trim()}><Ico name="spark" />{busy ? "Thinking…" : "AI search"}</button>
          </form>
        </div>
        <div className="cs-examples">{EXAMPLES[src].map((x) => <button key={x} type="button" className="chip" onClick={() => ask(x)}>{x}</button>)}</div>
        {summary && (
          <p className="cs-summary"><Ico name="check" /><span>Showing <b>{summary.text}</b>{summary.source === "ai" ? " · understood by AI" : ""}{src === "tiktok" && content ? <> · videos about <b>“{content}”</b> <button type="button" className="linkbtn" onClick={() => setContent("")}>remove</button></> : ""}. Switch between Discord, KREO and TikTok to search all three.</span></p>
        )}
      </section>

      <div className="cs-filters">
        <div className="filters cr-levels" role="group" aria-label="Level">
          <span className="cr-lab">Level</span>
          <button type="button" className={"chip" + (!f.levels.length ? " on" : "")} onClick={() => setFilters({ ...f, levels: [] })}>Any</button>
          {LEVELS.map((l) => <button key={l.level} type="button" title={`30-day GMV ${l.range}`} aria-pressed={f.levels.includes(l.level)} className={"chip" + (f.levels.includes(l.level) ? " on" : "")} onClick={() => toggle("levels", l.level)}>L{l.level} {l.badge}</button>)}
        </div>
        <div className="cs-frow">
          <label className="field">Niche
            <select className="input" value={f.niches[0] || ""} onChange={(e) => setFilters({ ...f, niches: e.target.value ? [e.target.value] : [] })}><option value="">Any niche</option>{NICHES.map((n) => <option key={n}>{n}</option>)}</select>
          </label>
          {src !== "tiktok" && (
            <label className="field">Country
              <select className="input" value={f.countries[0] || ""} onChange={(e) => setFilters({ ...f, countries: e.target.value ? [e.target.value] : [] })}><option value="">Anywhere</option>{COUNTRIES.map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select>
            </label>
          )}
          <label className="field">Followers at least<input className="input" type="number" min="0" placeholder="e.g. 10000" value={f.minFollowers} onChange={(e) => setFilters({ ...f, minFollowers: e.target.value })} /></label>
          <label className="field">Followers at most<input className="input" type="number" min="0" placeholder="Any" value={f.maxFollowers} onChange={(e) => setFilters({ ...f, maxFollowers: e.target.value })} /></label>
          <label className="field">30-day GMV at least ($)<input className="input" type="number" min="0" placeholder="e.g. 1000" value={f.minGmv} onChange={(e) => setFilters({ ...f, minGmv: e.target.value })} /></label>
          <label className="field">Sort by
            <select className="input" value={f.sort} onChange={(e) => setFilters({ ...f, sort: e.target.value })}>
              <option value="gmv">{src === "tiktok" ? "Best match" : "30-day GMV"}</option><option value="followers">Followers</option><option value="level">Level</option>
              {src !== "tiktok" && <option value="newest">{src === "discord" ? "Newest in server" : "Newest on KREO"}</option>}
            </select>
          </label>
        </div>
        <div className="kb-row">
          {src === "kreo" && <label className="cr-check"><input type="checkbox" checked={f.samples} onChange={(e) => setFilters({ ...f, samples: e.target.checked })} />Include sample creators</label>}
          {(active > 0 || summary) && <button type="button" className="btn ghost sm" onClick={reset}>Clear search</button>}
        </div>
      </div>

      <div className="tabs" role="tablist">
        {[["results", `Results${total != null ? " · " + total : ""}`], ["lists", `Shortlists · ${lists.length}`], ["outreach", `Outreach · ${outreach.length}${replies ? ` (${replies} replied)` : ""}`]].map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{l}</button>
        ))}
      </div>

      {tab === "results" && (
        res?.src === src && res.error ? <Empty title="Search didn’t work">{res.error} <button className="btn ghost sm" type="button" onClick={reload}>Try again</button></Empty>
          : !data || (loading && src === "tiktok") ? <Skel n={4} />
            : (
              <>
                <SourceInfo src={src} data={data} go={go} />
                {!data.creators.length ? (
                  <Empty title="No creators match">{src === "discord" && data.linked === 0 ? "Nobody in your server has a linked TikTok yet, so level and GMV filters can’t match. Clear the filters to see everyone." : "Try fewer filters, or a wider level range."}{active > 0 && <> <button className="btn ghost sm" type="button" onClick={reset}>Clear search</button></>}</Empty>
                ) : (
                  <>
                    <div className="cs-rbar">
                      <span className="cs-count">{first.toLocaleString("en-US")}–{(first + data.creators.length - 1).toLocaleString("en-US")} of {total} results</span>
                      {canEdit && <label className="cr-check"><input type="checkbox" checked={allOnPage} onChange={pickPage} />Select all</label>}
                      {pickedList.length > 0 && <span className="cs-picked">{pickedList.length} selected <button type="button" className="linkbtn" onClick={() => setPicked({})}>Clear</button></span>}
                      {canEdit && <button className="btn primary sm cs-addlist" type="button" onClick={() => setAdding(true)}><Ico name="list" />{pickedList.length ? `Add ${pickedList.length} to List` : "Add to List"}</button>}
                    </div>
                    <div className="cs-grid">{data.creators.map((c) => <Card key={c.id} c={c} lists={lists} onSave={saveTo} onMessage={canMessage ? () => setMsgFor(c) : null} picked={canEdit ? Boolean(picked[c.id]) : undefined} onPick={() => pick(c)} />)}</div>
                  </>
                )}
                {src === "tiktok" && (page > 1 || data.more) && (
                  <div className="kcr-pager">
                    <button className="btn sm" type="button" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
                    <span className="muted">Page {page}</span>
                    <button className="btn sm" type="button" disabled={!data.more} onClick={() => setPage(page + 1)}>Next</button>
                  </div>
                )}
              </>
            )
      )}

      {tab === "lists" && <Lists lists={lists} open={openList} setOpen={setOpenList} onMessage={canMessage ? setMsgFor : null} onSave={saveTo} />}
      {tab === "outreach" && <Outreach rows={outreach} />}

      {msgFor && <MessageDialog c={msgFor} onClose={() => setMsgFor(null)} onSent={reload} />}
      {adding && (
        <AddToList src={src} picked={pickedList} total={totalN} lists={lists} filters={f} content={content} onClose={() => setAdding(false)}
          onSaved={(r) => { setAdding(false); setPicked({}); setTab("lists"); setOpenList(r.listId); }} />
      )}
    </>
  );
}

/** One line above the results: what this source searched and anything to fix. */
function SourceInfo({ src, data, go }) {
  const euka = useEuka();
  if (src === "discord") {
    if (data.setup) return <p className="cs-info warn"><Ico name="server" /><span>{data.setup}</span></p>;
    return (
      <p className="cs-info"><DiscordMark /><span><b>{data.members}</b> {data.members === 1 ? "person" : "people"} in <b>{data.server || "your server"}</b> · {data.linked} linked to TikTok. People without a linked TikTok only match name searches.{data.note ? " " + data.note : ""}</span></p>
    );
  }
  if (src === "tiktok") {
    const sender = euka.on ? <>Messages go out as TikTok Shop DMs through <b>Euka</b> ({euka.conn.brandName}).</> : data.live ? "Messages go out as TikTok Shop DMs from that shop." : null;
    return data.live
      ? <p className="cs-info"><TikTokMark /><span>Searching all of TikTok Shop through Cruva{data.shop ? <>, from <b>{data.shop}</b>{data.region ? ` (${data.region.toUpperCase()})` : ""}</> : ""}. {sender}{data.note ? " " + data.note : ""}</span>{!euka.on && <button className="btn sm" type="button" onClick={() => go("workspace", { set: "crm" })}><Ico name="send" />Send DMs with Euka</button>}</p>
      : <p className="cs-info warn"><TikTokMark /><span><b>Sample TikTok creators.</b> Connect Cruva to search every creator on TikTok Shop.{euka.on ? <> DMs will go out through Euka ({euka.conn.brandName}).</> : " Connect Euka to send them TikTok Shop DMs."}</span><button className="btn sm" type="button" onClick={() => go("workspace", { set: "crm" })}><Ico name="plug" />Connect</button></p>;
  }
  return !data.real && data.creators.length ? <p className="cs-info"><KreoMark /><span>No real creators match yet: these are sample creators, so you can see how search works. Real creators appear as they join KREO.</span></p> : null;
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
      {picked !== undefined && <input className="cs-pick" type="checkbox" checked={picked} onChange={onPick} aria-label={`Select ${c.name}`} />}
      <div className="cs-top">
        <span className="cs-av">{c.avatar ? <img src={c.avatar} alt="" loading="lazy" /> : (c.name || "?").slice(0, 1).toUpperCase()}<i className={"cs-from cs-s-" + c.source} title={"Found on " + FOUND[c.source]}><Mark /></i></span>
        <div style={{ minWidth: 0 }}>
          <b>{c.name}</b>
          {c.tiktok ? <a href={`https://www.tiktok.com/@${c.tiktok}`} target="_blank" rel="noreferrer">@{c.tiktok}</a> : c.user ? <span className="cs-sub">@{c.user} on Discord</span> : null}
        </div>
        <LevelPill level={c.level} />
      </div>
      <div className="cs-tags">
        {c.niche && <span className="pill line">{c.niche}</span>}
        {c.source !== "tiktok" && country(c.country) && <span className="pill line">{country(c.country)}</span>}
        {c.source === "tiktok" && cats[0] && <span className="pill line">{cats[0]}</span>}
        {c.source === "discord" && (c.roles || []).slice(0, 2).map((r) => <span key={r} className="pill line">{r}</span>)}
        {c.sample && <span className="pill line">Sample</span>}
        {c.source !== "kreo" && c.onKreo && <span className="pill good">On KREO</span>}
        {c.source !== "discord" && c.inServer && <span className="pill good">In your server</span>}
        {c.email && <span className="pill line">Has email</span>}
        {o && <span className={"pill " + (STATUS[o.status]?.[0] || "")}>{STATUS[o.status]?.[1] || o.status}</span>}
      </div>
      <dl className="cs-stats">
        <div><dt>Followers</dt><dd>{compact(c.followers)}</dd></div>
        <div><dt>30-day GMV</dt><dd>{usd(c.gmv30)}</dd></div>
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

const CAP = { tiktok: 1000, discord: 5000, kreo: 5000 };
const ordinal = (n) => n + (n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] || "th");
const todayName = () => { const d = new Date(); return `${ordinal(d.getDate())} ${d.toLocaleString("en-US", { month: "long" })} ${d.getFullYear()}`; };

/**
 * "Save creators to list": the ticked creators, or every result of the search (up to a limit). Make a new
 * list or add to an existing one, optionally skipping creators already contacted, selling for you or on a list.
 */
function AddToList({ src, picked, total, lists, filters, content, onClose, onSaved }) {
  const { toast } = useApp();
  const max = picked.length || Math.max(1, Math.min(total ?? CAP[src], CAP[src]));
  const [method, setMethod] = useState("new");
  const [name, setName] = useState(`${picked.length ? "Picked creators" : "Search Results"} ${todayName()}`);
  const [listId, setListId] = useState(lists.at(-1)?.id || "");
  const [skip, setSkip] = useState(false);
  const [limit, setLimit] = useState(max);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((x) => Math.round(max * x));
  const save = async () => {
    setBusy(true);
    setErr("");
    try {
      const body = {
        ...(picked.length ? { items: picked.map((c) => ({ ...c, outreach: undefined, videos: undefined })), limit: picked.length } : { source: src, filters, content, limit }),
        skip, ...(method === "new" ? { name } : { listId }),
      };
      const r = await api("POST", "/creator-search/lists", body);
      toast(`Saved ${r.added.toLocaleString("en-US")} creator${r.added === 1 ? "" : "s"} to “${r.name}”${r.skipped ? ` · skipped ${r.skipped}` : ""}${r.already ? ` · ${r.already} already on it` : ""}`);
      onSaved(r);
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  const can = !busy && (method === "new" ? name.trim() : listId);
  return (
    <Dialog title="Save creators to list" onClose={onClose} actions={<><button className="btn ghost" type="button" onClick={onClose}>Cancel</button><button className="btn primary" type="button" disabled={!can} onClick={save}>{busy ? (picked.length ? "Saving…" : "Collecting creators…") : "Continue"}</button></>}>
      <div className="atl">
        <p className="muted atl-sub">{picked.length ? `Saving the ${picked.length} creator${picked.length === 1 ? "" : "s"} you picked.` : `Saving results of this ${FOUND[src]} search.`} Create a new list or add to an existing one.</p>
        <div className="field"><span>Select method <i className="req">*</i></span>
          <div className="atl-seg" role="radiogroup" aria-label="Select method">
            <button type="button" role="radio" aria-checked={method === "new"} className={method === "new" ? "on" : ""} onClick={() => setMethod("new")}>Create new list</button>
            <button type="button" role="radio" aria-checked={method === "existing"} className={method === "existing" ? "on" : ""} disabled={!lists.length} title={lists.length ? "" : "No lists yet"} onClick={() => setMethod("existing")}>Add to existing list</button>
          </div>
        </div>
        {method === "new" ? (
          <label className="field"><span>Enter list name <i className="req">*</i></span><input className="input" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} /></label>
        ) : (
          <label className="field"><span>Pick a list <i className="req">*</i></span>
            <select className="input" value={listId} onChange={(e) => setListId(e.target.value)}>{lists.map((l) => <option key={l.id} value={l.id}>{l.name} ({l.creators.length})</option>)}</select>
          </label>
        )}
        <label className="cr-check atl-skip"><input type="checkbox" checked={skip} onChange={(e) => setSkip(e.target.checked)} />Skip creators already contacted, sold your products or on your lists</label>
        {!picked.length && (
          <div className="field atl-limit">
            <span>Limit creators: <b>{limit.toLocaleString("en-US")}</b>{total != null && total > CAP[src] ? <small className="muted"> (up to {CAP[src].toLocaleString("en-US")} at a time)</small> : null}</span>
            <input type="range" min={1} max={max} step={1} value={Math.min(limit, max)} onChange={(e) => setLimit(Number(e.target.value))} aria-label="Limit creators" style={{ "--p": `${(Math.min(limit, max) / max) * 100}%` }} />
            <div className="atl-ticks">{ticks.map((t, i) => <span key={i}>{compact(t)}</span>)}</div>
          </div>
        )}
        {err && <p className="kb-result bad" role="alert"><Ico name="x" />{err}</p>}
      </div>
    </Dialog>
  );
}

/** How a message can reach this creator: [{ key, path, body, icon, label, about }], best first. */
function routesFor(c, server, euka) {
  const srv = server ? <b>{server}</b> : "your server";
  const bot = (id) => ({ key: "discord", path: `/creator-search/discord/${id}/message`, icon: "chat", label: "Your bot on Discord", about: <>{c.name} is in {srv}, so your bot DMs them. Replies show up in Onboarding & DMs.</> });
  const viaKreo = (id, inServer) => ({
    key: "kreo", path: `/creator-search/${id}/message`, icon: inServer ? "chat" : "server", label: inServer ? "Your bot on Discord" : "KREO introduction",
    about: inServer
      ? <>{c.name} is in {srv}, so this goes from <b>your bot</b>. Replies show up in Onboarding & DMs.</>
      : <>{c.name} isn’t in your server yet, so <b>KREO</b> delivers it, with a button to join {srv}. When they join, your bot sends it again and the chat continues there.</>,
  });
  if (c.source === "discord") return [bot(c.id)];
  if (c.source === "tiktok") {
    const r = [{ key: "tiktok", path: `/creator-search/tiktok/${c.tiktok}/message`, body: { name: c.name, avatar: c.avatar, level: c.level }, icon: "send", label: euka?.on ? "TikTok Shop DM (Euka)" : "TikTok Shop DM",
      about: euka?.on
        ? <>Sent to <b>@{c.tiktok}</b> as a TikTok Shop DM from <b>{euka.conn.brandName}</b>, through your Euka inbox. Their reply shows up in Outreach (and in Euka).</>
        : <>Sent from your TikTok Shop through Cruva, to <b>@{c.tiktok}</b>. Their reply arrives in your TikTok Shop / Cruva inbox. Connect Euka in Settings → CRM to send through Euka instead.</> }];
    if (c.memberId) r.push(bot(c.memberId));
    else if (c.kreoId) r.push(viaKreo(c.kreoId, false));
    return r;
  }
  return [viaKreo(c.id, c.inServer)];
}

function MessageDialog({ c, onClose, onSent }) {
  const { user, guild } = useApp();
  const euka = useEuka();
  const routes = routesFor(c, guild?.guildName, euka);
  const [via, setVia] = useState(routes[0].key);
  const route = routes.find((r) => r.key === via) || routes[0];
  const first = (c.name || "").split(" ")[0];
  const [text, setText] = useState(`Hi ${first}! 👋 We're ${user.brand} and we love your ${c.niche ? c.niche.toLowerCase() + " " : ""}content. We'd love to send you a free sample and work on a TikTok Shop collab together. Interested?`);
  const [busy, setBusy] = useState(false);
  const [out, setOut] = useState(null);
  const send = async () => {
    setBusy(true);
    try {
      const r = await api("POST", route.path, { ...(route.body || {}), text });
      setOut(r);
      onSent?.();
    } catch (e) {
      setOut({ ok: false, result: e.message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog title={`Message ${c.name}`} onClose={onClose} actions={out?.ok
      ? <button className="btn primary" type="button" onClick={onClose}>Done</button>
      : <><button className="btn ghost" type="button" onClick={onClose}>Cancel</button><button className="btn primary" type="button" disabled={busy || text.trim().length < 10} onClick={send}><Ico name="send" />{busy ? "Sending…" : "Send"}</button></>}>
      {routes.length > 1 && !out?.ok && (
        <div className="cs-vias" role="radiogroup" aria-label="Send as">
          {routes.map((r) => <button key={r.key} type="button" role="radio" aria-checked={via === r.key} className={via === r.key ? "on" : ""} onClick={() => setVia(r.key)}><Ico name={r.icon} />{r.label}</button>)}
        </div>
      )}
      <div className="cs-route"><Ico name={route.icon} /><span>{route.about}</span></div>
      {!out?.ok && (
        <label className="field">Your message
          <textarea className="input" rows={6} maxLength={1500} value={text} onChange={(e) => setText(e.target.value)} />
          <small>Be specific: what you’d like them to make, and what they get (free sample, commission, a flat fee). One message every few days per creator.</small>
        </label>
      )}
      {out && <p className={"kb-result " + (out.ok ? "ok" : "bad")} role="status"><Ico name={out.ok ? "check" : "x"} />{out.result}</p>}
    </Dialog>
  );
}

function Lists({ lists, open, setOpen, onMessage, onSave }) {
  const { toast } = useApp();
  const [rows, setRows] = useState(null);
  const list = lists.find((l) => l.id === open) || null;
  const ids = useMemo(() => list?.creators || [], [list]);
  const items = list?.items;
  const [shown, setShown] = useState(PER_LIST);
  useEffect(() => setShown(PER_LIST), [open]);
  useEffect(() => {
    let on = true;
    setRows(null);
    if (!ids.length) { setRows([]); return undefined; }
    // Creators are kept as saved; older lists without a saved copy read KREO creators one by one.
    Promise.all(ids.slice(0, shown).map((id) => {
      const snap = items?.[id];
      if (snap) return Promise.resolve({ ...snap, outreach: db.get("outreach/" + id) || null });
      return api("GET", "/creator-search/" + id).then((r) => ({ ...r.creator, source: "kreo", onKreo: true })).catch(() => ({ id, gone: true }));
    })).then((x) => on && setRows(x));
    return () => { on = false; };
  }, [ids, items, shown]);
  const rename = async (l) => {
    const name = prompt("Rename the shortlist", l.name);
    if (name?.trim()) await db.set("shortlists/" + l.id, { ...db.get("shortlists/" + l.id), name: name.trim().slice(0, 60) }).catch((e) => toast(e.message));
  };
  const remove = async (l) => {
    if (!confirm(`Delete the shortlist “${l.name}”? The creators themselves aren’t affected.`)) return;
    await db.remove("shortlists/" + l.id).catch((e) => toast(e.message));
    setOpen(null);
  };
  if (!lists.length) return <Empty title="No shortlists yet">Press <b>Save</b> on any creator (Discord, KREO or TikTok) to start one, e.g. “Q1 health campaign”.</Empty>;
  return (
    <div className="cs-lists">
      <ul>{lists.map((l) => <li key={l.id}><button type="button" className={open === l.id ? "on" : ""} onClick={() => setOpen(l.id)}><b>{l.name}</b><span>{l.creators.length} creator{l.creators.length === 1 ? "" : "s"}{l.by ? " · by " + l.by : ""}</span></button></li>)}</ul>
      <div>
        {!list ? <span className="muted">Pick a shortlist.</span> : (
          <>
            <div className="kb-row" style={{ marginBottom: 12 }}><h3 style={{ marginRight: "auto" }}>{list.name}</h3><button className="btn sm ghost" type="button" onClick={() => rename(list)}><Ico name="edit" />Rename</button><button className="btn sm ghost" type="button" onClick={() => remove(list)}><Ico name="x" />Delete</button></div>
            {!rows ? <Skel n={3} /> : !rows.length ? <Empty title="Empty shortlist">Save creators to it from the results.</Empty> : (
              <div className="cs-grid">{rows.map((c) => c.gone
                ? <article key={c.id} className="cs-card"><b>No longer on KREO</b><span className="muted">This creator left KREO or was removed.</span><button className="btn sm ghost" type="button" onClick={() => onSave(list, { id: c.id, name: "this creator" })}>Remove from list</button></article>
                : <Card key={c.id} c={c} lists={lists} onSave={onSave} onMessage={onMessage ? () => onMessage(c) : null} />)}</div>
            )}
            {rows && ids.length > shown && (
              <div className="kcr-pager"><span className="muted">Showing {shown.toLocaleString("en-US")} of {ids.length.toLocaleString("en-US")}</span><button className="btn sm" type="button" onClick={() => setShown(shown + PER_LIST)}>Show more</button></div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function Outreach({ rows }) {
  const { go, toast, user } = useApp();
  const [open, setOpen] = useState(null);
  const [checking, setChecking] = useState(false);
  if (!rows.length) return <Empty title="No outreach yet">Message a creator from the results. Every message, join and reply is tracked here.</Empty>;
  const counts = Object.fromEntries(Object.keys(STATUS).map((k) => [k, rows.filter((r) => r.status === k).length]));
  const viaEuka = rows.some((o) => o.via === "euka");
  const check = async () => {
    setChecking(true);
    try {
      const r = await api("POST", "/creator-search/tiktok/sync");
      toast(r.replied ? `${r.replied} new TikTok repl${r.replied === 1 ? "y" : "ies"}` : "No new TikTok replies yet");
    } catch (e) {
      toast(e.message);
    } finally {
      setChecking(false);
    }
  };
  return (
    <>
      {viaEuka && <div className="kb-row" style={{ marginBottom: 10 }}><span className="muted" style={{ marginRight: "auto", fontSize: "var(--text-small)" }}>TikTok replies (through Euka) are checked every 5 minutes.</span><button className="btn sm" type="button" disabled={checking} onClick={check}><Ico name="redo" />{checking ? "Checking…" : "Check TikTok replies"}</button></div>}
      <div className="kb-facts kcr-facts" style={{ marginBottom: 12 }}>
        <div><span>Reached out</span><b>{rows.length}</b></div>
        <div><span>Joined your server</span><b>{counts.joined + rows.filter((r) => r.status === "replied" && r.joinedServerAt).length}</b></div>
        <div><span>Replied</span><b>{counts.replied}</b></div>
        <div><span>Not delivered</span><b>{counts.failed}</b></div>
      </div>
      <div className="tblwrap"><table className="tbl" style={{ minWidth: 880 }}>
        <thead><tr><th>Creator</th><th>Status</th><th>Found in</th><th>How</th><th>Sent by</th><th>Last update</th><th>Latest reply</th></tr></thead>
        <tbody>
          {rows.map((o) => (
            <Fragment key={o.id}>
              <tr onClick={() => setOpen(open === o.id ? null : o.id)}>
                <td><div className="kcr-who"><span className="kb-pa">{o.avatar ? <img src={o.avatar} alt="" /> : (o.name || "?").slice(0, 1).toUpperCase()}</span><span><b>{o.name}</b><small>{o.tiktok ? "@" + o.tiktok : ""}</small></span></div></td>
                <td><span className={"pill " + (STATUS[o.status]?.[0] || "")}>{STATUS[o.status]?.[1] || o.status}</span></td>
                <td>{FOUND[o.source] || "KREO"}</td>
                <td>{HOW[o.via] || o.via}</td>
                <td>{o.by || "–"}</td>
                <td className="muted">{ago(o.updatedAt)}</td>
                <td className="cs-reply">{theirs(o) ? "“" + theirs(o).text + "”" : o.error ? <span className="muted">{o.error}</span> : <span className="muted">{o.via === "tiktok" ? "Replies arrive in your TikTok Shop inbox" : o.via === "euka" ? "Waiting for a reply on TikTok" : "–"}</span>}</td>
              </tr>
              {open === o.id && (
                <tr className="cs-hist"><td colSpan={7}>
                  <b>Your message</b><p>{o.text}</p>
                  <b>Timeline</b>
                  <ul>{(o.history || []).map((h, i) => <li key={i}><span className="muted">{new Date(h.at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span> {h.what}</li>)}</ul>
                  {o.replies?.length > 0 && <><b>{o.via === "euka" ? "Conversation" : "Replies"}</b><ul>{o.replies.map((r, i) => <li key={i}><span className="muted">{ago(r.at)} · {REPLY_TO[r.to] || "to your bot"}{r.by ? " · " + r.by : ""}</span> {r.text}</li>)}</ul></>}
                  {o.via === "euka" && o.eukaThreadId && user.role !== "Viewer" && <TiktokReply o={o} />}
                  {(o.via === "brand" || o.joinedServerAt || o.replies?.some((r) => r.to === "brand")) && <button className="btn sm" type="button" onClick={() => go("onboarding", { ob: "inbox", dm: o.id })}><Ico name="chat" />Open the conversation</button>}
                  {(o.via === "tiktok" || o.via === "euka") && <a className="btn sm" href={`https://www.tiktok.com/@${o.tiktok}`} target="_blank" rel="noreferrer"><Ico name="external" />Open @{o.tiktok} on TikTok</a>}
                </td></tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table></div>
    </>
  );
}

const REPLY_TO = { kreo: "to KREO", brand: "to your bot", tiktok: "on TikTok", you: "you, on TikTok" };
/** The creator's latest message (not one of ours). */
const theirs = (o) => (o.replies || []).filter((r) => r.to !== "you").at(-1) || null;

/** Answer a creator on their TikTok DM thread (through Euka), right from the Outreach tab. */
function TiktokReply({ o }) {
  const { toast } = useApp();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const send = async () => {
    if (!text.trim()) return;
    setBusy(true);
    try {
      await api("POST", `/creator-search/tiktok/${o.tiktok}/reply`, { text });
      setText("");
      toast(`Replied to @${o.tiktok} on TikTok`);
    } catch (e) {
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="cs-ttreply" onClick={(e) => e.stopPropagation()}>
      <textarea className="input" rows={2} maxLength={1500} placeholder={`Reply to @${o.tiktok} on TikTok…`} value={text} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }} />
      <button className="btn primary sm" type="button" disabled={busy || !text.trim()} onClick={send}><Ico name="send" />{busy ? "Sending…" : "Reply"}</button>
    </div>
  );
}
