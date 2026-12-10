/**
 * The automation wizard's preview session, as one store document per Discord server: `chatpreview/<guildId>`
 * `{ session, real, draft, modChannel, startedBy, at, events: [{ flag, ref, status, text, by, at }] }`.
 *
 * It ties Preview Test flags (chat_flags with source "preview" and message id "pv:<session>:<message ref>") to the
 * browser preview that raised them. A moderator's approved answer is written here as an event (never posted in
 * Discord), and the wizard picks it up from the live store. Starting a new session or resetting the preview
 * replaces `session`, so answers to an older session are refused. Only the server writes this document.
 */

import { store } from "../store.js";

export const PREVIEW_PATH = (gid) => "chatpreview/" + gid;
export const SESSION_RE = /^[a-z0-9-]{8,64}$/;
export const previewDoc = (ns, gid) => store.get(ns, PREVIEW_PATH(gid)) || null;
export const isPreviewFlag = (f) => f?.source === "preview";
/** "pv:<session>:<ref>" → { session, ref } */
export function previewKey(f) {
  const m = /^pv:([a-z0-9-]{8,64}):(.{1,40})$/.exec(String(f?.message_id || ""));
  return m ? { session: m[1], ref: m[2] } : null;
}
/** Is this Preview Test flag's session still the open one, with the real Moderator Chat connected? */
export function previewLive(ns, f) {
  const k = previewKey(f), doc = previewDoc(ns, f.guild_id);
  return !!(k && doc?.real && doc.session === k.session);
}
/** Record what happened to a Preview Test flag, for the wizard. */
export function previewEvent(ns, f, { status, text = "", by = "" }) {
  const k = previewKey(f), doc = previewDoc(ns, f.guild_id);
  if (!k || doc?.session !== k.session) return false;
  const events = [...(doc.events || []).filter((e) => !(e.flag === f.id && e.status === status)), { flag: f.id, ref: k.ref, status, text: String(text).slice(0, 1900), by: String(by).slice(0, 80), at: new Date().toISOString() }].slice(-100);
  store.set(ns, PREVIEW_PATH(f.guild_id), { ...doc, events });
  return true;
}
