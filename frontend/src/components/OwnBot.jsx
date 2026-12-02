import { useCallback, useEffect, useState } from "react";
import { useApp } from "../context/app.js";
import { api } from "../services/api.js";
import { Dialog, Ico } from "./ui.jsx";
import { Icon } from "./site.jsx";

const PORTAL = "https://discord.com/developers/applications";

/**
 * The brand's own Discord bot (instead of the shared one every brand starts on). Creators see its name
 * and picture in their DMs. The token is checked by the server and never comes back to the browser.
 */
function useOwnBot() {
  const { checkDiscord, requestWait, botName, botAvatar, cfg, saveCfg, toast } = useApp();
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

  // Once the new bot is in the server: read the server again and give it the bot name and picture.
  const adopt = async (r) => {
    await requestWait("sync");
    // A bot name never changed from the shared bot's own isn't the brand's: keep the app's name then.
    const name = botName && botName !== r.shared?.name ? botName : r.bot?.name || botName;
    if (name !== botName) await saveCfg({ ...cfg, botName: name }, { sync: false });
    const p = await requestWait("profile", { name, avatar: botAvatar });
    toast(!p.ok ? p.error : p.result?.warning || `${r.bot?.name || "Your bot"} is in your server and now goes by ${name}.`);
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
      else toast(`${r.bot?.name || "Your bot"} is connected. Now add it to your server.`);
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
    if (r?.inGuild) await adopt(r);
    else if (r) toast("We can’t see it in your server yet. Finish in Discord, then check again.");
    setBusy("");
  };

  const disconnect = async () => {
    setBusy("off");
    try {
      setInfo(await api("DELETE", "/bot"));
      await checkDiscord();
      toast("Back on the shared bot. Your bot’s token was deleted.");
      return true;
    } catch (e) {
      toast(e.message);
      return false;
    } finally {
      setBusy("");
    }
  };

  return { info, busy, error, setError, connect, recheck, disconnect };
}

function Steps({ link }) {
  return (
    <ol className="ob-steps">
      <li>Open the {link} and press <b>New Application</b>. Name it after your brand (creators see this name).</li>
      <li>Under <b>Bot</b>, turn on <b>Server Members Intent</b> and <b>Message Content Intent</b>, then press <b>Reset Token</b> and copy it.</li>
      <li>Paste the token here. KREO checks it with Discord and keeps it encrypted; it’s never shown again.</li>
    </ol>
  );
}

function TokenForm({ ob, input, button, onDone }) {
  const [token, setToken] = useState("");
  const submit = async (e) => {
    e.preventDefault();
    if (await ob.connect(token)) { setToken(""); onDone?.(); }
  };
  return (
    <form className="ob-form" onSubmit={submit}>
      <input className={input} type="password" autoComplete="off" spellCheck={false} placeholder="Paste your bot token" value={token}
        aria-invalid={ob.error ? "true" : undefined} onChange={(e) => { setToken(e.target.value); ob.setError(""); }} />
      <button className={button} type="submit" disabled={!token.trim() || ob.busy === "connect"}>{ob.busy === "connect" ? "Checking…" : "Connect bot"}</button>
      {ob.error && <p className="ob-err" role="alert">{ob.error}</p>}
    </form>
  );
}

/** Settings → Bot & server. */
export function OwnBotCard() {
  const { isAdmin, guild } = useApp();
  const ob = useOwnBot();
  const [replacing, setReplacing] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);
  const { info } = ob;
  if (!info) return null;
  const portal = <a href={info.portal || PORTAL} target="_blank" rel="noopener noreferrer">Discord Developer Portal</a>;
  const g = info.gateway || {};

  return (
    <section className="card2">
      <div className="h"><h3>Your own bot</h3><p>The app creators see in their DMs: its name and picture, in its own DM thread.</p></div>
      {!info.own ? (
        <>
          <div className="hint warn"><Ico name="shield" /><div>Creators get DMs from the shared bot{info.shared ? <> <b>{info.shared.name}</b></> : ""}, the same app other brands use. Connect your brand’s own Discord app so every DM, post and reply comes from your brand.</div></div>
          {isAdmin && <><Steps link={portal} /><TokenForm ob={ob} input="input" button="btn primary" /></>}
        </>
      ) : (
        <>
          <div className="dl">
            <div><span className="k">Bot</span><span className="v ob-who">{info.bot?.avatar ? <img src={info.bot.avatar} alt="" /> : <i>{(info.bot?.name || "B")[0]}</i>}{info.bot?.name || "Unknown"}</span><span className="pill good">Your own</span></div>
            <div><span className="k">Live events</span><span className="v">{info.error || (g.connected ? "Listening to Discord" : g.error || "Connecting…")}</span><span className={"pill " + (g.connected ? "good" : "line")}>{g.connected ? "On" : "Off"}</span></div>
            <div><span className="k">Server</span><span className="v">{!info.guildId ? "Pick a server in setup" : info.inGuild ? `In ${guild?.guildName || "your server"}` : `Not in ${guild?.guildName || "your server"} yet`}</span><span className={"pill " + (info.inGuild ? "good" : "line")}>{info.inGuild ? "Added" : "To do"}</span></div>
          </div>
          {info.guildId && info.inGuild === false && (
            <div className="hint warn"><Ico name="server" /><div>Add <b>{info.bot?.name}</b> to your server so it can welcome members, post and send DMs. Until then, nothing goes out.</div></div>
          )}
          {g.connected && g.members === false && <div className="hint warn"><Ico name="shield" /><div>Turn on <b>Server Members Intent</b> for this bot ({portal} → your app → Bot), or it won’t see who joins.</div></div>}
          {info.inGuild && info.shared && <div className="hint"><Ico name="check" /><div>All set. The shared bot <b>{info.shared.name}</b> no longer does anything in your server; you can remove it there (right-click it → Kick).</div></div>}
          {isAdmin && (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {info.guildId && info.inGuild === false && info.inviteUrl && <a className="btn primary sm" href={info.inviteUrl} target="_blank" rel="noopener noreferrer"><Ico name="external" />Add {info.bot?.name} to your server</a>}
              {info.guildId && !info.inGuild && <button className="btn sm" type="button" disabled={!!ob.busy} onClick={ob.recheck}><Ico name="redo" />{ob.busy === "check" ? "Checking…" : "I’ve added it, check"}</button>}
              <button className="btn sm ghost" type="button" onClick={() => setReplacing((x) => !x)}>Replace token</button>
              <button className="btn sm ghost" type="button" onClick={() => setConfirmOff(true)}>Use the shared bot again</button>
            </div>
          )}
          {replacing && <TokenForm ob={ob} input="input" button="btn primary" onDone={() => setReplacing(false)} />}
        </>
      )}
      {confirmOff && (
        <Dialog title="Go back to the shared bot?" onClose={() => setConfirmOff(false)} actions={<>
          <button className="btn ghost" type="button" onClick={() => setConfirmOff(false)}>Cancel</button>
          <button className="btn primary" type="button" disabled={ob.busy === "off"} onClick={async () => { if (await ob.disconnect()) setConfirmOff(false); }}>Use shared bot</button>
        </>}>
          <p>KREO deletes your bot’s token. DMs and posts come from the shared bot{info.shared ? ` ${info.shared.name}` : ""} again, which must be in your server. Old DM threads with your bot stay in Discord.</p>
        </Dialog>
      )}
    </section>
  );
}

/** Setup step 2: an optional "use your own bot" before adding it to Discord. */
export function OwnBotSetup() {
  const ob = useOwnBot();
  const [open, setOpen] = useState(false);
  const { info } = ob;
  if (!info) return null;
  const portal = <a href={info.portal || PORTAL} target="_blank" rel="noopener noreferrer">Discord Developer Portal</a>;

  if (info.own) {
    return (
      <div className="k-connected ob-k">
        <Icon name="check" />
        <div style={{ minWidth: 0 }}>Using your own bot <b>{info.bot?.name}</b>. DMs come from it{info.guildId && info.inGuild === false ? <>. Add it to your server: <a href={info.inviteUrl} target="_blank" rel="noopener noreferrer">Add to Discord</a>, then <button type="button" className="k-linkbtn" onClick={ob.recheck}>check</button>.</> : "."}</div>
        <button type="button" className="k-linkbtn" style={{ marginLeft: "auto", flex: "none" }} disabled={!!ob.busy} onClick={ob.disconnect}>Use shared bot</button>
      </div>
    );
  }
  return (
    <div className="k-waitbox ob-k">
      <div className="k-wt">
        <span className="k-todo-i"><Icon name="server" size={16} /></span>
        <div>
          <b>Want DMs to come from your brand’s own app?</b>
          <span>Without one, creators get DMs from the shared bot{info.shared ? ` ${info.shared.name}` : ""}. Optional, takes about 3 minutes.</span>
        </div>
        {!open && <button type="button" className="k-btn sm" style={{ marginLeft: "auto", flex: "none" }} onClick={() => setOpen(true)}>Use my own bot</button>}
      </div>
      {open && <><Steps link={portal} /><TokenForm ob={ob} input="k-input" button="k-btn primary" /></>}
    </div>
  );
}
