// Settings → Team and Notifications tabs (Plan & billing is in Billing.jsx).
import { useEffect, useState } from "react";
import { useApp } from "../../context/app.js";
import { api } from "../../services/api.js";
import { initials } from "../../lib/format.js";
import { Ico, Sw } from "../../components/ui.jsx";
import { BRAND } from "../../lib/brand.js";

export function Team() {
  const { cfg, chName, toast, isAdmin } = useApp();
  const [team, setTeam] = useState(null);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("Moderator");
  const call = async (method, path, body) => {
    try {
      setTeam(await api(method, path, body));
      return true;
    } catch (e) {
      toast(e.message);
      return false;
    }
  };
  useEffect(() => { api("GET", "/team").then(setTeam, () => setTeam({ members: [], invites: [] })); }, []);
  const invite = async (e) => {
    e.preventDefault();
    if (await call("POST", "/team", { email, role })) { toast(`${email} can now sign up and join this workspace`); setEmail(""); }
  };
  const path = (em) => "/team/" + encodeURIComponent(em);
  const RoleSelect = ({ value, em, disabled }) => (
    <select className="input" style={{ width: 150, height: 36 }} value={value} disabled={disabled || !isAdmin} aria-label="Role" onChange={(e) => call("PUT", path(em), { role: e.target.value })}>
      {value === "Owner" && <option>Owner</option>}<option>Admin</option><option>Moderator</option><option>Viewer</option>
    </select>
  );
  return (
    <section className="card2">
      <div className="h"><h3>Team</h3><p>People who can approve drafts and change settings.</p></div>
      {(team?.members || []).map((m) => (
        <div key={m.email} className="trow">
          <div style={{ display: "flex", gap: 10, alignItems: "center" }}><span className="cav">{initials(m.name)}</span><div><b>{m.name}</b><span>{m.email}</span></div></div>
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}><RoleSelect value={m.role} em={m.email} disabled={m.role === "Owner"} />{m.role !== "Owner" && isAdmin && <button className="btn sm ghost" type="button" onClick={() => call("DELETE", path(m.email))}>Remove</button>}</div>
        </div>
      ))}
      {(team?.invites || []).map((m) => (
        <div key={m.email} className="trow">
          <div style={{ display: "flex", gap: 10, alignItems: "center" }}><span className="cav">{initials(m.email)}</span><div><b>{m.email}</b><span>Invited · hasn’t signed up yet</span></div></div>
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}><RoleSelect value={m.role} em={m.email} />{isAdmin && <button className="btn sm ghost" type="button" onClick={() => call("DELETE", path(m.email))}>Cancel</button>}</div>
        </div>
      ))}
      {isAdmin && (
        <form onSubmit={invite} style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <input className="input" style={{ flex: "1 1 220px" }} type="email" required placeholder="teammate@brand.com" aria-label="Email to invite" value={email} onChange={(e) => setEmail(e.target.value)} />
          <select className="input" style={{ width: 150 }} value={role} aria-label="Role" onChange={(e) => setRole(e.target.value)}><option>Admin</option><option>Moderator</option><option>Viewer</option></select>
          <button className="btn primary" type="submit"><Ico name="plus" />Invite</button>
        </form>
      )}
      <p className="muted" style={{ fontSize: "var(--text-micro)" }}>No email is sent: ask your teammate to sign up at this site with the invited address and they join this workspace. Admins can change everything. Moderators can approve drafts and reply to DMs here{cfg.modChannel ? ` and in #${chName(cfg.modChannel)}` : ""}. Viewers can only look.</p>
    </section>
  );
}

export function Notifications() {
  const { cfg, saveCfg, chName, toast, isAdmin } = useApp();
  const mod = cfg.modChannel ? "#" + chName(cfg.modChannel) : "your approvals channel";
  const rows = [["notifyDraft", "New drafts to approve", "Posts each new draft there, where a moderator can react ✅ or ❌"], ["notifyDm", "DMs that need a reply", "When a creator asks the bot something after onboarding"], ["digest", "Weekly summary", "Mondays at 9:00 AM: last week’s numbers"]];
  return (
    <section className="card2">
      <div className="h"><h3>Notifications</h3><p>What {BRAND} posts in {mod} for your team. Email notifications aren’t available yet.</p></div>
      {rows.map(([k, l, d]) => (
        <div key={k} className="trow"><div><b>{l}</b><span>{d}</span></div><Sw checked={k === "digest" ? !!cfg[k] : cfg[k] !== false} disabled={!isAdmin} label={l} onChange={(v) => saveCfg({ ...cfg, [k]: v }, { sync: false }).then((ok) => ok && toast("Saved"))} /></div>
      ))}
    </section>
  );
}
