// Settings → Channels tab: the channel each automation posts in, and every channel the bot sees.
import { useApp } from "../../context/app.js";
import { AUTOS } from "../../lib/constants.js";
import { SLOTS, autoMatch, baseName } from "../../lib/setup.js";
import { ChanSelect, Ico } from "../../components/ui.jsx";
import { BRAND } from "../../lib/brand.js";

export function Channels() {
  const { ws, guild, channels, autos, cfg, saveWs, saveCfg, saveAutos, toast, isAdmin } = useApp();
  const current = (k) => (k === "mod" ? cfg.modChannel : autos[k]?.channel) || "";
  const setSlot = async (key, id) => {
    let ok;
    if (key === "mod") ok = await saveCfg({ ...cfg, modChannel: id });
    else ok = await saveAutos({ ...autos, [key]: { ...autos[key], channel: id, enabled: id ? autos[key].enabled : key === "onboarding" ? autos[key].enabled : false } });
    if (ok) { saveWs({ map: { ...(ws.map || {}), [key]: id } }); toast("Saved"); }
  };
  const rematch = async () => {
    const map = autoMatch(channels, {}, true);
    const next = {};
    AUTOS.forEach((a) => (next[a.key] = { ...autos[a.key], channel: map[a.key] || autos[a.key].channel }));
    const nextCfg = { ...cfg, modChannel: map.mod || cfg.modChannel };
    if ((await saveCfg(nextCfg, { sync: false })) && (await saveAutos(next, nextCfg))) toast("Channels matched by name");
  };
  const fresh = new Set((ws.newChannels || []).map(baseName));
  return (
    <>
      <section className="card2">
        <div className="h"><h3>Channels per automation</h3><div className="r"><button className="btn sm ghost" type="button" disabled={!isAdmin} onClick={rematch}><Ico name="redo" />Auto-match</button></div><p>Where each automation posts in {guild?.guildName || "your server"}.</p></div>
        <div className="maptable" style={{ margin: 0 }}>
          {SLOTS.filter((s) => s.key !== "onboarding").map((s) => (
            <div key={s.key} className="maprow">
              <div style={{ minWidth: 0 }}><b>{s.name}{s.req && <> <span className="pill rose">Required</span></>}</b><span>{s.what}</span></div>
              <ChanSelect value={current(s.key)} disabled={!isAdmin} onChange={(id) => setSlot(s.key, id)} none={s.req ? "Choose a channel…" : "No channel"} />
            </div>
          ))}
        </div>
      </section>
      <section className="card2">
        <div className="h"><h3>All channels</h3><p>{channels.length} text channels the bot can see.</p></div>
        <div className="tblwrap"><table className="tbl" style={{ minWidth: 520 }}>
          <thead><tr><th>Channel</th><th>Category</th><th>Used by</th></tr></thead>
          <tbody>{channels.map((c) => {
            const by = SLOTS.filter((s) => current(s.key) === c.id).map((s) => s.name);
            return (
              <tr key={c.id} style={{ cursor: "default" }}>
                <td><b style={{ color: "var(--color-heading)", fontWeight: 500 }}>#{c.name}</b>{fresh.has(baseName(c.name)) && <> <span className="pill">Created by {BRAND}</span></>}{c.canPost === false && <> <span className="pill rose">Bot can’t post</span></>}</td>
                <td className="muted">{c.category || "No category"}</td>
                <td>{by.length ? by.map((x) => <span key={x} className="pill line" style={{ marginRight: 4 }}>{x}</span>) : <span className="muted">—</span>}</td>
              </tr>
            );
          })}</tbody>
        </table></div>
      </section>
    </>
  );
}
