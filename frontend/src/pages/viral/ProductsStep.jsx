/* Viral Hooks, step 1: pick products from the CRM catalogue (searched and paged on the server), or add one by hand. */
import { useEffect, useState } from "react";
import { Ico } from "../../components/ui.jsx";
import { errText, vh } from "./shared.jsx";

const SIZE = 24;
const MAX = 10;

export default function ProductsStep({ draft, setDraft, provider, onNext }) {
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [manual, setManual] = useState(null);
  useEffect(() => { const t = setTimeout(() => { setTerm(q.trim()); setPage(1); }, 350); return () => clearTimeout(t); }, [q]);
  useEffect(() => {
    let live = true;
    setData((d) => (d ? { ...d, loading: true } : null));
    vh.catalog(term, page, SIZE).then((r) => live && (setData(r), setError(null))).catch((e) => live && setError(errText(e)));
    return () => { live = false; };
  }, [term, page]);

  const chosen = draft.products;
  const has = (p) => chosen.some((x) => (x.id && x.id === p.id) || x.name === p.name);
  const toggle = (p) => setDraft({ ...draft, products: has(p) ? chosen.filter((x) => !((x.id && x.id === p.id) || x.name === p.name)) : [...chosen, { ...p, intel: null, approved: false }].slice(0, MAX) });
  const addManual = () => {
    if (!manual?.name?.trim()) return;
    setDraft({ ...draft, products: [...chosen, { id: null, name: manual.name.trim(), category: manual.category || "", description: manual.description || "", manual: true, intel: null, approved: false }].slice(0, MAX) });
    setManual(null);
  };

  return (
    <div className="vh-step">
      <div className="vh-head">
        <div>
          <h3>Select products</h3>
          <p className="muted">Pick up to {MAX} products. Each one is researched on its own, with its own keywords and criteria.</p>
        </div>
        <button className="btn" type="button" onClick={() => setManual({ name: "", category: "", description: "" })}><Ico name="plus" />Add a product by hand</button>
      </div>
      {provider?.caps?.catalog === "names" && <p className="hint"><Ico name="help" />{provider.name === "euka" ? "Euka" : "Cruva"} lists your products by name from their sales. Add the description and ingredients in the next step so the research has real product details to work from.</p>}

      {manual && (
        <div className="tile vh-manual">
          <label className="lbl" htmlFor="vh-mn">Product name</label>
          <input id="vh-mn" className="input" value={manual.name} maxLength={200} onChange={(e) => setManual({ ...manual, name: e.target.value })} />
          <label className="lbl" htmlFor="vh-mc">Category</label>
          <input id="vh-mc" className="input" value={manual.category} maxLength={200} placeholder="e.g. Hair care › Shampoo" onChange={(e) => setManual({ ...manual, category: e.target.value })} />
          <label className="lbl" htmlFor="vh-md">Description, ingredients and claims you’re allowed to make</label>
          <textarea id="vh-md" className="input" rows={4} maxLength={3000} value={manual.description} onChange={(e) => setManual({ ...manual, description: e.target.value })} />
          <div className="row-acts"><button className="btn primary sm" type="button" disabled={!manual.name.trim()} onClick={addManual}>Add product</button><button className="btn sm" type="button" onClick={() => setManual(null)}>Cancel</button></div>
        </div>
      )}

      {chosen.length > 0 && (
        <div className="vh-chosen" aria-label="Selected products">
          {chosen.map((p) => <span key={p.key || p.name} className="vh-chip on"><span className="vh-chip-t">{p.name}{p.manual ? " · added by hand" : ""}</span><button type="button" className="vh-chip-x" aria-label={`Remove ${p.name}`} onClick={() => toggle(p)}><Ico name="x" /></button></span>)}
        </div>
      )}

      <div className="vh-search">
        <Ico name="search" />
        <input className="input" value={q} placeholder="Search your products" aria-label="Search your products" onChange={(e) => setQ(e.target.value)} />
      </div>
      {error && <p className="err">{error}</p>}
      {!data && !error && <div className="vh-grid">{Array.from({ length: 6 }, (_, i) => <div key={i} className="vh-prod skel" />)}</div>}
      {data && (
        <>
          {!data.products.length && <p className="muted">{term ? `No products match “${term}”.` : "Your CRM didn’t return any products. Add one by hand."}</p>}
          <div className={"vh-grid" + (data.loading ? " dim" : "")} role="list">
            {data.products.map((p) => {
              const on = has(p);
              return (
                <button key={p.id || p.name} type="button" role="listitem" aria-pressed={on} className={"vh-prod" + (on ? " on" : "")} onClick={() => toggle(p)} disabled={!on && chosen.length >= MAX}>
                  <span className="vh-prod-img">{p.image ? <img src={p.image} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <Ico name="blocks" />}</span>
                  <span className="vh-prod-t"><b>{p.name}</b><small>{p.category || "No category from your CRM"}</small></span>
                  <span className="wz-radio" aria-hidden="true">{on && <Ico name="check" />}</span>
                </button>
              );
            })}
          </div>
          {data.pages > 1 && (
            <div className="kcr-pager">
              <span className="muted">Page {data.page} of {data.pages}</span>
              <button className="btn sm" type="button" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
              <button className="btn sm" type="button" disabled={page >= data.pages} onClick={() => setPage(page + 1)}>Next</button>
            </div>
          )}
        </>
      )}
      <div className="vh-foot"><span className="muted">{chosen.length} selected</span><button className="btn primary" type="button" disabled={!chosen.length} onClick={onNext}>Continue to Product intelligence<Ico name="arrow" /></button></div>
    </div>
  );
}
