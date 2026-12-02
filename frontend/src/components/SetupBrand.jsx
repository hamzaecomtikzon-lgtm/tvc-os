import { useEffect, useState } from "react";
import { api } from "../services/api.js";
import { auth } from "../services/auth.js";
import { TIMEZONES } from "../lib/constants.js";
import { loadImage } from "../lib/setup.js";
import { Icon } from "./site.jsx";
import LogoCropper from "./LogoCropper.jsx";

const FALLBACK = { primary: "#0A9444", secondary: "#D3263A" };

/**
 * Setup step 1: the brand. Name, company logo (cropped, with the card colors read from it) and the
 * time zone automations run in. The same fields live in Settings → Workspace afterwards.
 */
export default function StepBrand({ ctx }) {
  const { ws, cfg, user, saveWs, saveCfg, toast, goStep } = ctx;
  const [brand, setBrand] = useState(user?.brand || "");
  const [zone, setZone] = useState(cfg.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [week, setWeek] = useState(cfg.weekStart || "Monday");
  // undefined = unchanged, null = removed, { logo, w, h } = new or re-cropped (saved on Continue).
  const [logoDraft, setLogoDraft] = useState(undefined);
  const [cropImg, setCropImg] = useState(null);
  const [colors, setColors] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const logo = (logoDraft === undefined ? ws.brand?.logo : logoDraft?.logo) || "";

  // The card colors this logo gives (read from an unsaved logo, or the saved theme).
  useEffect(() => {
    let live = true;
    const ask = logoDraft?.logo ? api("POST", "/brand/preview", { logo: logoDraft.logo }) : logoDraft === null || !ws.brand?.logo ? Promise.resolve({ source: "no_logo" }) : api("GET", "/brand");
    ask.then((r) => live && setColors(r)).catch(() => live && setColors(null));
    return () => { live = false; };
  }, [logoDraft, ws.brand?.logo]);

  const pick = async (file) => {
    try { setCropImg(await loadImage(file)); } catch (e) { toast(e.message || "That file isn’t an image we can read. Try a PNG or JPG."); }
  };
  const recrop = async () => {
    try { setCropImg(await loadImage(logo)); } catch (e) { toast(e.message); }
  };

  const c = (logo && (colors?.detected || null)) || colors?.default || FALLBACK;
  const second = c.secondary || c.primary;
  const zones = TIMEZONES.some(([k]) => k === zone) ? TIMEZONES : [[zone, zone], ...TIMEZONES];
  const note = !logo ? "No logo yet: cards use the default colors until you add one."
    : colors?.source === "logo" ? "Picked from your logo automatically."
    : colors?.source === "no_colors" ? "No clear colors in this logo, so cards use the defaults. A logo with stronger colors works best."
    : "Reading colors…";

  const next = async () => {
    const name = brand.trim();
    if (!name) return setError("Add your brand’s name.");
    setBusy(true);
    setError("");
    try {
      if (name !== user?.brand) await auth.update({ name: user?.name, brand: name });
      if (logoDraft !== undefined && !(await saveWs({ brand: logoDraft }))) return;
      // Kept on the workspace until a server is picked (then the channel step saves it with the server’s settings).
      if (ws.guildId && (zone !== cfg.timezone || week !== cfg.weekStart) && !(await saveCfg({ ...cfg, timezone: zone, weekStart: week }, { sync: false }))) return;
      if (!(await saveWs({ brandDone: true, prefs: { timezone: zone, weekStart: week } }))) return;
      goStep(2);
    } catch (e) {
      setError(e.message || "Couldn’t save. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="k-eyebrow">Step 1 of 4</div>
      <h3>Tell us about your brand</h3>
      <p className="k-intro">Your name and logo go on the cards your bot posts (creator wins, leaderboards, winning angles), in your brand’s colors.</p>
      <div className="k-botgrid">
        <div className="k-stack">
          <label className="k-field">
            Brand name
            <input className="k-input" type="text" maxLength={60} value={brand} placeholder="Glow Lab" aria-invalid={error ? "true" : undefined} onChange={(e) => { setBrand(e.target.value); setError(""); }} />
            <small>As creators know it. Your bot is named after it.</small>
          </label>
          <div className="k-field">
            <span>Company logo <span className="k-opt">Optional</span></span>
            <div className="k-upload k-logoup">
              <div className={"k-logo" + (logo ? " has" : "")}>{logo ? <img src={logo} alt="Company logo" /> : <Icon name="upload" />}</div>
              <div className="k-btns">
                <div className="k-rowbtns">
                  <label className="k-btn sm" htmlFor="brand-logo-file"><Icon name="upload" size={16} />{logo ? "Change" : "Upload logo"}</label>
                  {logo && <button className="k-btn sm" type="button" onClick={recrop}><Icon name="edit" size={16} />Crop</button>}
                  {logo && <button className="k-btn sm ghost" type="button" onClick={() => setLogoDraft(null)}>Remove</button>}
                </div>
                <small>PNG with a transparent background works best. You can crop it after picking.</small>
              </div>
              <input type="file" id="brand-logo-file" accept="image/png,image/jpeg,image/webp,image/svg+xml" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) pick(f); }} />
            </div>
          </div>
        </div>

        <div style={{ minWidth: 0 }}>
          <div className="k-field" style={{ marginBottom: 6 }}>Preview</div>
          <div className="k-card" style={{ "--c1": c.primary, "--c2": second }}>
            <div className="k-card-top">
              <span className="k-card-logo">{logo ? <img src={logo} alt="" /> : (brand.trim()[0] || "K").toUpperCase()}</span>
              <span className="k-card-tag">🏆 Creator win</span>
            </div>
            <div className="k-card-who">@lena.tries</div>
            <div className="k-card-big">$1,240</div>
            <div className="k-card-sub">in sales this week · first L2 month</div>
            <div className="k-card-foot">{brand.trim() || "Your brand"}</div>
          </div>
          <div className="k-colors" aria-label="Card colors">
            <span><i style={{ background: c.primary }} />Main <code>{c.primary}</code></span>
            <span><i style={{ background: second }} />Second <code>{second}</code></span>
          </div>
          <p className="k-micro" style={{ marginTop: 6 }}>{note}</p>
        </div>
      </div>
      <div className="k-2col" style={{ marginTop: 18 }}>
        <label className="k-field">
          Time zone
          <select className="k-input" value={zone} onChange={(e) => setZone(e.target.value)}>{zones.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        </label>
        <label className="k-field">
          Week starts on
          <select className="k-input" value={week} onChange={(e) => setWeek(e.target.value)}><option>Monday</option><option>Sunday</option></select>
        </label>
      </div>
      <small className="k-micro" style={{ display: "block", marginTop: 6 }}>Automations post at their set time in this zone, and weekly recaps follow your week.</small>
      {error && <p className="k-micro k-err" role="alert">{error}</p>}
      <div className="k-foot2">
        <span className="k-lockmsg"><Icon name="lock" size={16} /> Dashboard unlocks after step 4</span>
        <div className="k-r">
          <button className="k-btn primary" type="button" disabled={busy} onClick={next}>{busy ? "Saving…" : <>Continue <Icon name="arrow" /></>}</button>
        </div>
      </div>
      {cropImg && <LogoCropper img={cropImg} onClose={() => setCropImg(null)} onDone={(l) => { setLogoDraft(l); setCropImg(null); }} />}
    </>
  );
}
