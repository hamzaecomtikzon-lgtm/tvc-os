// Settings → Workspace tab: brand name, company logo and card colors, time zone, danger zone.
import { useEffect, useState } from "react";
import { useApp } from "../../context/app.js";
import { api } from "../../services/api.js";
import { auth } from "../../services/auth.js";
import { TIMEZONES } from "../../lib/constants.js";
import { loadImage } from "../../lib/setup.js";
import { Dialog, Ico, Pop } from "../../components/ui.jsx";
import LogoCropper from "../../components/LogoCropper.jsx";

const HEX = /^#[0-9A-F]{6}$/i;
/** Hand-picked card colors `{ primary?, secondary? }` saved on the workspace, or null. */
const manualOf = (b) => {
  const out = {};
  if (HEX.test(b?.colors?.primary || "")) out.primary = b.colors.primary.toUpperCase();
  if (HEX.test(b?.colors?.secondary || "")) out.secondary = b.colors.secondary.toUpperCase();
  return out.primary || out.secondary ? out : null;
};

export function Workspace() {
  const { user, ws, cfg, saveCfg, saveWs, resetWorkspace, toast, isAdmin } = useApp();
  const [name, setName] = useState(user.name);
  const [brand, setBrand] = useState(user.brand);
  const [zone, setZone] = useState(cfg.timezone);
  const [week, setWeek] = useState(cfg.weekStart);
  const [confirm, setConfirm] = useState(false);
  // The company logo waits here until Save: undefined = unchanged, null = removed, { logo, w, h } = new or re-cropped.
  const [logoDraft, setLogoDraft] = useState(undefined);
  const [cropImg, setCropImg] = useState(null);
  const [colors, setColors] = useState(null);
  // Hand-picked colors wait here until Save too: undefined = unchanged, null = back to the logo's colors, { primary?, secondary? } = changed.
  const [colorDraft, setColorDraft] = useState(undefined);
  const [saving, setSaving] = useState(false);
  const owner = user.role === "Owner";
  const logo = (logoDraft === undefined ? ws.brand?.logo : logoDraft?.logo) || "";
  const logoChanged = logoDraft !== undefined;
  const savedManual = manualOf(ws.brand);
  const manual = colorDraft === undefined ? savedManual : colorDraft;
  const colorsChanged = colorDraft !== undefined && JSON.stringify(colorDraft) !== JSON.stringify(savedManual);

  // Card colors for the logo on screen: read straight from an unsaved logo, or the saved theme.
  useEffect(() => {
    let live = true;
    const ask = logoDraft?.logo ? api("POST", "/brand/preview", { logo: logoDraft.logo }) : logoDraft === null ? Promise.resolve({ source: "no_logo" }) : api("GET", "/brand");
    ask.then((r) => live && setColors(r)).catch(() => live && setColors(null));
    return () => { live = false; };
  }, [logoDraft, ws.brand?.logo]);

  const pick = async (file) => {
    try {
      setCropImg(await loadImage(file));
    } catch (e) {
      toast(e.message);
    }
  };
  const recrop = async () => {
    try {
      setCropImg(await loadImage(logo));
    } catch (e) {
      toast(e.message);
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      try {
        await auth.update({ name, brand });
      } catch (e) {
        return toast(e.message);
      }
      if (isAdmin && (zone !== cfg.timezone || week !== cfg.weekStart) && !(await saveCfg({ ...cfg, timezone: zone, weekStart: week }, { sync: false }))) return;
      if (isAdmin && (logoChanged || colorsChanged)) {
        // The logo and the hand-picked colors share `brand`; keep whichever part didn't change.
        const { colors: _old, ...savedLogo } = ws.brand || {};
        const logoPart = logoChanged ? logoDraft : (savedLogo.logo ? savedLogo : null);
        const brand = logoPart || manual ? { ...(logoPart || {}), ...(manual ? { colors: manual } : {}) } : null;
        if (!(await saveWs({ brand }))) return;
        setLogoDraft(undefined);
        setColorDraft(undefined);
        if (!logoChanged) return toast(manual ? "Saved. New cards use your chosen colors." : "Saved. New cards use your logo’s colors again.");
        return toast(logoDraft ? (manual ? "Saved. New cards use your logo and your chosen colors." : "Saved. New cards use your logo and its colors.") : manual ? "Saved. Cards use your chosen colors without a logo." : "Saved. Cards are back to the default colors.");
      }
      toast("Saved");
    } finally {
      setSaving(false);
    }
  };

  const auto = colors?.detected || colors?.default || { primary: "#0A9444", secondary: "#D3263A" };
  const c = { primary: manual?.primary || auto.primary, secondary: manual?.secondary || auto.secondary };
  const second = c.secondary || c.primary;
  const setColor = (key, hex) => setColorDraft({ ...(manual || {}), [key]: hex.toUpperCase() });
  const note = manual ? (logo ? "Cards use the colors you picked." : "Cards use the colors you picked. Add a logo to show it on the cards too.")
    : !logo ? "No logo yet, so cards use the default colors."
    : colors?.source === "logo" ? "Cards take these colors from your logo automatically."
    : colors?.source === "no_colors" ? "No clear colors in this logo, so cards use the default colors. A logo with stronger colors works best."
    : "";

  return (
    <>
      <section className="card2">
        <div className="h"><h3>Workspace</h3></div>
        <div className="frow">
          <label className="field">Brand name<input className="input" value={brand} disabled={!owner} onChange={(e) => setBrand(e.target.value)} /></label>
          <label className="field">Your name<input className="input" value={name} onChange={(e) => setName(e.target.value)} /></label>
        </div>

        <div className="logo-field">
          <span>Company logo</span>
          <div className="logo-up">
            <div className={"logo-tile" + (logo ? " has" : "")}>{logo ? <img src={logo} alt="Company logo" /> : <Ico name="upload" />}</div>
            <div className="btns">
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <label className={"btn sm" + (isAdmin ? "" : " disabled")} htmlFor="logo-file"><Ico name="upload" />{logo ? "Change logo" : "Upload logo"}</label>
                {logo && <button className="btn sm" type="button" disabled={!isAdmin} onClick={recrop}><Ico name="edit" />Crop</button>}
                {logo && <button className="btn sm ghost" type="button" disabled={!isAdmin} onClick={() => setLogoDraft(null)}>Remove</button>}
                {logoChanged && <button className="btn sm ghost" type="button" onClick={() => setLogoDraft(undefined)}>Undo</button>}
              </div>
              <small>Shown on the winning angle, creator win and leaderboard images, which take their colors from it. Separate from the bot’s picture. PNG with a transparent background works best; you can crop it after picking.</small>
            </div>
            <input type="file" id="logo-file" accept="image/png,image/jpeg,image/webp,image/svg+xml" hidden disabled={!isAdmin} onChange={(e) => { const f = e.target.files[0]; e.target.value = ""; if (f) pick(f); }} />
          </div>
          <div className="logo-colors" aria-label="Card colors from your logo">
            <ColorEdit label="Main" value={c.primary} custom={Boolean(manual?.primary)} disabled={!isAdmin} onChange={(h) => setColor("primary", h)} />
            <ColorEdit label="Second" value={second} custom={Boolean(manual?.secondary)} disabled={!isAdmin} onChange={(h) => setColor("secondary", h)} />
            <span className="bar" aria-hidden="true"><span style={{ background: c.primary }} /><span style={{ background: "#fff" }} /><span style={{ background: second }} /></span>
            {manual && isAdmin && <button className="lc-reset" type="button" onClick={() => setColorDraft(null)}>{logo ? "Reset to logo colors" : "Reset to default colors"}</button>}
            {note && <small className="muted" style={{ flexBasis: "100%", fontSize: "var(--text-micro)" }}>{note}</small>}
          </div>
        </div>

        <div className="frow">
          <label className="field">Time zone<select className="input" value={zone} disabled={!isAdmin} onChange={(e) => setZone(e.target.value)}>{TIMEZONES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select><small>Automations run at their set time in this zone.</small></label>
          <label className="field">Week starts on<select className="input" value={week} disabled={!isAdmin} onChange={(e) => setWeek(e.target.value)}><option>Sunday</option><option>Monday</option></select></label>
        </div>
        <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
          <button className="btn primary" type="button" disabled={saving} onClick={save}>{saving ? "Saving…" : "Save changes"}</button>
          {logoChanged && <span className="unsaved">{logoDraft ? "New logo not saved yet" : "Logo removal not saved yet"}</span>}
          {!logoChanged && colorsChanged && <span className="unsaved">Color changes not saved yet</span>}
        </div>
      </section>
      {isAdmin && (
        <section className="card2">
          <div className="h"><h3>Danger zone</h3><p>Deletes this workspace’s settings, automations, drafts, DMs and analytics, and starts setup again. Nothing is removed from Discord, and your account stays.</p></div>
          <div><button className="btn" type="button" style={{ color: "var(--color-danger)" }} onClick={() => setConfirm(true)}>Delete workspace</button></div>
        </section>
      )}
      {cropImg && <LogoCropper img={cropImg} onClose={() => setCropImg(null)} onDone={(l) => { setLogoDraft(l); setCropImg(null); }} />}
      {confirm && (
        <Dialog title="Delete this workspace?" onClose={() => setConfirm(false)} actions={<><button className="btn" type="button" onClick={() => setConfirm(false)}>Keep it</button><button className="btn primary" type="button" onClick={() => { setConfirm(false); resetWorkspace(); }}>Delete workspace</button></>}>
          <p className="muted" style={{ fontSize: "var(--text-small)" }}>Everything saved for this workspace is deleted and can’t be brought back. Channels and messages in Discord stay as they are.</p>
        </Dialog>
      )}
    </>
  );
}

/** A card color: the swatch and HEX code open a picker (any color, or type a HEX code). */
function ColorEdit({ label, value, custom, disabled, onChange }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const typed = (v) => {
    const h = "#" + v.replace(/[^0-9a-f]/gi, "").slice(0, 6);
    setText(h);
    if (HEX.test(h)) onChange(h);
  };
  if (disabled) return <span className="lc-sw"><i style={{ background: value }} />{label} {value}</span>;
  return (
    <Pop className="pop lc-pop" button={(toggle, open) => (
      <button className="lc-sw lc-edit" type="button" aria-haspopup="dialog" aria-expanded={open} aria-label={`${label} color ${value}. Click to change`} title="Change color" onClick={toggle}>
        <i style={{ background: value }} />{label} {value}{custom && <em> (custom)</em>}<Ico name="edit" className="ico lc-pen" />
      </button>
    )}>
      <div className="lc-picker" role="dialog" aria-label={`${label} color`}>
        <input type="color" value={value.toLowerCase()} aria-label={`Pick the ${label.toLowerCase()} color`} onChange={(e) => onChange(e.target.value)} />
        <label className="field">HEX<input className="input" value={text} maxLength={7} spellCheck={false} aria-invalid={!HEX.test(text)} onChange={(e) => typed(e.target.value)} /></label>
      </div>
    </Pop>
  );
}
