/*
 * Kreo API server.
 *
 *   POST /api/auth/signup | signin | signout     GET /api/auth/me
 *   GET  /api/config                             what's connected (Discord bot, invite link)
 *   GET  /api/docs                               every document of the signed-in account
 *   PUT  /api/docs/<collection>/<id>             DELETE the same, or DELETE /api/docs to reset
 *   GET  /api/events                             live document changes (server-sent events)
 *   POST /api/requests                           ask the bot to do something (see jobs.js)
 *   POST /api/crm/<tool>                         CRM data (see crm.js)
 *   GET  /api/media/<id>.png                     a generated card image (public, unguessable id)
 *   GET  /api/kreo-connection                    is the official KREO bot in this workspace's server? + its add link
 *   /api/kreo/*                                the official KREO bot (platform admins only, see kreo.js)
 *   /api/euka                                  Euka connection for TikTok Shop DMs (see euka.js); /api/euka/callback is public
 *   GET|POST /api/join/<token>                 the creator join page behind KREO's invite button (public, see creators.js)
 *   /api/kreo/creators, /api/kreo/invite       the KREO creator database (platform admins only, see creators.js)
 *   /api/creator-search                        AI creator search + outreach, for brands: KREO (search.js), Discord and TikTok (sources.js)
 *   /api/bot, /api/admin/bots                  the workspace's own Discord bot; platform admins assist (see brandBots.js)
 *   /api/billing/*, /api/admin/billing/*      plans, subscriptions, usage; payment integrations (see billing/routes.js)
 *   POST /api/billing/webhook/<provider>       payment provider webhooks (public, signature-verified)
 *   /api/inbox/*                               the brand inbox: DMs from the brand's own bot only, mark read (see inbox.js)
 *   /api/chat/flags                            messages the chat manager flagged for moderators, and their decisions (routes/chat.js)
 *
 * Route groups live in routes/: public.js (no sign-in needed), settings.js (audit, config, CRM
 * connection), ai.js (AI builders, card colors), team.js (account, team), docs.js (documents and
 * live updates) and http.js (send, readJson, fail). route() below calls them in the original order.
 */
import "./env.js";
import { createServer } from "node:http";
import { auth } from "./auth.js";
import { store } from "./store.js";
import { inWorkspace, setWorkspace, sharedDiscord } from "./discord.js";
import { adminBotRoute, botReady, botRoute, startBrandBots } from "./brandBots.js";
import { crmFor } from "./crm.js";
import { startJob, startScheduler } from "./jobs.js";
import { onEvent } from "./bot.js";
import * as audit from "./audit.js";
import { kreoConnection, kreoRoute, startKreo } from "./kreo.js";
import { creatorsRoute, startCreatorRefresh } from "./creators.js";
import { searchRoute } from "./search.js";
import { isSourcePath, sourcesRoute, startEukaSync } from "./sources.js";
import { eukaRoute } from "./euka.js";
import { inboxRoute } from "./inbox.js";
import { startViralHooks, viralRoute } from "./research/index.js";
import { fail, readJson, send } from "./routes/http.js";
import { publicRoute } from "./routes/public.js";
import { settingsRoute } from "./routes/settings.js";
import { aiRoute } from "./routes/ai.js";
import { teamRoute } from "./routes/team.js";
import { docsRoute } from "./routes/docs.js";
import { chatRoute } from "./routes/chat.js";
import { startChatWorker } from "./chat/engine.js";
import { adminBillingRoute, billingRoute, billingWebhookRoute, startBillingReconcile } from "./billing/routes.js";

const PORT = Number(process.env.PORT) || 8787;
// What each role may do besides reading. Viewers only read.
const MOD_JOBS = ["post", "reject", "test", "dm", "dm_read", "draft", "dm_link", "dm_status", "welcome"];

/* ---------- routes ---------- */
async function route(req, res) {
  const url = new URL(req.url, "http://localhost");
  const p = url.pathname;
  const m = req.method;

  // Payment provider webhooks: no session; verified by signature on the raw body (billing/webhooks.js).
  if (p.startsWith("/api/billing/webhook/")) return send(res, 200, await billingWebhookRoute({ req, p, m }));

  // Sign-in, sign-up and the other routes that need no account (routes/public.js).
  await publicRoute({ req, res, url, p, m });
  if (res.headersSent) return;

  const user = auth.user(req);
  if (!user) throw fail(401, "Sign in first.", "signed_out");
  const ns = user.workspace;
  setWorkspace(ns); // from here on, `discord` talks as this workspace's own bot (never another one)
  const cid = String(req.headers["x-client-id"] || "");
  const admin = user.role === "Owner" || user.role === "Admin";
  const needAdmin = () => { if (!admin) throw fail(403, "Your role can’t change this. Ask the workspace owner.", "forbidden"); };
  const me = audit.actorOf(user);
  const record = (e) => audit.log(ns, me, e);

  // Whether the official KREO bot is in this workspace's server, and the one-click link that adds it.
  if (p === "/api/kreo-connection" && m === "GET") {
    return send(res, 200, await kreoConnection(store.get(ns, "workspace/main")?.guildId, { fresh: url.searchParams.get("fresh") === "1" }));
  }

  // The official KREO bot: separate from the brand bot, controlled by the platform admins only.
  // KREO AI creator search: every signed-in brand user (messaging needs owner, admin or moderator).
  // Euka (TikTok Shop DMs): connect, pick the brand, disconnect.
  if (p === "/api/euka" || p.startsWith("/api/euka/")) return send(res, 200, await eukaRoute({ p, m, user, readJson: () => readJson(req) }));
  // The brand's own Discord bot (instead of the shared one): connect with its token, check it, disconnect.
  // The inbox: Discord messages from the brand's own bot only, mark KREO and TikTok conversations read (see inbox.js).
  // Viral Hooks: Social Intelligence research, results and reports (research/routes.js).
  if (p === "/api/viral" || p.startsWith("/api/viral/")) {
    const out = await viralRoute({ p, m, user, url, readJson: () => readJson(req), res });
    return res.headersSent ? undefined : send(res, 200, out);
  }
  if (p.startsWith("/api/inbox/")) return send(res, 200, await inboxRoute({ p, m, user, readJson: () => readJson(req) }));
  if (p.startsWith("/api/admin/bots")) return send(res, 200, await adminBotRoute({ p, m, user, readJson: () => readJson(req) }));
  if (p === "/api/bot") return send(res, 200, await botRoute({ m, user, readJson: () => readJson(req) }));
  // Plans and billing for this brand; payment integrations for platform admins (billing/routes.js).
  if (p === "/api/billing" || p.startsWith("/api/billing/")) return send(res, 200, await billingRoute({ p, m, user, readJson: () => readJson(req) }));
  if (p === "/api/admin/billing" || p.startsWith("/api/admin/billing/")) {
    const proto = String(req.headers["x-forwarded-proto"] || "http").split(",")[0];
    return send(res, 200, await adminBillingRoute({ p, m, user, url, readJson: () => readJson(req), origin: `${proto}://${req.headers["x-forwarded-host"] || req.headers.host}` }));
  }
  if (p === "/api/creator-search" || p.startsWith("/api/creator-search/")) return send(res, 200, await (isSourcePath(p) ? sourcesRoute : searchRoute)({ p, m, user, url, readJson: () => readJson(req) }));
  if (p === "/api/kreo/invite" || p === "/api/kreo/settings" || p.startsWith("/api/kreo/creators")) return send(res, 200, await creatorsRoute({ p, m, user, url, readJson: () => readJson(req) }));
  if (p.startsWith("/api/kreo/")) return send(res, 200, await kreoRoute({ p, m, user, readJson: () => readJson(req), fresh: url.searchParams.get("fresh") === "1" }));

  // Signed-in route groups, in this order: settings (audit log, config, CRM connection), the AI builders
  // and card colors, account and team, then documents and live updates (routes/*.js). Each one answers
  // (sends headers) when it matches, otherwise the next one is tried.
  const ctx = { req, res, url, p, m, user, ns, cid, needAdmin, me, record };
  for (const group of [settingsRoute, aiRoute, teamRoute, chatRoute, docsRoute]) {
    await group(ctx);
    if (res.headersSent) return;
  }

  if (p === "/api/requests" && m === "POST") {
    const { type, payload, wait } = await readJson(req);
    if (!MOD_JOBS.includes(type) || user.role === "Viewer") needAdmin();
    const data = payload && typeof payload === "object" ? payload : {};
    if (type === "post" || type === "reject") data.by = user.name; // who approved is never taken from the browser
    const job = startJob(ns, String(type), data, me); // the audit log's "who" comes from the session, never the browser
    return send(res, 200, wait ? { id: job.id, ...(await job.done) } : { id: job.id, status: "working" });
  }

  if (p.startsWith("/api/crm/") && m === "POST") {
    const tool = p.slice("/api/crm/".length);
    const tools = crmFor(ns);
    if (!Object.hasOwn(tools, tool)) throw fail(404, "Unknown CRM call.");
    return send(res, 200, { data: await tools[tool](await readJson(req)) });
  }

  throw fail(404, "Not found.", "not_found");
}

createServer((req, res) => {
  // Each request runs in its own scope; route() names the workspace once it knows who's signed in.
  inWorkspace(null, () => route(req, res)).catch((e) => {
    if (!e.status) console.error(e);
    if (res.headersSent) return res.end();
    send(res, e.status || 500, { error: { message: e.status ? e.message : "Something went wrong on the server.", code: e.code || "server_error", field: e.field } });
  });
}).on("error", (e) => {
  if (e.code !== "EADDRINUSE") throw e;
  console.error(`Port ${PORT} is already in use: another copy of the backend is running.\nStop it with:  kill $(lsof -ti tcp:${PORT})\nthen run npm start again.`);
  process.exit(1);
}).listen(PORT, () => {
  console.log(`Kreo API on http://localhost:${PORT}`);
  // DISCORD_BOT_TOKEN (the old shared bot) no longer serves customers; it is only read to refuse it as a customer bot.
  if (sharedDiscord.configured()) console.log("DISCORD_BOT_TOKEN is set but unused for customers: each workspace connects its own bot in Settings → Bot & server.");
});
startScheduler();
// The general chat manager: sends the replies that are due (they wait in the database, so a restart loses none).
startChatWorker();
// The official KREO bot connects on its own; it never waits for, or stops, the brand bot.
startKreo();
// Joined KREO creators: re-read their numbers from the CRM once a day.
startCreatorRefresh();
startEukaSync();
// Billing: re-read subscriptions from the payment provider now and then (does nothing without one).
startBillingReconcile();
// Viral Hooks: continue interrupted research and run its delivery schedule.
startViralHooks();
// Each customer bot has its own live connection, restored from the database.
startBrandBots(onEvent);
// Bring each workspace's channels and member list up to date.
for (const { ns, ws } of store.workspaces()) if (ws.guildId && botReady(ns)) startJob(ns, "sync");
