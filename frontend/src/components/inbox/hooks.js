/* Inbox hooks: screen width, the conversations grouped by person, and the brand's own bot. */
import { useEffect, useMemo, useState } from "react";
import { useApp } from "../../context/app.js";
import { db, useDb } from "../../services/db.js";
import { api } from "../../services/api.js";
import { NO_BOT } from "../OwnBot.jsx";
import { clean } from "./shared.jsx";

/** True on screens wide enough to show the list and the thread side by side. */
function useWide() {
  const q = "(min-width: 761px)";
  const [wide, setWide] = useState(() => typeof matchMedia === "undefined" || matchMedia(q).matches);
  useEffect(() => {
    const m = matchMedia(q);
    const on = () => setWide(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return wide;
}

/** Turn the stored documents into channel conversations and group them by person. */
function useInbox(botName) {
  const { dms } = useApp();
  const v = useDb();
  return useMemo(() => {
    const outreach = db.list("outreach");
    const conv = [];
    for (const t of dms) {
      const msgs = (t.msgs || []).map((m) => ({ me: m.from === "bot", text: m.text, at: m.at, by: m.from === "bot" ? (m.by === "team" ? "your team" : botName) : null }));
      const last = msgs.at(-1);
      conv.push({ ch: "discord", id: t.userId, name: t.name, user: t.user, tiktok: clean(t.tiktok), msgs, raw: t, updatedAt: t.updatedAt || last?.at || t.startedAt,
        unread: !!t.unread, needs: t.status === "needs" || (!!last && !last.me && t.status !== "progress"), error: !msgs.length ? t.error || "The welcome DM wasn’t delivered" : null });
    }
    for (const o of outreach) {
      const tt = o.id.startsWith("tt-");
      if (!tt && o.via !== "kreo") continue; // brand-bot outreach is already in the Discord thread
      const mine = tt ? "you" : "kreo_you", theirs = tt ? "tiktok" : "kreo";
      const msgs = [
        ...(o.text ? [{ me: true, text: o.text, at: o.at || o.createdAt, by: o.by, failed: o.status === "failed" }] : []),
        ...(o.replies || []).filter((r) => r.to === mine || r.to === theirs).map((r) => ({ me: r.to === mine, text: r.text, at: r.at, by: r.by })),
      ].sort((a, b) => String(a.at).localeCompare(String(b.at)));
      const lastIn = msgs.filter((m) => !m.me).at(-1);
      conv.push({ ch: tt ? "tiktok" : "kreo", id: o.id, name: o.name || (tt ? "@" + o.tiktok : "Creator"), tiktok: clean(o.tiktok), avatar: o.avatar, msgs, raw: o,
        updatedAt: o.updatedAt || o.at, unread: !!lastIn && (!o.readAt || lastIn.at > o.readAt), needs: !!msgs.length && !msgs.at(-1).me, error: o.status === "failed" ? o.error : null });
    }
    // One person per Discord id (Discord and KREO share it); a TikTok thread joins whoever has that handle.
    const people = new Map();
    const byHandle = new Map();
    for (const c of conv) if (c.ch !== "tiktok" && c.tiktok) byHandle.set(c.tiktok, c.id);
    for (const c of conv) {
      const key = c.ch === "tiktok" ? byHandle.get(c.tiktok) || c.id : c.id;
      const p = people.get(key) || { key, convs: {}, name: c.name, tiktok: "", avatar: null, user: "" };
      p.convs[c.ch] = c;
      p.name = (p.convs.discord || p.convs.kreo || c).name; // the Discord name over a bare @handle
      p.tiktok ||= c.tiktok;
      p.avatar ||= c.avatar || null;
      p.user ||= c.user || "";
      people.set(key, p);
    }
    for (const p of people.values()) {
      const cs = Object.values(p.convs);
      p.latest = cs.reduce((a, b) => (String(b.updatedAt) > String(a.updatedAt) ? b : a));
      p.updatedAt = p.latest.updatedAt;
      p.unread = cs.some((c) => c.unread);
      p.needs = cs.some((c) => c.needs);
      const meta = db.get("inbox/" + p.key);
      p.starred = !!meta?.starred;
      p.notes = meta?.notes || [];
    }
    return [...people.values()];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dms, v, botName]);
}

/**
 * The bot the inbox sends Discord messages from: the workspace's own connected bot, never another one.
 * { ready, on, name, msg }: msg says why sending is off (no bot connected, or its actual token problem).
 */
function useOwnBotInfo() {
  const [info, setInfo] = useState(null);
  useEffect(() => {
    let live = true;
    api("GET", "/bot").then((r) => live && setInfo(r), () => live && setInfo({ own: false }));
    return () => { live = false; };
  }, []);
  const on = !!(info?.own && info.bot && info.status === "connected");
  return { ready: !!info, on, name: (info?.own && info.bot?.name) || "your bot", msg: on ? "" : info?.own ? info.error || NO_BOT : NO_BOT };
}

export { useWide, useInbox, useOwnBotInfo };
