import { useCallback, useEffect, useState } from "react";
import { useApp } from "../context/app.js";
import { api } from "../services/api.js";
import { Dialog, Ico } from "./ui.jsx";
import { BRAND, brandCopy } from "../lib/brand.js";

const PORTAL = "https://discord.com/developers/applications";
export const NO_BOT = "Connect your Discord bot in Settings → Bot & server to continue.";

/**
 * The workspace's own Discord bot. Every DM, reply, welcome, reminder and post goes out as this bot; there
 * is no shared fallback. The token is the only thing the customer enters: KREO checks it with Discord,
 * keeps it encrypted and never sends it back.
 */
export function useOwnBot() {
  const { checkDiscord, requestWait, botName, botAvatar, toast } = useApp();
  const [info, setInfo] = useState(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const r = await api("GET", "/bot");
      setInfo(r);
      return r;
    } catch (e) {
      setError(e.message);
      return null;
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  // Once the bot is in the server: read the server again and give the bot the saved name and picture.
  const adopt = async (r) => {
    await requestWait("sync");
    if (botName) {
      const p = await requestWait("profile", { name: botName, avatar: botAvatar });
      if (!p.ok || p.result?.warning) toast(!p.ok ? p.error : p.result.warning);
    }
    toast(`${botName || r.bot?.name || "Your bot"} is in your server. DMs, posts and replies now come from it.`);
    await load();
  };

  const connect = async (token) => {
    setBusy("connect");
    setError("");
    try {
      const r = await api("PUT", "/bot", { token });
      setInfo(r);
      await checkDiscord();
      if (r.inGuild) await adopt(r);
      else toast(`${r.bot?.name || "Your bot"} is connected. Now add it to your Discord server.`);
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    } finally {
      setBusy("");
    }
  };

  const recheck = async () => {
    setBusy("check");
    const r = await load();
    await checkDiscord();
    if (r?.inGuild) await adopt(r);
    else if (r?.own && !r.guildId && r.status === "connected") {
      // No server picked yet: list the servers the bot has joined, to pick from.
      const s = await requestWait("sync");
      toast(!s.ok ? s.error : s.result.guilds.length ? "Pick the server for this workspace below." : "We can’t see the bot in a server yet. Finish in Discord, then check again.");
    } else if (r?.own) toast("We can’t see the bot in your server yet. Finish in Discord, then check again.");
    setBusy("");
  };

  const disconnect = async () => {
    setBusy("off");
    try {
      setInfo(await api("DELETE", "/bot"));
      await checkDiscord();
      toast("Bot disconnected. Its token was deleted; Discord messaging is paused until you connect a bot.");
      return true;
    } catch (e) {
      toast(e.message);
      return false;
    } finally {
      setBusy("");
    }
  };

  return { info, busy, error, setError, load, connect, recheck, disconnect };
}

/** How to make a bot in the Developer Portal. */
export function BotSteps({ className = "ob-steps" }) {
  const portal = <a href={PORTAL} target="_blank" rel="noopener noreferrer">Discord Developer Portal</a>;
  return (
    <ol className={className}>
      <li>Open the {portal} and press <b>New Application</b>. Name it after your brand.</li>
      <li>Open <b>Bot</b>. Turn on <b>Server Members Intent</b> and <b>Message Content Intent</b>, then press <b>Save Changes</b>.</li>
      <li>On the same page press <b>Reset Token</b>, confirm, and copy the token.</li>
      <li>Paste it below and press <b>Connect bot</b>. {BRAND} checks it with Discord and stores it encrypted; it’s never shown again.</li>
    </ol>
  );
}

/** Token box. `input`/`button` pick the class names of the page it sits on (Settings or setup). */
export function TokenForm({ ob, input = "input", button = "btn primary", label = "Connect bot", onDone }) {
  const [token, setToken] = useState("");
  const submit = async (e) => {
    e.preventDefault();
    if (await ob.connect(token)) { setToken(""); onDone?.(); }
  };
  return (
    <form className="ob-form" onSubmit={submit}>
      <input className={input} type="password" autoComplete="off" spellCheck={false} aria-label="Discord bot token" placeholder="Paste your Discord bot token" value={token}
        aria-invalid={ob.error ? "true" : undefined} onChange={(e) => { setToken(e.target.value); ob.setError(""); }} />
      <button className={button} type="submit" disabled={!token.trim() || ob.busy === "connect"}>{ob.busy === "connect" ? "Checking with Discord…" : label}</button>
      {ob.error && <p className="ob-err" role="alert">{ob.error}</p>}
    </form>
  );
}

/** Settings → Bot & server: connect, status, authorize, replace, disconnect. */
export function OwnBotCard() {
  const { isAdmin, guild, guilds, saveWs, requestWait, toast } = useApp();
  const ob = useOwnBot();
  const [replacing, setReplacing] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);
  const { info } = ob;
  if (!info) return null;
  const g = info.gateway || {};
  const portal = <a href={info.portal || PORTAL} target="_blank" rel="noopener noreferrer">Discord Developer Portal</a>;
  const bad = info.status && info.status !== "connected";

  return (
    <section className="card2">
      <div className="h"><h3>Discord bot</h3><p>Your own bot: creators get every DM, post and reply from it, with its name and picture.</p></div>
      {!info.own ? (
        <>
          <div className="hint warn"><Ico name="shield" /><div>{brandCopy(info.error) || NO_BOT} Until then, Discord messages, welcomes and scheduled posts are paused. Everything else in {BRAND} keeps working.</div></div>
          {isAdmin ? (
            <>
              <BotSteps />
              <TokenForm ob={ob} />
            </>
          ) : <p className="muted" style={{ margin: 0 }}>Ask the workspace owner or an admin to connect it.</p>}
        </>
      ) : (
        <>
          <div className="dl">
            <div><span className="k">Bot</span><span className="v ob-who">{info.bot?.avatar ? <img src={info.bot.avatar} alt="" /> : <i>{(info.bot?.name || "B")[0]}</i>}{info.bot?.name || "Unknown"}</span><span className={"pill " + (bad ? "rose" : "good")}>{bad ? "Needs attention" : "Connected"}</span></div>
            <div><span className="k">Connection</span><span className="v">{info.error || (g.connected ? "Listening to Discord" : g.error || "Connecting…")}</span><span className={"pill " + (!bad && g.connected ? "good" : "line")}>{!bad && g.connected ? "Live" : "Off"}</span></div>
            <div><span className="k">Server</span><span className="v">{!info.guildId ? "Add it to your server, then pick the server below" : info.inGuild ? `Authorized in ${guild?.guildName || "your server"}` : `Not in ${guild?.guildName || "your server"} yet`}</span><span className={"pill " + (info.inGuild ? "good" : "line")}>{info.inGuild ? "Authorized" : "To do"}</span></div>
          </div>
          {bad && <div className="hint warn"><Ico name="shield" /><div>{info.error} Discord messaging and scheduled posts are paused until you replace the token.</div></div>}
          {!bad && info.inGuild === false && (
            <div className="hint warn"><Ico name="server" /><div>Add <b>{info.bot?.name}</b> to your server: Discord asks you to pick the server and press Authorize. Until then, nothing goes out.</div></div>
          )}
          {!bad && info.intents && (!info.intents.members || !info.intents.content) && (
            <div className="hint warn"><Ico name="shield" /><div>In the {portal} → your app → <b>Bot</b>, turn on {[!info.intents.members && <b key="m">Server Members Intent</b>, !info.intents.content && <b key="c">Message Content Intent</b>].filter(Boolean).reduce((a, b) => [a, " and ", b])} and save. {!info.intents.members ? "Without it the bot can’t see who joins, so welcome DMs won’t start." : "Without it the chat manager can’t read server messages."} Then press Check again.</div></div>
          )}
          {!bad && info.perms && (!info.perms.manageChannels || !info.perms.manageRoles) && (
            <div className="hint warn"><Ico name="shield" /><div>The bot’s role is missing <b>{[!info.perms.manageChannels && "Manage Channels", !info.perms.manageRoles && "Manage Roles"].filter(Boolean).join(" and ")}</b>. Give it in Discord → Server Settings → Roles, or add the bot again with the button below.</div></div>
          )}
          {isAdmin && (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {!bad && info.inviteUrl && <a className={"btn sm" + (info.inGuild ? " ghost" : " primary")} href={info.inviteUrl} target="_blank" rel="noopener noreferrer"><Ico name="external" />{info.inGuild ? "Authorize again" : `Add ${info.bot?.name || "bot"} to Discord`}</a>}
              <button className="btn sm" type="button" disabled={!!ob.busy} onClick={ob.recheck}><Ico name="redo" />{ob.busy === "check" ? "Checking…" : "Check again"}</button>
              <button className={"btn sm" + (bad ? " primary" : " ghost")} type="button" onClick={() => setReplacing((x) => !x)}>Replace token</button>
              <button className="btn sm ghost" type="button" onClick={() => setConfirmOff(true)}>Disconnect bot</button>
            </div>
          )}
          {isAdmin && !bad && !info.guildId && (
            <div className="hint"><Ico name="server" /><div style={{ display: "grid", gap: 8, minWidth: 0 }}>
              <span>{guilds?.length ? "Pick the server for this workspace (servers your bot has joined):" : "After adding the bot to your server, press Check again to list its servers here."}</span>
              {!!guilds?.length && <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>{guilds.map((x) => (
                <button key={x.guildId} className="btn sm" type="button" disabled={!!ob.busy} onClick={async () => {
                  if (!(await saveWs({ guildId: x.guildId, invite: "done", map: {}, newChannels: [] }))) return;
                  const r = await requestWait("sync");
                  toast(r.ok ? `Using ${x.guildName}. Pick channels for automations in Channels.` : r.error);
                  ob.load();
                }}>Use {x.guildName}</button>
              ))}</div>}
            </div></div>
          )}
          {(replacing || (bad && isAdmin)) && <TokenForm ob={ob} label="Replace token" onDone={() => setReplacing(false)} />}
          <p className="muted" style={{ fontSize: "var(--text-micro)", margin: 0 }}>Change its name and picture under Bot identity and press Save bot identity. Discord allows about two name changes an hour.</p>
        </>
      )}
      {confirmOff && (
        <Dialog title="Disconnect your Discord bot?" onClose={() => setConfirmOff(false)} actions={<>
          <button className="btn ghost" type="button" onClick={() => setConfirmOff(false)}>Cancel</button>
          <button className="btn primary" type="button" disabled={ob.busy === "off"} onClick={async () => { if (await ob.disconnect()) setConfirmOff(false); }}>Disconnect</button>
        </>}>
          <p>{BRAND} deletes the bot’s token and closes its connection. DMs, welcomes and scheduled posts pause until you connect a bot again; no other bot sends for you. The bot stays in your Discord server and old DM threads stay in Discord.</p>
        </Dialog>
      )}
    </section>
  );
}
