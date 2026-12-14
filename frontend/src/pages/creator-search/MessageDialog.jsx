/* Message a creator: the routes a message can take and the dialog that sends it. */
import { useState } from "react";
import { useApp } from "../../context/app.js";
import { api } from "../../services/api.js";
import { Dialog, Ico } from "../../components/ui.jsx";
import { useEuka } from "../../components/EukaConnect.jsx";
import { BRAND, brandCopy } from "../../lib/brand.js";
import { creatorName, hideHandles } from "../../lib/identity.js";

/** How a message can reach this creator: [{ key, path, body, icon, label, about }], best first. */
function routesFor(c, server, euka) {
  const srv = server ? <b>{server}</b> : "your server";
  const bot = (id) => ({ key: "discord", path: `/creator-search/discord/${id}/message`, icon: "chat", label: "Your bot on Discord", about: <>{c.name} is in {srv}, so your bot DMs them. Replies show up in Onboarding & DMs.</> });
  const viaKreo = (id, inServer) => ({
    key: "kreo", path: `/creator-search/${id}/message`, icon: inServer ? "chat" : "server", label: inServer ? "Your bot on Discord" : `${BRAND} introduction`,
    about: inServer
      ? <>{c.name} is in {srv}, so this goes from <b>your bot</b>. Replies show up in Onboarding & DMs.</>
      : <>{c.name} isn’t in your server yet, so <b>{BRAND}</b> delivers it, with a button to join {srv}. When they join, your bot sends it again and the chat continues there.</>,
  });
  if (c.source === "discord") return [bot(c.id)];
  if (c.source === "tiktok") {
    const r = [{ key: "tiktok", path: `/creator-search/tiktok/${c.tiktok}/message`, body: { name: c.name, avatar: c.avatar, level: c.level }, icon: "send", label: euka?.on ? "TikTok Shop DM (Euka)" : "TikTok Shop DM",
      about: euka?.on
        ? <>Sent to <b>{creatorName(c)}</b> as a TikTok Shop DM from <b>{euka.conn.brandName}</b>, through your Euka inbox. Their reply shows up in Outreach (and in Euka).</>
        : <>Sent from your TikTok Shop through Cruva, to <b>{creatorName(c)}</b>. Their reply arrives in your TikTok Shop / Cruva inbox. Connect Euka in Settings → CRM to send through Euka instead.</> }];
    if (c.memberId) r.push(bot(c.memberId));
    else if (c.kreoId) r.push(viaKreo(c.kreoId, false));
    return r;
  }
  return [viaKreo(c.id, c.inServer)];
}

function MessageDialog({ c, onClose, onSent }) {
  const { user, guild } = useApp();
  const euka = useEuka();
  const routes = routesFor(c, guild?.guildName, euka);
  const [via, setVia] = useState(routes[0].key);
  const route = routes.find((r) => r.key === via) || routes[0];
  const first = (c.name || "").split(" ")[0];
  const [text, setText] = useState(`Hi ${first}! 👋 We're ${user.brand} and we love your ${c.niche ? c.niche.toLowerCase() + " " : ""}content. We'd love to send you a free sample and work on a TikTok Shop collab together. Interested?`);
  const [busy, setBusy] = useState(false);
  const [out, setOut] = useState(null);
  const send = async () => {
    setBusy(true);
    try {
      const r = await api("POST", route.path, { ...(route.body || {}), text });
      setOut(r);
      onSent?.();
    } catch (e) {
      setOut({ ok: false, result: e.message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog title={`Message ${c.name}`} onClose={onClose} actions={out?.ok
      ? <button className="btn primary" type="button" onClick={onClose}>Done</button>
      : <><button className="btn ghost" type="button" onClick={onClose}>Cancel</button><button className="btn primary" type="button" disabled={busy || text.trim().length < 10} onClick={send}><Ico name="send" />{busy ? "Sending…" : "Send"}</button></>}>
      {routes.length > 1 && !out?.ok && (
        <div className="cs-vias" role="radiogroup" aria-label="Send as">
          {routes.map((r) => <button key={r.key} type="button" role="radio" aria-checked={via === r.key} className={via === r.key ? "on" : ""} onClick={() => setVia(r.key)}><Ico name={r.icon} />{r.label}</button>)}
        </div>
      )}
      <div className="cs-route"><Ico name={route.icon} /><span>{route.about}</span></div>
      {!out?.ok && (
        <label className="field">Your message
          <textarea className="input" rows={6} maxLength={1500} value={text} onChange={(e) => setText(e.target.value)} />
          <small>Be specific: what you’d like them to make, and what they get (free sample, commission, a flat fee). One message every few days per creator.</small>
        </label>
      )}
      {out && <p className={"kb-result " + (out.ok ? "ok" : "bad")} role="status"><Ico name={out.ok ? "check" : "x"} />{hideHandles(brandCopy(out.result), { [c.tiktok || ""]: creatorName(c) })}</p>}
    </Dialog>
  );
}

export default MessageDialog;
