/*
 * Provider webhooks: verified, stored once per provider event id, then applied.
 *
 *   - The signature is checked on the RAW body before anything is parsed or stored.
 *   - billing_events has a unique (provider, external_event_id): a retried delivery is answered
 *     200 without being applied again. A delivery still being processed gets 409 (retry later).
 *   - A temporary failure (provider API down while reading the membership) is stored as 'failed' and
 *     answered 500, so the provider retries (Whop: ~12 times over ~3 days). Admins can retry too.
 *   - An event whose brand can't be identified is stored as 'unmatched' and answered 200, for an
 *     admin to reconcile. It never touches any brand.
 */
import { randomUUID } from "node:crypto";
import { sql } from "./db.js";
import { billingConfig } from "./config.js";
import { PROVIDERS } from "./providers/index.js";
import { realMode } from "./entitlements.js";
import { applyEvent } from "./service.js";

const now = () => new Date().toISOString();
const MAX_RAW = 1024 * 1024;
const q = {
  insert: sql.prepare("INSERT INTO billing_events (id, provider, external_event_id, type, status, attempts, payload, received_at) VALUES (?, ?, ?, ?, 'received', 0, ?, ?) ON CONFLICT (provider, external_event_id) DO NOTHING"),
  get: sql.prepare("SELECT * FROM billing_events WHERE provider = ? AND external_event_id = ?"),
  byId: sql.prepare("SELECT * FROM billing_events WHERE id = ?"),
  start: sql.prepare("UPDATE billing_events SET status = 'received', attempts = attempts + 1 WHERE id = ?"),
  finish: sql.prepare("UPDATE billing_events SET status = ?, ns = ?, error = ?, processed_at = ? WHERE id = ?"),
  recent: sql.prepare("SELECT id, provider, external_event_id, type, ns, status, attempts, error, received_at, processed_at FROM billing_events WHERE (? = '' OR status = ?) ORDER BY received_at DESC LIMIT ?"),
  counts: sql.prepare("SELECT status, COUNT(*) AS n FROM billing_events GROUP BY status"),
  last: sql.prepare("SELECT received_at, type, status FROM billing_events WHERE provider = ? ORDER BY received_at DESC LIMIT 1"),
};
const IN_FLIGHT_MS = 60_000;

/** Read the request body as bytes (the signature covers the exact bytes). */
export async function readRaw(req) {
  const parts = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_RAW) throw Object.assign(new Error("Payload too large."), { status: 413, code: "too_large" });
    parts.push(chunk);
  }
  return Buffer.concat(parts);
}

async function applyStored(provider, row, event) {
  q.start.run(row.id);
  try {
    const n = await provider.normalize(event);
    const r = await applyEvent(provider, { ...n, mode: realMode() });
    q.finish.run(r.status, r.ns || null, r.reason || null, now(), row.id);
    return r;
  } catch (e) {
    // A brand mismatch or unknown plan won't fix itself on retry: park it for an admin.
    const permanent = e.code === "ns_mismatch" || e.code === "unknown_plan";
    q.finish.run(permanent ? "unmatched" : "failed", null, String(e.message).slice(0, 500), now(), row.id);
    if (permanent) return { status: "unmatched" };
    throw Object.assign(new Error("Temporary failure; please retry."), { status: 500, code: "retry" });
  }
}

/** Handle one delivery. Returns the JSON body to answer with (2xx), or throws with a status. */
export async function handleWebhook(providerId, raw, headers) {
  const provider = PROVIDERS[providerId];
  if (!provider?.implemented || billingConfig().provider !== providerId) throw Object.assign(new Error("Not found."), { status: 404, code: "not_found" });
  const event = provider.verifyWebhook(raw, headers); // throws 401 on a bad signature: nothing stored
  q.insert.run("evt_" + randomUUID(), provider.id, event.id, event.type, JSON.stringify(event), now());
  const row = q.get.get(provider.id, event.id);
  if (["processed", "ignored", "unmatched"].includes(row.status) && row.attempts > 0) return { ok: true, duplicate: true };
  if (row.status === "received" && row.attempts > 0 && Date.now() - Date.parse(row.received_at) < IN_FLIGHT_MS) {
    throw Object.assign(new Error("Already processing."), { status: 409, code: "in_flight" });
  }
  const r = await applyStored(provider, row, event);
  return { ok: true, status: r.status };
}

/** Admin: apply a stored event again (after fixing configuration, or a failed delivery). */
export async function retryEvent(id) {
  const row = q.byId.get(id);
  if (!row) throw Object.assign(new Error("No such event."), { status: 404, code: "not_found" });
  const provider = PROVIDERS[row.provider];
  if (!provider?.implemented) throw Object.assign(new Error("That provider isn’t available."), { status: 409, code: "provider_unavailable" });
  return applyStored(provider, row, JSON.parse(row.payload));
}

export const recentEvents = (status = "", limit = 50) => q.recent.all(status, status, Math.min(200, limit));
export const eventCounts = () => Object.fromEntries(q.counts.all().map((r) => [r.status, r.n]));
export const lastEvent = (provider) => q.last.get(provider) || null;
