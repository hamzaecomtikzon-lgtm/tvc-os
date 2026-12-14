// Settings → CRM & data tab: connected CRM, Euka, contact-detail preferences.
import { useState } from "react";
import { useApp } from "../../context/app.js";
import { CRMS } from "../../lib/setup.js";
import { ago } from "../../lib/format.js";
import { Dialog, Ico, Sw } from "../../components/ui.jsx";
import { EukaCard } from "../../components/EukaConnect.jsx";
import CrmConnect from "../../components/CrmConnect.jsx";
import { BRAND } from "../../lib/brand.js";

export function Crm() {
  const { ws, crmName, crmLive, crmConn, disconnectCrm, shops, shop, setShop, saveWs, cfg, saveCfg, refresh, toast, isAdmin } = useApp();
  const pref = (k, v) => saveCfg({ ...cfg, [k]: v }, { sync: false }).then((ok) => ok && toast("Saved"));
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);
  const own = !!crmConn?.readable;
  const unreadable = crmConn && !crmConn.readable;
  const provName = CRMS.find((x) => x.id === crmConn?.provider)?.name || crmName;
  // The connect row shows until a CRM is connected, and again to switch CRM or replace a key.
  const showForm = isAdmin && (editing || !own || unreadable);

  const onConnected = async (r, provider) => {
    const list = r.shops || [];
    const shopId = list.some((x) => x.id === ws.shopId) ? ws.shopId : list[0]?.id || "";
    await saveWs({ crm: { id: provider, ok: true }, shopId });
    if (shopId) setShop(shopId);
    setEditing(false);
  };
  const disconnect = async () => {
    setBusy(true);
    try {
      await disconnectCrm();
      setConfirmOff(false);
      toast(`${provName} disconnected. Your data is back to samples until you connect a CRM.`);
    } catch (e) {
      toast(e.message);
    }
    setBusy(false);
  };

  return (
    <>
      <section className="card2">
        <div className="h"><h3>Connected CRM</h3><p>Where your creators, videos, sales and samples come from: Cruva, Euka or Reacher.</p></div>
        {unreadable ? <div className="hint warn"><Ico name="plug" /><div>The saved {provName} connection can’t be read on the server any more (its encryption secret changed). Connect it again below.</div></div>
          : crmLive ? <div className="hint"><Ico name="check" /><div>Live: sales numbers, videos, products and creator details come straight from your {crmName} account, refreshed every few minutes.</div></div>
          : <div className="hint warn"><Ico name="plug" /><div>No CRM connected yet. Sales numbers, videos, products and creator contact details are <b>sample data</b>. Pick your CRM below and connect it to switch this workspace to your real data. Everything from Discord (members, activity, DMs, posts) is already real.</div></div>}
        <div className="dl">
          <div><span className="k">Provider</span><span className="v">{crmLive ? crmName : "Sample data"}</span><span className={crmLive ? "pill good" : "pill line"}>{crmLive ? "Live" : "Sample data"}</span></div>
          {own && <div><span className="k">Connection</span><span className="v">{crmConn.provider === "euka" ? "Euka sign-in" : <span className="mono">API key ••••{crmConn.last4}</span>}</span><span className="muted" style={{ fontSize: "var(--text-micro)" }}>Connected {ago(crmConn.connectedAt)}</span></div>}
          {crmLive && !crmConn && <div><span className="k">Connection</span><span className="v">The server’s own Cruva connection</span><span /></div>}
          <div><span className="k">Shop</span><span className="v">{shops.length > 1 ? <select className="input" style={{ height: 34 }} value={shop?.id || ""} disabled={!isAdmin} onChange={(e) => setShop(e.target.value)}>{shops.map((s) => <option key={s.id} value={s.id}>{s.name} · {s.region.toUpperCase()}</option>)}</select> : shop?.name || "—"}</span><span /></div>
          <div><span className="k">Access</span><span className="v">Read-only</span><button className="btn sm ghost" type="button" onClick={() => { refresh(); toast("Reloaded CRM data"); }}>Reload</button></div>
        </div>
        {showForm && (
          <div style={{ display: "grid", gap: 8 }}>
            <div className="field" style={{ margin: 0 }}>{own ? "Switch CRM or replace the key" : "Connect your CRM"}</div>
            <CrmConnect onConnected={onConnected} />
            {editing && <div><button className="btn sm ghost" type="button" onClick={() => setEditing(false)}>Cancel</button></div>}
          </div>
        )}
        {isAdmin && !showForm && (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button className="btn sm" type="button" onClick={() => setEditing(true)}><Ico name="plug" />Switch CRM or replace key</button>
            <button className="btn sm ghost" type="button" onClick={() => setConfirmOff(true)}>Disconnect</button>
          </div>
        )}
      </section>
      <EukaCard />
      {confirmOff && (
        <Dialog title={`Disconnect ${provName}?`} onClose={() => setConfirmOff(false)} actions={<>
          <button className="btn ghost" type="button" onClick={() => setConfirmOff(false)}>Cancel</button>
          <button className="btn primary" type="button" disabled={busy} onClick={disconnect}>Disconnect</button>
        </>}>
          <p className="muted">{crmConn?.provider === "euka" ? `${BRAND} stops reading your data from Euka. TikTok DMs through Euka keep working.` : `The saved key is deleted from ${BRAND}.`} Analytics, the leaderboard, creator wins and winning angles go back to sample data until you connect a CRM again. Nothing changes in {provName}.</p>
        </Dialog>
      )}
      <section className="card2">
        <div className="h"><h3>Contact details</h3><p>How {BRAND} fills in creator contact info.</p></div>
        <div className="trow"><div><b>Find phone numbers in DMs</b><span>Any number a creator shares with the bot is saved to their profile, marked “From DM”</span></div><Sw checked={cfg.waDetect !== false} disabled={!isAdmin} label="Find phone numbers" onChange={(v) => pref("waDetect", v)} /></div>
        <div className="trow"><div><b>Link Discord members to {crmName} creators</b><span>Always on: matched by the TikTok handle they give in onboarding</span></div><span className="pill good">On</span></div>
      </section>
    </>
  );
}
