/*
 * Euka, for TikTok Shop DMs. KREO has no TikTok Shop messaging access of its own, so a brand connects
 * its Euka account (Settings → CRM → Connect Euka) and KREO sends creators TikTok Shop DMs through
 * Euka's inbox, from the TikTok Shop the brand connected in Euka. Replies come back the same way.
 *
 * Connecting is Euka's own sign-in (OAuth 2.1 with PKCE, through Euka's MCP server). KREO registers
 * itself with Euka once per address, the brand signs in on Euka's page, and the tokens are kept
 * encrypted on the server (never sent to the browser). They renew themselves; if Euka stops accepting
 * them, the brand is asked to connect again.
 *
 *   POST   /api/euka/connect        { origin } → { url }  the Euka sign-in page (owners and admins)
 *   GET    /api/euka/callback       Euka sends the brand back here (public; the state proves who it is)
 *   GET    /api/euka                the connection: brand, store, who connected it
 *   PUT    /api/euka                { brandId } pick which Euka brand to send from
 *   DELETE /api/euka                disconnect (the tokens are deleted)
 *
 * EUKA_MCP_URL points at Euka's MCP server (https://app.euka.ai/api/mcp by default; tests use a fake).
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { sql, store } from "./store.js";
import { crmKeys, seal, unseal } from "./crmKeys.js";
import * as audit from "./audit.js";

const MCP = () => process.env.EUKA_MCP_URL || "https://app.euka.ai/api/mcp";
const PLATFORM = "_platform";
const fail = (status, message, code = "bad_request") => Object.assign(new Error(message), { status, code });
const now = () => new Date().toISOString();
const b64url = (buf) => Buffer.from(buf).toString("base64url");

sql.exec(`
  CREATE TABLE IF NOT EXISTS euka_tokens (
    ns TEXT PRIMARY KEY, enc TEXT NOT NULL, connected_at TEXT NOT NULL
  );
`);
const q = {
  get: sql.prepare("SELECT enc, connected_at FROM euka_tokens WHERE ns = ?"),
  put: sql.prepare("INSERT INTO euka_tokens (ns, enc, connected_at) VALUES (?, ?, ?) ON CONFLICT (ns) DO UPDATE SET enc = excluded.enc"),
  del: sql.prepare("DELETE FROM euka_tokens WHERE ns = ?"),
};
function tokens(ns) {
  const row = ns && q.get.get(ns);
  if (!row) return null;
  try { return JSON.parse(unseal(row.enc)); } catch { return null; }
}
const saveTokens = (ns, t) => q.put.run(ns, seal(JSON.stringify(t)), now());

/** What the browser may see about the connection. */
const info = (ns) => store.get(ns, "integrations/euka") || null;
const setInfo = (ns, patch) => store.set(ns, "integrations/euka", { ...(info(ns) || {}), ...patch });
export const eukaConnected = (ns) => Boolean(tokens(ns) && info(ns)?.brandId && !info(ns)?.expired);
/** The Euka brand a workspace reads and sends from, with its stores: { brandId, brandName, stores, store } or null. */
export const eukaBrand = (ns) => {
  const i = info(ns);
  if (!i?.brandId) return null;
  const b = (i.brands || []).find((x) => x.brandId === i.brandId);
  return { brandId: i.brandId, brandName: i.brandName, stores: b?.stores || (i.store ? [i.store] : []), store: i.store || null };
};

/* ---------------------------------------------------------------- OAuth */
let meta = null; // { at, value: { authorization_endpoint, token_endpoint, registration_endpoint, resource } }
async function discover() {
  if (meta && Date.now() - meta.at < 3600_000) return meta.value;
  const mcp = new URL(MCP());
  const pr = await fetch(`${mcp.origin}/.well-known/oauth-protected-resource`, { signal: AbortSignal.timeout(15_000) }).then((r) => r.json());
  const as = new URL(pr.authorization_servers[0]);
  const path = as.pathname.replace(/\/$/, "");
  let am = null;
  for (const u of [`${as.origin}/.well-known/oauth-authorization-server${path}`, `${as.origin}${path}/.well-known/oauth-authorization-server`, `${as.origin}/.well-known/openid-configuration${path}`]) {
    try {
      const r = await fetch(u, { signal: AbortSignal.timeout(15_000) });
      if (r.ok) { am = await r.json(); if (am.token_endpoint) break; }
    } catch { /* next */ }
  }
  if (!am?.token_endpoint) throw fail(502, "Couldn’t find Euka’s sign-in page. Try again in a moment.", "euka_unreachable");
  meta = { at: Date.now(), value: { ...am, resource: pr.resource || MCP() } };
  return meta.value;
}

/** KREO's client id at Euka for one callback address (registered once, then reused). */
async function clientFor(redirectUri) {
  const path = "settings/euka-clients";
  const all = store.get(PLATFORM, path) || {};
  if (all[redirectUri]?.clientId) return all[redirectUri];
  const m = await discover();
  if (!m.registration_endpoint) throw fail(502, "Euka doesn’t accept new apps right now.", "euka_no_registration");
  const r = await fetch(m.registration_endpoint, {
    method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(15_000),
    body: JSON.stringify({ client_name: "KREO", redirect_uris: [redirectUri], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.client_id) {
    console.error("[euka] registration", r.status, JSON.stringify(j).slice(0, 300));
    throw fail(502, "Euka didn’t let KREO register for sign-in. Try again, or contact Euka support.", "euka_registration");
  }
  all[redirectUri] = { clientId: j.client_id, clientSecret: j.client_secret || null, at: now() };
  store.set(PLATFORM, path, all);
  return all[redirectUri];
}

const pending = new Map(); // state → { ns, verifier, redirectUri, origin, by, at }

async function connect(ns, user, body) {
  let origin;
  try { origin = new URL(String(body?.origin || "")).origin; } catch { throw fail(400, "Missing the app’s address."); }
  if (!/^https?:/.test(origin)) throw fail(400, "Missing the app’s address.");
  const redirectUri = `${origin}/api/euka/callback`;
  const [m, client] = [await discover(), await clientFor(redirectUri)];
  const verifier = b64url(randomBytes(32));
  const state = b64url(randomBytes(24));
  for (const [k, v] of pending) if (Date.now() - v.at > 15 * 60_000) pending.delete(k);
  pending.set(state, { ns, forData: body?.forData === true, verifier, redirectUri, origin, by: user.name, clientId: client.clientId, clientSecret: client.clientSecret, at: Date.now() });
  const u = new URL(m.authorization_endpoint);
  Object.entries({
    response_type: "code", client_id: client.clientId, redirect_uri: redirectUri, state,
    code_challenge: b64url(createHash("sha256").update(verifier).digest()), code_challenge_method: "S256",
    scope: "openid email profile offline_access", resource: m.resource,
  }).forEach(([k, v]) => u.searchParams.set(k, v));
  return { url: u.toString() };
}

async function tokenRequest(params, client) {
  const m = await discover();
  const form = new URLSearchParams({ ...params, client_id: client.clientId, ...(client.clientSecret ? { client_secret: client.clientSecret } : {}) });
  const r = await fetch(m.token_endpoint, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" }, body: form, signal: AbortSignal.timeout(20_000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw Object.assign(new Error(j.error_description || j.error || `token ${r.status}`), { status: r.status });
  return {
    access: j.access_token, refresh: j.refresh_token || params.refresh_token || null,
    expiresAt: Date.now() + (Number(j.expires_in) || 3600) * 1000, clientId: client.clientId, clientSecret: client.clientSecret || null,
  };
}

/** Euka sent the brand back: swap the code for tokens, then pick the Euka brand. Returns where to send the browser. */
export async function eukaCallback(url) {
  const st = pending.get(url.searchParams.get("state") || "");
  const back = (origin, result) => `${origin}/?euka=${result}#workspace`;
  if (!st) return back("", "expired"); // same address the callback came in on
  pending.delete(url.searchParams.get("state"));
  if (url.searchParams.get("error")) return back(st.origin, "denied");
  try {
    const t = await tokenRequest({ grant_type: "authorization_code", code: url.searchParams.get("code") || "", redirect_uri: st.redirectUri, code_verifier: st.verifier, resource: (await discover()).resource }, { clientId: st.clientId, clientSecret: st.clientSecret });
    saveTokens(st.ns, t);
    const brands = await listBrands(st.ns);
    const pick = brands.find((b) => b.stores?.length) || brands[0];
    setInfo(st.ns, { brands, brandId: pick?.brandId || null, brandName: pick?.brandName || null, store: pick?.stores?.[0] || null, connectedAt: now(), by: st.by, expired: false, error: brands.length ? null : "This Euka account has no brands." });
    // Connected from CRM & data with Euka picked: Euka becomes where the workspace's shop data comes from.
    if (st.forData && pick) {
      const had = crmKeys.info(st.ns)?.provider;
      crmKeys.save(st.ns, "euka", "oauth:" + pick.brandId, pick.stores?.length || 1);
      const from = { cruva: "Cruva", reacher: "Reacher" }[had];
      audit.log(st.ns, { type: "user", name: st.by }, { category: "security", action: had ? "crm.key_change" : "crm.connect", label: `Euka (${pick.brandName})`, summary: `${from ? `Switched the CRM from ${from} to` : "Connected"} Euka (${pick.brandName}) as the data source` });
    }
    return back(st.origin, brands.length ? "connected" : "nobrand");
  } catch (e) {
    console.error("[euka] callback", e.message);
    return back(st.origin, "failed");
  }
}

/** A valid access token, renewing it when it's about to run out. */
async function accessToken(ns, force = false) {
  const t = tokens(ns);
  if (!t) throw fail(400, "Connect Euka in Settings → CRM to send TikTok Shop DMs.", "euka_off");
  if (!force && t.expiresAt - Date.now() > 60_000) return t.access;
  if (!t.refresh) { setInfo(ns, { expired: true }); throw fail(401, "Your Euka sign-in ran out. Connect Euka again in Settings → CRM.", "euka_expired"); }
  try {
    const next = await tokenRequest({ grant_type: "refresh_token", refresh_token: t.refresh }, { clientId: t.clientId, clientSecret: t.clientSecret });
    saveTokens(ns, next);
    return next.access;
  } catch (e) {
    console.error("[euka] refresh", e.message);
    if (e.status === 400 || e.status === 401) { setInfo(ns, { expired: true }); throw fail(401, "Your Euka sign-in ran out. Connect Euka again in Settings → CRM.", "euka_expired"); }
    throw fail(502, "Couldn’t reach Euka. Try again in a moment.", "euka_unreachable");
  }
}

/* ---------------------------------------------------------------- MCP (Streamable HTTP) */
/** Open an MCP session with the workspace's Euka sign-in, run `fn(call)`. `call(tool, args)` resolves the tool's JSON (or text). */
export async function withEuka(ns, fn, retried = false) {
  const token = await accessToken(ns);
  let session = null;
  let nextId = 1;
  const post = async (body) => {
    const r = await fetch(MCP(), {
      method: "POST", signal: AbortSignal.timeout(90_000),
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-06-18", ...(session ? { "Mcp-Session-Id": session } : {}) },
      body: JSON.stringify(body),
    });
    if (r.status === 401) throw Object.assign(new Error("unauthorized"), { status: 401 });
    session = r.headers.get("mcp-session-id") || session;
    if (body.id === undefined) return null;
    const text = await r.text();
    if (!r.ok) throw fail(502, `Euka answered ${r.status}.`, "euka_error");
    let msg = null;
    if (/event-stream/.test(r.headers.get("content-type") || "")) {
      for (const block of text.split(/\r?\n\r?\n/)) {
        const data = block.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n");
        if (!data) continue;
        try { const j = JSON.parse(data); if (j.id === body.id) msg = j; } catch { /* skip */ }
      }
    } else {
      try { msg = JSON.parse(text); } catch { /* bad */ }
    }
    if (!msg) throw fail(502, "Euka sent an answer KREO couldn’t read.", "euka_error");
    if (msg.error) throw fail(502, "Euka: " + (msg.error.message || "error"), "euka_error");
    return msg.result;
  };
  try {
    await post({ jsonrpc: "2.0", id: nextId++, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "kreo", version: "1.0" } } });
    await post({ jsonrpc: "2.0", method: "notifications/initialized" });
    const call = async (name, args) => {
      const out = await post({ jsonrpc: "2.0", id: nextId++, method: "tools/call", params: { name, arguments: args } });
      const text = (out?.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
      if (out?.isError) throw fail(502, "Euka: " + (text || `${name} failed`).slice(0, 300), "euka_tool");
      const structured = out?.structuredContent;
      let j = structured ?? null;
      if (j == null) { try { j = JSON.parse(text); } catch { return text; } }
      return j && typeof j === "object" && "result" in j && Object.keys(j).length === 1 ? j.result : j;
    };
    return await fn(call);
  } catch (e) {
    if (e.status === 401 && !retried) { await accessToken(ns, true); return withEuka(ns, fn, true); }
    if (e.status === 401) { setInfo(ns, { expired: true }); throw fail(401, "Euka stopped accepting KREO’s sign-in. Connect Euka again in Settings → CRM.", "euka_expired"); }
    throw e;
  }
}

async function listBrands(ns) {
  const out = await withEuka(ns, (call) => call("list_accessible_brands", {}));
  return (Array.isArray(out) ? out : out?.brands || []).map((b) => ({ brandId: b.brandId, brandName: b.brandName, stores: (b.stores || []).map((s) => ({ storeId: s.storeId, storeName: s.storeName, region: s.region })) }));
}

/* ---------------------------------------------------------------- TikTok Shop DMs */
const idOf = (o) => o?.id || o?.member?.id || o?.memberId || o?.data?.id || null;

/**
 * Send one creator a TikTok Shop DM through Euka: add them to the brand's Euka CRM by handle (or reuse
 * them), queue the DM, and wait briefly for Euka to report it delivered. Resolves { ok, memberId, taskId, queued, error }.
 */
export async function eukaSendDm(ns, { handle, name, text, memberId }) {
  const brandId = info(ns)?.brandId;
  if (!brandId) throw fail(400, "Pick which Euka brand to send from in Settings → CRM.", "euka_no_brand");
  return withEuka(ns, async (call) => {
    let mid = memberId;
    if (!mid) {
      const m = await call("create_member", { brandId, social: { tiktok: handle }, source: "MANUAL", ...(name ? { info: { fullName: String(name).slice(0, 80) } } : {}) });
      mid = idOf(m);
      if (!mid) throw fail(502, "Euka didn’t add @" + handle + " to your Euka CRM.", "euka_member");
    }
    const sent = await call("broadcast_inbox_message", { brandId, channel: "TiktokDM", memberIds: [mid], message: text, idempotencyKey: randomUUID(), status: "OPEN" });
    const taskId = sent?.taskId || sent?.id || sent?.task?.id || null;
    if (!taskId) return { ok: true, memberId: mid, taskId: null, queued: true };
    for (let i = 0; i < 6; i++) {
      await new Promise((r) => setTimeout(r, i ? 2000 : 1200));
      const st = await call("get_task_status", { brandId, taskId }).catch(() => null);
      const s = String(st?.status || st?.task?.status || "").toLowerCase();
      if (s === "succeeded") return { ok: true, memberId: mid, taskId, queued: false };
      if (s === "failed" || s === "partially_failed") {
        const why = st?.error || st?.errors?.[0]?.message || st?.failures?.[0]?.reason || st?.message || "TikTok didn’t accept it";
        return { ok: false, memberId: mid, taskId, error: String(typeof why === "string" ? why : JSON.stringify(why)).slice(0, 200) };
      }
    }
    return { ok: true, memberId: mid, taskId, queued: true };
  });
}

/** Reply on the creator's TikTok DM thread in Euka. */
export async function eukaReply(ns, threadId, text) {
  const brandId = info(ns)?.brandId;
  return withEuka(ns, (call) => call("reply_to_inbox_thread", { brandId, threadId, message: text, idempotencyKey: randomUUID() }));
}

/** Creators who answered: the brand's TikTok DM threads with these members whose newest message is theirs. */
export async function eukaReplies(ns, memberIds) {
  const brandId = info(ns)?.brandId;
  if (!brandId || !memberIds.length) return [];
  const out = await withEuka(ns, (call) => call("list_inbox_threads", {
    brandId, plainText: true, limit: 100, include: { lastMessage: true, members: true },
    filters: { channel: "TiktokDM", memberIds: memberIds.slice(0, 100), needsReply: true },
  }));
  const threads = Array.isArray(out) ? out : out?.threads || out?.items || out?.data || [];
  return threads.map((t) => {
    const raw = JSON.stringify(t);
    const memberId = memberIds.find((id) => raw.includes(id)) || null;
    const lm = t.lastMessage || {};
    const textOf = lm.data?.text || lm.text || lm.payload?.textPlain || lm.body || "";
    return { threadId: t.id, memberId, text: String(textOf).slice(0, 1000), at: lm.createdAt || t.updatedAt || now() };
  }).filter((r) => r.memberId);
}

/* ---------------------------------------------------------------- routes */
export async function eukaRoute({ p, m, user, readJson }) {
  const ns = user.workspace;
  const admin = user.role === "Owner" || user.role === "Admin";
  const needAdmin = () => { if (!admin) throw fail(403, "Only the workspace owner or an admin can connect Euka.", "forbidden"); };
  if (p === "/api/euka" && m === "GET") return { connection: info(ns), connected: eukaConnected(ns) };
  if (p === "/api/euka/connect" && m === "POST") { needAdmin(); return connect(ns, user, await readJson()); }
  if (p === "/api/euka" && m === "PUT") {
    needAdmin();
    const { brandId } = await readJson();
    const b = (info(ns)?.brands || []).find((x) => x.brandId === brandId);
    if (!b) throw fail(400, "That Euka brand isn’t in this account.");
    setInfo(ns, { brandId: b.brandId, brandName: b.brandName, store: b.stores?.[0] || null });
    return { connection: info(ns), connected: eukaConnected(ns) };
  }
  if (p === "/api/euka" && m === "DELETE") {
    needAdmin();
    q.del.run(ns);
    store.remove(ns, "integrations/euka");
    if (crmKeys.info(ns)?.provider === "euka") crmKeys.remove(ns); // its data came from this sign-in
    return { connection: null, connected: false };
  }
  throw fail(404, "Not found.", "not_found");
}
