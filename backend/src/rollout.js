/**
 * New General Chat behaviours that start in listed test workspaces only:
 * - continuous learning from the team's conversations (intelligence/observe.js),
 * - automatic memory maintenance (chat/learn.js maintain),
 * - the live moderator hand-off (chat/engine.js: a creator a moderator is helping is left to them).
 *
 *   KREO_LEARNING_WORKSPACES=<workspace id>[,<workspace id>...]
 *
 * Ids are KREO's internal workspace ids (the `workspace` of a signed-in user; the namespace every document lives in),
 * never Discord server ids. Unset, empty or invalid entries switch these behaviours off. Read on every check, so
 * nothing is cached. Everything else (AI Training, automations, security and privacy checks) runs for every workspace.
 */
const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The listed workspace ids that are well-formed. */
export function rolloutWorkspaces() {
  return new Set(String(process.env.KREO_LEARNING_WORKSPACES || "").split(/[\s,;]+/).filter((x) => ID.test(x)));
}

/** Are the new learning and hand-off behaviours on for workspace `ns`? */
export const learningOn = (ns) => typeof ns === "string" && ns !== "" && rolloutWorkspaces().has(ns);
