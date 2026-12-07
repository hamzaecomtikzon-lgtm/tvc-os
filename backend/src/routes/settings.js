/*
 * Signed-in routes for the workspace's settings: the audit log, what's connected, and the CRM connection.
 */
import { discord } from "../discord.js";
import { botGateway, hasOwnBot } from "../brandBots.js";
import { crmFor, crmSource, cruvaKeyFor, forgetCruvaKey, forgetOtherCrm, verifyCruvaKey } from "../crm.js";
import { verifyReacherKey } from "../crmMore.js";
import { crmKeys } from "../crmKeys.js";
import { ai } from "../ai.js";
import * as audit from "../audit.js";
import { isPlatformAdmin } from "../kreo.js";
import { eukaBrand, eukaConnected } from "../euka.js";
import { fail, readJson, send } from "./http.js";

/** Display names for the CRMs a workspace can read its data from. */
const CRM_NAMES = { cruva: "Cruva", reacher: "Reacher", euka: "Euka" };

/** The routes below, in order. Answers (headers sent) when one matches; otherwise returns without touching `res`. */
export async function settingsRoute({ req, res, url, p, m, user, ns, needAdmin, record }) {
  // Audit log: who did what, and when. Owners and admins only.
  if (p === "/api/audit" && m === "GET") {
    needAdmin();
    const s = url.searchParams;
    const page = audit.list(ns, {
      category: s.get("category"), actor: s.get("actor"), action: s.get("action"), shop: s.get("shop"), platform: s.get("platform"),
      q: s.get("q"), before: s.get("before"), from: s.get("from"), to: s.get("to"), limit: s.get("limit"),
    });
    // Shop names and regions come from the CRM (cached); entries only keep the shop's id.
    let shops = {};
    try {
      shops = Object.fromEntries((await crmFor(ns).listShops()).map((x) => [x.id, { name: x.name, region: x.region }]));
    } catch { /* the CRM is down: show ids */ }
    const shopOf = (id) => (id ? { id, name: shops[id]?.name || id, region: shops[id]?.region || "" } : null);
    const entries = page.entries.map((e) => ({ ...e, shop: shopOf(e.shopId), target: e.action === "shop.switch" ? shopOf(e.target)?.name || e.target : e.target }));
    const f = s.get("before") ? null : audit.facets(ns);
    return send(res, 200, { entries, next: page.next, categories: audit.CATEGORIES, ...(f ? { ...f, shops: f.shops.map(shopOf) } : {}) });
  }

  if (p === "/api/config" && m === "GET") return send(res, 200, { discord: { ...(await discord.info()), own: hasOwnBot(ns) }, gateway: botGateway(ns), ai: ai.configured(), crm: crmSource(ns), crmConnection: crmKeys.info(ns), platformAdmin: isPlatformAdmin(user) });

  // The workspace's own CRM key. The key goes in once and never comes back out: reads return only its last 4 characters.
  if (p === "/api/crm-connection" && m === "GET") return send(res, 200, { connection: crmKeys.info(ns), source: crmSource(ns) });
  if (p === "/api/crm-connection" && m === "PUT") {
    needAdmin();
    // One CRM at a time: Cruva or Reacher by API key, or Euka through the workspace's Euka sign-in.
    const { provider, apiKey } = await readJson(req);
    if (!CRM_NAMES[provider]) throw fail(400, "Pick Cruva, Euka or Reacher.", "provider_unavailable");
    const had = crmKeys.info(ns);
    const forget = () => { forgetCruvaKey(cruvaKeyFor(ns)); forgetOtherCrm(ns, crmKeys.key(ns, "reacher")); };
    let label;
    if (provider === "euka") {
      // Euka has no API key: its sign-in (Connect with Euka) is the connection. Already signed in → use it for data now.
      if (!eukaConnected(ns)) throw fail(400, "Sign in with Euka first: press Connect with Euka.", "euka_off");
      const b = eukaBrand(ns);
      forget();
      crmKeys.save(ns, "euka", "oauth:" + b.brandId, b.stores?.length || 1);
      label = `Euka (${b.brandName || "brand"})`;
    } else {
      const key = typeof apiKey === "string" ? apiKey.trim() : "";
      if (key.length < 16 || key.length > 512 || /\s/.test(key)) throw fail(400, `That doesn’t look like a ${CRM_NAMES[provider]} API key. Copy the whole key from ${CRM_NAMES[provider]} → Settings → API.`, "bad_key", "apiKey");
      const shops = provider === "reacher" ? await verifyReacherKey(key) : await verifyCruvaKey(key);
      forget();
      crmKeys.save(ns, provider, key, shops.length);
      label = `${CRM_NAMES[provider]} (key …${key.slice(-4)})`;
    }
    const n = crmKeys.info(ns).shops;
    const verb = had && had.provider !== provider ? `Switched the CRM from ${CRM_NAMES[had.provider] || had.provider} to` : had ? "Replaced the connection to" : "Connected";
    record({ category: "security", action: had ? "crm.key_change" : "crm.connect", label, summary: `${verb} ${label}, ${n} shop${n === 1 ? "" : "s"}` });
    return send(res, 200, { connection: crmKeys.info(ns), source: crmSource(ns), shops: await crmFor(ns).listShops() });
  }
  if (p === "/api/crm-connection" && m === "DELETE") {
    needAdmin();
    const had = crmKeys.info(ns);
    forgetCruvaKey(crmKeys.key(ns, "cruva"));
    forgetOtherCrm(ns, crmKeys.key(ns, "reacher"));
    crmKeys.remove(ns);
    const name = CRM_NAMES[had?.provider] || "the CRM";
    if (had) record({ category: "security", action: "crm.disconnect", label: had.provider === "euka" ? "Euka" : `${name} (key …${had.last4})`, summary: `Disconnected ${name} as the data source. Cards and automations fall back to sample data.${had.provider === "euka" ? " TikTok DMs through Euka keep working." : ""}` });
    return send(res, 200, { connection: null, source: crmSource(ns) });
  }
}
