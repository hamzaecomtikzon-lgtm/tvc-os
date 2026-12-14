/*
 * The brand's own approved knowledge and rules, from AI Training (read-only), for Viral Hooks:
 * product facts for product intelligence, and brand rules the recommendations must follow.
 * Only the few entries closest to the product are used, to keep AI input small.
 */
import { checkContext } from "../intelligence/context.js";
import { store } from "../store.js";

const guildOf = (ns) => store.get(ns, "workspace/main")?.guildId || "";
const line = (e) => [e.title, e.body].filter(Boolean).join(": ").replace(/\s+/g, " ").slice(0, 400);

export function brandKnowledge(ns, product) {
  try {
    const gid = guildOf(ns);
    if (!gid) return [];
    return checkContext(ns, gid, { query: [product.name, product.category].join(" "), types: ["knowledge"], limit: 6, parts: { sop: false, rules: false } }).entries.map(line).filter(Boolean);
  } catch (e) {
    console.error("[viral] brand knowledge", e.message);
    return [];
  }
}

export function brandRules(ns, product) {
  try {
    const gid = guildOf(ns);
    if (!gid) return [];
    const c = checkContext(ns, gid, { query: product.name, types: ["instruction"], limit: 5, parts: { sop: false } });
    return [...c.rules.map((r) => r.text), ...c.entries.map(line)].filter(Boolean).slice(0, 8);
  } catch (e) {
    console.error("[viral] brand rules", e.message);
    return [];
  }
}
