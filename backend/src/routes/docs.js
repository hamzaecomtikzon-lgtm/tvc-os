/*
 * Signed-in routes for the account's documents: read them all, write or delete one, reset the
 * workspace, and the live stream of document changes (server-sent events).
 */
import { store } from "../store.js";
import { forgetCruvaKey, forgetOtherCrm } from "../crm.js";
import { crmKeys } from "../crmKeys.js";
import { claimedByOther } from "../jobs.js";
import * as audit from "../audit.js";
import { fail, readJson, send } from "./http.js";

// Collections the browser may write. Everything else (discord, requests, activity…) is written by the server.
const WRITABLE = ["workspace", "config", "automations", "allowlist", "scoring", "onboarding", "drafts", "custom", "shortlists", "inbox"];
// What moderators may write too (viewers never write). Everything else needs an owner or admin.
const TEAM_WRITABLE = ["drafts/", "shortlists/", "inbox/"];
const PATH_RE = /^([a-z_]+)\/([A-Za-z0-9_.-]{1,80})$/;

function docPath(url) {
  const path = decodeURIComponent(url.pathname.slice("/api/docs/".length));
  const m = PATH_RE.exec(path);
  if (!m) throw fail(400, "Invalid document path.");
  if (!WRITABLE.includes(m[1])) throw fail(403, "This document is read-only.", "read_only");
  return path;
}

/* ---------- live updates ---------- */
const streams = new Set(); // { ns, cid, res }
store.subscribe((ns, path, doc, origin) => {
  const line = `data: ${JSON.stringify({ path, doc })}\n\n`;
  for (const s of streams) if (s.ns === ns && s.cid !== origin) s.res.write(line);
});
setInterval(() => streams.forEach((s) => s.res.write(": ping\n\n")), 25_000).unref();

/** The routes below, in order. Answers (headers sent) when one matches; otherwise returns without touching `res`. */
export async function docsRoute({ req, res, url, p, m, user, ns, cid, needAdmin, record }) {
  if (p === "/api/docs" && m === "GET") return send(res, 200, { docs: store.all(ns) });
  if (p === "/api/docs" && m === "DELETE") {
    needAdmin();
    forgetCruvaKey(crmKeys.key(ns, "cruva"));
    forgetOtherCrm(ns, crmKeys.key(ns, "reacher"));
    crmKeys.remove(ns); // deleting the workspace also deletes its saved CRM key
    store.clear(ns);
    // The audit log is kept on purpose: a reset is exactly the kind of thing it's for.
    record({ category: "security", action: "workspace.reset", label: user.brand, summary: "Reset the workspace: deleted all settings, drafts, automations and the saved CRM key" });
    return send(res, 200, {});
  }
  if (p.startsWith("/api/docs/") && m === "PUT") {
    const path = docPath(url);
    if (!TEAM_WRITABLE.some((x) => path.startsWith(x)) || user.role === "Viewer") needAdmin();
    const { doc } = await readJson(req);
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw fail(400, "A document must be an object.");
    if (path === "workspace/main" && doc.guildId) {
      if (!store.get(ns, "discord/" + doc.guildId) || claimedByOther(ns, doc.guildId)) throw fail(409, "That server isn’t available.", "guild_unavailable");
    }
    const before = store.get(ns, path);
    store.set(ns, path, doc, cid);
    for (const e of audit.describeDoc(ns, path, before, doc)) record(e);
    return send(res, 200, {});
  }
  if (p.startsWith("/api/docs/") && m === "DELETE") {
    const path = docPath(url);
    if (!path.startsWith("shortlists/") || user.role === "Viewer") needAdmin();
    const before = store.get(ns, path);
    store.remove(ns, path, cid);
    if (before) for (const e of audit.describeDoc(ns, path, before, null)) record(e);
    return send(res, 200, {});
  }

  if (p === "/api/events" && m === "GET") {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive", "X-Accel-Buffering": "no" });
    res.write("retry: 2000\n\n");
    const s = { ns, cid: url.searchParams.get("cid") || "", res };
    streams.add(s);
    req.on("close", () => streams.delete(s));
    return;
  }
}
