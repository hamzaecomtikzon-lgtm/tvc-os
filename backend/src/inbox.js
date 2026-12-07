/*
 * The brand's inbox (Onboarding & DMs → Inbox): Discord, KREO and TikTok Shop conversations in one place.
 * The browser builds it from documents it already has:
 *   dms/<discordId>       Discord DMs with the brand's bot
 *   outreach/<creatorId>  creators the brand reached through KREO (via: "kreo"): history only
 *   outreach/tt-<handle>  TikTok Shop DMs, sent through Euka or Cruva (answered with /api/creator-search/tiktok/<h>/reply)
 *   inbox/<personKey>     the team's star and internal notes on a person (written by the browser)
 *
 * Every Discord message sent from the inbox goes out from the workspace's OWN bot (connected with its token
 * in Settings → Bot & server). Never from the KREO bot or any shared bot: without its own working bot, the
 * workspace can read the inbox but not send. Discord only lets a bot DM people who share a server with it, so
 * a creator reached through KREO can be answered once they've joined the brand's server.
 *
 *   POST /api/inbox/discord/<discordId>/message  { text } → reply on their thread, or start one, from the brand's own bot
 *   POST /api/inbox/read                         { id }   → mark a KREO or TikTok conversation read
 */
import { store } from "./store.js";
import * as audit from "./audit.js";
import { ownBotOrThrow } from "./brandBots.js";
import { replyDm } from "./jobs.js";
import { messageMember } from "./sources.js";

const fail = (status, message, code = "bad_request", field) => Object.assign(new Error(message), { status, code, ...(field ? { field } : {}) });
const now = () => new Date().toISOString();
const OUTREACH_ID = /^(tt-[a-z0-9._]{2,30}|\d{17,20})$/;

/**
 * Discord only lets a bot DM people it shares a server with. A newly connected bot that hasn't been added to
 * the workspace's server can't reach anyone there: say so (and how to fix it) instead of Discord's raw refusal.
 */
async function botInServerOrThrow(ns, bot) {
  const gid = store.get(ns, "workspace/main")?.guildId;
  if (!gid) throw fail(409, "Pick your Discord server first (Settings → Bot & server).", "no_guild");
  try {
    await bot.call("GET", "/guilds/" + gid);
  } catch (e) {
    if (e.status !== 403 && e.status !== 404) throw e;
    const name = (await bot.info()).bot?.name || "Your bot";
    const server = store.get(ns, "discord/" + gid)?.guildName || "your Discord server";
    throw fail(409, `${name} isn’t in ${server} yet, so Discord won’t let it DM your creators. Open Settings → Bot & server, press Add to Discord, pick ${server} and Authorize, then press Check again.`, "bot_not_in_server");
  }
}

/** Send to a Discord member from the brand's own bot: on their existing thread, or as a first message. */
async function messageDiscord(ns, user, id, body) {
  const bot = ownBotOrThrow(ns);
  await botInServerOrThrow(ns, bot);
  const text = String(body?.text || "").trim();
  if (!text) throw fail(400, "Write a message first.", "bad_request", "text");
  const t = store.get(ns, "dms/" + id);
  if (!t) return messageMember(ns, user, id, { text }, bot); // first message: same checks as other outreach
  if (text.length > 1900) throw fail(400, "Keep it under 1,900 characters.", "bad_request", "text");
  await replyDm(ns, { userId: id, text }, bot);
  audit.log(ns, audit.actorOf(user), { category: "creators", action: "dm.reply", label: t.name, summary: `Replied to ${t.name}’s DM from the brand’s bot`, details: { text: text.slice(0, 300) } });
  return { ok: true, result: `Sent to ${t.name} from your bot.` };
}

export async function inboxRoute({ p, m, user, readJson }) {
  const ns = user.workspace;
  if (p === "/api/inbox/read" && m === "POST") {
    const id = String((await readJson())?.id || "");
    if (!OUTREACH_ID.test(id)) throw fail(400, "Unknown conversation.");
    const o = store.get(ns, "outreach/" + id);
    if (o) store.set(ns, "outreach/" + id, { ...o, readAt: now() });
    return { ok: true };
  }
  const dm = /^\/api\/inbox\/discord\/(\d{17,20})\/message$/.exec(p);
  if (dm && m === "POST") {
    if (user.role === "Viewer") throw fail(403, "Your role can’t message creators. Ask the workspace owner.", "forbidden");
    return messageDiscord(ns, user, dm[1], await readJson());
  }
  throw fail(404, "Not found.", "not_found");
}
