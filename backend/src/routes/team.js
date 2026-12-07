/*
 * Signed-in routes for the user's own account and the workspace's team (invites, roles, removal).
 */
import { auth } from "../auth.js";
import * as audit from "../audit.js";
import { guard } from "../billing/entitlements.js";
import { readJson, send } from "./http.js";

/** The routes below, in order. Answers (headers sent) when one matches; otherwise returns without touching `res`. */
export async function teamRoute({ req, res, p, m, user, ns, needAdmin, record }) {
  if (p === "/api/account" && m === "PUT") {
    const next = auth.update(user, await readJson(req));
    if (next.brand !== user.brand) record({ category: "settings", action: "brand.rename", label: next.brand, summary: `Renamed the brand from “${user.brand}” to “${next.brand}”` });
    if (next.name !== user.name) audit.log(ns, audit.actorOf(next), { category: "team", action: "profile.rename", label: next.name, summary: `Changed their name from “${user.name}” to “${next.name}”` });
    return send(res, 200, { user: next });
  }
  if (p === "/api/team" && m === "GET") return send(res, 200, auth.team(ns));
  if (p === "/api/team" && m === "POST") {
    needAdmin();
    const body = await readJson(req);
    guard(ns, "teamMembers"); // plan limit: observe-only unless BILLING_ENFORCEMENT=enforce
    auth.invite(ns, body);
    record({ category: "team", action: "team.invite", label: String(body.email).trim().toLowerCase(), summary: `Invited ${String(body.email).trim().toLowerCase()} as ${body.role}` });
    return send(res, 200, auth.team(ns));
  }
  if (p.startsWith("/api/team/") && (m === "PUT" || m === "DELETE")) {
    needAdmin();
    const email = decodeURIComponent(p.slice("/api/team/".length)).toLowerCase();
    const t = auth.team(ns);
    const member = t.members.find((x) => x.email === email), invite = t.invites.find((x) => x.email === email);
    if (m === "PUT") {
      const { role } = await readJson(req);
      auth.setRole(ns, email, role);
      const was = (member || invite)?.role;
      if (was && was !== role) record({ category: "team", action: "team.role", label: `${email}: ${was} → ${role}`, summary: `Changed ${member ? member.name + " (" + email + ")" : email + "’s invite"} from ${was} to ${role}` });
    } else {
      auth.remove(ns, email);
      if (member) record({ category: "team", action: "team.remove", label: email, summary: `Removed ${member.name} (${email}, ${member.role}) from the team` });
      else if (invite) record({ category: "team", action: "team.uninvite", label: email, summary: `Cancelled the invite for ${email}` });
    }
    return send(res, 200, auth.team(ns));
  }
}
