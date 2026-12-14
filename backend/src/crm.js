/*
 * CRM data (TikTok Shop analytics). A workspace with a Cruva key (its own, connected in
 * setup or Settings, or the server's CRUVA_API_KEY for allowed owners) reads the live
 * Cruva API (https://cruva.com/docs/api); every other workspace gets the deterministic
 * sample data (crm/sample.js), in the same shapes.
 *
 * The live Cruva client and key check live in crm/cruva.js, the shapes every client shares
 * in crm/shapes.js. This file picks a workspace's client and keeps one per key.
 */
import { createHash } from "node:crypto";
import { store } from "./store.js";
import { crmKeys } from "./crmKeys.js";
import { makeEuka, makeReacher } from "./crmMore.js";
import { eukaBrand, eukaConnected } from "./euka.js";
import { sample } from "./crm/sample.js";
import { makeLive } from "./crm/cruva.js";
import { withPaging } from "./crm/paging.js";

export { EMPTY_CREATOR, isDate, productLabel, rangeOrThrow } from "./crm/shapes.js";
export { sampleDiscordMembers } from "./crm/sample.js";
export { verifyCruvaKey } from "./crm/cruva.js";

/*
 * Which Cruva key a workspace reads with:
 *   1. the key its owner connected in setup or Settings (stored encrypted, see crmKeys.js);
 *   2. otherwise the server-wide CRUVA_API_KEY, but only for owners listed in
 *      CRUVA_ALLOWED_EMAILS (comma-separated; team members share their owner's workspace);
 *   3. otherwise none, and the workspace sees the sample data.
 */
const allowed = () => new Set(String(process.env.CRUVA_ALLOWED_EMAILS || "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean));
const envKeyFor = (ns) => (process.env.CRUVA_API_KEY && ns && allowed().has(String(store.owner(ns)?.email || "").toLowerCase()) ? process.env.CRUVA_API_KEY : null);

/** The Cruva API key a workspace's data is read with, or null for sample data. Server-side only. */
export const cruvaKeyFor = (ns) => crmKeys.key(ns, "cruva") || envKeyFor(ns);

// Every CRM answers the same tools: the sample set, plus paged and by-handle creator reads (crm/paging.js adds
// them over listCreators where the CRM has no native ones).
const TOOLS = [...Object.keys(sample), "creatorsPage", "findCreators"];
const wrap = (raw) => { const impl = withPaging(raw); return Object.fromEntries(TOOLS.map((name) => [name, async (input = {}) => impl[name](input)])); };
const SAMPLE = wrap(sample);
const clients = new Map(); // sha256(key) → wrapped live tools; one client (and cache) per key
const keyId = (key) => createHash("sha256").update(key).digest("hex");
function liveTools(key) {
  const id = keyId(key);
  if (!clients.has(id)) {
    if (clients.size > 200) clients.delete(clients.keys().next().value);
    clients.set(id, wrap(makeLive(key)));
  }
  return clients.get(id);
}
/** Drop a key's client and cache (after it's replaced or disconnected). */
export const forgetCruvaKey = (key) => key && clients.delete(keyId(key));

/** The CRM tools for a workspace. Every tool resolves its data (a Promise either way). */
export const crmFor = (ns) => {
  const src = crmSource(ns);
  if (src === "reacher") return otherTools("reacher:" + keyId(crmKeys.key(ns, "reacher")), () => makeReacher(crmKeys.key(ns, "reacher")));
  if (src === "euka") return otherTools("euka:" + ns, () => makeEuka(ns, () => eukaBrand(ns)));
  const key = cruvaKeyFor(ns);
  return key ? liveTools(key) : SAMPLE;
};

/** Reacher and Euka clients (crmMore.js), one per key or workspace, kept like the Cruva ones. */
const others = new Map();
function otherTools(id, make) {
  if (!others.has(id)) {
    if (others.size > 200) others.delete(others.keys().next().value);
    others.set(id, wrap(make()));
  }
  return others.get(id);
}
/** Drop a workspace's Reacher or Euka client (after its key is replaced or it's disconnected). */
export function forgetOtherCrm(ns, key) {
  if (key) others.delete("reacher:" + keyId(key));
  others.delete("euka:" + ns);
}

/**
 * Where a workspace's data comes from: "cruva", "reacher", "euka" or "sample".
 * Reacher needs its saved key; Euka needs the workspace's Euka sign-in to still work.
 */
export const crmSource = (ns) => {
  const p = crmKeys.info(ns)?.provider;
  if (p === "reacher" && crmKeys.key(ns, "reacher")) return "reacher";
  if (p === "euka" && eukaConnected(ns)) return "euka";
  return cruvaKeyFor(ns) ? "cruva" : "sample";
};

/** The workspace's shop object for an id (falls back to its first shop). */
export async function shopFor(ns, id) {
  const list = await crmFor(ns).listShops();
  return list.find((s) => s.id === id) || list[0] || null;
}
