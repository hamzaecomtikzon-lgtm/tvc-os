/*
 * A research run's results: progress, numbers, patterns, recommended hooks (approve / save / reject /
 * regenerate), posting times, and the researched videos — anonymous: no handles, links or video ids
 * reach the browser, and thumbnails come through the server's proxy.
 */
import { useEffect, useRef, useState } from "react";
import { useApp } from "../../context/app.js";
import { Ico } from "../../components/ui.jsx";
import { ANGLE, Bar, PERIOD, PROVIDER, RUN_STATE, day, errText, full, num, pct, vh, when } from "./shared.jsx";

const STAGE = { intelligence: "Product intelligence", videos: "Video analysis", recommend: "Recommendations" };
const PHASE = { collect: "Collecting videos", analyse: "Analysing", done: "Done" };

/** Load one run and poll it every 3 s while it's queued or running. */
export function useRun(id, onSettled) {
  const [run, setRun] = useState(null);
  const cb = useRef(onSettled);
  cb.current = onSettled;
  useEffect(() => {
    if (!id) { setRun(null); return undefined; }
    let live = true, timer, was = null;
    const tick = () => vh.run(id).then(({ run: r }) => {
      if (!live) return;
      setRun(r);
      const active = r.status === "queued" || r.status === "running";
      if (was && !active) cb.current?.(r);
      was = active;
      if (active) timer = setTimeout(tick, 3000);
    }).catch(() => live && (timer = setTimeout(tick, 6000)));
    tick();
    return () => { live = false; clearTimeout(timer); };
  }, [id]);
  return run;
}

const tokensOf = (u = {}) => Object.values(u).reduce((a, s) => a + (s.input || 0) + (s.output || 0), 0);

export function RunProgress({ run }) {
  const [tone, label] = RUN_STATE[run.status] || ["line", run.status];
  const active = run.status === "queued" || run.status === "running";
  const share = Math.min(100, Math.round(((run.researched || 0) / Math.max(1, run.target)) * 100));
  return (
    <div className="vh-prog">
      <div className="vh-prog-t">
        <span className={"pill " + tone}>{label}</span>
        <span className="muted small">{run.kind === "incremental" ? "Refresh with recent videos" : "Full research"} · {PROVIDER[run.provider] || run.provider} · started {when(run.startedAt || run.createdAt)}{run.finishedAt ? ` · finished ${when(run.finishedAt)}` : ""}</span>
      </div>
      {active && <div className="vh-meter" role="progressbar" aria-valuenow={share} aria-valuemin={0} aria-valuemax={100} aria-label="Research progress"><i style={{ width: share + "%" }} /></div>}
      <div className="vh-prog-n">
        <span><b>{full(run.researched)}</b> of {full(run.target)} videos researched</span>
        <span><b>{full(run.qualifying)}</b> meet your criteria</span>
        {run.kind === "incremental" && <span><b>{full(run.newVideos)}</b> new</span>}
        <span><b>{full(run.apiCalls)}</b> provider requests</span>
        <span><b>{full(tokensOf(run.usage))}</b> AI tokens</span>
        {active && run.progress?.phase && <span className="muted">{PHASE[run.progress.phase] || run.progress.phase}{run.progress.terms ? ` · keyword ${Math.min(run.progress.ti + 1, run.progress.terms)} of ${run.progress.terms}` : ""}</span>}
      </div>
      {run.error && <p className="err">{run.error}</p>}
    </div>
  );
}

function Usage({ usage }) {
  const rows = Object.entries(usage || {});
  if (!rows.length) return <p className="muted small">No AI was used for this run.</p>;
  return (
    <table className="vh-table">
      <thead><tr><th>AI stage</th><th>Calls</th><th>Estimated input</th><th>Input</th><th>Output</th><th>Cached</th></tr></thead>
      <tbody>{rows.map(([k, s]) => <tr key={k}><td>{STAGE[k] || k}</td><td>{full(s.calls)}</td><td>{full(s.estimatedInput)}</td><td>{full(s.input)}</td><td>{full(s.output)}</td><td>{full(s.cacheRead)}</td></tr>)}</tbody>
    </table>
  );
}

function Thumb({ v }) {
  const [ok, setOk] = useState(v.hasThumbnail);
  return <span className="vh-thumb">{ok ? <img src={`/api/viral/thumb/${v.ref}`} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setOk(false)} /> : <Ico name="play" />}</span>;
}

function Metrics({ v }) {
  return (
    <span className="vh-vm">
      <span title="Views"><Ico name="eye" />{num(v.views)}</span>
      {v.gmv != null && <span title="GMV">${num(v.gmv)}</span>}
      {v.engagement != null && <span title="Engagement">{pct(v.engagement)}</span>}
      {v.durationSec != null && <span title="Length">{v.durationSec}s</span>}
    </span>
  );
}

function Hooks({ run, rec, onRec }) {
  const { isAdmin, toast } = useApp();
  const [busy, setBusy] = useState(false);
  const mark = (h, status) => vh.hooks(run.id, [h.id], status).then((r) => onRec(r.recommendations)).catch((e) => toast(errText(e)));
  const regen = async () => {
    setBusy(true);
    try { const r = await vh.act(run.id, "regenerate"); onRec(r.recommendations); toast("New hooks written. Approved and saved ones were kept."); }
    catch (e) { toast(errText(e)); } finally { setBusy(false); }
  };
  const hooks = rec.hooks || [];
  return (
    <section className="vh-sec">
      <div className="vh-sec-h"><h4>Recommended hooks</h4><button className="btn sm" type="button" disabled={!isAdmin || busy} onClick={regen}><Ico name="redo" />{busy ? "Writing…" : "Regenerate"}</button></div>
      {rec.summary && <p className="muted">{rec.summary}</p>}
      {!hooks.length && <p className="muted">No hooks yet.</p>}
      <ol className="vh-hooks">
        {hooks.map((h) => (
          <li key={h.id} className={"vh-hook " + h.status}>
            <div className="vh-hook-t">
              <b>“{h.text}”</b>
              <span className={"pill " + ({ approved: "good", saved: "line", rejected: "rose", sent: "line" }[h.status] || "warn")}>{{ approved: "Approved", saved: "Saved", rejected: "Rejected", sent: "Sent", new: "New" }[h.status] || h.status}</span>
            </div>
            {h.visual && <p><span className="muted">Visual:</span> {h.visual}</p>}
            <p className="muted small">{ANGLE[h.angle] || h.angle}{h.why ? " · " + h.why : ""}</p>
            {h.status !== "sent" && (
              <div className="row-acts">
                <button className="btn sm" type="button" disabled={!isAdmin || h.status === "approved"} onClick={() => mark(h, "approved")}><Ico name="check" />Approve</button>
                <button className="btn sm ghost" type="button" disabled={!isAdmin || h.status === "saved"} onClick={() => mark(h, "saved")}>Save for later</button>
                <button className="btn sm ghost" type="button" disabled={!isAdmin || h.status === "rejected"} onClick={() => mark(h, "rejected")}>Reject</button>
              </div>
            )}
          </li>
        ))}
      </ol>
      <p className="muted small">Approved hooks are sent first, then saved ones, then new ones. Rejected and already-sent hooks are never sent again.</p>
    </section>
  );
}

function Videos({ run }) {
  const [q, setQ] = useState({ page: 1, size: 25, sort: "score", only: "qualifying" });
  const [data, setData] = useState(null);
  useEffect(() => { let live = true; vh.videos(run.id, q).then((r) => live && setData(r)).catch(() => live && setData({ rows: [], pages: 1, total: 0 })); return () => { live = false; }; }, [run.id, q]);
  return (
    <section className="vh-sec">
      <div className="vh-sec-h">
        <h4>Researched videos</h4>
        <div className="row-acts">
          <select className="input sm" aria-label="Show" value={q.only} onChange={(e) => setQ({ ...q, only: e.target.value, page: 1 })}><option value="qualifying">Meeting your criteria</option><option value="all">All researched</option></select>
          <select className="input sm" aria-label="Sort by" value={q.sort} onChange={(e) => setQ({ ...q, sort: e.target.value, page: 1 })}><option value="score">Best overall</option><option value="views">Views</option><option value="gmv">GMV</option><option value="engagement">Engagement</option><option value="date">Newest</option></select>
        </div>
      </div>
      {!data ? <div className="skel" style={{ height: 160 }} /> : (
        <>
          <div className="vh-vids">
            {data.rows.map((v) => (
              <div key={v.ref} className="vh-vid">
                <Thumb v={v} />
                <div className="vh-vid-b">
                  <span className="vh-vid-cap">{v.caption || <span className="muted">No caption</span>}</span>
                  <Metrics v={v} />
                  <span className="muted small">{v.productName || "Product not stated"}{v.postedAt ? " · " + day(v.postedAt) : ""}</span>
                </div>
              </div>
            ))}
          </div>
          {!data.rows.length && <p className="muted">No videos to show.</p>}
          <div className="kcr-pager">
            <span className="muted">{full(data.total)} videos · page {q.page} of {data.pages || 1}</span>
            <select className="input sm" aria-label="Per page" value={q.size} onChange={(e) => setQ({ ...q, size: Number(e.target.value), page: 1 })}>{[25, 50, 100].map((n) => <option key={n} value={n}>{n} a page</option>)}</select>
            <button className="btn sm" type="button" disabled={q.page <= 1} onClick={() => setQ({ ...q, page: q.page - 1 })}>Previous</button>
            <button className="btn sm" type="button" disabled={q.page >= (data.pages || 1)} onClick={() => setQ({ ...q, page: q.page + 1 })}>Next</button>
          </div>
        </>
      )}
    </section>
  );
}

export default function Results({ run, onChange }) {
  const [ins, setIns] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => { let live = true; vh.insights(run.id).then((r) => live && setIns(r.insights)).catch((e) => live && setError(errText(e))); return () => { live = false; }; }, [run.id]);
  if (error) return <p className="err">{error}</p>;
  if (!ins) return <div className="skel" style={{ height: 200 }} />;
  const { stats, patterns, recommendations: rec = {} } = ins;
  const setRec = (r) => { setIns({ ...ins, recommendations: r }); onChange?.(); };
  const m = stats.metrics;
  const meta = !patterns.modes?.transcript && patterns.analysed > 0;
  const post = stats.posting;
  const maxDay = Math.max(0, ...post.days.map((d) => d.medianViews || 0));
  const maxWin = Math.max(0, ...post.windows.map((d) => d.medianViews || 0));

  return (
    <div className="vh-results">
      {run.note && <div className="hint"><Ico name="help" /><span>{run.note}</span></div>}
      <div className="vh-kpis">
        <div className="tile"><span className="muted">Researched</span><b>{full(stats.researched)}</b><small>unique relevant videos</small></div>
        <div className="tile"><span className="muted">Meet your criteria</span><b>{full(stats.qualifying)}</b><small>{stats.researched ? Math.round((stats.qualifying / stats.researched) * 100) : 0}% of researched</small></div>
        <div className="tile"><span className="muted">Median views</span><b>{num(m.views.median)}</b><small>{full(m.views.known)} with views</small></div>
        <div className="tile"><span className="muted">Median GMV</span><b>{m.gmv.known ? "$" + num(m.gmv.median) : "–"}</b><small>{m.gmv.known ? `${full(m.gmv.known)} with GMV` : "not provided"}</small></div>
        <div className="tile"><span className="muted">Median engagement</span><b>{m.engagement.known ? pct(m.engagement.median) : "–"}</b><small>{full(m.engagement.known)} with engagement</small></div>
        <div className="tile"><span className="muted">Analysed in depth</span><b>{full(patterns.analysed)}</b><small>{Object.entries(patterns.modes || {}).map(([k, n]) => `${n} ${k === "transcript" ? "with transcript" : k === "provider" ? "by the provider" : "metadata only"}`).join(" · ") || "none"}</small></div>
      </div>
      <p className="muted small">Metrics: {PERIOD[stats.period] || stats.period}. Source: {PROVIDER[run.provider] || run.provider} Social Intelligence, researched {day(run.finishedAt || run.createdAt)}.</p>
      {meta && <p className="hint warn"><Ico name="eyeOff" />Metadata-only analysis: no transcripts were available, so patterns come from captions and hashtags. Spoken hooks and visuals weren’t analysed.</p>}

      <Hooks run={run} rec={rec} onRec={setRec} />

      <div className="vh-cols">
        {(rec.angles || []).length > 0 && (
          <section className="vh-sec"><h4>Best angles</h4>
            <ul className="vh-list">{rec.angles.map((a) => <li key={a.angle}><b>{ANGLE[a.angle] || a.angle}</b><span className="muted">{a.why}</span></li>)}</ul>
          </section>
        )}
        {(rec.script || []).length > 0 && (
          <section className="vh-sec"><h4>Video structure</h4>
            <ol className="vh-list">{rec.script.map((s, i) => <li key={i}><b>{s.label}</b><span>{s.line}</span></li>)}</ol>
            {rec.cta && <p><span className="muted">Call to action:</span> {rec.cta}</p>}
          </section>
        )}
      </div>

      <div className="vh-cols">
        <section className="vh-sec"><h4>Angles in winning videos</h4>
          {patterns.angles.length ? patterns.angles.slice(0, 8).map((a) => <Bar key={a.key} label={ANGLE[a.key] || a.key} value={a.share} max={100} text={`${a.share}% · ${num(a.medianViews)} median views`} />) : <p className="muted small">Needs AI analysis.</p>}
        </section>
        <section className="vh-sec"><h4>What they mention</h4>
          {[...patterns.usps.map((x) => ["USP", x]), ...patterns.ingredients.map((x) => ["Ingredient", x])].slice(0, 12).map(([k, x]) => <Bar key={k + x.key} label={x.key} value={x.videos} max={patterns.analysed} text={`${x.videos} of ${patterns.analysed} · ${k}`} />)}
          {!patterns.usps.length && !patterns.ingredients.length && <p className="muted small">No product benefits or ingredients were mentioned in the analysed videos.</p>}
        </section>
      </div>

      <div className="vh-cols">
        <section className="vh-sec"><h4>When winning videos were posted</h4>
          <p className="muted small">From the research data ({post.timezone}, {full(post.timedVideos)} videos with a post time; {full(post.untimedVideos)} had a date only). This isn’t your report delivery time. Cells with fewer than {post.minPerCell} videos are greyed out.</p>
          {post.days.map((d) => <Bar key={d.day} label={d.day} value={d.medianViews} max={maxDay} muted={!d.enough} text={`${num(d.medianViews)} · ${d.videos} videos`} />)}
          <div style={{ height: 8 }} />
          {post.windows.map((d) => <Bar key={d.window} label={d.window} value={d.medianViews} max={maxWin} muted={!d.enough} text={`${num(d.medianViews)} · ${d.videos} videos`} />)}
          {post.bestDays.length > 0 ? <p><b>Best:</b> {post.bestDays.join(", ")}{post.bestWindows.length ? ", " + post.bestWindows.join(" or ") : ""}</p> : <p className="muted small">Not enough timed videos to recommend a posting time.</p>}
        </section>
        <section className="vh-sec"><h4>Video length</h4>
          {stats.duration.buckets.map((b) => <Bar key={b.label} label={b.label} value={b.medianViews} max={Math.max(...stats.duration.buckets.map((x) => x.medianViews || 0))} text={`${num(b.medianViews)} · ${b.videos} videos`} />)}
          <p className="muted small">{stats.duration.known ? `${full(stats.duration.known)} videos with a known length.` : "The provider didn’t give video lengths."}{stats.duration.recommended ? ` Best: ${stats.duration.recommended}.` : ""}</p>
        </section>
      </div>

      <div className="vh-cols">
        <section className="vh-sec"><h4>Top hashtags</h4>
          <div className="vh-tags">{stats.hashtags.map((h) => <span key={h.key} className="pill line" title={`${h.videos} videos · ${num(h.medianViews)} median views`}>{h.key} <small>{h.videos}</small></span>)}</div>
          {(rec.hashtags || []).length > 0 && <p><span className="muted">Recommended:</span> {rec.hashtags.join(" ")}</p>}
        </section>
        <section className="vh-sec"><h4>Products discovered</h4>
          {stats.products.length ? stats.products.map((x) => <Bar key={x.key} label={x.key} value={x.videos} max={stats.products[0].videos} text={`${x.videos} videos · ${num(x.medianViews)}`} />) : <p className="muted small">The provider didn’t name products for these videos.</p>}
        </section>
      </div>

      <section className="vh-sec"><h4>Keywords researched</h4>
        <div className="vh-tags">{stats.terms.map((t) => <span key={t.term} className={"pill " + (t.videos ? "line" : "line dim")} title={t.kind}>{t.term} <small>{full(t.videos)}</small></span>)}</div>
      </section>

      {(patterns.references || []).length > 0 && (
        <section className="vh-sec"><h4>Reference videos</h4>
          <p className="muted small">Anonymous: shown by number and pattern only. Thumbnails can still show a creator’s face or on-screen name.</p>
          <div className="vh-refs">
            {patterns.references.map((r) => (
              <div key={r.ref} className="vh-ref">
                <Thumb v={r} />
                <div><b>{r.label}</b><Metrics v={r} /><span className="small">{ANGLE[r.angle] || r.angle}{r.hook ? ` · “${r.hook}”` : ""}</span><span className="muted small">{r.mode === "metadata" ? "Metadata only" : r.mode === "provider" ? "Provider analysis" : "Transcript"}</span></div>
              </div>
            ))}
          </div>
        </section>
      )}

      <Videos run={run} />

      <details className="vh-sec"><summary><h4 style={{ display: "inline" }}>Usage for this run</h4></summary>
        <p className="muted small">{full(run.apiCalls)} provider requests. AI tokens per stage (estimated input is worked out before each call; the rest is what the AI provider reported):</p>
        <Usage usage={run.usage} />
      </details>
    </div>
  );
}
