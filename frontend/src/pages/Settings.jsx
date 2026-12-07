import { useEffect } from "react";
import { useApp } from "../context/app.js";
import { Ico, PageHead } from "../components/ui.jsx";
import { Workspace } from "./settings/Workspace.jsx";
import { Bot } from "./settings/Bot.jsx";
import { Channels } from "./settings/Channels.jsx";
import { Crm } from "./settings/Crm.jsx";
import { Notifications, Team } from "./settings/Account.jsx";
import { Billing } from "./settings/Billing.jsx";
const TABS = [["workspace", "Workspace", "home"], ["bot", "Bot & server", "server"], ["channels", "Channels", "hash"], ["crm", "CRM & data", "plug"], ["team", "Team", "users"], ["notifications", "Notifications", "bell"], ["billing", "Plan & billing", "card"]];
const PANELS = { workspace: Workspace, bot: Bot, channels: Channels, crm: Crm, team: Team, notifications: Notifications, billing: Billing };

const EUKA_BACK = { connected: "Euka connected. TikTok DMs from Creator search now go out through Euka.", denied: "Euka sign-in was cancelled.", failed: "Euka sign-in didn’t finish. Try Connect Euka again.", expired: "That Euka sign-in link expired. Press Connect Euka again.", nobrand: "Signed in, but that Euka account has no brands." };

export default function Settings() {
  const { view, setView, toast } = useApp();
  // Back from Euka’s sign-in page (/?euka=…#workspace): open CRM & data and say how it went.
  useEffect(() => {
    const r = new URLSearchParams(location.search).get("euka");
    if (!r) return;
    setView({ set: "crm" });
    toast(EUKA_BACK[r] || "Back from Euka.");
    history.replaceState(null, "", location.pathname + location.hash);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const tabs = TABS;
  const t = PANELS[view.set] ? view.set : "workspace";
  const Panel = PANELS[t];
  return (
    <>
      <PageHead title="Settings" desc="Your workspace, bot, channels, data and team." />
      <div className="set">
        <nav className="setnav" aria-label="Settings sections">
          {tabs.map(([k, l, i]) => <button key={k} type="button" className={t === k ? "on" : ""} onClick={() => setView({ set: k })}><Ico name={i} />{l}</button>)}
        </nav>
        <div className="setbody"><Panel /></div>
      </div>
    </>
  );
}
