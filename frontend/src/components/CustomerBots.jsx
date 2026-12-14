import { useCallback, useEffect, useState } from "react";
import { useApp } from "../context/app.js";
import { api } from "../services/api.js";
import { Dialog, Empty, Ico, Skel } from "./ui.jsx";
import { BRAND } from "../lib/brand.js";

const when = (iso) => (iso ? new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "—");
const STATE = { connected: ["good", "Connected"], connecting: ["line", "Connecting…"], invalid: ["rose", "Needs a new token"], none: ["line", "No bot"] };

/**
 * KREO admins helping customers with their own Discord bots: status of every workspace's bot, and
 * replace or disconnect on their behalf. Saved tokens are never shown; every action is in the workspace's audit log.
 */
export default function CustomerBots() {
  const { toast } = useApp();
  const [list, setList] = useState(null);
  const [error, setError] = useState("");
  const [edit, setEdit] = useState(null); // { ns, brand, mode: "token" | "off" }
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState("");

  const load = useCallback(() => api("GET", "/admin/bots").then((r) => setList(r.workspaces), (e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);

  const close = () => { setEdit(null); setToken(""); setFormError(""); };
  const submit = async () => {
    setBusy(true);
    setFormError("");
    try {
      if (edit.mode === "token") {
        const r = await api("PUT", "/admin/bots/" + encodeURIComponent(edit.ns), { token });
        toast(`${r.bot?.name || "The bot"} is connected to ${edit.brand}.`);
      } else {
        await api("DELETE", "/admin/bots/" + encodeURIComponent(edit.ns));
        toast(`Disconnected the bot of ${edit.brand}.`);
      }
      close();
      load();
    } catch (e) {
      setFormError(e.message);
    } finally {
      setBusy(false);
    }
  };

  if (error && !list) return <Empty title="Couldn’t load customer bots">{error}</Empty>;
  if (!list) return <Skel n={3} />;
  return (
    <section className="card2">
      <div className="h"><h3>Customer bots</h3><p>Each workspace’s own Discord bot. You can connect a new token for a customer or disconnect their bot; saved tokens are never shown. Every change is recorded in that workspace’s audit log. The {BRAND} bot is never affected.</p></div>
      {!list.length ? <Empty title="No workspaces yet" /> : (
        <div className="tblwrap">
          <table className="tbl">
            <thead><tr><th>Workspace</th><th>Bot</th><th>Status</th><th>Connected</th><th /></tr></thead>
            <tbody>
              {list.map((w) => {
                const s = STATE[w.status] || STATE.none;
                return (
                  <tr key={w.ns}>
                    <td><b>{w.brand}</b><div className="muted" style={{ fontSize: "var(--text-micro)" }}>{w.guildId ? `Server ${w.guildId}` : "No server picked"}</div></td>
                    <td>{w.bot ? <span className="ob-who">{w.bot.avatar ? <img src={w.bot.avatar} alt="" /> : <i>{(w.bot.name || "B")[0]}</i>}<span>{w.bot.name}<div className="muted" style={{ fontSize: "var(--text-micro)" }}>{w.bot.id}</div></span></span> : <span className="muted">—</span>}</td>
                    <td><span className={"pill " + s[0]}>{s[1]}</span>{w.error && w.status !== "connected" && <div className="muted" style={{ fontSize: "var(--text-micro)", maxWidth: 260 }}>{w.error}</div>}</td>
                    <td className="muted">{when(w.connectedAt)}</td>
                    <td style={{ whiteSpace: "nowrap", textAlign: "right" }}>
                      <button className="btn sm" type="button" onClick={() => setEdit({ ns: w.ns, brand: w.brand, mode: "token" })}><Ico name="plug" />{w.bot ? "Replace token" : "Connect bot"}</button>{" "}
                      {w.bot && <button className="btn sm ghost" type="button" onClick={() => setEdit({ ns: w.ns, brand: w.brand, mode: "off" })}>Disconnect</button>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {edit && (
        <Dialog title={edit.mode === "token" ? `Bot token for ${edit.brand}` : `Disconnect ${edit.brand}’s bot?`} onClose={close} actions={<>
          <button className="btn ghost" type="button" onClick={close}>Cancel</button>
          <button className="btn primary" type="button" disabled={busy || (edit.mode === "token" && !token.trim())} onClick={submit}>{busy ? "Working…" : edit.mode === "token" ? "Connect" : "Disconnect"}</button>
        </>}>
          {edit.mode === "token" ? (
            <div className="ob-form">
              <p style={{ margin: 0 }}>Paste the customer’s bot token (their app → Bot → Reset Token). {BRAND} checks it with Discord and stores it encrypted for this workspace only.</p>
              <input className="input" type="password" autoComplete="off" spellCheck={false} aria-label="Bot token" placeholder="Bot token" value={token} onChange={(e) => { setToken(e.target.value); setFormError(""); }} />
            </div>
          ) : <p>{BRAND} deletes the token and closes the connection. This workspace’s Discord messages and scheduled posts pause until a bot is connected again.</p>}
          {formError && <p className="ob-err" role="alert">{formError}</p>}
        </Dialog>
      )}
    </section>
  );
}
