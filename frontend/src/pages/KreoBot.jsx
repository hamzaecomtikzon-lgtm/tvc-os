import { useCallback, useEffect, useState } from "react";
import { useApp } from "../context/app.js";
import { api } from "../services/api.js";
import { Empty, Ico, PageHead, Skel, Tabs } from "../components/ui.jsx";
import { CreatorDatabase, InviteCreators } from "../components/KreoCreators.jsx";
import KreoInbox from "../components/KreoInbox.jsx";
import CustomerBots from "../components/CustomerBots.jsx";
import PaymentIntegrations from "../components/PaymentIntegrations.jsx";
import { BRAND } from "../lib/brand.js";

const when = (iso) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/**
 * The official KREO bot (platform admins only). It is separate from each brand's community bot:
 * its own Discord application, token, identity, connection and DM history.
 */
export default function KreoBot() {
  const { conn, view, setView } = useApp();
  const [st, setSt] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState("");
  const [sentAt, setSentAt] = useState(0);

  // `fresh` asks Discord for the bot's current name and avatar instead of the server's short-lived copy.
  const load = useCallback(async (fresh = false) => {
    try {
      setSt(await api("GET", fresh ? "/kreo/status?fresh=1" : "/kreo/status"));
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, []);
  useEffect(() => { if (conn.platformAdmin) load(true); }, [conn.platformAdmin, load]);
  // Keep the connection badge honest while the page is open.
  useEffect(() => { if (!st?.configured) return undefined; const t = setInterval(load, 15_000); return () => clearInterval(t); }, [st?.configured, load]);

  const refresh = async () => {
    setBusy("refresh");
    await load(true);
    setBusy("");
  };

  const act = async (action) => {
    setBusy(action);
    try {
      setSt(await api("POST", "/kreo/connection", { action }));
    } catch (e) {
      setError(e);
    } finally {
      setBusy("");
    }
  };

  if (!conn.platformAdmin) return <Empty title="Not available">This page is for the platform’s admins.</Empty>;
  if (error && !st) return <><PageHead title={`${BRAND} bot`} /><Empty title={`Couldn’t load the ${BRAND} bot`}>{error.message}</Empty></>;
  if (!st) return <><PageHead title={`${BRAND} bot`} /><Skel n={3} /></>;

  const g = st.gateway;
  const state = !st.configured ? ["line", "Not set up"] : st.error && !st.bot ? ["rose", "Token rejected"] : g.connected ? ["good", "Online"] : g.off ? ["line", "Live connection off"] : g.running ? ["line", "Connecting…"] : ["rose", "Disconnected"];

  const ready = st.configured && st.bot;
  const hasServers = ready && st.guilds.length > 0;
  const tab = KB_TABS.some(([k]) => k === view.kb) ? view.kb : "overview";
  const go = (kb) => setView({ kb });
  const membersOn = Boolean(st.intents?.members && g.members);
  const noServer = <Empty title={`${BRAND} isn’t in a server yet`}>Use <b>Add {BRAND} to a server</b> at the top and pick your testing server first.</Empty>;

  return (
    <>
      <PageHead title={`${BRAND} bot`} desc={`The platform’s own Discord bot, separate from each brand’s bot. Invite creators, manage the creator database and message people from ${BRAND}.`} />
      <div className="kb">
        {/* Always visible: who KREO is, whether it's online, and the connection controls. */}
        <section className="card2 kb-bar">
          <div className="kb-av">{st.bot?.avatar ? <img src={st.bot.avatar} alt="" /> : <b>{(st.bot?.name || BRAND)[0].toUpperCase()}</b>}</div>
          <div className="kb-who">
            <h3>{st.bot?.name || BRAND} {st.bot && <span className="pill">APP</span>}</h3>
            <span className="muted">{st.bot ? `Bot id ${st.bot.id}` : "No bot token yet"}</span>
          </div>
          <span className={"pill " + state[0]}>{state[0] === "good" && <i className="dot-ok" />}{state[1]}</span>
          {ready && (
            <div className="kb-bar-acts">
              {st.inviteUrl && <a className="btn primary sm" href={st.inviteUrl} target="_blank" rel="noreferrer"><Ico name="plus" />Add {BRAND} to a server</a>}
              {g.connected || g.running
                ? <button className="btn sm" type="button" disabled={!!busy} onClick={() => act("disconnect")}>{busy === "disconnect" ? "Disconnecting…" : "Disconnect"}</button>
                : <button className="btn sm" type="button" disabled={!!busy || g.off} onClick={() => act("connect")}><Ico name="plug" />{busy === "connect" ? "Connecting…" : "Connect"}</button>}
              <button className="btn sm" type="button" title="Disconnect and connect again with a new session" disabled={!!busy || g.off} onClick={() => act("restart")}>{busy === "restart" ? "Restarting…" : "Restart"}</button>
              <button className="iconbtn" type="button" title="Refresh name, avatar and status from Discord" aria-label="Refresh" disabled={!!busy} onClick={refresh}><Ico name="redo" /></button>
            </div>
          )}
          {st.error && <p className="kb-err">{st.error}</p>}
        </section>

        {/* Payment integrations don't depend on the KREO bot, so they're reachable before it's set up. */}
        {!st.configured ? (tab === "payments" ? <><button className="btn sm ghost" type="button" onClick={() => go("overview")}><Ico name="back" />{BRAND} bot setup</button><PaymentIntegrations /></> : <>
          <section className="card2"><Setup /></section><CustomerBots />
          <section className="card2 kb-jump"><button type="button" onClick={() => go("payments")}><Ico name="card" /><span><b>Payment integrations</b><small>{KB_TABS.find(([k]) => k === "payments")[3]}</small></span><Ico name="chevRight" /></button></section>
        </>) : (
          <>
            <Tabs value={tab} onChange={go} tabs={KB_TABS.map(([k, label, icon]) => [k, <><Ico name={icon} />{label}</>])} />

            {tab === "overview" && (
              <div className="kb-grid">
                <section className="card2">
                  <div className="h"><h3>Status</h3><p>Connecting, disconnecting or restarting {BRAND} never affects customer bots.</p></div>
                  <div className="kb-facts">
                    <div><span>Live events</span><b>{g.connected ? `Connected${g.since ? " since " + when(g.since) : ""}` : g.error || (g.off ? "Off (KREO_DISCORD_GATEWAY=off)" : "Not connected")}</b></div>
                    <div><span>Server Members intent</span><b>{membersOn ? "On" : "Off"}</b></div>
                    <div><span>Servers</span><b>{st.guilds.length}</b></div>
                  </div>
                  <ul className="kb-checks">
                    <Check ok={st.guilds.length > 0} title="In at least one server" fix={`Use “Add ${BRAND} to a server” at the top.`} />
                    <Check ok={membersOn} title="Server Members Intent on" fix={`Needed to pick members from a list and to invite new members automatically. Turn it on in the Discord Developer Portal (${BRAND} app → Bot), then press Restart.`} />
                    <Check ok={g.connected} title="Live connection" fix="Needed for replies, “join” messages and auto-invites. Press Connect at the top." />
                  </ul>
                  <small className="muted">The invite asks only for View Channels, Send Messages, Embed Links and Read Message History (permissions {st.permissions}): {BRAND} talks in DMs and can’t change a server.</small>
                </section>
                <section className="card2">
                  <div className="h"><h3>Servers</h3><p>{BRAND} can DM people who share one of these servers with it.</p></div>
                  {st.guilds.length ? (
                    <ul className="kb-guilds">
                      {st.guilds.map((x) => (
                        <li key={x.id}>
                          <span className="kb-gi">{x.icon ? <img src={x.icon} alt="" /> : x.name.slice(0, 2).toUpperCase()}</span>
                          <div><b>{x.name}</b><span>{x.members != null ? `${x.members} members · ` : ""}{x.id}</span></div>
                        </li>
                      ))}
                    </ul>
                  ) : <Empty title="Not in any server yet">Use “Add {BRAND} to a server” at the top and pick your testing server.</Empty>}
                </section>
                <section className="card2 kb-jump">
                  <div className="h"><h3>What do you want to do?</h3></div>
                  {KB_TABS.filter(([k]) => k !== "overview").map(([k, label, icon, about]) => (
                    <button key={k} type="button" onClick={() => go(k)}><Ico name={icon} /><span><b>{label}</b><small>{about}</small></span><Ico name="chevRight" /></button>
                  ))}
                </section>
              </div>
            )}

            {tab === "creators" && <CreatorDatabase reloadKey={sentAt} />}
            {tab === "invite" && (hasServers ? <InviteCreators guilds={st.guilds} membersIntent={membersOn} onSent={() => { setSentAt(Date.now()); }} /> : noServer)}
            {tab === "bots" && <CustomerBots />}
            {tab === "payments" && <PaymentIntegrations />}
            {tab === "messages" && (hasServers ? <KreoInbox guilds={st.guilds} botName={st.bot.name} botAvatar={st.bot.avatar} /> : noServer)}
          </>
        )}
      </div>
    </>
  );
}

/** Tabs of the KREO bot page: [key, label, icon, what it's for]. */
export const KB_TABS = [
  ["overview", "Overview", "home", "Status, servers and setup checks"],
  ["creators", "Creator database", "users", "Everyone who joined or was invited, with level and GMV"],
  ["invite", "Invite creators", "send", "Send the Join KREO button, and turn auto-invite on or off"],
  ["messages", "Messages", "chat", `${BRAND}’s inbox: reply to creators and start new conversations`],
  ["bots", "Customer bots", "server", "Each workspace’s own Discord bot: status, connect a token for a customer, disconnect"],
  ["payments", "Payment integrations", "card", "Whop and Stripe status, setup checklist, plans, overrides and the webhook log"],
];

function Check({ ok, title, fix }) {
  return (
    <li className={ok ? "ok" : ""}>
      <span className="kb-ck"><Ico name={ok ? "check" : "x"} /></span>
      <span><b>{title}</b>{!ok && <small>{fix}</small>}</span>
    </li>
  );
}

function Setup() {
  return (
    <ol className="kb-steps">
      <li>In the <a href="https://discord.com/developers/applications" target="_blank" rel="noreferrer">Discord Developer Portal</a>, create a <b>new application</b> named KREO (separate from the brand bot’s application) and give it the KREO logo.</li>
      <li>Open <b>Bot</b>, press <b>Reset Token</b> and copy it. Switch on <b>Server Members Intent</b>.</li>
      <li>Add <code>KREO_DISCORD_BOT_TOKEN</code> and <code>KREO_DISCORD_CLIENT_ID</code> (General Information → Application ID) to the backend’s environment, then restart the backend.</li>
    </ol>
  );
}
