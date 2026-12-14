import { useMemo } from "react";
import { useApp } from "../context/app.js";
import { db } from "../services/db.js";
import { commMetrics } from "../lib/community.js";
import { useCruva } from "./useCruva.js";

/**
 * Discord members (bots left out) with what onboarding learned about them,
 * the activity the bot has counted, and the community metrics for the range.
 */
export function useCommunity() {
  const { v, gid, members, dms, range, scoring } = useApp();
  return useMemo(() => {
    const threads = Object.fromEntries(dms.map((t) => [t.userId, t]));
    const list = (members?.list || []).filter((m) => !m.bot).map((m) => ({
      ...m, tiktok: threads[m.id]?.tiktok || "", linked: !!threads[m.id]?.tiktok, thread: threads[m.id] || null,
    }));
    const activity = db.list("activity", (d) => d.guild === gid);
    const M = commMetrics({ members: list, activity }, scoring, range.from, range.to);
    const byId = Object.fromEntries(list.map((m) => [m.id, m]));
    return { members: list.filter((m) => !m.left), everyone: list, byId, activity, M, tracking: activity.length > 0, listed: members?.allowed !== false };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [v, gid, range.from, range.to]);
}

/**
 * One row per creator: everyone in the CRM, plus Discord members the CRM doesn't know.
 * A member is linked to a CRM creator by the TikTok handle they gave in onboarding.
 * Numbers the CRM doesn't have for a creator stay null (shown as "—"), never a made-up 0.
 */
export function useCreators() {
  const { shop, range, cfg, conn } = useApp();
  const { members, M } = useCommunity();
  const input = { shop_id: shop?.id, date_from: range.from, date_to: range.to };
  const { data, loading, error } = useCruva("listCreators", input, !!shop);
  // Reacher's list holds the shop's top creators; linked members beyond it are looked up by handle (up to 100).
  const missing = useMemo(() => {
    if (conn?.crm !== "reacher" || !data) return [];
    const known = new Set(data.map((c) => String(c.handle).toLowerCase()));
    return [...new Set(members.map((m) => String(m.tiktok || "").toLowerCase()).filter((h) => h && !known.has(h)))].sort().slice(0, 100);
  }, [conn?.crm, data, members]);
  const found = useCruva("findCreators", { ...input, handles: missing }, !!shop && missing.length > 0).data;
  const byHandle = useMemo(() => Object.fromEntries(members.filter((m) => m.tiktok).map((m) => [m.tiktok, m])), [members]);
  const toRow = useMemo(() => {
    const stats = Object.fromEntries(M.board.map((u) => [u.id, u]));
    return (c, m) => {
      const dmWa = cfg.waDetect !== false ? m?.thread?.wa || "" : "";
      const s = m ? stats[m.id] : null;
      const val = (k) => (c ? c[k] ?? null : 0);
      return {
        key: c ? "c:" + c.handle : "m:" + m.id, handle: c?.handle || m?.tiktok || "", name: c?.name || m?.name || "",
        email: c?.email || "", phone: c?.phone || "", wa: dmWa || c?.whatsapp || "", waSrc: dmWa ? "dm" : c?.whatsapp ? "crm" : "",
        gmv: val("gmv"), sales: val("sales"), videos: val("videos"), views: val("views"), inCrm: !!c,
        units: c ? c.units ?? c.sales ?? null : 0, likes: val("likes"), comments: val("comments"), commission: val("commission"), lives: val("lives"),
        level: c?.level ?? null, followers: c?.followers ?? null, platformGmv: c?.platformGmv ?? null, platformGmvLabel: c?.platformGmvLabel || "",
        avatar: c?.avatar || null, lifetime: c?.lifetime || null,
        member: m || null, msgs: s?.m || 0, activeDays: s?.ad || 0, engaged: (s?.ad || 0) >= 3, joined: m?.joined || "",
      };
    };
  }, [M, cfg.waDetect]);
  const rows = useMemo(() => {
    const list = found?.length ? [...(data || []), ...found] : data || [];
    const out = list.map((c) => toRow(c, byHandle[c.handle] || null));
    const known = new Set(list.map((c) => c.handle));
    members.forEach((m) => { if (!m.tiktok || !known.has(m.tiktok)) out.push(toRow(null, m)); });
    return out;
  }, [data, found, members, byHandle, toRow]);
  /** The row for a CRM creator read a page at a time (Analytics → Creators), linked to their Discord member. */
  const rowOf = useMemo(() => (c) => toRow(c, byHandle[c.handle] || null), [toRow, byHandle]);
  return { rows, loading, error, rowOf };
}
