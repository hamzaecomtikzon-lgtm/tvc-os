/*
 * Creator search across three places, for brands (the AI search bar on #creator-search):
 *
 *   Discord: people in the brand's own Discord server. Matched to TikTok through what they told the
 *            brand's onboarding bot (or their KREO profile), then to the brand's own CRM for level and sales.
 *            Messaging goes from the brand's bot (they share a server, so Discord allows it).
 *   KREO:    creators who joined KREO and agreed to be found (search.js).
 *   TikTok:  every creator on TikTok Shop, through Cruva's AI creator search (the workspace's Cruva key,
 *            its selected shop). Messaging sends a TikTok Shop DM from the brand's shop through Cruva.
 *            Without a Cruva key it shows clearly labelled sample creators, and messaging is off.
 *
 *   GET  /api/creator-search/discord               ?levels=&niches=&minFollowers=&…&text=&sort=
 *   POST /api/creator-search/tiktok                { filters, content, page } → a page of TikTok creators
 *   POST /api/creator-search/lists                 { items } | { source, filters, content, limit, skip } + { listId } | { name } → save to a shortlist
 *   POST /api/creator-search/discord/<id>/message  { text }
 *   POST /api/creator-search/tiktok/<handle>/message { text, name, avatar, level }
 */
import { store, sql } from "./store.js";
import { discord, dmRefusal } from "./discord.js";
import * as audit from "./audit.js";
import { crmFor, crmSource, cruvaKeyFor } from "./crm.js";
import { crmKeys } from "./crmKeys.js";
import { reacherCaller, reacherSearch } from "./crm/reacher.js";
import { withCruvaMcp } from "./cruvaMcp.js";
import { eukaConnected, eukaReplies, eukaReply, eukaSendDm } from "./euka.js";
import { addDays, todayUTC, ymd } from "./dates.js";
import { normalizeLevel, levelOf } from "./levels.js";
import { getCreator } from "./creators.js";
import { countOutreach, guardOutreach, logBrandDm, normalizeFilters, saveOutreach, searchAll } from "./search.js";
import { hash, rng } from "./rng.js";

const fail = (status, message, code = "bad_request", field) => Object.assign(new Error(message), { status, code, ...(field ? { field } : {}) });
const now = () => new Date().toISOString();
const HANDLE = /^[a-z0-9._]{2,30}$/;
const cleanHandle = (h) => String(h || "").trim().replace(/^@/, "").toLowerCase();

/** KREO creators who agreed to be found, by TikTok handle (prepared lazily: creators.js makes the table). */
let byTiktok = null;
function kreoByHandle(handle) {
  byTiktok ||= sql.prepare("SELECT id FROM kreo_creators WHERE lower(tiktok) = ? AND status = 'joined' AND consent = 1");
  const r = handle && byTiktok.get(handle.toLowerCase());
  return r ? getCreator(r.id) : null;
}

/** The brand's server members, by TikTok handle they gave the onboarding bot or KREO. */
function serverHandles(ns) {
  const gid = store.get(ns, "workspace/main")?.guildId;
  const out = new Map();
  if (!gid) return out;
  for (const m of store.get(ns, "members/" + gid)?.list || []) {
    if (m.bot || m.left) continue;
    const t = cleanHandle(store.get(ns, "dms/" + m.id)?.tiktok || kreoOf(m.id)?.tiktok);
    if (t) out.set(t, m);
  }
  return out;
}
function kreoOf(id) {
  const c = getCreator(id);
  return c && c.status === "joined" && c.consent ? c : null;
}

/** Members matched beyond the CRM's top list are looked up by handle, this many per search at most. */
const LOOKUP_MAX = 300;

/**
 * The brand's own CRM rows for the last 30 days, by handle. Empty when the CRM can't be read. The CRM's list holds
 * its top creators; `handles` (default: the server's linked members) missing from it are looked up by handle, so a
 * member who sells little is still matched, however big the roster is.
 */
async function crmByHandle(ns, handles = [...serverHandles(ns).keys()]) {
  const out = new Map();
  try {
    const crm = crmFor(ns);
    const shops = await crm.listShops();
    const ws = store.get(ns, "workspace/main") || {};
    const shop = shops.find((s) => s.id === ws.shopId) || shops[0];
    if (!shop) return out;
    const range = { shop_id: shop.id, date_from: ymd(addDays(todayUTC(), -30)), date_to: ymd(addDays(todayUTC(), -1)) };
    const rows = await crm.listCreators(range);
    for (const r of rows) if (r.handle) out.set(String(r.handle).toLowerCase(), r);
    // Only Reacher's list is a top slice of the roster; other CRMs' lists already hold everyone they can match.
    const missing = crmSource(ns) !== "reacher" ? [] : [...new Set(handles.map(cleanHandle))].filter((h) => HANDLE.test(h) && !out.has(h)).slice(0, LOOKUP_MAX);
    for (let i = 0; i < missing.length; i += 100) {
      const found = await crm.findCreators({ ...range, handles: missing.slice(i, i + 100) }).catch((e) => { console.error("[discord search] lookup", e.message); return []; });
      for (const r of found) if (r.handle) out.set(String(r.handle).toLowerCase(), r);
    }
  } catch (e) {
    console.error("[discord search] crm", e.message);
  }
  return out;
}

const between = (v, lo, hi) => (lo == null || (v ?? -1) >= lo) && (hi == null || (v ?? Infinity) <= hi);

/* ---------------------------------------------------------------- Discord */
async function discordSearch(ns, raw, max = 200) {
  const f = normalizeFilters(raw);
  const gid = store.get(ns, "workspace/main")?.guildId;
  if (!gid) return { creators: [], total: 0, filters: f, setup: "Connect your Discord server first (Settings → Discord)." };
  const doc = store.get(ns, "members/" + gid);
  const g = store.get(ns, "discord/" + gid);
  const members = (doc?.list || []).filter((m) => !m.bot && !m.left);
  const crm = await crmByHandle(ns);
  const rows = members.map((m) => {
    const k = kreoOf(m.id);
    const dm = store.get(ns, "dms/" + m.id);
    const tiktok = cleanHandle(k?.tiktok || dm?.tiktok);
    const r = tiktok ? crm.get(tiktok) : null;
    const km = k?.metrics || {};
    // A CRM that labels its creator GMV (Reacher: overall, no stated period) isn't counted as 30-day GMV.
    const gmv30 = km.platformGmv ?? (r?.platformGmvLabel ? null : r?.platformGmv) ?? null;
    const other = km.platformGmv == null && r?.platformGmvLabel && r.platformGmv != null ? { platformGmv: r.platformGmv, gmvLabel: r.platformGmvLabel } : {};
    return {
      id: m.id, source: "discord", name: m.name, user: m.user, avatar: k?.avatar || null,
      tiktok, level: k?.level ?? (r ? normalizeLevel(r.level, r.platformGmv) : null),
      followers: km.followers ?? r?.followers ?? null, gmv30, engagement: km.engagement ?? r?.engagement ?? null,
      ...other, yourGmv: r?.gmv ?? null, niche: k?.niche || "", country: k?.country || "",
      categories: km.categories?.length ? km.categories : r?.categories ? String(r.categories).split(/\s*,\s*/).filter(Boolean) : [],
      roles: m.roles || [], joinedServer: m.joined || "", onKreo: Boolean(k), inServer: true,
      outreach: store.get(ns, "outreach/" + m.id) || null,
    };
  });
  const t = f.text.toLowerCase().replace(/^@/, "");
  const nicheHit = (c) => !f.niches.length || f.niches.includes(c.niche) || c.categories.some((x) => f.niches.some((n) => x.toLowerCase().includes(n.split(" ")[0].toLowerCase())));
  const hits = rows.filter((c) =>
    (!f.levels.length || f.levels.includes(c.level)) && nicheHit(c) &&
    (!f.countries.length || f.countries.includes(c.country)) &&
    between(c.followers, f.minFollowers, f.maxFollowers) && between(c.gmv30, f.minGmv, f.maxGmv) &&
    (!t || [c.name, c.user, c.tiktok, ...c.roles].some((x) => String(x || "").toLowerCase().includes(t))));
  const key = { gmv: (c) => c.gmv30 ?? c.yourGmv ?? -1, followers: (c) => c.followers ?? -1, level: (c) => c.level ?? -1, newest: (c) => Date.parse(c.joinedServer || 0) || 0 }[f.sort];
  hits.sort((a, b) => key(b) - key(a) || Boolean(b.tiktok) - Boolean(a.tiktok) || a.name.localeCompare(b.name));
  return {
    creators: hits.slice(0, max), total: hits.length, filters: f,
    server: g?.guildName || "", members: members.length, linked: rows.filter((c) => c.tiktok).length,
    note: doc?.allowed === false ? "Your bot can’t list everyone in the server: turn on Server Members Intent for it in the Discord Developer Portal." : null,
  };
}

/** Message someone in the brand's server from `bot` (the workspace's bot by default). */
export async function messageMember(ns, user, id, body, bot = discord) {
  const gid = store.get(ns, "workspace/main")?.guildId;
  const m = gid && (store.get(ns, "members/" + gid)?.list || []).find((x) => x.id === id && !x.left && !x.bot);
  if (!m) throw fail(404, "That person isn’t in your Discord server any more.", "not_found");
  if (!bot.configured()) throw fail(503, "Your Discord bot isn’t set up, so it can’t send messages.", "not_configured");
  const text = guardOutreach(ns, id, m.name, body?.text);
  const k = kreoOf(id);
  const c = { id, discordName: m.name, discordUser: m.user, avatar: k?.avatar || null, tiktok: cleanHandle(k?.tiktok || store.get(ns, "dms/" + id)?.tiktok), level: k?.level ?? null, niche: k?.niche || "" };
  countOutreach(ns);
  try {
    const sent = await bot.dm(id, text);
    logBrandDm(ns, gid, c, text, sent.channelId);
    const o = saveOutreach(ns, c, { status: "messaged", via: "brand", source: "discord", text, by: user.name, at: now(), error: null }, { what: `${user.name} messaged them from your bot` });
    audit.log(ns, audit.actorOf(user), { category: "creators", action: "creators.outreach", label: c.tiktok ? "@" + c.tiktok : m.name, summary: `Messaged ${m.name} from the brand bot (found in Discord search)` });
    return { ok: true, outreach: o, result: `Sent from your bot to ${m.name}. Replies show up in Onboarding & DMs.` };
  } catch (e) {
    const error = dmRefusal(e, m.name) || "Discord refused the message: " + e.message;
    const o = saveOutreach(ns, c, { status: "failed", via: "brand", source: "discord", text, by: user.name, at: now(), error }, { what: "Couldn’t deliver: " + error });
    return { ok: false, outreach: o, result: error };
  }
}

/* ---------------------------------------------------------------- TikTok (Cruva) */
/** KREO niche → Cruva's TikTok Shop categories (used only for searches with no content phrase). */
const CATEGORY = {
  "Health & wellness": ["Health"], "Beauty & skincare": ["Beauty & Personal Care"], Fashion: ["Womenswear & Underwear", "Fashion Accessories"],
  Fitness: ["Sports & Outdoor"], "Food & drink": ["Food & Beverages"], "Home & kitchen": ["Home Supplies", "Kitchenware"],
  "Tech & gadgets": ["Phones & Electronics", "Computers & Office Equipment"], Pets: ["Pet Supplies"], "Baby & kids": ["Baby & Maternity", "Toys & Hobbies"],
};
const PAGE = 24;

function cruvaArgs(shopId, f, content, page) {
  const filters = {};
  if (f.levels.length) filters.levels = f.levels;
  if (f.minFollowers) filters.follower_min = f.minFollowers;
  if (f.maxFollowers) filters.follower_max = f.maxFollowers;
  if (f.minGmv) filters.min_gmv = f.minGmv;
  if (f.maxGmv) filters.max_gmv = f.maxGmv;
  if (f.text) filters.handle = f.text.replace(/^@/, "");
  if (!content && f.niches.length) filters.categories = f.niches.flatMap((n) => CATEGORY[n] || []).slice(0, 5);
  return { shop_id: shopId, page, page_size: PAGE, ...(content ? { searchable_query: content } : {}), ...(Object.keys(filters).length ? { filters } : {}) };
}

/** Cruva's AI search answers in text; one creator per "- @handle" line, their videos indented under it. */
export function parseCruva(text) {
  const out = [];
  let cur = null;
  const n = (s) => Number(String(s).replace(/[$,]/g, ""));
  for (const line of String(text || "").split(/\r?\n/)) {
    const head = /^\s*-\s*@([\w.]+)\s*(?:\(([^)]*)\))?\s*(.*)$/.exec(line);
    if (head) {
      cur = { handle: head[1].toLowerCase(), name: head[2] || head[1], followers: null, gmv30: null, level: null, engagement: null, categories: [], avatar: null, email: false, videos: [] };
      for (const part of head[3].split("|").map((x) => x.trim()).filter(Boolean)) {
        let m;
        if ((m = /^([\d,]+)\s+followers$/i.exec(part))) cur.followers = n(m[1]);
        else if ((m = /GMV\s*\$?([\d,.]+)/i.exec(part))) cur.gmv30 = n(m[1]);
        else if ((m = /^L(\d)$/i.exec(part))) cur.level = Number(m[1]);
        else if ((m = /^engagement\s+([\d.]+)%$/i.exec(part))) cur.engagement = n(m[1]);
        else if ((m = /^avatar_url:\s*(\S+)/i.exec(part))) cur.avatar = m[1];
        else if (/email/i.test(part)) cur.email = true;
        else if (!/:/.test(part)) cur.categories = part.split(/\s*,\s*/).filter(Boolean);
      }
      out.push(cur);
      continue;
    }
    const v = /^\s+video:\s*(\S+)(?:\s*\|\s*([\d,]+)\s+views)?(?:.*cover_url:\s*(\S+))?/i.exec(line);
    if (v && cur && cur.videos.length < 3) cur.videos.push({ url: v[1], views: v[2] ? n(v[2]) : null, cover: v[3] || null });
  }
  return out;
}

const cache = new Map(); // ns|tool|args → { at, value }
function cruvaCall(ns, key, tool, args) {
  const id = ns + "|" + tool + "|" + JSON.stringify(args);
  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.value;
  const value = withCruvaMcp(key, (call) => call(tool, args));
  cache.set(id, { at: Date.now(), value });
  value.catch(() => cache.delete(id));
  if (cache.size > 300) cache.delete(cache.keys().next().value);
  return value;
}

async function shopOf(ns) {
  const shops = await crmFor(ns).listShops();
  const ws = store.get(ns, "workspace/main") || {};
  return shops.find((s) => s.id === ws.shopId) || shops[0] || null;
}

/** "of N": Cruva's count_only answer is a sentence with the number in it. */
const countOf = (text) => {
  const m = /(\d[\d,]*)/.exec(String(text || ""));
  return m ? Number(m[1].replace(/,/g, "")) : null;
};

/** One page of TikTok creators as raw rows: { rows, more, total, live, shop }. Live through Cruva, or samples. */
async function tiktokPage(ns, f, content, page, size = PAGE, withTotal = false) {
  if (crmSource(ns) === "reacher") return reacherPage(ns, f, content, page, size);
  const key = cruvaKeyFor(ns);
  if (!key) {
    const s = sampleTiktok(f, content, page, size);
    return { ...s, live: false, shop: null };
  }
  const shop = await shopOf(ns);
  if (!shop) throw fail(409, "Your Cruva account has no TikTok Shop connected, so there’s nothing to search from.", "no_shop");
  const args = { ...cruvaArgs(shop.id, f, content, page), page_size: size };
  try {
    const [text, count] = await Promise.all([
      cruvaCall(ns, key, "ai_search_creators", args),
      withTotal ? cruvaCall(ns, key, "ai_search_creators", { ...args, page: 1, page_size: 1, count_only: true }).catch(() => null) : null,
    ]);
    return { rows: parseCruva(text), more: /more results available/i.test(text), total: count == null ? null : countOf(count), live: true, shop };
  } catch (e) {
    console.error("[tiktok search]", e.message);
    throw fail(502, "Cruva’s creator search didn’t answer. Try again in a moment.", "cruva_error");
  }
}

/**
 * One page from Reacher's creator search (/ai-search/creators), for a workspace on Reacher. Its GMV is the creator's
 * overall TikTok GMV with no stated period, so it's labelled that way and never shown as 30-day GMV.
 */
async function reacherPage(ns, f, content, page, size) {
  const shop = await shopOf(ns);
  if (!shop) throw fail(409, "Your Reacher account has no TikTok Shop connected, so there's nothing to search from.", "no_shop");
  try {
    const s = await reacherSearch(reacherCaller(crmKeys.key(ns, "reacher")), shop.id, f, content, page, size);
    return { ...s, rows: s.rows.map((r) => ({ ...r, platformGmv: r.gmv, gmvLabel: "TikTok GMV" })), live: true, shop };
  } catch (e) {
    console.error("[tiktok search] reacher", e.message);
    if (e.status === 429) throw fail(429, e.message, "reacher_rate_limited");
    throw fail(502, "Reacher's creator search didn't answer. Try again in a moment.", "reacher_error");
  }
}

function tiktokCreator(ns, r, live, inServer) {
  const k = kreoByHandle(r.handle);
  const m = inServer.get(r.handle);
  return {
    id: "tt-" + r.handle, source: "tiktok", sample: !live, name: r.name, tiktok: r.handle, avatar: r.avatar,
    level: r.level ?? (r.gmv30 != null ? levelOf(r.gmv30) : null), followers: r.followers, gmv30: r.gmv30, engagement: r.engagement,
    ...(r.gmvLabel ? { platformGmv: r.platformGmv, gmvLabel: r.gmvLabel } : {}),
    categories: r.categories, videos: r.videos, email: r.email,
    kreoId: k?.id || null, memberId: m?.id || null, inServer: Boolean(m), onKreo: Boolean(k),
    outreach: store.get(ns, "outreach/tt-" + r.handle) || (k && store.get(ns, "outreach/" + k.id)) || (m && store.get(ns, "outreach/" + m.id)) || null,
  };
}

async function tiktokSearch(ns, body) {
  const f = normalizeFilters(body?.filters || {});
  const content = String(body?.content || "").trim().slice(0, 120);
  const page = Math.max(1, Math.min(50, Number(body?.page) || 1));
  const { rows, more, total, live, shop } = await tiktokPage(ns, f, content, page, PAGE, true);
  const inServer = serverHandles(ns);
  const creators = rows.map((r) => tiktokCreator(ns, r, live, inServer));
  const sortKey = { followers: (c) => c.followers ?? -1, level: (c) => c.level ?? -1 }[f.sort];
  if (sortKey) creators.sort((a, b) => sortKey(b) - sortKey(a));
  return {
    creators, page, more, total: total ?? null, perPage: PAGE, filters: f, content, live, shop: shop?.name || null, region: shop?.region || null,
    provider: crmSource(ns) === "reacher" ? "reacher" : live ? "cruva" : "sample", gmvLabel: crmSource(ns) === "reacher" ? "TikTok GMV" : "30-day GMV",
    note: f.countries.length ? `TikTok results come from your shop’s market${shop?.region ? ` (${shop.region.toUpperCase()})` : ""}; the country filter applies to Discord and KREO only.` : null,
  };
}

/* ---------------------------------------------------------------- saving results to a list (like "Add to list") */
export const LIST_CAP = { tiktok: 1000, discord: 5000, kreo: 5000 };
const LIST_MAX = 5000; // creators one shortlist can hold

/** What a shortlist keeps about a creator: enough to show the card and message them later. */
const slim = (c) => Object.fromEntries(Object.entries({
  id: c.id, source: c.source, name: c.name, user: c.user, tiktok: c.tiktok, avatar: c.avatar, level: c.level, followers: c.followers,
  gmv30: c.gmv30, platformGmv: c.platformGmv, gmvLabel: c.gmvLabel, engagement: c.engagement, yourGmv: c.yourGmv, niche: c.niche, country: c.country, categories: (c.categories || []).slice(0, 3),
  roles: (c.roles || []).slice(0, 3), email: c.email, sample: c.sample, kreoId: c.kreoId, memberId: c.memberId, inServer: c.inServer, onKreo: c.onKreo,
}).filter(([, v]) => v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && !v.length)));

/** Every creator a search matches (not just one page), up to `limit`. */
async function collect(ns, source, f, content, limit) {
  if (source === "discord") return (await discordSearch(ns, f, Infinity)).creators.slice(0, limit);
  if (source === "kreo") return searchAll(ns, f).creators.slice(0, limit).map((c) => ({ ...c, source: "kreo", onKreo: true }));
  const inServer = serverHandles(ns);
  const out = [];
  for (let page = 1; out.length < limit && page <= Math.ceil(LIST_CAP.tiktok / 100); page++) {
    const { rows, more, live } = await tiktokPage(ns, f, content, page, 100);
    out.push(...rows.map((r) => tiktokCreator(ns, r, live, inServer)));
    if (!more || !rows.length) break;
  }
  return out.slice(0, limit);
}

/**
 * Save creators to a shortlist: the ones picked on the page (`items`), or every result of the search (`source`,
 * `filters`, `content`) up to `limit`. `skip` leaves out creators already contacted, already selling for the brand,
 * or already on one of its lists. Adds to `listId`, or makes a new list called `name`.
 */
async function saveToList(ns, user, body) {
  if (user.role === "Viewer") throw fail(403, "Your role can’t change shortlists. Ask the workspace owner.", "forbidden");
  const source = ["discord", "kreo", "tiktok"].includes(body?.source) ? body.source : null;
  const picked = Array.isArray(body?.items) ? body.items.filter((c) => c && typeof c.id === "string").slice(0, LIST_MAX) : null;
  if (!picked && !source) throw fail(400, "Pick creators, or search first.", "bad_request");
  const lists = store.list(ns, "shortlists");
  const target = body?.listId ? lists.find((l) => l.id === body.listId) : null;
  if (body?.listId && !target) throw fail(404, "That list doesn’t exist any more.", "not_found", "listId");
  const name = String(body?.name || "").trim().slice(0, 60);
  if (!target && !name) throw fail(400, "Give the list a name.", "bad_request", "name");
  const limit = Math.max(1, Math.min(Number(body?.limit) || LIST_CAP[source] || 100, picked ? LIST_MAX : LIST_CAP[source]));

  let rows = picked ? picked.map((c) => ({ ...c, source: ["discord", "kreo", "tiktok"].includes(c.source) ? c.source : "kreo" })) : await collect(ns, source, normalizeFilters(body.filters || {}), String(body.content || "").trim().slice(0, 120), body.skip ? LIST_CAP[source] : limit);
  const found = rows.length;
  let skipped = 0;
  if (body?.skip) {
    const onLists = new Set(lists.flatMap((l) => l.creators || []));
    const crm = await crmByHandle(ns);
    const contacted = (c) => [c.id, c.kreoId, c.memberId, c.tiktok && "tt-" + c.tiktok].some((id) => id && store.get(ns, "outreach/" + id));
    const sold = (c) => (c.yourGmv || 0) > 0 || (c.tiktok && (crm.get(String(c.tiktok).toLowerCase())?.gmv || 0) > 0);
    const keep = rows.filter((c) => !(onLists.has(c.id) || contacted(c) || sold(c)));
    skipped = rows.length - keep.length;
    rows = keep;
  }
  rows = rows.slice(0, limit);

  const id = target?.id || Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  const cur = target || { name, creators: [], items: {}, createdAt: now(), by: user.name };
  const have = new Set(cur.creators || []);
  const fresh = rows.filter((c) => !have.has(c.id));
  if ((cur.creators || []).length + fresh.length > LIST_MAX) throw fail(400, `A list can hold up to ${LIST_MAX.toLocaleString("en-US")} creators. Save to a new list instead.`, "too_many", "limit");
  const items = { ...(cur.items || {}) };
  for (const c of fresh) items[c.id] = slim(c);
  const doc = { ...cur, id: undefined, creators: [...(cur.creators || []), ...fresh.map((c) => c.id)], items, updatedAt: now() };
  delete doc.id;
  store.set(ns, "shortlists/" + id, doc);
  audit.log(ns, audit.actorOf(user), { category: "creators", action: "creators.list", label: doc.name, summary: `Saved ${fresh.length} creator${fresh.length === 1 ? "" : "s"} to the list “${doc.name}”${skipped ? ` (skipped ${skipped} already contacted, selling for you or on a list)` : ""}` });
  return { listId: id, name: doc.name, added: fresh.length, already: rows.length - fresh.length, skipped, found, total: doc.creators.length };
}

async function messageTiktok(ns, user, handle, body) {
  handle = cleanHandle(handle);
  if (!HANDLE.test(handle)) throw fail(400, "That isn’t a TikTok handle.", "bad_request");
  const viaEuka = eukaConnected(ns);
  const key = cruvaKeyFor(ns);
  if (!viaEuka && !key) throw fail(400, "Connect Euka (or Cruva) in Settings → CRM to send TikTok Shop DMs.", "no_sender");
  const name = String(body?.name || handle).slice(0, 80);
  const text = guardOutreach(ns, "tt-" + handle, name, body?.text);
  if (/\[[a-z_ ]+\]|\{\{[^}]*\}\}/i.test(text)) throw fail(400, "Write their real name instead of a placeholder like [name].", "bad_request", "text");
  const c = { id: "tt-" + handle, discordName: name, avatar: body?.avatar || null, tiktok: handle, level: Number.isInteger(body?.level) ? body.level : null, niche: "" };
  const prev = store.get(ns, "outreach/tt-" + handle);
  countOutreach(ns);

  if (viaEuka) {
    const brand = store.get(ns, "integrations/euka")?.brandName || "your shop";
    try {
      const r = await eukaSendDm(ns, { handle, name, text, memberId: prev?.eukaMemberId });
      if (!r.ok) throw new Error(r.error);
      const o = saveOutreach(ns, c, { status: "messaged", via: "euka", source: "tiktok", text, by: user.name, at: now(), error: null, shop: brand, eukaMemberId: r.memberId, eukaTaskId: r.taskId }, { what: `${user.name} sent a TikTok Shop DM through Euka (${brand})${r.queued ? ", queued" : ""}` });
      audit.log(ns, audit.actorOf(user), { category: "creators", action: "creators.outreach", label: "@" + handle, summary: `Sent @${handle} a TikTok Shop DM through Euka (${brand})` });
      return { ok: true, outreach: o, result: r.queued
        ? `Euka queued the TikTok Shop DM to @${handle} from ${brand}. It goes out in a moment; replies show up here and in your Euka inbox.`
        : `Sent to @${handle} as a TikTok Shop DM from ${brand}, through Euka. Replies show up here and in your Euka inbox.` };
    } catch (e) {
      if (e.code === "euka_expired" || e.code === "euka_off") throw e;
      const error = "TikTok Shop DM through Euka didn’t go out: " + e.message;
      const o = saveOutreach(ns, c, { status: "failed", via: "euka", source: "tiktok", text, by: user.name, at: now(), error }, { what: "Couldn’t deliver: " + error });
      return { ok: false, outreach: o, result: error };
    }
  }

  const shop = await shopOf(ns);
  if (!shop) throw fail(409, "Your Cruva account has no TikTok Shop connected.", "no_shop");
  try {
    const out = await withCruvaMcp(key, (call) => call("send_dm", { shop_id: shop.id, handle, message: text }));
    if (/\b(error|failed|couldn.t|cannot|not found|unable)\b/i.test(out) && !/\bsent\b/i.test(out)) throw new Error(out.slice(0, 200));
    const o = saveOutreach(ns, c, { status: "messaged", via: "tiktok", source: "tiktok", text, by: user.name, at: now(), error: null, shop: shop.name }, { what: `${user.name} sent a TikTok Shop DM from ${shop.name}` });
    audit.log(ns, audit.actorOf(user), { category: "creators", action: "creators.outreach", label: "@" + handle, summary: `Sent @${handle} a TikTok Shop DM from ${shop.name} (found in TikTok search)` });
    return { ok: true, outreach: o, result: `Sent to @${handle} as a TikTok Shop message from ${shop.name}. Their reply arrives in your TikTok Shop / Cruva inbox.` };
  } catch (e) {
    const error = "TikTok didn’t take the message: " + e.message;
    const o = saveOutreach(ns, c, { status: "failed", via: "tiktok", source: "tiktok", text, by: user.name, at: now(), error }, { what: "Couldn’t deliver: " + error });
    return { ok: false, outreach: o, result: error };
  }
}

/** Answer a creator on their TikTok DM thread (Euka), from the Outreach tab. */
async function replyTiktok(ns, user, handle, body) {
  handle = cleanHandle(handle);
  const o = store.get(ns, "outreach/tt-" + handle);
  if (!o?.eukaThreadId) throw fail(404, "There’s no TikTok conversation with this creator yet.", "not_found");
  const text = String(body?.text || "").trim();
  if (!text) throw fail(400, "Write a reply first.", "bad_request", "text");
  if (text.length > 1500) throw fail(400, "Keep it under 1,500 characters.", "bad_request", "text");
  await eukaReply(ns, o.eukaThreadId, text);
  const next = { ...o, updatedAt: now(), replies: [...(o.replies || []), { at: now(), text, to: "you", by: user.name }].slice(-40), history: [...(o.history || []), { at: now(), what: `${user.name} replied on TikTok` }].slice(-50) };
  store.set(ns, "outreach/tt-" + handle, next);
  return { ok: true, outreach: next };
}

/** Pick up creators' answers to TikTok DMs sent through Euka. */
export async function syncEukaReplies(ns) {
  if (!eukaConnected(ns)) return { checked: 0, replied: 0 };
  const open = store.list(ns, "outreach", (o) => o.via === "euka" && o.eukaMemberId && ["messaged", "replied"].includes(o.status) && Date.now() - Date.parse(o.at || 0) < 45 * 864e5);
  if (!open.length) return { checked: 0, replied: 0 };
  const found = await eukaReplies(ns, open.map((o) => o.eukaMemberId));
  let replied = 0;
  for (const r of found) {
    const o = open.find((x) => x.eukaMemberId === r.memberId);
    if (!o || !r.text) continue;
    const theirs = (o.replies || []).filter((x) => x.to !== "you");
    if (theirs.at(-1)?.text === r.text) { if (!o.eukaThreadId) store.set(ns, "outreach/" + o.id, { ...o, eukaThreadId: r.threadId }); continue; }
    const { id, ...doc } = o;
    store.set(ns, "outreach/" + id, { ...doc, status: "replied", repliedAt: now(), eukaThreadId: r.threadId, updatedAt: now(), replies: [...(o.replies || []), { at: r.at || now(), text: r.text, to: "tiktok" }].slice(-40), history: [...(o.history || []), { at: now(), what: "Replied on TikTok" }].slice(-50) });
    replied++;
  }
  return { checked: open.length, replied };
}

/** Every 5 minutes, for every workspace with Euka connected. */
export function startEukaSync() {
  const run = async () => {
    for (const { ns } of store.workspaces()) {
      try { await syncEukaReplies(ns); } catch (e) { console.error("[euka sync]", ns, e.message); }
    }
  };
  setInterval(run, 5 * 60_000).unref();
}

/* ---------------------------------------------------------------- sample TikTok creators (no Cruva key) */
const FIRST = ["glow", "daily", "its", "the", "real", "just", "hey", "simply", "mama", "chef", "fit", "tech", "petlife", "home", "style"];
const LAST = ["withjess", "bymaya", "sofia", "kayla", "dani", "brooke", "amira", "nina", "tess", "lexi", "rae", "jordan", "mia", "zoe", "ava"];
const TOPICS = [
  ["Beauty & Personal Care", "skincare routine makeup glow beauty"], ["Health", "supplements vitamins wellness gut health sleep"],
  ["Sports & Outdoor", "fitness gym workout home gym"], ["Food & Beverages", "food recipes snacks cooking coffee"],
  ["Home Supplies", "home cleaning decor kitchen organizing"], ["Phones & Electronics", "tech gadgets unboxing phone"],
  ["Pet Supplies", "pets dog cat puppy"], ["Womenswear & Underwear", "fashion outfits try on haul style"], ["Baby & Maternity", "baby mom parenting toddler kids"],
];
let SAMPLES = null;
function sampleTiktok(f, content, page, size = PAGE) {
  SAMPLES ||= Array.from({ length: 90 }, (_, i) => {
    const r = rng(hash("tiktok-sample-" + i));
    const [cat, words] = TOPICS[i % TOPICS.length];
    const handle = FIRST[Math.floor(r() * FIRST.length)] + LAST[Math.floor(r() * LAST.length)] + (i > 30 ? i : "");
    const gmv30 = Math.round(Math.exp(r() * 14.2));
    return {
      handle, name: handle.replace(/\d+$/, "").replace(/^(\w)/, (x) => x.toUpperCase()), words,
      followers: Math.round(900 + gmv30 * (0.4 + r() * 3) + Math.exp(r() * 10)), gmv30, level: levelOf(gmv30), engagement: Math.round((1 + r() * 11) * 10) / 10,
      categories: [cat], avatar: null, email: r() > 0.6,
      videos: [{ url: `https://www.tiktok.com/@${handle}`, views: Math.round(Math.exp(5 + r() * 8)), cover: null }],
    };
  });
  const terms = content.toLowerCase().split(/\s+/).filter((w) => w.length > 2);
  const t = f.text.toLowerCase().replace(/^@/, "");
  const cats = f.niches.flatMap((n) => CATEGORY[n] || []);
  const hits = SAMPLES.filter((c) =>
    (!terms.length || terms.some((w) => c.words.includes(w.replace(/s$/, "")) || c.categories[0].toLowerCase().includes(w))) &&
    (content || !cats.length || cats.includes(c.categories[0])) &&
    (!f.levels.length || f.levels.includes(c.level)) &&
    between(c.followers, f.minFollowers, f.maxFollowers) && between(c.gmv30, f.minGmv, f.maxGmv) &&
    (!t || c.handle.includes(t))).sort((a, b) => b.gmv30 - a.gmv30);
  return { rows: hits.slice((page - 1) * size, page * size), more: hits.length > page * size, total: hits.length };
}

/* ---------------------------------------------------------------- routes */
export const isSourcePath = (p) => /^\/api\/creator-search\/(discord|tiktok|lists)(\/|$)/.test(p);

export async function sourcesRoute({ p, m, user, url, readJson }) {
  const ns = user.workspace;
  if (p === "/api/creator-search/discord" && m === "GET") return discordSearch(ns, Object.fromEntries(url.searchParams));
  if (p === "/api/creator-search/tiktok" && m === "POST") return tiktokSearch(ns, await readJson());
  if (p === "/api/creator-search/lists" && m === "POST") return saveToList(ns, user, await readJson());
  if (p === "/api/creator-search/tiktok/sync" && m === "POST") return syncEukaReplies(ns);
  const reply = /^\/api\/creator-search\/tiktok\/([\w.@-]{1,40})\/reply$/.exec(p);
  if (reply && m === "POST") {
    if (user.role === "Viewer") throw fail(403, "Your role can’t message creators. Ask the workspace owner.", "forbidden");
    return replyTiktok(ns, user, reply[1], await readJson());
  }
  const msg = /^\/api\/creator-search\/(discord|tiktok)\/([\w.@-]{1,40})\/message$/.exec(p);
  if (msg && m === "POST") {
    if (user.role === "Viewer") throw fail(403, "Your role can’t message creators. Ask the workspace owner.", "forbidden");
    return msg[1] === "discord" ? messageMember(ns, user, msg[2], await readJson()) : messageTiktok(ns, user, msg[2], await readJson());
  }
  throw fail(404, "Not found.", "not_found");
}
