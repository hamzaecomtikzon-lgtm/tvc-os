/*
 * Signed-in routes for the general chat manager's flagged messages.
 *
 *   GET  /api/chat/flags              open flags (most urgent first) and recent decisions, for this workspace's server
 *   POST /api/chat/flags/<id>         { action: "approve" | "edit" | "reject" | "dismiss", text? }
 *
 * Deciding needs the Owner, Admin or Moderator role: checked here from the session, never from the browser.
 * Flags are always looked up inside the signed-in user's own workspace.
 */
import { store } from "../store.js";
import { decide, listFlags } from "../chat/flags.js";
import * as audit from "../audit.js";
import { fail, readJson, send } from "./http.js";

export async function chatRoute({ req, res, p, m, user, ns, me }) {
  if (p === "/api/chat/flags" && m === "GET") {
    const gid = store.get(ns, "workspace/main")?.guildId;
    return send(res, 200, gid ? listFlags(ns, gid) : { open: [], history: [] });
  }
  const one = /^\/api\/chat\/flags\/(\d{1,12})$/.exec(p);
  if (one && m === "POST") {
    if (!["Owner", "Admin", "Moderator"].includes(user.role)) {
      audit.log(ns, me, { category: "moderation", action: "flag.denied", target: "flag:" + one[1], label: "Flag #" + one[1], summary: "Tried to act on a flagged message without moderator permission. Nothing was changed" });
      throw fail(403, "Your role can’t act on flagged messages. Ask an owner, admin or moderator.", "forbidden");
    }
    const { action, text } = await readJson(req);
    return send(res, 200, { flag: await decide(ns, one[1], String(action || ""), { text: typeof text === "string" ? text : "", actor: me, via: "dashboard" }) });
  }
}
