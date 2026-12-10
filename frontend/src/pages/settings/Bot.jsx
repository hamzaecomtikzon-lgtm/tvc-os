// Settings → Bot & server tab: own bot, bot identity, Discord server checks, community builder.
import { useEffect, useState } from "react";
import { useApp } from "../../context/app.js";
import { AUTOS } from "../../lib/constants.js";
import { baseName, readAvatar } from "../../lib/setup.js";
import { ago } from "../../lib/format.js";
import { BotAvatar, Ico } from "../../components/ui.jsx";
import CommunityBuilder from "../../components/CommunityBuilder.jsx";
import { KreoCard } from "../../components/KreoConnect.jsx";
import { OwnBotCard } from "../../components/OwnBot.jsx";

export function Bot() {
  const { ws, guild, cfg, autos, botName, botAvatar, channels, members, conn, discordInfo, saveWs, saveCfg, saveAutos, requestWait, checkDiscord, toast, user, isAdmin } = useApp();
  // The name shown is the connected bot’s real one (from Discord); it follows renames made anywhere.
  const [name, setName] = useState(botName);
  useEffect(() => setName(botName), [botName]);
  const [busy, setBusy] = useState("");
  const [building, setBuilding] = useState(false);

  /** Change the connected bot on Discord first; the app keeps a copy only of what Discord confirmed. */
  const apply = async (patch) => {
    setBusy("save");
    const r = await requestWait("profile", { name: name.trim() || botName, avatar: patch.avatar || "", removeAvatar: !!patch.removeAvatar });
    if (!r?.ok) { setBusy(""); return toast(r?.error || "Couldn’t save the bot identity."); }
    const real = r.result.bot;
    // Older screens and the setup wizard read these copies: kept in step with Discord.
    if (real && (await saveWs({ bot: { name: real.name, avatar: real.avatar || "" } }))) await saveCfg({ ...cfg, botName: real.name }, { sync: false });
    setBusy("");
    toast(r.result.warning || `Saved on Discord: your bot is now ${real?.name || name}.`);
  };
  const sync = async () => {
    setBusy("sync");
    const [r] = await Promise.all([requestWait("sync", {}), checkDiscord()]);
    setBusy("");
    toast(r.ok ? `Synced ${channels.length} channels from ${guild?.guildName || "Discord"}` : r.error);
  };
  const onCreate = async (todo) => {
    const r = await requestWait("create_channels", { channels: todo });
    setBuilding(false);
    if (!r.ok) return toast(r.error);
    await saveWs({ newChannels: [...(ws.newChannels || []), ...r.result.created] });
    // Point automations that have no channel yet at the channel the template made for them (any name, AI layouts included).
    // Channels someone already picked are left alone.
    const all = r.result.guild?.channels || [];
    const made = (key) => { const want = todo.find((x) => x.auto === key); return want ? all.find((c) => baseName(c.name) === baseName(want.name))?.id : null; };
    const nextAutos = { ...autos };
    let wired = 0;
    for (const a of AUTOS) {
      const id = !autos[a.key]?.channel && made(a.key);
      if (id) { nextAutos[a.key] = { ...autos[a.key], channel: id }; wired++; }
    }
    const modId = !cfg.modChannel && made("mod");
    const nextCfg = modId ? { ...cfg, modChannel: modId } : cfg;
    if (modId) wired++;
    if (wired && (!modId || (await saveCfg(nextCfg, { sync: false })))) await saveAutos(nextAutos, nextCfg);
    const n = r.result.created.length;
    toast(!n ? "Those channels already exist. Nothing was created."
      : `${n} channels created in ${guild.guildName}.${wired ? ` ${wired} automation${wired === 1 ? " now posts" : "s now post"} in ${wired === 1 ? "its" : "their"} new channel.` : " Point automations at them in Channels."}`);
  };
  const g = conn.gateway;
  const checks = [
    [discordInfo.configured, "Your Discord bot", discordInfo.configured ? discordInfo.bot?.name : discordInfo.error || "Connect your Discord bot above"],
    [g.connected, "Listening to Discord live", g.connected ? "Joins, DMs, messages and reactions arrive as they happen" : g.error || "Not connected yet. Press Check again on the Discord bot card."],
    [g.members, "Server Members Intent", g.members ? "The bot sees who joins, so it can welcome them" : "Off. Turn it on in the Developer Portal → your app → Bot, then press Check again."],
    [g.content, "Message Content Intent", g.content ? "The chat manager can read messages" : "Off. Only needed for the general chat manager to read messages that don’t @mention it."],
    [guild?.canManageChannels, "Manage channels", guild?.canManageChannels ? "The community builder can create channels" : "The bot’s role can’t create channels in this server"],
    [conn.ai, "AI key for the chat manager", conn.ai ? "Connected" : "Optional. Add ANTHROPIC_API_KEY to backend/.env to switch on chat replies."],
  ];
  return (
    <>
      <OwnBotCard />
      <section className="card2">
        <div className="h"><h3>Bot identity</h3><p>Your bot’s Discord name and picture: what creators see in DMs and on every post.</p></div>
        <div style={{ display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap" }}>
          <div className="bav" style={{ width: 64, height: 64, fontSize: 24 }}><BotAvatar /></div>
          <label className={"btn sm" + (isAdmin && discordInfo.own ? "" : " disabled")} htmlFor="st-file"><Ico name="upload" />{botAvatar ? "Change picture" : "Upload picture"}</label>
          <input type="file" id="st-file" accept="image/*" hidden disabled={!isAdmin || !discordInfo.own} onChange={async (e) => { const f = e.target.files[0]; e.target.value = ""; if (f) apply({ avatar: await readAvatar(f) }); }} />
          {botAvatar && <button className="btn sm ghost" type="button" disabled={!isAdmin || !discordInfo.own || !!busy} onClick={() => apply({ removeAvatar: true })}>Remove</button>}
        </div>
        <label className="field">Bot name<input className="input" value={name} maxLength={32} disabled={!isAdmin} onChange={(e) => setName(e.target.value)} /><small>{discordInfo.own ? "Save applies this name and picture to your bot’s real Discord profile, so creators see them in DMs, posts and replies. Only your bot changes." : "Connect your Discord bot above first; the name and picture are applied to it then."}</small></label>
        <div><button className="btn primary" type="button" disabled={!isAdmin || !!busy || !discordInfo.own} onClick={() => apply({})}>{busy === "save" ? "Saving…" : "Save bot identity"}</button></div>
      </section>
      <section className="card2">
        <div className="h"><h3>Discord server</h3><div className="r"><button className="btn sm" type="button" disabled={!isAdmin || !!busy} onClick={sync}><Ico name="redo" />{busy === "sync" ? "Refreshing…" : "Refresh"}</button></div></div>
        <div className="dl">
          <div><span className="k">Server</span><span className="v">{guild?.guildName || "None"}</span>{guild && <span className="pill good">Connected</span>}</div>
          <div><span className="k">Channels</span><span className="v">{channels.length} text channels, {channels.filter((c) => c.canPost !== false).length} the bot can post in</span><span /></div>
          <div><span className="k">Members</span><span className="v">{members?.allowed === false ? "Can’t be listed (Server Members Intent is off)" : `${(members?.list || []).filter((m) => !m.bot && !m.left).length} people`}</span><span /></div>
          <div><span className="k">Last synced</span><span className="v">{ago(guild?.syncedAt)}</span><span /></div>
        </div>
        <div style={{ display: "grid", gap: 8 }}>
          {checks.map(([ok, label, detail]) => (
            <div key={label} style={{ display: "flex", gap: 10, alignItems: "flex-start", fontSize: "var(--text-small)" }}>
              <span className={"pill " + (ok ? "good" : "line")} style={{ flex: "none" }}>{ok ? <Ico name="check" /> : <Ico name="x" />}{ok ? "On" : "Off"}</span>
              <div><b style={{ color: "var(--color-heading)", fontWeight: 500 }}>{label}</b><div className="muted" style={{ fontSize: "var(--text-micro)" }}>{detail}</div></div>
            </div>
          ))}
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {discordInfo.inviteUrl && <a className="btn" href={discordInfo.inviteUrl} target="_blank" rel="noopener noreferrer"><Ico name="external" />Re-invite or update permissions</a>}
          <a className="btn" href="https://discord.com/developers/applications" target="_blank" rel="noopener noreferrer"><Ico name="external" />Developer Portal</a>
          {guild && <button className="btn" type="button" disabled={!isAdmin} onClick={() => setBuilding(true)}><Ico name="blocks" />Open AI Community Builder</button>}
        </div>
      </section>
      <KreoCard isAdmin={isAdmin} Ico={Ico} />
      {building && <div className="site"><CommunityBuilder guild={guild} brand={user.brand} onCreate={onCreate} onClose={() => setBuilding(false)} /></div>}
    </>
  );
}
