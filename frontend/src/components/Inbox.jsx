/*
 * Onboarding & DMs → Inbox: every creator conversation in one place, split into three channels:
 *   Discord  DMs with the brand's bot (welcome DM, onboarding answers, replies)      dms/<discordId>
 *   KREO     creators the brand reached through KREO (not in the brand's server yet)  outreach/<creatorId>, via "kreo"
 *   TikTok   TikTok Shop DMs, sent through Euka (send + replies) or Cruva (send only) outreach/tt-<handle>
 * One row per person: someone who answered on TikTok and later joined the server is one creator with two
 * channels. Left: folders. Middle: conversations. Then the thread with a Reply / Note box, and the creator's
 * details (sales from the CRM, videos, samples, contact, onboarding). Stars and notes: inbox/<personKey>.
 * Every Discord message sent from here goes out from the brand's OWN bot (Settings → Bot & server), never the
 * KREO bot or the shared bot (/api/inbox/discord/<id>/message enforces it). KREO conversations are history:
 * once the creator joins the brand's server, the reply goes from the brand's bot.
 */
import { useEffect, useState } from "react";
import { useApp } from "../context/app.js";
import { api } from "../services/api.js";
import { useEuka } from "./EukaConnect.jsx";
import { ago, initials } from "../lib/format.js";
import { Empty, Ico } from "./ui.jsx";
import { CHANNELS, ORDER, clean, count, ChannelBadge } from "./inbox/shared.jsx";
import { useWide, useInbox, useOwnBotInfo } from "./inbox/hooks.js";
import Thread from "./inbox/Thread.jsx";
import Details from "./inbox/Details.jsx";
import NewMessage from "./inbox/NewMessage.jsx";
import { BRAND } from "../lib/brand.js";
import { creatorName } from "../lib/identity.js";

export { CHANNELS, ChannelBadge, unreadOutreach } from "./inbox/shared.jsx";

export default function Inbox() {
  const app = useApp();
  const { view, setView, botName, request, canEdit, conn } = app;
  const people = useInbox(botName);
  const euka = useEuka();
  const folder = view.box || "all";
  const [tab, setTab] = useState("all");
  const [q, setQ] = useState("");
  const [oldest, setOldest] = useState(false);
  const [compose, setCompose] = useState(false);
  const wide = useWide();
  const ownBot = useOwnBotInfo();

  const inFolder = (p) => folder === "all" || (folder === "starred" ? p.starred : !!p.convs[folder]);
  const unreadIn = (f) => people.filter((p) => (f === "all" ? p.unread : f === "starred" ? p.starred && p.unread : p.convs[f]?.unread)).length;
  const ql = clean(q);
  const list = people
    .filter(inFolder)
    .filter((p) => tab === "all" || (tab === "unread" ? p.unread : p.needs) || p.key === view.dm)
    .filter((p) => !ql || [p.name, p.user, p.tiktok].join(" ").toLowerCase().includes(ql) || Object.values(p.convs).some((c) => c.msgs.some((m) => m.text?.toLowerCase().includes(ql))))
    .sort((a, b) => (oldest ? 1 : -1) * String(a.updatedAt).localeCompare(String(b.updatedAt)));
  // Wide screens open the newest conversation; on a phone the list comes first.
  const cur = people.find((p) => p.key === view.dm) || (view.dm || !wide ? null : list[0]) || null;
  const ch = (cur && (view.ch && CHANNELS[view.ch] ? view.ch : folder in CHANNELS && cur.convs[folder] ? folder : cur.latest.ch)) || "discord";
  const conv = cur?.convs[ch] || null;

  // Opening a conversation marks it read.
  const readId = conv?.unread ? conv.ch + ":" + conv.id : null;
  useEffect(() => {
    if (!readId || !canEdit) return;
    const [c, id] = [readId.slice(0, readId.indexOf(":")), readId.slice(readId.indexOf(":") + 1)];
    if (c === "discord") request("dm_read", { userId: id });
    else api("POST", "/inbox/read", { id }).catch(() => {});
  }, [readId, request, canEdit]);

  const open = (p) => setView({ dm: p.key, ch: null });
  const tiktokOff = !euka.on && conn.crm !== "cruva";

  return (
    <div className={"ux" + (cur ? " has-open" : "")}>
      <nav className="ux-rail" aria-label="Inboxes">
        <button className="btn primary ux-new" type="button" disabled={!canEdit} onClick={() => setCompose(true)}><Ico name="send" />New message</button>
        {[["all", "All inboxes", <Ico key="i" name="inbox" />], ...ORDER.map((k) => [k, CHANNELS[k].name, <ChannelBadge key="b" ch={k} />])].map(([k, l, icon]) => (
          <button key={k} type="button" className={"ux-fold" + (folder === k ? " on" : "")} onClick={() => setView({ box: k, dm: null, ch: null })}>
            {icon}<span>{l}</span>{unreadIn(k) > 0 && <small>{count(unreadIn(k))}</small>}
          </button>
        ))}
        <hr />
        <button type="button" className={"ux-fold" + (folder === "starred" ? " on" : "")} onClick={() => setView({ box: "starred", dm: null, ch: null })}>
          <span className="ux-star on" aria-hidden="true">★</span><span>Starred</span>{people.filter((p) => p.starred).length > 0 && <small className="n">{people.filter((p) => p.starred).length}</small>}
        </button>
        {tiktokOff && <p className="ux-railnote">TikTok Shop DMs go through Euka (send and read replies) or Cruva (send only). {BRAND} has no TikTok API of its own. Connect one in Settings → CRM &amp; data.</p>}
      </nav>

      <div className="ux-list">
        <div className="ux-lh">
          <b>{folder === "all" ? "All inboxes" : folder === "starred" ? "Starred" : CHANNELS[folder].name}</b>
          <button className="iconbtn" type="button" aria-label={oldest ? "Newest first" : "Oldest first"} title={oldest ? "Oldest first" : "Newest first"} onClick={() => setOldest(!oldest)}><Ico name="arrow" className={"ico" + (oldest ? "" : " flip")} /></button>
        </div>
        <div className="ux-search"><Ico name="search" /><input className="input" placeholder="Search name, @handle or message" aria-label="Search conversations" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <div className="ux-tabs" role="tablist">
          {[["all", "All"], ["needs", "Need reply"], ["unread", "Unread"]].map(([k, l]) => {
            const n = people.filter(inFolder).filter((p) => (k === "all" ? false : k === "unread" ? p.unread : p.needs)).length;
            return <button key={k} role="tab" aria-selected={tab === k} type="button" className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{l}{n > 0 && <small>{count(n)}</small>}</button>;
          })}
        </div>
        <div className="ux-convs">
          {list.map((p) => {
            const c = folder in CHANNELS ? p.convs[folder] : p.latest;
            const last = c.msgs.at(-1);
            return (
              <button key={p.key} type="button" className={"ux-conv" + (cur?.key === p.key ? " on" : "") + (p.unread ? " unread" : "")} onClick={() => open(p)}>
                <span className="ux-av">{p.avatar ? <img src={p.avatar} alt="" /> : initials(creatorName(p))}{p.unread && <i />}</span>
                <span className="ux-cm">
                  <span className="ux-r1"><b>{creatorName(p)}</b><small>{ago(p.updatedAt)}</small></span>
                  <span className="ux-r2"><span className="pv">{last ? (last.me ? "You: " : "") + last.text : c.error || "No messages yet"}</span>
                    <span className="ux-chs">{ORDER.filter((k) => p.convs[k]).map((k) => <ChannelBadge key={k} ch={k} size="sm" />)}</span></span>
                </span>
              </button>
            );
          })}
          {!list.length && <Empty title={people.length ? "No conversations match" : "No conversations yet"}>{people.length ? "Try another folder or filter." : `Welcome DMs, ${BRAND} introductions and TikTok Shop DMs all land here. Press New message to start one.`}</Empty>}
        </div>
      </div>

      {cur ? <Thread key={cur.key} p={cur} ch={ch} conv={conv} onChannel={(c) => setView({ ch: c })} onBack={() => setView({ dm: null, ch: null })} tiktokOff={tiktokOff} ownBot={ownBot} />
        : <div className="ux-none"><span className="ux-none-i"><Ico name="chat" /></span><b>Select a conversation</b><span>Pick someone on the left, or start a new message.</span></div>}
      {cur && <Details p={cur} />}
      {compose && <NewMessage people={people} tiktokOff={tiktokOff} ownBot={ownBot} onClose={() => setCompose(false)} onSent={(key, c) => { setCompose(false); setView({ dm: key, ch: c, box: "all" }); }} />}
    </div>
  );
}
