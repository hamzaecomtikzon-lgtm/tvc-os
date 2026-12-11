/*
 * Routes that answer before anyone is signed in: sign-up, sign-in (email or Google), sign-out,
 * generated card images, test event hooks, the creator join page and the Euka callback.
 */
import { auth } from "../auth.js";
import { store } from "../store.js";
import { inWorkspace } from "../discord.js";
import { onEvent } from "../bot.js";
import * as audit from "../audit.js";
import { onKreoEvent } from "../kreo.js";
import { joinRoute } from "../creators.js";
import { eukaCallback } from "../euka.js";
import { fail, readJson, send } from "./http.js";

/** Record a sign-in or sign-up in the workspace's audit log, then hand the user back. `action` is auth.signin, auth.signup or auth.join. */
function signedIn(user, action, label, how) {
  audit.log(user.workspace, audit.actorOf(user), { category: "security", action, label, summary: how });
  return user;
}

/** The routes below, in order. Answers (headers sent) when one matches; otherwise returns without touching `res`. */
export async function publicRoute({ req, res, url, p, m }) {
  if (p === "/api/auth/signup" && m === "POST") {
    const u = auth.signUp(res, await readJson(req));
    return send(res, 200, { user: u.role === "Owner" ? signedIn(u, "auth.signup", u.brand, "Signed up and created the workspace") : signedIn(u, "auth.join", u.role, `Joined the team as ${u.role}`) });
  }
  if (p === "/api/auth/signin" && m === "POST") return send(res, 200, { user: signedIn(auth.signIn(res, await readJson(req)), "auth.signin", "Email & password", "Signed in with email and password") });
  if (p === "/api/auth/signout" && m === "POST") {
    const u = auth.user(req);
    if (u) audit.log(u.workspace, audit.actorOf(u), { category: "security", action: "auth.signout", label: "Session", summary: "Signed out" });
    auth.signOut(req, res);
    return send(res, 200, {});
  }
  if (p.startsWith("/api/auth/google")) {
    // The address Google sends the browser back to: this site's own address (the browser tells us, because
    // a dev proxy hides it), remembered in a cookie for the way back. It must be listed in the Google Cloud console.
    const origin = url.searchParams.get("origin") || decodeURIComponent((req.headers.cookie || "").match(/(?:^|;\s*)kreo_origin=([^;]+)/)?.[1] || "");
    const site = /^https?:\/\/[a-z0-9.-]+(:\d+)?$/i.test(origin) ? origin : `http://${req.headers.host}`;
    const back = process.env.GOOGLE_REDIRECT_URI || site + "/api/auth/google/callback";
    if (p === "/api/auth/google/url" && m === "GET") {
      const to = auth.googleUrl(res, back);
      res.setHeader("Set-Cookie", [res.getHeader("Set-Cookie"), `kreo_origin=${encodeURIComponent(site)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=600`].flat());
      return send(res, 200, { url: to });
    }
    if (p === "/api/auth/google/callback" && m === "GET") {
      let to = "/#dashboard";
      try {
        if (url.searchParams.get("error")) throw fail(400, "Google sign-in was cancelled.");
        signedIn(await auth.googleFinish(req, res, { code: url.searchParams.get("code"), state: url.searchParams.get("state") }, back), "auth.signin", "Google", "Signed in with Google");
      } catch (e) {
        if (!e.status) console.error("[google sign-in]", e);
        to = "/?auth_error=" + encodeURIComponent(e.status ? e.message : "Google sign-in failed. Try again.") + "#signin";
      }
      res.writeHead(302, { Location: to, "Cache-Control": "no-store" });
      return res.end();
    }
  }
  if (p === "/api/auth/me" && m === "GET") return send(res, 200, { user: auth.user(req) });

  // Generated cards (winning angle). Public by unguessable id so <img> tags work without auth headers.
  if (p.startsWith("/api/media/") && m === "GET") {
    const file = store.media(p.slice("/api/media/".length).replace(/\.png$/, ""));
    if (!file) throw fail(404, "Not found.", "not_found");
    res.writeHead(200, { "Content-Type": file.mime, "Cache-Control": "public, max-age=31536000, immutable" });
    return res.end(file.data);
  }

  // Local tests feed gateway events in by hand (never enabled in normal runs).
  if (process.env.KREO_TEST_EVENTS === "1" && p === "/api/_test/event" && m === "POST") {
    const { type, data, via = null } = await readJson(req); // `via`: as if a brand's own bot heard it
    await inWorkspace(via, () => onEvent(type, data, via));
    return send(res, 200, {});
  }
  // Tests list the workspaces they create in the rollout allowlist (rollout.js), as KREO_LEARNING_WORKSPACES does in production.
  if (process.env.KREO_TEST_EVENTS === "1" && p === "/api/_test/rollout" && m === "POST") {
    const { workspaces } = await readJson(req);
    process.env.KREO_LEARNING_WORKSPACES = (Array.isArray(workspaces) ? workspaces : []).join(",");
    return send(res, 200, {});
  }
  if (process.env.KREO_TEST_EVENTS === "1" && p === "/api/_test/kreo-event" && m === "POST") {
    const { type, data } = await readJson(req);
    await onKreoEvent(type, data);
    return send(res, 200, {});
  }

  // The join page behind KREO’s invite button. No account: the signed link says who the creator is.
  if (p.startsWith("/api/join/")) return send(res, 200, await joinRoute({ p, m, readJson: () => readJson(req) }));

  // Euka sends the brand back here after they sign in (the one-time state says which workspace).
  if (p === "/api/euka/callback" && m === "GET") {
    res.writeHead(302, { Location: await eukaCallback(url), "Cache-Control": "no-store" });
    return res.end();
  }
}
