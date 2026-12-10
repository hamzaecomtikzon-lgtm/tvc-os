/*
 * General chat settings: the `general_chat` automation's saved values, with defaults for everything
 * a workspace saved before these options existed, and every number kept inside safe bounds.
 * Nothing here is trusted from the browser: the bot only ever reads settings through chatSettings().
 */
import { autosOf, cfgOf } from "../jobs/shared.js";
import { store } from "../store.js";

export const LEVELS = ["low", "balanced", "high"];
export const PERSONALITIES = {
  friendly: "Warm, upbeat and approachable, like a community manager who knows everyone by name.",
  professional: "Clear, calm and polished. Friendly, but never slangy or over-excited.",
  hype: "High energy and encouraging. Celebrates wins and keeps creators motivated, without being cringe.",
  chill: "Laid-back and low-key. Short, relaxed answers, light humor.",
  // The setup wizard's personas ("friendly" above is its Friendly Community Manager). Style only: the SOP, the
  // brand's rules and the facts the AI may state are the same whichever persona is chosen.
  coach: "Supportive coach: empathetic and encouraging, with a warm, semi-casual tone. When a creator is struggling, name the difficulty in a few words, then guide them to one concrete next step they can try today. Celebrate real progress briefly; never end with pep-talk slogans or generic motivation.",
  advisor: "Direct performance advisor: concise, practical and results-focused, slightly more formal than casual. Lead with the most likely cause or the next action (views, product clicks, hook, pitch, call to action, conversion), skip small talk and filler, and rarely use emoji. Specific beats encouraging.",
  calm: "Calm moderator: neutral, patient and professional. Keep an even, respectful tone, de-escalate tension, restate the community guidelines plainly when needed, and avoid slang, jokes and emoji. Clear and fair, never cold.",
};
export const RISKS = ["low", "medium", "high", "critical"];
export const riskRank = (r) => Math.max(0, RISKS.indexOf(r));

const DEFAULTS = {
  replyTo: "questions", dailyCap: 300, voice: "", knowledge: "",
  escalate: "refunds, missing commission, payment, complaints, legal, medical claims",
  personality: "friendly", frequency: "balanced", delayMin: 5, delayMax: 60,
  detect: true, modSensitivity: "balanced", approval: true, modChat: "", modRole: "",
  // The periodic second look at messages the quick filter skipped: off until the workspace switches it on.
  review: false, reviewEvery: 5, reviewBudget: 60,
};

/** How often the bot may join in without being asked, per "Response frequency". */
const FREQUENCY = {
  low: { cooldownMs: 10 * 60_000, perHour: 8, confidence: 15 },
  balanced: { cooldownMs: 3 * 60_000, perHour: 25, confidence: 0 },
  high: { cooldownMs: 45_000, perHour: 60, confidence: -10 },
};
/** The lowest risk level that is sent to the moderators, per "Moderation sensitivity". */
const MIN_RISK = { low: "high", balanced: "medium", high: "low" };

const pick = (v, list, dflt) => (list.includes(v) ? v : dflt);
const num = (v, lo, hi, dflt) => (Number.isFinite(Number(v)) && v !== "" && v != null ? Math.max(lo, Math.min(hi, Number(v))) : dflt);
const text = (v, max) => String(v ?? "").slice(0, max);

/** Tidy a saved `general_chat` object. Unknown or out-of-range values fall back to the defaults. */
export function normalize(raw = {}) {
  const s = { ...DEFAULTS, ...(raw || {}) };
  const delayMin = Math.round(num(s.delayMin, 0, 300, DEFAULTS.delayMin));
  const delayMax = Math.round(Math.max(delayMin, num(s.delayMax, 1, 600, DEFAULTS.delayMax)));
  const frequency = pick(s.frequency, LEVELS, "balanced");
  const modSensitivity = pick(s.modSensitivity, LEVELS, "balanced");
  return {
    enabled: !!s.enabled, channel: text(s.channel, 32),
    replyTo: pick(s.replyTo, ["mentions", "questions", "all"], "questions"),
    dailyCap: Math.round(num(s.dailyCap, 1, 5000, DEFAULTS.dailyCap)),
    voice: text(s.voice, 600), knowledge: text(s.knowledge, 4000), escalate: text(s.escalate, 600),
    personality: pick(s.personality, Object.keys(PERSONALITIES), "friendly"),
    frequency, delayMin, delayMax,
    detect: s.detect !== false, modSensitivity, approval: s.approval !== false,
    modChat: /^\d{5,25}$/.test(s.modChat || "") ? s.modChat : "",
    modRole: /^\d{5,25}$/.test(s.modRole || "") ? s.modRole : "",
    // At most one review call per channel every `reviewEvery` minutes, and `reviewBudget` calls a day.
    review: s.review === true, reviewEvery: Math.round(num(s.reviewEvery, 2, 8, DEFAULTS.reviewEvery)), reviewBudget: Math.round(num(s.reviewBudget, 1, 500, DEFAULTS.reviewBudget)),
    // The brand's custom rules and the customizable SOP instructions each replaces (sop.js). Written by Save & deploy
    // only, so empty (and the prompt unchanged) until then. `sopOverrides` is the earlier shape, still read.
    customRules: (Array.isArray(s.customRules) ? s.customRules : []).slice(0, 30).map((r) => ({ text: text(r?.text, 500), overrides: (Array.isArray(r?.overrides) ? r.overrides : []).slice(0, 10).map((x) => text(x, 32)) })).filter((r) => r.text.trim()),
    sopOverrides: (Array.isArray(s.sopOverrides) ? s.sopOverrides : []).slice(0, 20).map((o) => ({ id: text(o?.id, 32), rule: text(o?.rule, 500) })).filter((o) => o.id && o.rule.trim()),
    pace: FREQUENCY[frequency],
    minRisk: MIN_RISK[modSensitivity],
    // How sure the bot must be before joining a conversation nobody invited it into.
    threshold: (s.replyTo === "all" ? 55 : 70) + FREQUENCY[frequency].confidence,
  };
}

/** The general chat settings of a workspace's server, ready to use. */
export function chatSettings(ns, gid) {
  const s = normalize(autosOf(ns, gid).general_chat);
  // Flags go to the Moderator Chat picked for general chat, or else the approvals channel the workspace already has.
  // Information a server manager saved from a moderator's instruction counts as brand knowledge until it expires.
  const now = Date.now();
  // Notes saved before AI Training existed. They all carry an end date (90 days at most) and are not created any more.
  const notes = (store.get(ns, "chatnotes/" + gid)?.items || []).filter((n) => n.status === "active" && n.until && Date.parse(n.until) > now);
  const knowledge = notes.length ? [s.knowledge, "Confirmed by the team (each valid until its date):", ...notes.map((n) => `- ${n.text} (until ${n.until.slice(0, 10)})`)].filter(Boolean).join("\n") : s.knowledge;
  return { ...s, knowledge, flagChannel: s.modChat || cfgOf(ns, gid).modChannel || "" };
}

/* ---------- response delays ---------- */

// Test runs shrink every wait (CHAT_DELAY_SCALE=0.01); normal runs never set it.
export const SCALE = Math.max(0.001, Number(process.env.CHAT_DELAY_SCALE) || 1);
export const TIERS = ["simple", "normal", "complex"];
// Each tier's slice of the workspace's min–max delay. With the default 5–60s: 5–15s, 15–35s, 30–60s.
const SLICE = { simple: [0, 0.182], normal: [0.182, 0.546], complex: [0.4546, 1] };

/** `[min, max]` milliseconds for a tier, inside the workspace's configured delay range. */
export function delayRange(s, tier) {
  const [a, b] = SLICE[tier] || SLICE.normal;
  const span = s.delayMax - s.delayMin;
  return [Math.round((s.delayMin + span * a) * 1000 * SCALE), Math.round((s.delayMin + span * b) * 1000 * SCALE)];
}
/** A random delay for a tier, in milliseconds. */
export function pickDelay(s, tier, rnd = Math.random) {
  const [lo, hi] = delayRange(s, tier);
  return Math.round(lo + (hi - lo) * rnd());
}
