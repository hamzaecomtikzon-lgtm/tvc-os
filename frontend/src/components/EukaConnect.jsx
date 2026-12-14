import { useState } from "react";
import { useApp } from "../context/app.js";
import { api } from "../services/api.js";
import { db, useDb } from "../services/db.js";
import { ago } from "../lib/format.js";
import { Dialog, Ico } from "./ui.jsx";
import { BRAND } from "../lib/brand.js";

/** The workspace's Euka connection as the browser sees it (no tokens), or null. */
export const useEuka = () => {
  useDb();
  const c = db.get("integrations/euka");
  return { conn: c, on: Boolean(c?.brandId && !c?.expired) };
};

/**
 * Settings → CRM: connect Euka so KREO can send creators TikTok Shop DMs through Euka's inbox
 * (KREO has no TikTok Shop messaging access of its own). Sign-in happens on Euka's page.
 */
export function EukaCard() {
  const { isAdmin, toast } = useApp();
  const { conn, on } = useEuka();
  const [busy, setBusy] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);

  const connect = async () => {
    setBusy(true);
    try {
      const r = await api("POST", "/euka/connect", { origin: location.origin });
      location.href = r.url;
    } catch (e) {
      toast(e.message);
      setBusy(false);
    }
  };
  const pick = async (brandId) => {
    try { await api("PUT", "/euka", { brandId }); toast("Saved"); } catch (e) { toast(e.message); }
  };
  const disconnect = async () => {
    setBusy(true);
    try { await api("DELETE", "/euka"); setConfirmOff(false); toast(`Euka disconnected. ${BRAND}’s sign-in was deleted.`); } catch (e) { toast(e.message); }
    setBusy(false);
  };

  return (
    <section className="card2 euka">
      <div className="h"><h3><span className="euka-mk">E</span>Euka · TikTok Shop DMs</h3><p>{BRAND} sends creators TikTok Shop DMs through your Euka inbox, from the TikTok Shop you connected in Euka. Replies come back to Creator search → Outreach.</p></div>
      {!conn ? (
        <div className="hint"><Ico name="send" /><div>Not connected. Connect Euka to message TikTok creators straight from Creator search. You sign in on Euka’s own page; {BRAND} never sees your Euka password. Needs a Euka plan with MCP access (Growth, Business or Autopilot).</div></div>
      ) : conn.expired ? (
        <div className="hint warn"><Ico name="plug" /><div>Euka stopped accepting {BRAND}’s sign-in. Connect again to keep sending TikTok DMs.</div></div>
      ) : conn.error ? (
        <div className="hint warn"><Ico name="plug" /><div>{conn.error}</div></div>
      ) : (
        <div className="hint"><Ico name="check" /><div>Connected. TikTok DMs from Creator search go out from <b>{conn.brandName}</b>{conn.store ? <> ({conn.store.storeName}{conn.store.region ? ` · ${conn.store.region}` : ""})</> : ""}.</div></div>
      )}
      {conn && (
        <div className="dl">
          <div><span className="k">Euka brand</span><span className="v">{(conn.brands || []).length > 1
            ? <select className="input" style={{ height: 34 }} value={conn.brandId || ""} disabled={!isAdmin} onChange={(e) => pick(e.target.value)}>{conn.brands.map((b) => <option key={b.brandId} value={b.brandId}>{b.brandName}</option>)}</select>
            : conn.brandName || "–"}</span><span className={on ? "pill good" : "pill line"}>{on ? "Connected" : "Needs attention"}</span></div>
          {conn.connectedAt && <div><span className="k">Connected</span><span className="v">{ago(conn.connectedAt)}{conn.by ? ` by ${conn.by}` : ""}</span><span /></div>}
        </div>
      )}
      {isAdmin && (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button className={"btn sm" + (on ? "" : " primary")} type="button" disabled={busy} onClick={connect}><Ico name="plug" />{busy ? "Opening Euka…" : !conn ? "Connect Euka" : "Reconnect"}</button>
          {conn && <button className="btn sm ghost" type="button" disabled={busy} onClick={() => setConfirmOff(true)}>Disconnect</button>}
        </div>
      )}
      {confirmOff && (
        <Dialog title="Disconnect Euka?" onClose={() => setConfirmOff(false)} actions={<>
          <button className="btn ghost" type="button" onClick={() => setConfirmOff(false)}>Cancel</button>
          <button className="btn primary" type="button" disabled={busy} onClick={disconnect}>Disconnect</button>
        </>}>
          <p>{BRAND} deletes its Euka sign-in and stops sending TikTok DMs. Messages already sent stay in your Euka inbox.</p>
        </Dialog>
      )}
    </section>
  );
}
