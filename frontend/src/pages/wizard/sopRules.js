/*
 * Custom rules vs the fixed SOP, for the wizard draft.
 * Each rule is checked once (by meaning, on the backend: POST /api/chat/sop-check, read-only) and keeps the result in
 * `rule.check`. Which SOP instructions are overridden is always worked out from the enabled rules, so turning a rule
 * off or deleting it restores the instruction unless another enabled rule still overrides it.
 * The original SOP is never changed, and mandatory instructions are never overridden.
 */
import { api } from "../../services/api.js";
import { SOP } from "./personaConfig.js";

const MANDATORY = new Set(SOP.items.filter((i) => i.mandatory).map((i) => i.id));

// Used only when the backend can't be reached: the same narrow hints the backend falls back to.
const NEG = /\b(no|not|never|don'?t|do not|without|avoid|stop|silently|skip)\b/i;
const HINTS = { ack: /acknowledg|public(ly)? (reply|response|message)|👀|emoji|react|let (them|the creator) know/i, wait24: /\b24\b|\bhours?\b|\bwait/i, empathy: /sympath|empath/i, value: /every (message|question)|always (reply|respond|answer)/i, repeat: /repeat/i };
function offline(text) {
  const neg = NEG.test(text);
  return { overrides: SOP.items.filter((i) => HINTS[i.id]?.test(text) && neg !== NEG.test(i.text)).map((i) => ({ id: i.id, why: "" })), conflicts: [], duplicates: [], blocked: [], method: "offline" };
}

/** Check one rule against the SOP and the other rules. Never throws. */
export async function checkRule(rule, rules) {
  const others = rules.filter((r) => r.id !== rule.id).map((r) => ({ id: r.id, text: r.text }));
  try {
    const r = await api("POST", "/chat/sop-check", { rule: rule.text, rules: others });
    return { overrides: r.overrides || [], conflicts: r.conflicts || [], duplicates: r.duplicates || [], blocked: r.blocked || [], method: r.method || "ai" };
  } catch {
    return offline(rule.text);
  }
}

/** SOP id → the enabled rule that overrides it (the first one, in list order). */
export function activeOverrides(rules = []) {
  const out = new Map();
  for (const r of rules) {
    if (!r.on) continue;
    for (const o of r.check?.overrides || []) if (!MANDATORY.has(o.id) && !out.has(o.id)) out.set(o.id, r);
  }
  return out;
}
/** The public line the live AI posts when it hands a genuine question to the team (SOP "ack"). */
export const ackText = (spanish) => (spanish ? "Todavía no tengo eso confirmado. Lo he pasado al equipo." : "I don’t have that confirmed yet. I’ve flagged it for the team.");

/** What a deployment would save as `general_chat.sopOverrides`. */
export const overridesForDeploy = (rules) => [...activeOverrides(rules)].map(([id, r]) => ({ id, rule: r.text }));
