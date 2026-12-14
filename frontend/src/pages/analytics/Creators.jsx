// Analytics → Community → Creators: the filterable, sortable creators table, a page at a time.
import { useEffect, useState } from "react";
import { useApp } from "../../context/app.js";
import { fmtDate, initials, int } from "../../lib/format.js";
import { LEVELS as LEVEL_LADDER, LevelPill } from "../../lib/levels.jsx";
import { Empty, Ico, Skel } from "../../components/ui.jsx";
import { useCruva } from "../../hooks/useCruva.js";
import { micro } from "./shared.js";
import { creatorName } from "../../lib/identity.js";

/* ---------- creators table ---------- */
const SEGS = {
  all: ["All", () => true],
  selling: ["Selling", (c) => c.gmv > 0],
  "not-posted": ["Not posted yet", (c) => c.inCrm && !c.videos && !c.gmv],
  discord: ["In Discord", (c) => !!c.member],
  silent: ["Quiet in Discord", (c) => c.member && !c.engaged],
  wa: ["Has WhatsApp", (c) => !!c.wa],
  unlinked: ["Not linked", (c) => !c.member || !c.inCrm],
};
// Numeric sorts are largest first; the rest A→Z / oldest first. Unknown numbers sort last.
const down = (v) => (v == null ? Infinity : -v);
const SORTS = {
  gmv: (c) => down(c.gmv), msgs: (c) => -c.msgs, joined: (c) => c.joined || "9", name: (c) => c.handle || c.name,
  level: (c) => down(c.level), followers: (c) => down(c.followers), units: (c) => down(c.units), videos: (c) => down(c.videos),
  views: (c) => down(c.views), likes: (c) => down(c.likes), commission: (c) => down(c.commission),
};
// "At least" filters: [key, label, placeholder].
const MINS = [["gmv", "GMV at least ($)", "e.g. 500"], ["followers", "Followers at least", "e.g. 10000"], ["maxFollowers", "Followers at most", "e.g. 100000"], ["units", "Units sold at least", "e.g. 20"], ["videos", "Videos at least", "e.g. 3"], ["views", "Views at least", "e.g. 50000"], ["likes", "Likes at least", "e.g. 1000"]];
const NO_FILTERS = { levels: [], gmv: "", followers: "", maxFollowers: "", units: "", videos: "", views: "", likes: "", email: false };
/** Table filter → the CRM's creatorsPage filter, for CRMs that page their whole roster themselves. */
/**
 * For a CRM read a page at a time (Reacher) the loaded list is only its top creators, so segments that would count
 * the rest of the roster are left out: "Not posted yet" needs per-range video counts Reacher doesn’t have, and
 * "Not linked" covers Discord members with no CRM match (CRM creators outside Discord are in All).
 */
const PAGED_SEGS = { ...SEGS, unlinked: ["Not linked", (c) => !!c.member && !c.inCrm] };
delete PAGED_SEGS["not-posted"];
const SERVER_FILTER = { gmv: "minGmv", followers: "minFollowers", videos: "minVideos" };
const PAGE_SIZES = [25, 50, 100];

/** "level 2", "lvl 2", "L2", "L1, L3" or a badge ("gold") typed in the search box become level filters; the rest is searched as text. */
function parseQuery(q) {
  const levels = new Set();
  const badges = new RegExp(`\\b(${LEVEL_LADDER.map((x) => x.badge).join("|")})\\b`, "gi");
  const text = q.replace(/\b(?:level|lvl|l)\s*-?\s*([0-7])\b/gi, (_, d) => { levels.add(Number(d)); return " "; })
    .replace(badges, (w) => { levels.add(LEVEL_LADDER.find((x) => x.badge.toLowerCase() === w.toLowerCase()).level); return " "; }).replace(/[,+&]|\band\b/gi, " ").trim();
  return { text: text.toLowerCase(), levels: [...levels] };
}
const atLeast = (v, min) => min === "" || (v ?? 0) >= Number(min);

/** `value`, once it has stopped changing for `ms`. */
function useSettled(value, ms = 350) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Page buttons: 1 … 4 5 6 … 20. */
function pageList(page, pages) {
  const out = [];
  for (let p = 1; p <= pages; p++) if (p === 1 || p === pages || Math.abs(p - page) <= 1) out.push(p);
  return out.flatMap((p, i) => (i && p - out[i - 1] > 1 ? ["…" + p, p] : [p]));
}

function Pager({ page, pages, size, total, busy, onPage, onSize }) {
  const from = total ? (page - 1) * size + 1 : 0;
  return (
    <div className="kcr-pager" style={{ marginTop: 10 }} aria-busy={busy}>
      <span className="muted">{total == null ? "" : `${int(from)}–${int(Math.min(page * size, total))} of ${int(total)} creators`}</span>
      <label className="muted" style={{ display: "flex", alignItems: "center", gap: 6 }}>Rows
        <select className="input" style={{ height: 30, width: "auto" }} value={size} onChange={(e) => onSize(Number(e.target.value))}>
          {PAGE_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </label>
      <button className="btn sm ghost" type="button" disabled={page <= 1 || busy} onClick={() => onPage(page - 1)}>Previous</button>
      {pageList(page, pages).map((p) => typeof p === "string"
        ? <span key={p} className="muted">…</span>
        : <button key={p} type="button" className={"btn sm " + (p === page ? "" : "ghost")} aria-current={p === page ? "page" : undefined} disabled={busy && p !== page} onClick={() => onPage(p)}>{int(p)}</button>)}
      <button className="btn sm ghost" type="button" disabled={page >= pages || busy} onClick={() => onPage(page + 1)}>Next</button>
    </div>
  );
}

export function Creators({ rows, loading, error, rowOf }) {
  const { view, setView, money, crmName, openCreator, conn, shop, range } = useApp();
  const [seg, setSeg] = useState("all");
  const [sort, setSort] = useState("gmv");
  const [f, setF] = useState(NO_FILTERS);
  const [more, setMore] = useState(false);
  const [size, setSize] = useState(25);
  const { text, levels: typedLevels } = parseQuery(view.q || "");
  const settledText = useSettled(text);
  const settledF = useSettled(f);

  // Reacher pages the shop's whole roster itself (thousands of creators), so All and Selling are read from it a page
  // at a time, with its own search, filters and sorts. Other CRMs' lists are complete here and are paged in the table.
  const paged = conn?.crm === "reacher" && !!rowOf;
  const segs = paged ? PAGED_SEGS : SEGS;
  const server = paged && (seg === "all" || seg === "selling");
  const pageKey = JSON.stringify([seg, sort, f, text, size, range.from, range.to, shop?.id]);
  const [pageAt, setPageAt] = useState({ key: pageKey, page: 1 });
  // Any change of view, sort, filter, search or size starts again at page 1.
  if (pageAt.key !== pageKey) setPageAt({ key: pageKey, page: 1 });
  const page = pageAt.key === pageKey ? pageAt.page : 1;
  const goPage = (p) => setPageAt({ key: pageKey, page: p });

  const input = {
    shop_id: shop?.id, date_from: range.from, date_to: range.to, view: seg === "selling" ? "selling" : "all", page, page_size: size, sort,
    q: settledText || undefined,
    ...Object.fromEntries(Object.entries(SERVER_FILTER).filter(([k]) => settledF[k] !== "").map(([k, p]) => [p, Number(settledF[k])])),
  };
  const remote = useCruva("creatorsPage", input, server && !!shop);
  // While the next page loads, keep showing the one before (dimmed) instead of an empty table.
  const [lastPage, setLastPage] = useState(null);
  if (remote.data && remote.data !== lastPage) setLastPage(remote.data);
  const shown = server ? remote.data || (lastPage?.view === input.view ? lastPage : null) : null;

  if (loading && !server) return <div className="tile"><Skel n={6} /></div>;
  if (error && !server) return <div className="tile"><Empty title="Couldn’t load creators">{error.message}</Empty></div>;

  const caps = shown?.capabilities || { sorts: [], filters: [] };
  const lifetime = shown?.period === "lifetime";
  const levels = server ? [] : [...new Set([...f.levels, ...typedLevels])];
  const pass = (c) =>
    (!levels.length || levels.includes(c.level ?? "unknown") || (levels.includes("unknown") && c.level == null)) &&
    atLeast(c.gmv, f.gmv) && atLeast(c.followers, f.followers) && (f.maxFollowers === "" || (c.followers ?? 0) <= Number(f.maxFollowers)) &&
    atLeast(c.units, f.units) && atLeast(c.videos, f.videos) && atLeast(c.views, f.views) && atLeast(c.likes, f.likes) &&
    (!f.email || !!c.email) &&
    (!text || [c.handle, c.name, c.email, c.member?.user].join(" ").toLowerCase().includes(text));
  const filtered = rows.filter(pass);
  const local = filtered.filter((segs[seg] || SEGS.all)[1]).sort((a, b) => { const x = SORTS[sort](a), y = SORTS[sort](b); return x < y ? -1 : x > y ? 1 : 0; });

  // All-time view: the numbers are the creator's all-time totals in this shop.
  const fromServer = (c) => {
    const r = rowOf(c);
    return lifetime ? { ...r, gmv: c.lifetime?.gmv ?? null, units: c.lifetime?.units ?? null, videos: c.lifetime?.videos ?? null, views: c.lifetime?.views ?? null, commission: c.lifetime?.commission ?? null } : r;
  };
  const total = server ? shown?.total ?? null : local.length;
  const pages = server ? shown?.pages || 1 : Math.max(1, Math.ceil(local.length / size));
  const cur = Math.min(page, pages);
  const list = server ? (shown?.rows || []).map(fromServer) : local.slice((cur - 1) * size, cur * size);
  const busy = server && remote.loading;

  const usable = (k) => !server || Boolean(SERVER_FILTER[k] && caps.filters.includes(SERVER_FILTER[k]));
  const extra = MINS.filter(([k]) => f[k] !== "" && usable(k)).length + (f.email && !server ? 1 : 0);
  const active = levels.length + extra;
  const toggleLevel = (l) => setF({ ...f, levels: f.levels.includes(l) ? f.levels.filter((x) => x !== l) : [...f.levels, l] });
  const clear = () => { setF(NO_FILTERS); if (typedLevels.length) setView({ q: text }); };
  const hasLevels = rows.some((c) => c.level != null);
  const sortable = (k) => !server || caps.sorts.includes(k);
  const when = lifetime ? " (all time)" : "";

  const Th = ({ k, children, r }) => (
    <th className={r ? "r" : ""}>{sortable(k)
      ? <button type="button" onClick={() => setSort(k)}>{children}{sort === k ? " ↓" : ""}</button>
      : <span title={`${crmName} can’t sort its full creator list by this`}>{children}</span>}</th>
  );
  const count = (k, fn) => (server && (k === "all" || k === "selling") ? (k === seg && total != null ? int(total) : "") : filtered.filter(fn).length);
  return (
    <>
      <div className="filters">
        <input className="input" placeholder={server ? "Search by TikTok handle" : "Search name, @handle, email or “L2”"} aria-label="Search creators" value={view.q || ""} onChange={(e) => setView({ q: e.target.value })} />
        {Object.entries(segs).map(([k, [label, fn]]) => <button key={k} type="button" className={"chip" + (seg === k ? " on" : "")} onClick={() => setSeg(k)}>{label} <small>{count(k, fn)}</small></button>)}
      </div>
      <div className="filters cr-levels" role="group" aria-label="Creator level">
        {!server && <>
          <span className="cr-lab">Level</span>
          <button type="button" className={"chip" + (!levels.length ? " on" : "")} onClick={() => { setF({ ...f, levels: [] }); if (typedLevels.length) setView({ q: text }); }}>Any</button>
          {LEVEL_LADDER.map(({ level: l, badge, range: band }) => (
            <button key={l} type="button" title={`${badge}: 30-day GMV ${band}`} aria-pressed={levels.includes(l)} className={"chip" + (levels.includes(l) ? " on" : "")} onClick={() => toggleLevel(l)}>L{l} {badge} <small>{rows.filter((c) => c.level === l).length}</small></button>
          ))}
          {rows.some((c) => c.level == null) && <button type="button" aria-pressed={levels.includes("unknown")} className={"chip" + (levels.includes("unknown") ? " on" : "")} onClick={() => toggleLevel("unknown")}>Unknown <small>{rows.filter((c) => c.level == null).length}</small></button>}
        </>}
        {server && <span className="muted" style={micro}>{crmName} can’t filter its full creator list by level; the Discord views can.</span>}
        <button type="button" className={"chip" + (more || extra ? " on" : "")} aria-expanded={more} onClick={() => setMore(!more)}><Ico name="search" />More filters{extra ? <small>{extra}</small> : null}</button>
        {active > 0 && <button type="button" className="btn ghost sm" onClick={clear}>Clear filters</button>}
        <span className="muted" style={{ marginLeft: "auto", ...micro }}>{server ? (total == null ? "" : `${int(total)} creators`) : `${int(local.length)} of ${int(rows.length)} creators`}</span>
      </div>
      {more && (
        <div className="cr-more">
          {MINS.filter(([k]) => usable(k)).map(([k, label, ph]) => (
            <label key={k} className="field">{k === "gmv" && lifetime ? "All-time GMV at least ($)" : label}
              <input className="input" type="number" min="0" inputMode="numeric" placeholder={ph} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
            </label>
          ))}
          {!server && <label className="cr-check"><input type="checkbox" checked={f.email} onChange={(e) => setF({ ...f, email: e.target.checked })} />Has an email</label>}
        </div>
      )}
      {!server && !hasLevels && !loading && <p className="muted" style={{ ...micro, margin: "0 0 10px" }}>{crmName} hasn’t sent creator levels for this shop yet, so every creator shows “Unknown”.</p>}
      {server && remote.error && <div className="tile" style={{ marginBottom: 10 }}><Empty title="Couldn’t load creators">{remote.error.message}</Empty></div>}
      <div className="tblwrap" style={busy ? { opacity: 0.55, transition: "opacity .15s" } : undefined}><table className="tbl cr-tbl">
        <thead><tr>
          <Th k="name">Creator</Th><th>Contact</th><th>Discord</th><Th k="level">Level</Th><Th k="followers" r>Followers</Th>
          <Th k="gmv" r>GMV{when}</Th><Th k="units" r>Units sold{when}</Th><Th k="videos" r>Videos{when}</Th><Th k="views" r>Views{when}</Th><Th k="likes" r>Likes</Th>
          <Th k="commission" r>Commission{when}</Th><Th k="msgs" r>Messages</Th><Th k="joined">Joined</Th>
        </tr></thead>
        <tbody>
          {server && !shown && !remote.error && <tr><td colSpan={13}><Skel n={6} /></td></tr>}
          {list.map((c) => (
            <tr key={c.key} onClick={() => openCreator(c.key)}>
              <td><div className="who"><span className="cav">{c.avatar ? <img src={c.avatar} alt="" onError={(e) => { e.currentTarget.remove(); }} /> : null}{initials(creatorName(c))}</span><div><b>{creatorName(c)}</b><span>{c.handle ? "TikTok linked" : "No TikTok handle yet"}</span></div></div></td>
              <td><div className="contact">
                {c.email && <div><Ico name="mail" />{c.email} <span className="src">CRM</span></div>}
                {c.phone && <div><Ico name="phone" />{c.phone} <span className="src">CRM</span></div>}
                {c.wa && <div><Ico name="wa" />{c.wa} <span className={"src" + (c.waSrc === "dm" ? " dm" : "")}>{c.waSrc === "dm" ? "From DM" : "CRM"}</span></div>}
                {!c.email && !c.phone && !c.wa && <span className="muted">{c.inCrm && server ? "No contact details" : <>Not in {crmName}</>}</span>}
              </div></td>
              <td>{c.member ? <><span className="pill good">In Discord</span><div className="muted" style={{ ...micro, marginTop: 3 }}>{c.engaged ? "Engaged" : "Quiet"}</div></> : <span className="pill line">Not in Discord</span>}</td>
              <td><LevelPill level={c.level} /></td>
              <td className="r num">{c.followers != null ? compact(c.followers) : "—"}</td>
              <td className="r num">{c.gmv ? money(c.gmv, true) : "—"}</td>
              <td className="r num">{int(c.units)}</td>
              <td className="r num">{int(c.videos)}</td>
              <td className="r num">{c.views ? compact(c.views) : "—"}</td>
              <td className="r num">{c.likes ? compact(c.likes) : "—"}</td>
              <td className="r num">{c.commission ? money(c.commission, true) : "—"}</td>
              <td className="r num">{c.member ? int(c.msgs) : "—"}</td>
              <td className="muted">{c.joined ? fmtDate(c.joined) : "—"}</td>
            </tr>
          ))}
          {!list.length && (!server || shown) && <tr><td colSpan={13}><Empty title="No creators match">Try another level, filter or search.{active > 0 && <> <button type="button" className="btn ghost sm" onClick={clear}>Clear filters</button></>}</Empty></td></tr>}
        </tbody>
      </table></div>
      {total > 0 && <Pager page={cur} pages={pages} size={size} total={total} busy={busy} onPage={goPage} onSize={setSize} />}
      <p className="muted" style={{ ...micro, marginTop: 8 }}>{note(server, lifetime, crmName)}</p>
    </>
  );
}

function note(server, lifetime, crm) {
  if (server && lifetime) return `Every creator in your ${crm} roster. GMV, units, videos, views and commission are all time in this shop (${crm} doesn’t give these per date range); pick Selling for the selected dates. Followers and level come from TikTok via ${crm}.`;
  if (server) return `Creators with sales in the selected dates, ranked by ${crm}. GMV, units and commission are for those dates; ${crm} has no per-creator videos, views or likes for a date range.`;
  return `Level and followers come from TikTok via ${crm}. GMV, units, videos, views, likes and commission are for the selected dates. Email and phone from ${crm}; WhatsApp from ${crm} or found in DMs.`;
}

const compact = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M" : n >= 1e4 ? Math.round(n / 1e3) + "k" : n >= 1e3 ? (n / 1e3).toFixed(1).replace(/\.0$/, "") + "k" : String(Math.round(n)));
