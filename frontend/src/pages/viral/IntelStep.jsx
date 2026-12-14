/*
 * Viral Hooks, step 2: what each product is and what to search for. AI suggests it from the product text,
 * the details the brand adds and its AI Training knowledge; every field is editable and the user approves
 * it before any research runs. Ingredients the AI couldn't find in the product text are dropped on the
 * server; USPs and benefits it inferred are marked "check".
 */
import { useState } from "react";
import { Ico } from "../../components/ui.jsx";
import { Chips, errText, vh } from "./shared.jsx";

const EMPTY = { productType: "", category: "", subcategory: "", ingredients: [], usps: [], benefits: [], audience: [], painPoints: [], useCases: [], similarProducts: [], competitors: [], keywords: [], hashtags: [], excluded: [] };
const GROUPS = [
  ["keywords", "Keywords to research", "Short phrases shoppers and creators search for."],
  ["hashtags", "Hashtags", "With or without #."],
  ["ingredients", "Main ingredients", "Only ingredients the product really contains."],
  ["usps", "USPs", "What makes it different. Marked “check” when the AI inferred it."],
  ["benefits", "Benefits", "Only claims you’re allowed to make."],
  ["painPoints", "Customer pain points", null],
  ["audience", "Target audience", null],
  ["useCases", "Use cases", null],
  ["similarProducts", "Similar products", "Product types to learn from too, not only your exact product."],
  ["competitors", "Competitor products", null],
  ["excluded", "Exclude these keywords", "Never searched; videos that mention them are left out."],
];
const textOf = (x) => (typeof x === "object" ? x.name ?? x.text : x);

export default function IntelStep({ draft, setDraft, aiReady, onNext, onBack }) {
  const [sel, setSel] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const p = draft.products[sel];
  const intel = p?.intel || EMPTY;
  const put = (patch) => setDraft({ ...draft, products: draft.products.map((x, i) => (i === sel ? { ...x, ...patch } : x)) });
  const setIntel = (patch) => put({ intel: { ...intel, ...patch }, approved: false });
  const setList = (k, vals) => {
    const old = intel[k] || [];
    const keep = (v) => old.find((o) => textOf(o).toLowerCase() === v.toLowerCase());
    if (k === "ingredients") return setIntel({ ingredients: vals.map((v) => keep(v) || { name: v, quote: "added by you" }) });
    if (k === "usps" || k === "benefits") return setIntel({ [k]: vals.map((v) => keep(v) || { text: v, source: "user", verified: true }) });
    setIntel({ [k]: vals });
  };
  const suggest = async () => {
    setBusy(true); setError(null);
    try {
      const r = await vh.intelligence({ name: p.name, category: p.category, description: p.description, details: p.details });
      put({ intel: { ...EMPTY, ...r.intel, excluded: intel.excluded || [] }, approved: false });
    } catch (e) { setError(errText(e)); } finally { setBusy(false); }
  };
  const all = draft.products.every((x) => x.approved);
  const flagOf = (k) => (k === "usps" || k === "benefits" ? (v) => ((intel[k] || []).find((o) => textOf(o) === v)?.verified === false ? "check" : "") : null);

  return (
    <div className="vh-step">
      <div className="vh-head"><div><h3>Product intelligence</h3><p className="muted">Review what each product is and what to research. Nothing is researched until you approve it.</p></div></div>
      <div className="vh-tabs" role="tablist">
        {draft.products.map((x, i) => <button key={x.key || x.name} role="tab" type="button" aria-selected={i === sel} className={i === sel ? "on" : ""} onClick={() => { setSel(i); setError(null); }}>{x.approved ? <Ico name="check" /> : null}{x.name}</button>)}
      </div>
      {p && (
        <div className="vh-intel">
          <div className="tile">
            <label className="lbl" htmlFor="vh-det">Product details for the research</label>
            <p className="muted small">{p.description ? "From your catalogue: " + p.description.slice(0, 220) + (p.description.length > 220 ? "…" : "") : "Your CRM has no description for this product."} Add ingredients, claims you can make and anything else that matters.</p>
            <textarea id="vh-det" className="input" rows={3} maxLength={2000} value={p.details || ""} onChange={(e) => put({ details: e.target.value, approved: false })} />
            <div className="row-acts">
              <button className="btn primary sm" type="button" disabled={busy || !aiReady} title={aiReady ? "" : "AI isn’t configured on this server"} onClick={suggest}><Ico name="spark" />{busy ? "Thinking…" : p.intel ? "Regenerate suggestions" : "Suggest with AI"}</button>
              {!aiReady && <span className="muted small">AI isn’t set up on this server: fill the fields in by hand.</span>}
            </div>
            {error && <p className="err">{error}</p>}
          </div>
          <div className="vh-fields">
            {[["productType", "Product type"], ["category", "Category"], ["subcategory", "Subcategory"]].map(([k, l]) => (
              <div key={k}><label className="lbl" htmlFor={"vh-" + k}>{l}</label><input id={"vh-" + k} className="input" maxLength={80} value={intel[k] || ""} onChange={(e) => setIntel({ [k]: e.target.value })} /></div>
            ))}
          </div>
          {GROUPS.map(([k, label, help]) => (
            <div key={k} className="vh-group">
              <div className="lbl">{label}{help && <span className="muted small"> · {help}</span>}</div>
              <Chips label={label} items={(intel[k] || []).map(textOf)} onChange={(v) => setList(k, v)} flag={flagOf(k)} />
            </div>
          ))}
          <div className="vh-approve">
            <label className="check"><input type="checkbox" checked={!!p.approved} disabled={!(intel.keywords?.length || intel.productType)} onChange={(e) => put({ approved: e.target.checked, intel })} /> I’ve reviewed this product’s intelligence. Use it for research.</label>
          </div>
        </div>
      )}
      <div className="vh-foot">
        <button className="btn" type="button" onClick={onBack}><Ico name="back" />Back</button>
        <span className="muted">{draft.products.filter((x) => x.approved).length} of {draft.products.length} approved</span>
        <button className="btn primary" type="button" disabled={!all} title={all ? "" : "Approve every product first"} onClick={onNext}>Continue to Research criteria<Ico name="arrow" /></button>
      </div>
    </div>
  );
}
