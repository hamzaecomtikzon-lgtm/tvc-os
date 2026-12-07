/* The Save creators to list dialog. */
import { useState } from "react";
import { useApp } from "../../context/app.js";
import { api } from "../../services/api.js";
import { Dialog, Ico } from "../../components/ui.jsx";
import { FOUND } from "./constants.js";
import { compact } from "./format.js";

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

export default AddToList;
