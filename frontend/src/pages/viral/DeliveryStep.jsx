/* Viral Hooks, step 4: where and when the Discord report goes, what it contains, and whether a moderator approves it. */
import { useApp } from "../../context/app.js";
import { ChanSelect, Ico, Sw } from "../../components/ui.jsx";

const WEEK = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export default function DeliveryStep({ draft, setDraft, onNext, onBack }) {
  const { cfg, guild } = useApp();
  const d = draft.delivery;
  const set = (patch) => setDraft({ ...draft, delivery: { ...d, ...patch } });
  const tz = d.timezone || cfg?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const sw = (k, label) => <label className="vh-sw"><Sw checked={d[k]} label={label} onChange={(v) => set({ [k]: v })} /><span>{label}</span></label>;

  return (
    <div className="vh-step">
      <div className="vh-head"><div><h3>Delivery settings</h3><p className="muted">Reports are posted by your own bot{guild?.guildName ? ` in ${guild.guildName}` : ""}. Creator handles and TikTok links are never included.</p></div></div>
      <div className="vh-form">
        <div className="vh-fields">
          <div><label className="lbl" htmlFor="vh-ch">Discord channel</label><ChanSelect id="vh-ch" value={d.channel} none="Pick a channel" onChange={(v) => set({ channel: v })} /></div>
          <div><label className="lbl" htmlFor="vh-freq">Frequency</label>
            <select id="vh-freq" className="input" value={d.frequency} onChange={(e) => set({ frequency: e.target.value, days: e.target.value === "weekly" && !d.days.length ? ["Mon"] : d.days })}><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="custom">Custom days</option></select></div>
          <div><label className="lbl" htmlFor="vh-time">Time</label><input id="vh-time" className="input" type="time" value={d.time} onChange={(e) => set({ time: e.target.value })} /></div>
          <div><label className="lbl" htmlFor="vh-tz">Time zone</label><input id="vh-tz" className="input" value={d.timezone} placeholder={tz} onChange={(e) => set({ timezone: e.target.value })} /></div>
        </div>
        {d.frequency !== "daily" && (
          <fieldset><legend className="lbl">Days</legend>
            <div className="daychips">{WEEK.map((x) => <button key={x} type="button" className={"chip" + (d.days.includes(x) ? " on" : "")} aria-pressed={d.days.includes(x)} onClick={() => set({ days: d.days.includes(x) ? d.days.filter((y) => y !== x) : [...d.days, x] })}>{x}</button>)}</div>
          </fieldset>
        )}
        <div className="vh-fields">
          <div><label className="lbl" htmlFor="vh-hooks">Hooks per report</label><input id="vh-hooks" className="input" type="number" min={1} max={10} value={d.hooks} onChange={(e) => set({ hooks: Math.min(10, Math.max(1, Number(e.target.value) || 3)) })} /></div>
          <div><label className="lbl" htmlFor="vh-ref">Refresh research every</label><select id="vh-ref" className="input" value={d.refreshDays} onChange={(e) => set({ refreshDays: Number(e.target.value) })}>{[1, 3, 7, 14, 30].map((n) => <option key={n} value={n}>{n} day{n > 1 ? "s" : ""}</option>)}</select>
            <small className="muted">Recurring reports refresh with recent videos only, not the full research.</small></div>
          <div><label className="lbl" htmlFor="vh-lang">Language</label><input id="vh-lang" className="input" maxLength={30} value={d.language} onChange={(e) => set({ language: e.target.value })} /></div>
        </div>
        <fieldset className="vh-sws"><legend className="lbl">Include in the report</legend>
          {sw("includeReferences", "Reference videos (anonymous: numbers and pattern only)")}
          {sw("includeHashtags", "Hashtags")}
          {sw("includePosting", "Posting time recommendation")}
          {sw("includeScript", "Video structure / script")}
        </fieldset>
        <div className="vh-sws">
          {sw("approval", "A moderator approves each report before it’s posted")}
          {!d.approval && <p className="hint warn"><Ico name="flame" />Reports will be posted without anyone checking them first.</p>}
        </div>
      </div>
      <div className="vh-foot"><button className="btn" type="button" onClick={onBack}><Ico name="back" />Back</button><span /><button className="btn primary" type="button" disabled={!d.channel || (d.frequency !== "daily" && !d.days.length)} title={!d.channel ? "Pick a channel first" : ""} onClick={onNext}>Continue to Preview<Ico name="arrow" /></button></div>
    </div>
  );
}
