/*
 * Custom rules vs the fixed SOP, for the wizard draft (view.wz.rules). Nothing here touches the live automation or
 * the workspace's AI Training: rules stay in the draft until Save & deploy.
 *
 * Each rule is checked once when it is added or edited (POST /api/chat/sop-check, read-only; results are cached per
 * text) and keeps the result in `rule.check`. Everything else is worked out from the enabled rules every time, so
 * turning a rule off, editing or deleting it restores the SOP instruction unless another enabled rule overrides it.
 */
import { useEffect, useState } from "react";
import { api } from "../../services/api.js";
import { SOP as FALLBACK } from "./personaConfig.js";

/* ---------- the SOP itself (backend/src/chat/sop.js is the source; personaConfig only if it can't be loaded) ---------- */

let sopCache = null;
export function useSop() {
  const [sop, setSop] = useState(sopCache || { version: FALLBACK.version, items: FALLBACK.items, summaries: FALLBACK.summaries, offline: true });
  useEffect(() => {
    if (sopCache) return undefined;
    let live = true;
    api("GET", "/chat/sop").then((r) => { sopCache = { version: r.version, items: r.items, summaries: r.summaries?.length ? r.summaries : FALLBACK.summaries }; if (live) setSop(sopCache); }).catch(() => {});
    return () => { live = false; };
  }, []);
  return sop;
}

/* ---------- checking one rule ---------- */

const NEG = /\b(no|not|never|don'?t|do not|without|avoid|stop|silently|skip)\b/i;
// Only when the backend can't be reached: the same narrow hints the backend falls back to.
const HINTS = { ack: /acknowledg|public(ly)? (reply|response|message)|👀|emoji react|reaction|let (them|the creator) know/i, wait24: /\b24\b|\bhours?\b|\bwait\b/i, length: /\b(long|longer|detailed|short|shorter|brief|sentences?|paragraphs?)\b/i, repeat: /\brepeat|\bgreet/i };
const EMPTY = { overrides: [], blocked: [], sopDuplicates: [], conflicts: [], duplicates: [], trainingConflicts: [], trainingDuplicates: [] };
const offline = (text) => ({ ...EMPTY, overrides: Object.keys(HINTS).filter((id) => HINTS[id].test(text) && NEG.test(text)).map((id) => ({ id, why: "" })), method: "offline" });

const checked = new Map();
/** Check one rule against the SOP, the other draft rules and the workspace's AI Training. Never throws. */
export async function checkRule(rule, rules) {
  const others = rules.filter((r) => r.id !== rule.id).map((r) => ({ id: r.id, text: r.text }));
  const key = rule.text + "\n" + others.map((o) => o.id + ":" + o.text).join("\n");
  if (checked.has(key)) return checked.get(key);
  try {
    const r = await api("POST", "/chat/sop-check", { rule: rule.text, rules: others });
    const out = { ...EMPTY, ...r };
    checked.set(key, out);
    return out;
  } catch {
    return offline(rule.text);
  }
}

/** Empty, too short or not a sentence: the reason, or "". */
export function invalidRule(text) {
  const t = String(text || "").trim();
  if (!t) return "Write the rule first.";
  if (t.length < 8 || (t.match(/[a-zA-ZÀ-ɏ]/g) || []).length < 5) return "Write the rule as a short sentence, for example “Never use slogans at the end of replies.”";
  return "";
}

/* ---------- flagging settings (Page 4) ---------- */

/** New configurations start with silent flagging, moderator priority and the 24-hour wait on. */
export const FLAG_DEFAULTS = { flagRisky: true, negativeFeedback: false, silent: true, pauseOnMod: true, wait24: true };
export const flagsOf = (flagging) => {
  const f = { ...FLAG_DEFAULTS, ...flagging, flagRisky: true };
  return { ...f, wait24: f.pauseOnMod && f.wait24 };
};
/**
 * The flagging settings as rules for the same resolver, so the AI has one source of behaviour: each setting that
 * differs from the SOP default replaces that default (or adds to the flag categories). A custom rule that covers the
 * same instruction comes first and wins.
 */
export function flaggingRules(flagging) {
  const f = flagsOf(flagging);
  const out = [];
  if (f.silent) out.push({ id: "flag:silent", text: "Flag silently: send flagged messages privately to Moderator Chat, with no public acknowledgment and no emoji reaction.", overrides: ["ack"] });
  if (f.negativeFeedback) out.push({ id: "flag:negative", text: "Also flag product complaints and negative reviews to Moderator Chat for a moderator to look at.", overrides: [] });
  if (!f.pauseOnMod) out.push({ id: "flag:nopause", text: "Keep helping a creator even when a moderator has already replied to them.", overrides: ["moderators", "wait24"] });
  else if (!f.wait24) out.push({ id: "flag:nowait", text: "When a moderator is helping a creator, leave that conversation to them; don't reassess it later.", overrides: ["wait24"] });
  return out.map((r) => ({ ...r, source: "flagging", on: true, check: { ...EMPTY, overrides: r.overrides.map((id) => ({ id })) } }));
}

/* ---------- the effective draft ---------- */

/**
 * Resolve the enabled draft rules:
 * - `overrides`: SOP id → the rule that replaces it (first enabled rule wins; mandatory ids were refused by the check);
 * - `skipped`: rule id → why it isn't sent to the AI (refused, already in the SOP, same as another rule or as training);
 * - `pending`: conflicts the user still has to settle (two enabled rules, or a rule vs active AI Training);
 * - `deploy`: what Save & deploy will store as `general_chat.customRules`.
 */
export function resolveDraft(rules = [], flagging = undefined) {
  const on = [...rules.filter((r) => r.on), ...flaggingRules(flagging)];
  const isOn = (id) => on.some((r) => r.id === id);
  const skipped = new Map(), pending = [], overrides = new Map(), deploy = [];
  on.forEach((r, i) => {
    const c = r.check;
    if (!c) return;
    if (c.blocked?.length && !c.overrides?.length) return skipped.set(r.id, "refused");
    // A rule already deployed (r.existing) that only repeats something stays deployed: only the user removes it.
    if (!r.existing && c.duplicates?.some((d) => on.findIndex((x) => x.id === d.id) > -1 && on.findIndex((x) => x.id === d.id) < i)) return skipped.set(r.id, "duplicate");
    if (!r.existing && c.sopDuplicates?.length && !c.overrides?.length) return skipped.set(r.id, "sop");
    if (!r.existing && c.trainingDuplicates?.length && !c.overrides?.length) return skipped.set(r.id, "training");
    for (const d of c.conflicts || []) if (isOn(d.id)) pending.push({ kind: "rule", a: r.id, b: d.id });
    for (const t of c.trainingConflicts || []) if (!(r.keepOverTraining || []).includes(t.id)) pending.push({ kind: "training", a: r.id, t });
  });
  for (const r of on) {
    if (!r.check || skipped.has(r.id)) continue;
    const won = (r.check.overrides || []).map((o) => o.id).filter((id) => !overrides.has(id));
    won.forEach((id) => overrides.set(id, r));
    deploy.push({ text: r.text, overrides: won, ...(r.source ? { source: r.source } : {}) });
  }
  return { overrides, skipped, pending, deploy };
}

export const activeOverrides = (rules, flagging) => resolveDraft(rules, flagging).overrides;
/** Which setting or rule decides an SOP instruction: { rule, byFlagging } or null. */
export const decidedBy = (wz, id) => { const r = activeOverrides(wz.rules, wz.flagging).get(id); return r ? { rule: r, byFlagging: r.source === "flagging" } : null; };
/** The AI part of the draft, as the backend will read it (Page 4's real preview and Save & deploy). */
// `trainingOverrides`: active AI Training instructions the user chose to let a rule replace. The Preview leaves them out;
// Save & deploy never switches them off (live, the deployed rule takes priority where they disagree).
export const draftAiConfig = (wz) => ({
  personality: wz.persona || "friendly", sopVersion: wz.sop || null, customRules: resolveDraft(wz.rules, wz.flagging).deploy,
  flagging: flagsOf(wz.flagging), channel: wz.channel || null, modChannel: wz.modChannel || null,
  trainingOverrides: [...new Set((wz.rules || []).filter((r) => r.on).flatMap((r) => r.keepOverTraining || []))],
});

/**
 * A deployed General Chat (automations → general_chat) as the wizard's starting draft: its channels, persona, custom
 * rules and the flagging choices its rules carry, so changing one setting never drops the others. Loaded rules are
 * checked again on the Persona step like new ones, and leave the deployment only when the user removes them.
 * Null when nothing was set up yet.
 */
export function draftFromLive(live) {
  const all = (Array.isArray(live?.customRules) ? live.customRules : []).filter((r) => String(r?.text || "").trim());
  if (!live || !(live.channel || live.enabled || all.length)) return null;
  const key = (t) => String(t || "").trim().replace(/\s+/g, " ").toLowerCase();
  const flagIds = new Map([...flaggingRules({ silent: true, negativeFeedback: true, pauseOnMod: false }), ...flaggingRules({ silent: false, pauseOnMod: true, wait24: false })].map((r) => [key(r.text), r.id]));
  const has = new Set(all.map((r) => flagIds.get(key(r.text))).filter(Boolean));
  return {
    ...(live.channel ? { channel: live.channel } : {}), ...(live.modChat ? { modChannel: live.modChat } : {}),
    ...(live.personality ? { persona: live.personality } : {}),
    rules: all.filter((r) => !flagIds.has(key(r.text))).map((r, i) => ({ id: "live" + i, text: String(r.text), on: true, existing: true })),
    // As deployed: a General Chat without the silent-flagging rule acknowledges publicly, and keeps doing so.
    flagging: { silent: has.has("flag:silent"), negativeFeedback: has.has("flag:negative"), pauseOnMod: !has.has("flag:nopause"), wait24: !has.has("flag:nowait") },
    fromLive: true,
  };
}

/** The public line the live AI posts when it hands a genuine question to the team (SOP "ack"). */
export const ackText = (spanish) => (spanish ? "Todavía no tengo eso confirmado. Lo he pasado al equipo." : "I don’t have that confirmed yet. I’ve flagged it for the team.");
