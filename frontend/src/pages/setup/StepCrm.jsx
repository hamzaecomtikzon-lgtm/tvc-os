// Setup step 4: connect a CRM (or continue with sample data) and launch.
import { useEffect, useState } from "react";
import { APP_HOME, BRAND } from "../../lib/brand.js";
import { CRMS, SLOTS } from "../../lib/setup.js";
import { Icon } from "../../components/site.jsx";
import CrmConnect from "../../components/CrmConnect.jsx";
import { Footer } from "./parts.jsx";

/* ---------- Step 3: CRM and launch ---------- */
export function StepCrm({ ctx }) {
  const { ws, guild, channels, shops, bot, botName, map, crm, user, saveWs, setShop, toast, goStep, commitChannels, crmConn } = ctx;
  const app = ctx; // crmLive / crmName
  const c = CRMS.find((x) => x.id === crm.id);
  const [launching, setLaunching] = useState(false);
  const ownKey = crmConn?.provider === c?.id && crmConn?.readable && crmConn.provider !== "euka";

  /* CrmConnect checked and saved the connection: remember the CRM and pick its first shop. */
  const onConnected = async (r, provider) => {
    const list = r.shops || [];
    const shopId = list.some((x) => x.id === ws.shopId) ? ws.shopId : list[0]?.id || "";
    if (shopId) setShop(shopId);
    await saveWs({ crm: { id: provider, ok: true }, shopId });
  };
  // Back from Euka’s sign-in with Euka as the data source: this step is done.
  useEffect(() => {
    if (!crm.ok && crmConn?.provider === "euka" && app.crmLive) saveWs({ crm: { id: "euka", ok: true }, shopId: ws.shopId || shops[0]?.id || "" });
  }, [crm.ok, crmConn?.provider, app.crmLive]); // eslint-disable-line react-hooks/exhaustive-deps

  /* Continue without a key of our own: sample data (Euka, Reacher), or the server's own Cruva connection. */
  const skip = async () => {
    const shopId = ws.shopId || shops[0]?.id || "";
    if (shopId) setShop(shopId);
    await saveWs({ crm: { id: crm.id || "cruva", ok: true }, shopId });
  };

  const change = () => saveWs({ crm: { id: crm.id, ok: false } });
  const modName = channels.find((x) => x.id === map.mod)?.name || "";
  const withChannel = SLOTS.filter((s) => s.key !== "mod" && map[s.key]).length;
  const created = ws.newChannels?.length || 0;

  const launch = async () => {
    setLaunching(true);
    if ((await commitChannels()) && (await saveWs({ done: true, step: 1 }))) {
      toast(`${BRAND} is live in ${guild.guildName}. Drafts land in #${modName}.`);
      location.hash = "#" + APP_HOME;
    } else setLaunching(false);
  };

  return (
    <>
      <div className="k-eyebrow">Step 4 of 4</div>
      <h3>Connect your CRM</h3>
      <p className="k-intro">{BRAND} reads your creators, videos and sales from the CRM you already use. Pick yours and connect it: an API key for Cruva or Reacher, or sign in with Euka.</p>

      {!crm.ok && (
        <div className="k-keybox">
          <CrmConnect ui="setup" initial={crm.id || "cruva"} onConnected={onConnected} />
          <div className="k-rowbtns" style={{ marginTop: 4 }}>
            {app.crmLive && !crmConn
              ? <span className="k-micro">This workspace already reads live {app.crmName} data through the server’s own connection. <button className="k-btn sm ghost" type="button" onClick={skip}>Continue without a key</button></span>
              : <span className="k-micro">No CRM yet? <button className="k-btn sm ghost" type="button" onClick={skip}>Continue with sample data</button> and connect one later in Settings → CRM &amp; data.</span>}
          </div>
        </div>
      )}

      {c && crm.ok && (
        <>
          <div className="k-connected">
            <Icon name="check" />
            <div><b>{app.crmLive ? `${c.name} connected.` : `${c.name} selected.`}</b> {app.crmLive ? `Live data from ${app.crmName}${ownKey ? ` · key ending ${crmConn.last4} · ${crmConn.shops} shop${crmConn.shops === 1 ? "" : "s"}` : ""}.` : `Until you connect your CRM, ${BRAND} shows sample creators and sales.`}</div>
            <button className="k-btn sm" type="button" style={{ marginLeft: "auto" }} onClick={change}>Change</button>
          </div>
          {!app.crmLive && <><div className="k-found">
            <div><b>1,284</b><span>Creators in your CRM</span></div>
            <div><b>458</b><span>Linked to Discord</span></div>
            <div><b>$96.4k</b><span>GMV, last 30 days</span></div>
          </div>
          <p className="k-micro" style={{ marginTop: 8 }}>Sample data. Creators show as their @handle in posts.</p></>}
          <div className="k-summary">
            <div><Icon name="check" /><div><b>Brand</b><span>{user?.brand}{ws.brand?.logo ? " · logo added" : " · no logo yet"}</span></div><button className="k-btn sm ghost" type="button" onClick={() => goStep(1)}>Edit</button></div>
            <div><Icon name="check" /><div><b>Bot</b><span>{botName}{bot.avatar ? "" : " · no picture yet"}</span></div><button className="k-btn sm ghost" type="button" onClick={() => goStep(2)}>Edit</button></div>
            <div><Icon name="check" /><div><b>Server</b><span>{guild.guildName} · {channels.length} channels{created ? `, ${created} created by ${BRAND}` : ""}</span></div><button className="k-btn sm ghost" type="button" onClick={() => goStep(2)}>Edit</button></div>
            <div><Icon name="check" /><div><b>Automations</b><span>{withChannel} of 6 have a channel · approvals in #{modName}</span></div><button className="k-btn sm ghost" type="button" onClick={() => goStep(3)}>Edit</button></div>
            <div><Icon name="check" /><div><b>CRM</b><span>{c.name} · {app.crmLive ? "live" : "sample data"} · read-only</span></div><button className="k-btn sm ghost" type="button" onClick={change}>Edit</button></div>
          </div>
        </>
      )}

      <Footer back={() => goStep(3)} note={crm.ok ? "All set. Launch to unlock your dashboard." : "Dashboard unlocks after this step"}>
        <button className="k-btn primary" type="button" disabled={!crm.ok || launching} onClick={launch}><Icon name="bolt" />Launch {BRAND}</button>
      </Footer>
    </>
  );
}
