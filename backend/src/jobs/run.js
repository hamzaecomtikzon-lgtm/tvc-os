/*
 * Every job type, and startJob, which runs one and records it in the account's `requests` collection.
 */
import { store } from "../store.js";
import { inWorkspace } from "../discord.js";
import * as audit from "../audit.js";
import { fail, now, workspace } from "./shared.js";
import { SETUP_HANDLERS } from "./handlers/setup.js";
import { POST_HANDLERS } from "./handlers/posts.js";
import { DM_HANDLERS } from "./handlers/dms.js";
import { auditJob } from "./auditJob.js";

const HANDLERS = { ...SETUP_HANDLERS, ...POST_HANDLERS, ...DM_HANDLERS };

/**
 * Start a job. Returns `{ id, done }`; `done` resolves to `{ status, result?, error?, code? }`
 * and never rejects.
 */
export function startJob(ns, type, payload = {}, actor = audit.SYSTEM) {
  const handler = Object.hasOwn(HANDLERS, type) ? HANDLERS[type] : null; // never a prototype name like "toString"
  if (!handler) throw fail("Unknown request type.");
  const cutoff = new Date(Date.now() - 36e5).toISOString();
  for (const r of store.list(ns, "requests")) if (r.status !== "working" && r.at < cutoff) store.remove(ns, "requests/" + r.id);
  // Only small fields are recorded; pictures, message text and channel lists stay out of the log.
  const { automation = null, custom = null, test = false, draftId = null } = payload;
  const path = "requests/" + store.add(ns, "requests", {
    type, automation: automation || (custom ? "custom:" + custom : null), test: !!test, draftId, guild: workspace(ns).guildId || "", at: now(), status: "working",
  });
  const done = (async () => {
    try {
      const result = (await inWorkspace(ns, () => handler(ns, payload))) || {};
      store.update(ns, path, { status: "done", doneAt: now() });
      auditJob(ns, type, payload, actor, { ok: true, result });
      return { status: "done", result };
    } catch (e) {
      if (!e.status) console.error(`[job ${type}]`, e);
      store.update(ns, path, { status: "failed", error: e.message });
      auditJob(ns, type, payload, actor, { ok: false, error: e.message });
      return { status: "failed", error: e.message, code: e.code || "error" };
    }
  })();
  return { id: path.slice(9), done };
}
