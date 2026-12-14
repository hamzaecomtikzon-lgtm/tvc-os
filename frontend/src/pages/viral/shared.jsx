/* Shared pieces of the Viral Hooks wizard and dashboard: API calls, formatting, keyword chips, the step bar. */
import { useState } from "react";
import { api } from "../../services/api.js";
import { Ico } from "../../components/ui.jsx";

export const VH = "viral_research";
export const VH_STEPS = ["Select products", "Product intelligence", "Research criteria", "Delivery settings", "Preview", "Deploy"];
export const vh = {
  overview: () => api("GET", "/viral"),
  save: (patch) => api("PUT", "/viral", patch),
  catalog: (q, page, size = 24) => api("GET", `/viral/catalog?q=${encodeURIComponent(q)}&page=${page}&size=${size}`),
  intelligence: (product) => api("POST", "/viral/intelligence", { product }),
  research: (productKey) => api("POST", "/viral/research", { productKey }),
  runs: (product) => api("GET", "/viral/runs" + (product ? `?product=${encodeURIComponent(product)}` : "")),
  run: (id) => api("GET", `/viral/runs/${id}`),
  act: (id, action) => api("POST", `/viral/runs/${id}/${action}`, {}),
  insights: (id) => api("GET", `/viral/runs/${id}/insights`),
  videos: (id, q) => api("GET", `/viral/runs/${id}/videos?${new URLSearchParams(q)}`),
  hooks: (id, ids, status) => api("POST", `/viral/runs/${id}/hooks`, { ids, status }),
  preview: (productKey) => api("GET", `/viral/report/preview?product=${encodeURIComponent(productKey)}`),
  report: (productKey, test) => api("POST", "/viral/report", { productKey, test }),
  deliveries: () => api("GET", "/viral/deliveries"),
};

export const num = (n) => (n == null ? "–" : n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M" : n >= 1e3 ? (n / 1e3).toFixed(n >= 1e4 ? 0 : 1).replace(/\.0$/, "") + "K" : String(Math.round(n)));
export const full = (n) => (n == null ? "–" : Number(n).toLocaleString("en-US"));
export const pct = (x) => (x == null ? "–" : (x * 100).toFixed(1) + "%");
export const when = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "–");
export const day = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" }) : "–");
export const PROVIDER = { reacher: "Reacher", cruva: "Cruva", euka: "Euka" };
export const PERIOD = { range: "for the research dates", lifetime: "lifetime", last365: "last 365 days", unknown: "period not stated by the provider" };
export const ANGLE = { "problem-solution": "Problem → solution", "before-after": "Before / after", demo: "Product demo", "story-testimonial": "Personal story", routine: "Routine", comparison: "Comparison", "first-impression": "First impression", "myth-busting": "Myth-busting", "ingredient-focus": "Ingredient focus", "trend-humor": "Trend / humour", other: "Other" };
export const RUN_STATE = { queued: ["line", "Queued"], running: ["warn", "Researching"], done: ["good", "Done"], failed: ["rose", "Failed"], cancelled: ["line", "Cancelled"] };

/** The six-step bar of the Viral Hooks setup (same look as the General Chat wizard). */
export function VhSteps({ current, onPick }) {
  return (
    <ol className="wz-steps" aria-label="Viral Hooks setup progress">
      {VH_STEPS.map((s, i) => {
        const n = i + 1, state = n < current ? "done" : n === current ? "cur" : "";
        return (
          <li key={s} className={state} aria-current={n === current ? "step" : undefined}>
            {onPick && n < current
              ? <button type="button" className="vh-steplink" onClick={() => onPick(n)}><span className="sn"><Ico name="check" /></span><span className="sl">{s}</span></button>
              : <><span className="sn">{n < current ? <Ico name="check" /> : n}</span><span className="sl">{s}</span></>}
          </li>
        );
      })}
    </ol>
  );
}

/**
 * Editable keyword chips: remove with ×, edit by clicking a chip, add by typing and pressing Enter (or comma).
 * `flag(item)` may return a short note shown on the chip (e.g. "check": an AI guess not found in the product text).
 */
export function Chips({ label, items, onChange, placeholder = "Add and press Enter", disabled, flag, max = 40 }) {
  const [text, setText] = useState("");
  const [edit, setEdit] = useState(-1);
  const add = (raw) => {
    const vals = String(raw).split(",").map((s) => s.trim()).filter(Boolean);
    if (!vals.length) return;
    const lower = new Set(items.map((x) => String(x).toLowerCase()));
    onChange([...items, ...vals.filter((v) => !lower.has(v.toLowerCase()))].slice(0, max));
    setText("");
  };
  const commit = (i, v) => { const t = v.trim(); onChange(t ? items.map((x, j) => (j === i ? t : x)) : items.filter((_, j) => j !== i)); setEdit(-1); };
  return (
    <div className="vh-chips" role="group" aria-label={label}>
      {items.map((x, i) => edit === i
        ? <input key={"e" + i} className="input vh-chip-edit" autoFocus defaultValue={x} aria-label={`Edit ${x}`} onBlur={(e) => commit(i, e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") commit(i, e.currentTarget.value); if (e.key === "Escape") setEdit(-1); }} />
        : (
          <span key={x + i} className={"vh-chip" + (flag?.(x) ? " flag" : "")}>
            <button type="button" className="vh-chip-t" disabled={disabled} title="Click to edit" onClick={() => setEdit(i)}>{x}</button>
            {flag?.(x) && <em>{flag(x)}</em>}
            <button type="button" className="vh-chip-x" disabled={disabled} aria-label={`Remove ${x}`} onClick={() => onChange(items.filter((_, j) => j !== i))}><Ico name="x" /></button>
          </span>
        ))}
      <input className="input vh-chip-in" value={text} disabled={disabled} placeholder={placeholder} aria-label={`Add to ${label}`}
        onChange={(e) => (e.target.value.endsWith(",") ? add(e.target.value) : setText(e.target.value))}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(text); } if (e.key === "Backspace" && !text && items.length) onChange(items.slice(0, -1)); }}
        onBlur={() => text && add(text)} />
    </div>
  );
}

/** A labelled meter row: label, bar (share of the max), value text. Values are always written out too. */
export function Bar({ label, value, max, text, muted }) {
  const w = max > 0 && value != null ? Math.max(2, Math.round((value / max) * 100)) : 0;
  return (
    <div className={"vh-bar" + (muted ? " muted" : "")}>
      <span className="vh-bar-l">{label}</span>
      <span className="vh-bar-t" aria-hidden="true"><i style={{ width: w + "%" }} /></span>
      <span className="vh-bar-v">{text}</span>
    </div>
  );
}

export const errText = (e) => e?.message || "Something went wrong. Try again.";
