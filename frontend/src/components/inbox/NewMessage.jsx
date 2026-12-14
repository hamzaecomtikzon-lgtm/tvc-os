/* The New message dialog: start a conversation on Discord, KREO or TikTok. */
import { useEffect, useState } from "react";
import { useApp } from "../../context/app.js";
import { api } from "../../services/api.js";
import { useCommunity } from "../../hooks/useCommunity.js";
import { initials } from "../../lib/format.js";
import { Dialog, Ico } from "../ui.jsx";
import { CHANNELS, ORDER, clean, ChannelBadge } from "./shared.jsx";
import { BRAND } from "../../lib/brand.js";
import { creatorName, hideHandles } from "../../lib/identity.js";

/** Start a conversation: pick the channel, the person, write, send. */
function NewMessage({ people, tiktokOff, ownBot, onClose, onSent }) {
  const { toast, go } = useApp();
  const { members } = useCommunity();
  const [ch, setCh] = useState("discord");
  const [find, setFind] = useState("");
  const [to, setTo] = useState(null); // { id, name, sub }
  const [handle, setHandle] = useState("");
  const [kreoHits, setKreoHits] = useState(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const f = find.trim().toLowerCase();

  useEffect(() => {
    if (ch !== "kreo") return undefined;
    let live = true;
    const tm = setTimeout(() => {
      api("GET", "/creator-search?samples=0" + (f ? "&text=" + encodeURIComponent(f) : "")).then((r) => live && setKreoHits(r.creators || r.results || []), () => live && setKreoHits([]));
    }, 250);
    return () => { live = false; clearTimeout(tm); };
  }, [ch, f]);
  useEffect(() => { setTo(null); setErr(""); setFind(""); }, [ch]);

  const options = ch === "discord"
    ? members.filter((m) => !m.left && !m.bot && (!f || [m.name, m.user, m.tiktok].join(" ").toLowerCase().includes(f))).slice(0, 40).map((m) => ({ id: m.id, name: creatorName(m, "Discord member"), sub: m.tiktok ? "On Discord · TikTok linked" : "On Discord" }))
    : ch === "kreo" ? (kreoHits || []).filter((c) => !c.sample).slice(0, 40).map((c) => ({ id: c.id, name: creatorName(c), sub: [c.tiktok && "TikTok linked", c.niche, c.inServer ? "in your server" : "not in your server yet"].filter(Boolean).join(" · "), off: !c.inServer }))
      : [];
  const h = clean(handle);
  const botOff = ch !== "tiktok" && ownBot.ready && !ownBot.on;
  const ready = text.trim().length >= 10 && (ch === "tiktok" ? /^[a-z0-9._]{2,30}$/.test(h) && !tiktokOff : !!to && !botOff);

  const send = async () => {
    setBusy(true);
    setErr("");
    try {
      // Discord and KREO creators get a Discord DM from the brand's own bot; TikTok goes through Euka or Cruva.
      const path = ch === "tiktok" ? `/creator-search/tiktok/${h}/message` : `/inbox/discord/${to.id}/message`;
      const r = await api("POST", path, ch === "tiktok" ? { text: text.trim(), name: "@" + h } : { text: text.trim() });
      if (!r.ok) throw new Error(r.result);
      toast(hideHandles(r.result) || "Sent");
      const id = ch === "tiktok" ? "tt-" + h : to.id;
      const p = people.find((x) => x.key === id || Object.values(x.convs).some((c) => c.id === id));
      onSent(p?.key || id, ch === "tiktok" ? "tiktok" : "discord");
    } catch (e) {
      setErr(e.message || "Couldn’t send.");
    }
    setBusy(false);
  };

  return (
    <Dialog title="New message" onClose={onClose} actions={<>
      <button className="btn ghost" type="button" onClick={onClose}>Cancel</button>
      <button className="btn primary" type="button" disabled={!ready || busy} onClick={send}><Ico name="send" />{busy ? "Sending…" : "Send"}</button>
    </>}>
      <div className="ux-nm">
        <div className="ux-seg" role="tablist" aria-label="Channel">
          {ORDER.map((k) => <button key={k} type="button" role="tab" aria-selected={ch === k} className={ch === k ? "on" : ""} onClick={() => setCh(k)}><ChannelBadge ch={k} size="sm" />{CHANNELS[k].name}</button>)}
        </div>
        <p className="muted ux-micro">{botOff ? <>{ownBot.msg} <button className="btn sm" type="button" onClick={() => { onClose(); go("workspace", { set: "bot" }); }}>Open Bot &amp; server</button></> : ch === "discord" ? `From ${ownBot.name} to someone in your Discord server.` : ch === "kreo" ? `To a ${BRAND} creator who’s in your Discord server, as a DM from ${ownBot.name}. Discord only lets your bot DM people who share a server with it.` : tiktokOff ? `${BRAND} has no TikTok API of its own. Connect Euka or Cruva in Settings → CRM & data to send TikTok Shop DMs.` : "A TikTok Shop DM from your shop, through Euka (replies show up here) or Cruva."}</p>
        {ch === "tiktok" ? (
          <label className="field">TikTok handle<input className="input" placeholder="@creator" value={handle} disabled={tiktokOff} onChange={(e) => setHandle(e.target.value)} /></label>
        ) : to ? (
          <div className="ux-to"><span className="ux-av">{initials(to.name)}</span><div><b>{to.name}</b><span>{to.sub}</span></div><button className="btn sm ghost" type="button" onClick={() => setTo(null)}>Change</button></div>
        ) : (
          <>
            <label className="field">To<input className="input" autoFocus placeholder={ch === "discord" ? `Search ${members.length} members` : `Search ${BRAND} creators`} value={find} onChange={(e) => setFind(e.target.value)} /></label>
            <div className="ux-pick" role="listbox" aria-label="People">
              {options.map((o) => <button key={o.id} type="button" role="option" aria-selected="false" disabled={o.off || botOff} onClick={() => setTo(o)}><span className="ux-av">{initials(o.name)}</span><span><b>{o.name}</b><small>{o.sub}</small></span></button>)}
              {!options.length && <span className="muted ux-micro" style={{ padding: 8 }}>{ch === "kreo" && kreoHits === null ? "Searching…" : "No one matches."}</span>}
            </div>
          </>
        )}
        <label className="field">Message<textarea className="input" rows={5} maxLength={1500} placeholder="Write your message (at least 10 characters)…" value={text} disabled={ch === "tiktok" && tiktokOff} onChange={(e) => setText(e.target.value)} /></label>
        {err && <p className="err" role="alert">{err}</p>}
      </div>
    </Dialog>
  );
}

export default NewMessage;
