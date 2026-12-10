/**
 * The automation wizard's draft, applied to the workspace's chat settings for the AI preview only.
 *
 * The browser sends what the user picked (persona, custom rules, flagging, channels). None of it is trusted:
 * the persona must exist, rules are cleaned like saved settings (mandatory SOP items can't be overridden), the
 * flagging rules are rebuilt here from the five switches, and both channels must be real channels of this
 * workspace's server. The result is an in-memory settings object: nothing is saved.
 */

import { PERSONALITIES, normalize } from "./settings.js";
import { rulesOf } from "./sop.js";

export const FLAG_DEFAULTS = { flagRisky: true, negativeFeedback: false, silent: true, pauseOnMod: true, wait24: true };
const bad = (message) => Object.assign(new Error(message), { status: 400 });

export function flagsOf(raw) {
  const f = { ...FLAG_DEFAULTS };
  for (const k of Object.keys(FLAG_DEFAULTS)) if (typeof raw?.[k] === "boolean") f[k] = raw[k];
  f.flagRisky = true; // mandatory
  f.wait24 = f.pauseOnMod && f.wait24;
  return f;
}

/** The flagging switches as rules, in the same words as the wizard (frontend/src/pages/wizard/sopRules.js). */
export function flaggingRules(f) {
  const out = [];
  if (f.silent) out.push({ text: "Flag silently: send flagged messages privately to Moderator Chat, with no public acknowledgment and no emoji reaction.", overrides: ["ack"] });
  if (f.negativeFeedback) out.push({ text: "Also flag product complaints and negative reviews to Moderator Chat for a moderator to look at.", overrides: [] });
  if (!f.pauseOnMod) out.push({ text: "Keep helping a creator even when a moderator has already replied to them.", overrides: ["moderators", "wait24"] });
  else if (!f.wait24) out.push({ text: "When a moderator is helping a creator, leave that conversation to them; don't reassess it later.", overrides: ["wait24"] });
  return out;
}

/**
 * `s` (the live settings) with the draft applied. `g` is the stored server snapshot (`discord/<guildId>`).
 * Throws a 400 for anything that doesn't hold up.
 */
export function withDraft(s, draft, g) {
  if (!draft || typeof draft !== "object" || Array.isArray(draft)) throw bad("The draft settings are missing.");
  const personality = String(draft.personality || "");
  if (!Object.hasOwn(PERSONALITIES, personality)) throw bad("Pick a persona first.");
  const ids = new Set((g?.channels || []).map((c) => c.id));
  const channel = String(draft.channel || ""), modChannel = String(draft.modChannel || "");
  if (!ids.has(channel)) throw bad("Pick a General Chat channel from your server first.");
  if (!ids.has(modChannel)) throw bad("Pick a Moderator Chat channel from your server first.");
  if (channel === modChannel) throw bad("General Chat and Moderator Chat must be different channels.");
  const flagging = flagsOf(draft.flagging);
  // The browser's copy of the flagging rules is ignored: they're rebuilt from the switches, after the user's rules
  // (so a user rule about the same SOP item wins, as it does in the wizard).
  const own = (Array.isArray(draft.customRules) ? draft.customRules : []).filter((r) => r && typeof r === "object" && r.source !== "flagging").slice(0, 30)
    .map((r) => ({ text: r.text, overrides: Array.isArray(r.overrides) ? r.overrides : [] }));
  const clean = normalize({ personality, customRules: [...own, ...flaggingRules(flagging)] });
  const customRules = rulesOf({ customRules: clean.customRules }); // drops mandatory ids and repeats
  const skipTraining = [...new Set((Array.isArray(draft.trainingOverrides) ? draft.trainingOverrides : []).slice(0, 50).map((x) => String(x).replace(/^t/, "")).filter((x) => /^\d{1,12}$/.test(x)))];
  return { ...s, review: true, personality: clean.personality, customRules, sopOverrides: [], channel, flagChannel: modChannel, flagging, skipTraining };
}
