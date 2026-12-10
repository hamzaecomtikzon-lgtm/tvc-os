/*
 * Signed-in routes for the AI builders (automations, community layout) and the colors generated cards use.
 */
import { store } from "../store.js";
import { botNameOf, cfgOf } from "../jobs.js";
import { ai } from "../ai.js";
import { DEFAULT_THEME, brandInfo } from "../brandTheme.js";
import { fail, readJson, send } from "./http.js";

/** The routes below, in order. Answers (headers sent) when one matches; otherwise returns without touching `res`. */
export async function aiRoute({ req, res, p, m, user, ns, needAdmin }) {
  if (p === "/api/ai/automation" && m === "POST") {
    if (!ai.configured()) throw fail(503, "The AI builder isn’t set up on the server.", "ai_off");
    const { gid, spec, chat, message, channels } = await readJson(req);
    if (typeof message !== "string" || !message.trim() || !spec || typeof spec !== "object") throw fail(400, "Send a message and the current automation.");
    const cfg = gid ? cfgOf(ns, String(gid)) : {};
    const owner = store.owner(ns);
    try {
      const out = await ai.buildAutomation({
        brand: owner?.brand || "the brand", botName: gid ? botNameOf(ns, String(gid)) : "the bot", voice: cfg.tone || "",
        channels: (Array.isArray(channels) ? channels : []).slice(0, 200).map((c) => ({ id: String(c.id), name: String(c.name).slice(0, 100) })),
        spec, chat: Array.isArray(chat) ? chat.filter((x) => Array.isArray(x) && typeof x[1] === "string") : [], message: message.slice(0, 2000),
      });
      if (!out) throw fail(422, "The builder couldn’t help with that one. Try describing it differently.", "ai_declined");
      return send(res, 200, out);
    } catch (e) {
      if (e.status && e.code) throw e;
      console.error("[ai builder]", e);
      throw fail(502, "The AI builder didn’t answer. Try again in a moment.", "ai_error");
    }
  }

  // The colors generated cards use, read automatically from the uploaded company picture.
  if (p === "/api/brand" && m === "GET") {
    const { detected, manual, source } = brandInfo(store.get(ns, "workspace/main") || {});
    return send(res, 200, { detected, manual, source, default: { primary: DEFAULT_THEME.green, secondary: DEFAULT_THEME.red } });
  }
  // The colors a logo would give the cards, before it's saved (the Workspace preview).
  if (p === "/api/brand/preview" && m === "POST") {
    const { logo } = await readJson(req);
    if (typeof logo !== "string" || !/^data:image\/(png|jpeg);base64,/.test(logo)) throw fail(400, "Send a PNG or JPEG logo.", "bad_request", "logo");
    const { detected, source } = brandInfo({ brand: { logo } });
    return send(res, 200, { detected, source, default: { primary: DEFAULT_THEME.green, secondary: DEFAULT_THEME.red } });
  }

  // AI Community Builder: design a server layout from a description of the community.
  if (p === "/api/ai/community" && m === "POST") {
    needAdmin();
    if (!ai.configured()) throw fail(503, "The AI designer isn’t set up on the server. Pick one of the ready-made templates instead.", "ai_off");
    const { description } = await readJson(req);
    if (typeof description !== "string" || description.trim().length < 10) throw fail(400, "Describe your community in a sentence or two first.", "bad_request", "description");
    try {
      const out = await ai.communityTemplate({ brand: user.brand, description: description.trim().slice(0, 1500) });
      if (!out) throw fail(422, "The AI couldn’t design a layout from that. Try describing it differently.", "ai_declined");
      return send(res, 200, out);
    } catch (e) {
      if (e.status && e.code) throw e;
      console.error("[ai community]", e);
      throw fail(502, "The AI designer didn’t answer. Try again in a moment, or pick a ready-made template.", "ai_error");
    }
  }
}
