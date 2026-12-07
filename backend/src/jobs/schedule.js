/* ---------- schedule: runs each automation at its day and time, in the workspace's time zone ---------- */
import { store } from "../store.js";
import { inWorkspace } from "../discord.js";
import { botReady } from "../brandBots.js";
import { crmFor, crmSource, shopFor } from "../crm.js";
import { addDays, todayUTC, ymd } from "../dates.js";
import * as audit from "../audit.js";
import { autosOf, cfgOf, tellMods, workspace } from "./shared.js";
import { startJob } from "./run.js";
import { postDue } from "./approve.js";

const SCHEDULED = { viral_hooks: true, winning_content: true, leaderboard: true, wins: "daily", tiers: "daily", samples: "daily" };
const NO_CHANNEL_OK = new Set(["tiers", "samples"]); // tiers can change roles without announcing anything
const clocks = new Map();
function clockIn(zone) {
  if (!clocks.has(zone)) {
    try {
      clocks.set(zone, new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit" }));
    } catch {
      return clockIn("America/New_York");
    }
  }
  const p = Object.fromEntries(clocks.get(zone).formatToParts(new Date()).map((x) => [x.type, x.value]));
  return { today: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}`, weekday: p.weekday };
}

async function weeklySummary(ns, gid) {
  const shop = await shopFor(ns, workspace(ns).shopId);
  const to = ymd(addDays(todayUTC(), -1)), from = ymd(addDays(todayUTC(), -7));
  let gmv = null;
  try {
    if (shop) gmv = (await crmFor(ns).getShopStats({ shop_id: shop.id, date_from: from, date_to: to, stats: ["total_gmv"] })).total_gmv?.v ?? null;
  } catch (e) {
    console.error("[weekly summary] CRM", e.message);
  }
  const days = store.list(ns, "activity", (d) => d.guild === gid && d.date >= from && d.date <= to);
  const msgs = days.reduce((n, d) => n + Object.values(d.users || {}).reduce((a, u) => a + (u.m || 0), 0), 0);
  const joined = (store.get(ns, "members/" + gid)?.list || []).filter((m) => m.joined >= from && m.joined <= to && !m.bot).length;
  const posted = store.list(ns, "drafts", (d) => d.guild === gid && d.status === "posted" && (d.postedAt || "") >= from).length;
  const sym = shop?.region === "uk" ? "£" : "$";
  const gmvLine = gmv == null ? "unavailable" : sym + Math.round(gmv).toLocaleString("en-US") + (crmSource(ns) === "sample" ? " (sample CRM data)" : "");
  await tellMods(ns, gid, `📊 **Last week in numbers** (${from} to ${to})\n• GMV: ${gmvLine}\n• New members: ${joined}\n• Messages counted: ${msgs}\n• Posts the bot published: ${posted}`);
}

async function tick() {
  for (const { ns, ws } of store.workspaces()) {
    // Paused while the workspace has no working bot: due posts wait instead of failing, and nothing goes out from another bot.
    if (!ws.done || !ws.guildId || !botReady(ns)) continue;
    // One workspace's failure never stops the others.
    await inWorkspace(ns, () => tickOne(ns, ws)).catch((e) => console.error(`[schedule ${ns}]`, e.message));
  }
}

/** One workspace's due posts and summaries, sent as its own bot. */
async function tickOne(ns, ws) {
  {
    const gid = ws.guildId;
    const cfg = cfgOf(ns, gid);
    const { today, time, weekday } = clockIn(cfg.timezone || "America/New_York");
    const ran = store.get(ns, "schedule/" + gid) || {};
    const claim = (key) => {
      if (ran[key] === today) return false;
      ran[key] = today;
      store.set(ns, "schedule/" + gid, ran);
      return true;
    };
    const run = async (payload, approve) => {
      const built = await startJob(ns, "draft", { ...payload, source: "schedule" }, audit.SCHEDULE).done;
      if (built.status === "done" && built.result.draftId && !approve) await startJob(ns, "post", { draftId: built.result.draftId, by: "Schedule" }, audit.SCHEDULE).done;
    };
    await postDue(ns, gid).catch((e) => console.error("[schedule] spaced posts", e));
    const items = autosOf(ns, gid);
    for (const [key, kind] of Object.entries(SCHEDULED)) {
      const s = items[key];
      if (!s?.enabled || (!s.channel && !NO_CHANNEL_OK.has(key)) || s.time !== time) continue;
      if (kind !== "daily" && !(s.days || []).includes(weekday)) continue;
      if (claim(key)) await run({ automation: key }, s.mode !== "auto");
    }
    for (const c of store.list(ns, "custom", (x) => x.guild === gid && x.on)) {
      if (c.time !== time || !(c.days || []).includes(weekday) || !c.channel) continue;
      if (claim("custom:" + c.id)) await run({ custom: c.id }, c.approval !== false);
    }
    if (cfg.digest && weekday === "Mon" && time === "09:00" && claim("digest")) await weeklySummary(ns, gid);
  }
}

export function startScheduler() {
  setInterval(() => tick().catch((e) => console.error("[schedule]", e)), 20_000).unref();
  setInterval(() => import("../bot.js").then((b) => b.sendReminders()).catch((e) => console.error("[reminders]", e)), 10 * 60_000).unref();
}
