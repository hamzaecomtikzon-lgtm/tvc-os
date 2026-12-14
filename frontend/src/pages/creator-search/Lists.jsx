/* The Shortlists tab. */
import { useEffect, useMemo, useState } from "react";
import { useApp } from "../../context/app.js";
import { api } from "../../services/api.js";
import { db } from "../../services/db.js";
import { Empty, Ico, Skel } from "../../components/ui.jsx";
import { PER_LIST } from "./constants.js";
import { Card } from "./Results.jsx";
import { BRAND } from "../../lib/brand.js";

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
  if (!lists.length) return <Empty title="No shortlists yet">Press <b>Save</b> on any creator (Discord, {BRAND} or TikTok) to start one, e.g. “Q1 health campaign”.</Empty>;
  return (
    <div className="cs-lists">
      <ul>{lists.map((l) => <li key={l.id}><button type="button" className={open === l.id ? "on" : ""} onClick={() => setOpen(l.id)}><b>{l.name}</b><span>{l.creators.length} creator{l.creators.length === 1 ? "" : "s"}{l.by ? " · by " + l.by : ""}</span></button></li>)}</ul>
      <div>
        {!list ? <span className="muted">Pick a shortlist.</span> : (
          <>
            <div className="kb-row" style={{ marginBottom: 12 }}><h3 style={{ marginRight: "auto" }}>{list.name}</h3><button className="btn sm ghost" type="button" onClick={() => rename(list)}><Ico name="edit" />Rename</button><button className="btn sm ghost" type="button" onClick={() => remove(list)}><Ico name="x" />Delete</button></div>
            {!rows ? <Skel n={3} /> : !rows.length ? <Empty title="Empty shortlist">Save creators to it from the results.</Empty> : (
              <div className="cs-grid">{rows.map((c) => c.gone
                ? <article key={c.id} className="cs-card"><b>No longer on {BRAND}</b><span className="muted">This creator left {BRAND} or was removed.</span><button className="btn sm ghost" type="button" onClick={() => onSave(list, { id: c.id, name: "this creator" })}>Remove from list</button></article>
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

export default Lists;
