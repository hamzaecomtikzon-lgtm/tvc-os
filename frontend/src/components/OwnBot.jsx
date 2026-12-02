import { useCallback, useEffect, useState } from "react";
import { useApp } from "../context/app.js";
import { api } from "../services/api.js";
import { Dialog, Ico } from "./ui.jsx";
import { Icon } from "./site.jsx";

const PORTAL = "https://discord.com/developers/applications";

/**
 * The brand's own Discord bot, instead of the shared one every brand starts on. Creators see its name
 * and picture in their DMs. "Activate" asks KREO for a ready bot and gives it the brand's name and
 * picture: no tokens. Brands that already made their own Discord app can paste its token (Advanced).
 */
export function useOwnBot() {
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

  // Once the bot is in the server: read the server again and give it the bot name and picture there too.
  const adopt = async (r) => {
    await requestWait("sync");
    // A bot name never changed from the shared bot's own isn't the brand's: keep the app's name then.
    const name = botName && botName !== r.shared?.name ? botName : r.bot?.name || botName;
    if (name !== botName) await saveCfg({ ...cfg, botName: name }, { sync: false });
    const p = await requestWait("profile", { name, avatar: botAvatar });
    toast(!p.ok ? p.error : p.result?.warning || `${name} is in your server. DMs, posts and replies now come from it.`);
    await load();
  };

  /** Ask KREO for the brand's bot, named and pictured as chosen. */
  const activate = async (name, avatar) => {
    setBusy("activate");
    setError("");
    try {
      const r = await api("POST", "/bot", { name, avatar });
      setInfo(r);
      if (name !== botName) await saveCfg({ ...cfg, botName: name }, { sync: false }); // Bot identity shows it too
      await checkDiscord();
      if (r.inGuild) await adopt(r);
      else toast(r.warning || `${r.bot?.name || name} is ready. Now add it to your Discord server.`);
      return r;
    } catch (e) {
      setError(e.message);
      return null;
    } finally {
      setBusy("");
    }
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
      const managed = info?.managed;
      setInfo(await api("DELETE", "/bot"));
      await checkDiscord();
      toast(managed ? "Brand bot turned off. It left your server; the shared bot takes over." : "Back on the shared bot. Your bot’s token was deleted.");
      return true;
    } catch (e) {
      toast(e.message);
      return false;
    } finally {
      setBusy("");
    }
  };

  return { info, busy, error, setError, load, activate, connect, recheck, disconnect };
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

/** For brands that already run their own Discord app: tucked away, most never need it. */
function Advanced({ ob, portal, input = "input", button = "btn primary" }) {
  return (
    <details className="ob-adv">
      <summary>Advanced: I already made my own Discord app</summary>
      <Steps link={portal} />
      <TokenForm ob={ob} input={input} button={button} />
    </details>
  );
}

function BotFace({ name, avatar, size = 40 }) {
  return <span className="ob-face" style={{ width: size, height: size, fontSize: size * 0.42 }}>{avatar ? <img src={avatar} alt="" /> : (name?.[0] || "B").toUpperCase()}</span>;
}

/** Settings → Bot & server. */
export function OwnBotCard() {
  const { isAdmin, guild, botName: savedName, botAvatar, ws, user } = useApp();
  const ob = useOwnBot();
  const [replacing, setReplacing] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);
  const { info } = ob;
  if (!info) return null;
  // Never hand the shared bot's name to the brand's bot: a name never changed from it isn't the brand's.
  const isShared = (n) => !n || n === info.shared?.name;
  const botName = [savedName, ws.bot?.name?.trim(), user?.brand && `${user.brand} Bot`].find((n) => !isShared(n)) || "Brand Bot";
  const portal = <a href={info.portal || PORTAL} target="_blank" rel="noopener noreferrer">Discord Developer Portal</a>;
  const g = info.gateway || {};

  return (
    <section className="card2">
      <div className="h"><h3>Brand bot</h3><p>The bot creators see in their DMs, posts and replies: your name and picture.</p></div>
      {!info.own ? (
        info.canActivate ? (
          <>
            <div className="ob-activate">
              <BotFace name={botName} avatar={botAvatar} size={48} />
              <div style={{ minWidth: 0 }}>
                <b>{botName}</b>
                <span>Right now creators get DMs from the shared bot{info.shared ? <> <b>{info.shared.name}</b></> : ""}. Activate your brand bot and they come from <b>{botName}</b> instead, with the picture from Bot identity above.</span>
              </div>
              {isAdmin && <button className="btn primary" type="button" disabled={!!ob.busy} onClick={() => ob.activate(botName, botAvatar)}>{ob.busy === "activate" ? "Activating…" : `Activate ${botName}`}</button>}
            </div>
            {ob.error && <p className="ob-err" role="alert">{ob.error}</p>}
            {isAdmin && <Advanced ob={ob} portal={portal} />}
          </>
        ) : (
          <>
            <div className="hint warn"><Ico name="shield" /><div>Creators get DMs from the shared bot{info.shared ? <> <b>{info.shared.name}</b></> : ""}, the same bot other brands use. Brand bots aren’t available on this server yet.</div></div>
            {isAdmin && <Advanced ob={ob} portal={portal} />}
          </>
        )
      ) : (
        <>
          <div className="dl">
            <div><span className="k">Bot</span><span className="v ob-who">{info.bot?.avatar ? <img src={info.bot.avatar} alt="" /> : <i>{(info.bot?.name || "B")[0]}</i>}{info.bot?.name || "Unknown"}</span><span className="pill good">{info.managed ? "Active" : "Your own app"}</span></div>
            <div><span className="k">Live events</span><span className="v">{info.error || (g.connected ? "Listening to Discord" : g.error || "Connecting…")}</span><span className={"pill " + (g.connected ? "good" : "line")}>{g.connected ? "On" : "Off"}</span></div>
            <div><span className="k">Server</span><span className="v">{!info.guildId ? "Add it to your server to finish" : info.inGuild ? `In ${guild?.guildName || "your server"}` : `Not in ${guild?.guildName || "your server"} yet`}</span><span className={"pill " + (info.inGuild ? "good" : "line")}>{info.inGuild ? "Added" : "To do"}</span></div>
          </div>
          {info.inGuild === false && (
            <div className="hint warn"><Ico name="server" /><div>Add <b>{info.bot?.name}</b> to your server: Discord asks you to sign in, pick the server and press Authorize. Until then, nothing goes out.</div></div>
          )}
          {!info.managed && g.connected && g.members === false && <div className="hint warn"><Ico name="shield" /><div>Turn on <b>Server Members Intent</b> for this bot ({portal} → your app → Bot), or it won’t see who joins.</div></div>}
          {info.inGuild && info.shared && <div className="hint"><Ico name="check" /><div>All set. The shared bot <b>{info.shared.name}</b> no longer does anything in your server; you can remove it there (right-click it → Kick).</div></div>}
          {isAdmin && (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {info.inGuild === false && info.inviteUrl && <a className="btn primary sm" href={info.inviteUrl} target="_blank" rel="noopener noreferrer"><Ico name="external" />Add {info.bot?.name} to Discord</a>}
              {!info.inGuild && <button className="btn sm" type="button" disabled={!!ob.busy} onClick={ob.recheck}><Ico name="redo" />{ob.busy === "check" ? "Checking…" : "I’ve added it, check"}</button>}
              {!info.managed && <button className="btn sm ghost" type="button" onClick={() => setReplacing((x) => !x)}>Replace token</button>}
              <button className="btn sm ghost" type="button" onClick={() => setConfirmOff(true)}>{info.managed ? "Turn off brand bot" : "Use the shared bot again"}</button>
            </div>
          )}
          {info.managed && <p className="muted" style={{ fontSize: "var(--text-micro)", margin: 0 }}>To change its name or picture, edit Bot identity above and press Save. Discord allows a bot about two name changes an hour.</p>}
          {replacing && <TokenForm ob={ob} input="input" button="btn primary" onDone={() => setReplacing(false)} />}
        </>
      )}
      {confirmOff && (
        <Dialog title={info.managed ? "Turn off your brand bot?" : "Go back to the shared bot?"} onClose={() => setConfirmOff(false)} actions={<>
          <button className="btn ghost" type="button" onClick={() => setConfirmOff(false)}>Cancel</button>
          <button className="btn primary" type="button" disabled={ob.busy === "off"} onClick={async () => { if (await ob.disconnect()) setConfirmOff(false); }}>{info.managed ? "Turn off" : "Use shared bot"}</button>
        </>}>
          <p>{info.managed
            ? <>{info.bot?.name || "Your bot"} leaves your server and DMs come from the shared bot{info.shared ? ` ${info.shared.name}` : ""} again, which must be in your server. You can activate a new brand bot later; it starts with fresh DM threads.</>
            : <>KREO deletes your bot’s token. DMs and posts come from the shared bot{info.shared ? ` ${info.shared.name}` : ""} again, which must be in your server. Old DM threads with your bot stay in Discord.</>}</p>
        </Dialog>
      )}
    </section>
  );
}

/**
 * Setup step 2, under the name and picture: "Activate {name}". Returns null when brand bots aren't
 * offered (no ready bots) or the bot is already active; the step then shows its usual Add to Discord.
 */
export function ActivateBot({ ob, name, avatar }) {
  const { info } = ob;
  if (!info || info.own || !info.canActivate) return null;
  return (
    <div className="k-ai-cta ob-k" style={{ marginTop: 22 }}>
      <div className="k-ai"><Icon name="check" /></div>
      <div>
        <b>Activate {name}</b>
        <span>{"KREO sets up your brand’s own bot with this name and picture. Creators get onboarding DMs, posts, reminders and replies from it."}</span>
        {ob.error && <span className="ob-err" role="alert">{ob.error}</span>}
      </div>
      <div className="k-rowbtns">
        <button className="k-btn primary" type="button" disabled={!!ob.busy || name.trim().length < 2} onClick={() => ob.activate(name, avatar)}>
          {ob.busy === "activate" ? "Activating…" : "Activate bot"} <Icon name="arrow" />
        </button>
      </div>
    </div>
  );
}

/** Setup step 2, once the brand bot is active but not yet in a server picked here: a short status line. */
export function ActiveBotNote({ ob }) {
  const { info } = ob;
  if (!info?.own || info.inGuild) return null; // in the server: the step's own "is in … and synced" says it
  return (
    <div className="k-connected ob-k">
      <Icon name="check" />
      <div style={{ minWidth: 0 }}>
        <b>{info.bot?.name}</b> is your brand bot. {info.guildId ? <>Add it to your server: <a href={info.inviteUrl} target="_blank" rel="noopener noreferrer">Add to Discord</a>, press Authorize, then <button type="button" className="k-linkbtn" disabled={!!ob.busy} onClick={ob.recheck}>check</button>.</>
          : "Add it to your server below: Discord asks you to sign in, pick the server and press Authorize."}
      </div>
    </div>
  );
}
