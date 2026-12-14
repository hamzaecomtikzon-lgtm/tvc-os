/* Viral Hooks, step 3: what counts as viral, the research period, size and ranking, per product or for all, and the budgets. */
import { useState } from "react";
import { Ico } from "../../components/ui.jsx";
import { full } from "./shared.jsx";

const VIEWS = [[10_000, "10,000+"], [50_000, "50,000+"], [100_000, "100,000+"], [500_000, "500,000+"], [1_000_000, "1 million+"]];
const DAYS = [[7, "Last 7 days"], [14, "Last 14 days"], [30, "Last 30 days"], [90, "Last 90 days"], ["custom", "Custom range"]];
const RANKS = [["combined", "Combined performance"], ["views", "Views"], ["gmv", "GMV"], ["engagement", "Engagement"]];
const DEF = { minViews: 10_000, minGmv: 0, minEngagement: 0, days: 30, dateFrom: null, dateTo: null, target: 7000, rank: "combined", shortlist: 400, analyse: 60, useTranscripts: true };

export default function CriteriaStep({ draft, setDraft, provider, onNext, onBack }) {
  const [scope, setScope] = useState("all");
  const prod = scope === "all" ? null : draft.products.find((p) => p.key === scope || p.name === scope);
  const c = { ...DEF, ...(prod?.criteria || draft.criteria) };
  const set = (patch) => {
    const next = { ...c, ...patch };
    if (!prod) setDraft({ ...draft, criteria: next });
    else setDraft({ ...draft, products: draft.products.map((p) => (p === prod ? { ...p, criteria: next } : p)) });
  };
  const b = draft.budgets;
  const setB = (patch) => setDraft({ ...draft, budgets: { ...b, ...patch } });
  const caps = provider?.caps || {};
  const custom = !!c.dateFrom;
  const maxDays = caps.maxDays || 365;

  return (
    <div className="vh-step">
      <div className="vh-head"><div><h3>Research criteria</h3><p className="muted">What counts as a winning video, and how much to research. Your criteria are never loosened to find more videos.</p></div></div>
      <div className="vh-scope">
        <label className="lbl" htmlFor="vh-scope">Criteria for</label>
        <select id="vh-scope" className="input" value={scope} onChange={(e) => setScope(e.target.value)}>
          <option value="all">All products (default)</option>
          {draft.products.map((p) => <option key={p.key || p.name} value={p.key || p.name}>{p.name}{p.criteria ? " · own criteria" : ""}</option>)}
        </select>
        {prod?.criteria && <button className="btn sm ghost" type="button" onClick={() => setDraft({ ...draft, products: draft.products.map((p) => (p === prod ? { ...p, criteria: null } : p)) })}>Use the defaults for this product</button>}
      </div>

      <div className="vh-form">
        <fieldset>
          <legend className="lbl">Minimum views</legend>
          <div className="seg">{VIEWS.map(([v, l]) => <button key={v} type="button" className={c.minViews === v ? "on" : ""} aria-pressed={c.minViews === v} onClick={() => set({ minViews: v })}>{l}</button>)}</div>
        </fieldset>
        <div className="vh-fields">
          <div><label className="lbl" htmlFor="vh-gmv">Minimum GMV ($)</label><input id="vh-gmv" className="input" type="number" min={0} value={c.minGmv} disabled={caps.gmvFilter === false} onChange={(e) => set({ minGmv: Math.max(0, Number(e.target.value) || 0) })} /></div>
          <div><label className="lbl" htmlFor="vh-eng">Minimum engagement (%)</label><input id="vh-eng" className="input" type="number" min={0} max={100} step={0.5} value={c.minEngagement} onChange={(e) => set({ minEngagement: Math.min(100, Math.max(0, Number(e.target.value) || 0)) })} />
            {caps.engagementFilter === false && <small className="muted">Worked out from likes and comments; videos without them won’t pass a minimum.</small>}</div>
          <div><label className="lbl" htmlFor="vh-rank">Rank by</label><select id="vh-rank" className="input" value={c.rank} onChange={(e) => set({ rank: e.target.value })}>{RANKS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
        </div>
        <fieldset>
          <legend className="lbl">Research period</legend>
          <div className="seg">{DAYS.map(([v, l]) => {
            const on = v === "custom" ? custom : !custom && c.days === v;
            const off = v !== "custom" && v > maxDays;
            return <button key={v} type="button" disabled={off} className={on ? "on" : ""} aria-pressed={on} onClick={() => set(v === "custom" ? { dateFrom: c.dateFrom || new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10), dateTo: c.dateTo || new Date(Date.now() - 864e5).toISOString().slice(0, 10) } : { days: v, dateFrom: null, dateTo: null })}>{l}</button>;
          })}</div>
          {custom && <div className="vh-fields"><div><label className="lbl" htmlFor="vh-from">From</label><input id="vh-from" type="date" className="input" value={c.dateFrom} onChange={(e) => set({ dateFrom: e.target.value })} /></div><div><label className="lbl" htmlFor="vh-to">To</label><input id="vh-to" type="date" className="input" value={c.dateTo} onChange={(e) => set({ dateTo: e.target.value })} /></div></div>}
          {provider?.name === "euka" && <small className="muted">Euka ranks up to 31 days at a time; longer periods are researched in 31-day slices.</small>}
          {provider?.name === "cruva" && <small className="muted">Cruva’s market data goes back 180 days at most.</small>}
        </fieldset>
        <div className="vh-fields">
          <div><label className="lbl" htmlFor="vh-target">Research target (unique videos per product)</label><input id="vh-target" className="input" type="number" min={100} max={20000} step={100} value={c.target} onChange={(e) => set({ target: Number(e.target.value) || 7000 })} />
            <small className="muted">The research collects this many relevant videos when they exist, and reports the real number when they don’t.</small></div>
          <div><label className="lbl" htmlFor="vh-short">Shortlist</label><input id="vh-short" className="input" type="number" min={50} max={1000} value={c.shortlist} onChange={(e) => set({ shortlist: Number(e.target.value) || 400 })} /><small className="muted">Top videos kept after ranking.</small></div>
          <div><label className="lbl" htmlFor="vh-an">Analysed in depth</label><input id="vh-an" className="input" type="number" min={10} max={120} value={c.analyse} onChange={(e) => set({ analyse: Number(e.target.value) || 60 })} /><small className="muted">Representative videos the AI reads. More costs more.</small></div>
        </div>
        <label className="check"><input type="checkbox" checked={c.useTranscripts} disabled={!caps.transcripts} onChange={(e) => set({ useTranscripts: e.target.checked })} /> Use transcripts the provider already has for the analysed videos{!caps.transcripts && " (not available from this provider: analysis uses captions and hashtags)"}</label>
      </div>

      <details className="tile vh-budgets">
        <summary><Ico name="shield" />Usage budgets <span className="muted small">· caps, not targets</span></summary>
        <div className="vh-fields">
          <div><label className="lbl" htmlFor="vh-rt">AI tokens per research run</label><input id="vh-rt" className="input" type="number" min={2000} max={200000} step={1000} value={b.runTokens} onChange={(e) => setB({ runTokens: Number(e.target.value) })} /></div>
          <div><label className="lbl" htmlFor="vh-mt">AI tokens per month</label><input id="vh-mt" className="input" type="number" min={10000} step={10000} value={b.monthTokens} onChange={(e) => setB({ monthTokens: Number(e.target.value) })} /></div>
          <div><label className="lbl" htmlFor="vh-rc">Provider requests per run</label><input id="vh-rc" className="input" type="number" min={10} max={2000} value={b.runApiCalls} onChange={(e) => setB({ runApiCalls: Number(e.target.value) })} /></div>
          <div><label className="lbl" htmlFor="vh-mc">Provider requests per month</label><input id="vh-mc" className="input" type="number" min={50} step={100} value={b.monthApiCalls} onChange={(e) => setB({ monthApiCalls: Number(e.target.value) })} /></div>
        </div>
        <p className="muted small">A 7,000-video run takes roughly 150–250 provider requests. Research stops at a cap and says so. Video frame analysis is off.</p>
      </details>
      {(caps.notes || []).length > 0 && <ul className="vh-notes">{caps.notes.map((n) => <li key={n}><Ico name="help" />{n}</li>)}</ul>}
      <div className="vh-foot"><button className="btn" type="button" onClick={onBack}><Ico name="back" />Back</button><span className="muted">Target {full(draft.criteria.target)} videos a product</span><button className="btn primary" type="button" onClick={onNext}>Continue to Delivery settings<Ico name="arrow" /></button></div>
    </div>
  );
}
