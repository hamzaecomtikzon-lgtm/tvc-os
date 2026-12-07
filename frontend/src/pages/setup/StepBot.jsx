// Setup step 2: bot name and picture, connect the bot, add it to a Discord server.
import { useEffect, useRef, useState } from "react";
import { db } from "../../services/db.js";
import { BRAND } from "../../lib/brand.js";
import { fmtTime } from "../../lib/format.js";
import { autoMatch, readAvatar } from "../../lib/setup.js";
import { Icon } from "../../components/site.jsx";
import { KreoSetupRow } from "../../components/KreoConnect.jsx";
import { BotSteps, TokenForm, useOwnBot } from "../../components/OwnBot.jsx";
import { BotAvatar, Footer, initials } from "./parts.jsx";

/* ---------- Step 1: bot name, picture, server ---------- */
export function StepBot({ ctx }) {
  const { ws, guild, guilds, channels, bot, botName, discordInfo, checkDiscord, saveWs, putDoc, requestWait, toast, goStep } = ctx;
  const invite = guild ? "done" : ws.invite || "idle";
  const inviteUrl = discordInfo.inviteUrl;
  const [picked, setPicked] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(""); // why the last check failed, in words
  const running = useRef(false);
  const ob = useOwnBot();
  const reloadBot = ob.load;
  useEffect(() => { reloadBot(); }, [reloadBot, guild?.guildId, guilds?.length]);

  const setBot = (patch) => saveWs({ bot: { ...bot, ...patch } });

  const onFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      await setBot({ avatar: await readAvatar(file) });
      toast("Picture added");
    } catch {
      toast("That file isn’t an image we can read. Try a PNG or JPG.");
    }
  };

  /* Ask the bot which servers it has joined. `quiet` checks run on a timer and don't toast. */
  const checkInvite = async (quiet) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    const r = await requestWait("sync");
    running.current = false;
    setBusy(false);
    if (!r.ok) {
      setProblem(r.error);
      if (r.code === "not_configured" || r.code === "bad_token" || r.code === "no_own_bot") checkDiscord();
      return false;
    }
    setProblem("");
    const found = r.result.guilds.length > 0;
    if (!guild) await saveWs({ invite: found ? "found" : "waiting" });
    if (!found && !quiet) toast("We can’t see the bot in a server yet. Finish in Discord, then refresh.");
    return true;
  };

  // After "Add to Discord": look now, again every few seconds, and when the user comes back to this tab.
  const check = useRef(checkInvite);
  useEffect(() => { check.current = checkInvite; });
  useEffect(() => {
    if (invite !== "waiting" || !discordInfo.configured) return;
    check.current(true);
    const timer = setInterval(() => check.current(true), 5000);
    const onFocus = () => check.current(true);
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [invite, discordInfo.configured]);

  /* Name and picture are applied in Discord; a refusal there doesn't block setup. */
  const applyProfile = async () => {
    const r = await requestWait("profile", { name: botName, avatar: bot.avatar });
    if (!r.ok) toast(r.error);
    else if (r.result.warning) toast(r.result.warning);
    return r.ok;
  };

  const useServer = async () => {
    const g = guilds.find((x) => x.guildId === (picked || guilds[0]?.guildId));
    if (!g) return;
    setBusy(true);
    const saved = (await saveWs({ guildId: g.guildId, invite: "done", map: autoMatch(g.channels, {}), newChannels: [] }))
      && (await putDoc("config/" + g.guildId, { ...(db.get("config/" + g.guildId) || {}), guild: g.guildId, botName }));
    if (saved && (await applyProfile())) toast(`${botName} is set up in ${g.guildName}`);
    setBusy(false);
  };

  const refresh = async () => {
    if (await checkInvite(true)) toast(`Synced. ${botName} is in ${guild.guildName}`);
  };

  const next = async () => {
    setBusy(true);
    await putDoc("config/" + guild.guildId, { ...(db.get("config/" + guild.guildId) || {}), guild: guild.guildId, botName });
    // Only talk to Discord when the name or picture changed since it was last applied.
    const sig = botName + "|" + bot.avatar.length;
    if (ws.botApplied !== sig && (await applyProfile())) await saveWs({ botApplied: sig });
    setBusy(false);
    goStep(3);
  };

  let inviteBlock;
  if (discordInfo.configured === false) {
    // The workspace connects its own bot: the token is the only thing it enters.
    inviteBlock = (
      <div className="k-waitbox ob-k">
        <div className="k-wt">
          <span className="k-todo-i"><Icon name="plug" size={16} /></span>
          <div>
            <b>{ob.info?.own ? "Your Discord bot needs attention" : "Connect your Discord bot"}</b>
            <span>{ob.info?.own ? discordInfo.error || ob.info.error : "Creators get DMs, posts and replies from your own bot, with your brand’s name and picture."}</span>
          </div>
        </div>
        {ctx.isAdmin === false ? <span className="k-micro">Ask the workspace owner or an admin to connect it.</span> : <>
          <BotSteps />
          <TokenForm ob={ob} input="k-input" button="k-btn primary" label={ob.info?.own ? "Replace token" : "Connect bot"} />
        </>}
      </div>
    );
  } else if (guild) {
    inviteBlock = <>
      <div className="k-connected">
        <Icon name="check" />
        <div style={{ minWidth: 0 }}>
          <b>{botName}</b> is in <b>{guild.guildName}</b> and synced. {BRAND} can see {channels.length} channels.
          {guild.canManageChannels === false && <div className="k-micro" style={{ marginTop: 6 }}>The bot can’t create channels here yet. Give its role Manage Channels in Server Settings → Roles to use the community builder.</div>}
        </div>
        <button className="k-btn sm" type="button" style={{ marginLeft: "auto" }} disabled={busy} onClick={refresh}>
          <Icon name="redo" />Refresh
        </button>
      </div>
      {problem && <p className="k-micro" role="alert" style={{ marginTop: 8 }}>{problem}</p>}
      <KreoSetupRow Icon={Icon} />
      <p className="k-micro" style={{ marginTop: 8 }}>
        Wrong server? <button type="button" className="k-linkbtn" onClick={() => saveWs({ guildId: "", invite: "waiting", map: {}, channelsDone: false })}>Choose a different one</button>
      </p>
    </>;
  } else if (invite === "found" && guilds.length) {
    inviteBlock = (
      <div className="k-waitbox">
        <div className="k-wt">
          <span className="k-todo-i"><Icon name="check" size={16} /></span>
          <div><b>{discordInfo.bot?.name || botName} is in {guilds.length === 1 ? "your server" : `${guilds.length} servers`}</b><span>Pick the one for this workspace.</span></div>
        </div>
        <div className="k-srvpick">
          {guilds.map((g) => (
            <label className="k-srvopt" key={g.guildId}>
              <input type="radio" name="srv" value={g.guildId} checked={(picked || guilds[0].guildId) === g.guildId} onChange={() => setPicked(g.guildId)} />
              <span className="k-si">{initials(g.guildName)}</span>
              <div><b>{g.guildName}</b><span>{g.channels.length} channels · checked {fmtTime(g.syncedAt)}</span></div>
            </label>
          ))}
        </div>
        <div className="k-rowbtns">
          <button className="k-btn primary" type="button" onClick={useServer} disabled={busy}>Use this server <Icon name="arrow" /></button>
          <button className="k-btn ghost" type="button" onClick={() => checkInvite()} disabled={busy}><Icon name="redo" />Refresh</button>
          {inviteUrl && <a className="k-btn ghost" href={inviteUrl} target="_blank" rel="noopener noreferrer">Add to another server</a>}
        </div>
      </div>
    );
  } else if (invite === "waiting" || invite === "found") {
    inviteBlock = (
      <div className="k-waitbox">
        <div className="k-wt">
          <span className="k-spinner" aria-hidden="true" />
          <div>
            <b>{busy ? "Checking Discord…" : "Waiting for you to finish in Discord"}</b>
            <span>{problem || "In the Discord tab, pick your server and press Authorize. This page checks every few seconds and updates by itself."}</span>
          </div>
        </div>
        <div className="k-rowbtns">
          <button className="k-btn subtle" type="button" onClick={() => checkInvite()} disabled={busy}><Icon name="redo" />I’ve added it, refresh</button>
          {inviteUrl && <a className="k-btn ghost" href={inviteUrl} target="_blank" rel="noopener noreferrer">Open Discord again</a>}
        </div>
      </div>
    );
  } else {
    inviteBlock = (
      <div className="k-ai-cta" style={{ marginTop: 22 }}>
        <div className="k-ai"><Icon name="server" /></div>
        <div><b>Add it to your server</b><span>Opens Discord in a new tab. You pick a server and approve the permissions, then come back here.</span></div>
        <div className="k-rowbtns">
          <a className="k-btn subtle" href={inviteUrl} target="_blank" rel="noopener noreferrer" aria-disabled={!inviteUrl} onClick={(e) => { if (!inviteUrl) return e.preventDefault(); saveWs({ invite: "waiting" }); }}>Add to Discord <Icon name="external" /></a>
          <button className="k-btn ghost" type="button" onClick={() => saveWs({ invite: "waiting" })}>It’s already in my server</button>
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="k-eyebrow">Step 2 of 4</div>
      <h3>Add your bot to Discord</h3>
      <p className="k-intro">This is how the bot shows up to your creators. Use your brand’s name so posts feel like they come from you.</p>
      <div className="k-botgrid">
        <div className="k-stack">
          <label className="k-field">
            Bot name
            <input className="k-input" type="text" maxLength={32} value={bot.name} placeholder="Glow Lab Bot" onChange={(e) => setBot({ name: e.target.value })} />
            <small>Creators see this name in DMs, posts and replies. Change it any time.</small>
          </label>
          <div className="k-field">
            Profile picture
            <div className="k-upload">
              <div className={"k-pic" + (bot.avatar ? " has" : "")}>{bot.avatar ? <img src={bot.avatar} alt="Bot picture" /> : <Icon name="upload" />}</div>
              <div className="k-btns">
                <div className="k-rowbtns">
                  <label className="k-btn sm" htmlFor="bot-file">{bot.avatar ? "Change picture" : "Upload picture"}</label>
                  {bot.avatar && <button className="k-btn sm ghost" type="button" onClick={() => setBot({ avatar: "" })}>Remove</button>}
                  {!bot.avatar && ws.brand?.logo && <button className="k-btn sm ghost" type="button" onClick={() => setBot({ avatar: ws.brand.logo })}>Use company logo</button>}
                </div>
                <small>Square PNG or JPG. No picture yet? Skip it and add one later.</small>
              </div>
              <input type="file" id="bot-file" accept="image/png,image/jpeg,image/webp" onChange={onFile} />
            </div>
          </div>
        </div>
        <div style={{ minWidth: 0 }}>
          <div className="k-field" style={{ marginBottom: 6 }}>Preview</div>
          <div className="k-dc">
            <div className="k-chan"><Icon name="hash" size={16} />🏆・share-wins</div>
            <div className="k-msg">
              <div className="k-av"><BotAvatar bot={bot} botName={botName} /></div>
              <div style={{ minWidth: 0 }}>
                <div className="k-who">{botName} <small>APP</small> <time>Today at 9:00 AM</time></div>
                <div><span className="k-mention">@lena.tries</span> just made her <b>first sale</b>. Welcome to the club 🎉</div>
                <div className="k-reacts"><span>🔥 6</span><span>🤍 4</span><span>🚀 3</span><span>📈 2</span></div>
              </div>
            </div>
          </div>
        </div>
      </div>
      {inviteBlock}
      <Footer back={() => goStep(1)}>
        <button className="k-btn primary" type="button" disabled={!guild || busy} onClick={next}>Continue <Icon name="arrow" /></button>
      </Footer>
    </>
  );
}
