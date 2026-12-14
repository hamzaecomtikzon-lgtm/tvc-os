import { useCallback, useEffect, useState } from "react";
import { useApp } from "../context/app.js";
import { api } from "../services/api.js";
import { db, useDb } from "../services/db.js";
import { Empty, Ico, PageHead, Skel } from "../components/ui.jsx";
import { LEVELS } from "../lib/levels.jsx";
import { NICHES, COUNTRIES, EMPTY, SOURCES, EXAMPLES, PLACEHOLDER } from "./creator-search/constants.js";
import { toQuery } from "./creator-search/format.js";
import { SourceInfo, Card } from "./creator-search/Results.jsx";
import AddToList from "./creator-search/AddToList.jsx";
import MessageDialog from "./creator-search/MessageDialog.jsx";
import Lists from "./creator-search/Lists.jsx";
import Outreach from "./creator-search/Outreach.jsx";
import { BRAND } from "../lib/brand.js";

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
      <PageHead title="Creator search" desc={`Find creators on Discord, ${BRAND} and TikTok in one place. Ask in plain words, save them to shortlists and message them from here.`} />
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
          <p className="cs-summary"><Ico name="check" /><span>Showing <b>{summary.text}</b>{summary.source === "ai" ? " · understood by AI" : ""}{src === "tiktok" && content ? <> · videos about <b>“{content}”</b> <button type="button" className="linkbtn" onClick={() => setContent("")}>remove</button></> : ""}. Switch between Discord, {BRAND} and TikTok to search all three.</span></p>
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
          <label className="field">{src === "tiktok" && data?.gmvLabel ? data.gmvLabel : "30-day GMV"} at least ($)<input className="input" type="number" min="0" placeholder="e.g. 1000" value={f.minGmv} onChange={(e) => setFilters({ ...f, minGmv: e.target.value })} /></label>
          <label className="field">Sort by
            <select className="input" value={f.sort} onChange={(e) => setFilters({ ...f, sort: e.target.value })}>
              <option value="gmv">{src === "tiktok" ? "Best match" : "30-day GMV"}</option><option value="followers">Followers</option><option value="level">Level</option>
              {src !== "tiktok" && <option value="newest">{src === "discord" ? "Newest in server" : `Newest on ${BRAND}`}</option>}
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
