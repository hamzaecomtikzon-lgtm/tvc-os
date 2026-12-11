/*
 * The buttons under a flag alert in the Moderator Chat: Approve & send, Edit & send (opens a text box),
 * Reject response, Dismiss flag. Discord delivers a press as an INTERACTION_CREATE gateway event.
 *
 * Who pressed is checked here, on the server, every time: the press must come from the Moderator Chat of
 * this workspace's server, by a member with a moderation permission in that server (or the moderator role
 * picked in the settings). Anyone else gets a private "only moderators" note and nothing changes.
 */
import { discord } from "../discord.js";
import * as audit from "../audit.js";
import { chatDb } from "./db.js";
import { chatSettings } from "./settings.js";
import { decide, deniedAttempt } from "./flags.js";
import { draftFor } from "./assist.js";
import { onTrainInteraction, postCards } from "./teach.js";

// Kick, ban, administrator, manage server, manage messages, moderate members.
const MOD_PERMS = (1n << 1n) | (1n << 2n) | (1n << 3n) | (1n << 5n) | (1n << 13n) | (1n << 40n);

/** May this server member act on flags? `member` is the interaction's member object (Discord computes `permissions`). */
export function canModerate(member, s) {
  if (!member?.user || member.user.bot) return false;
  if (s.modRole && (member.roles || []).includes(s.modRole)) return true;
  try {
    return (BigInt(member.permissions || "0") & MOD_PERMS) !== 0n;
  } catch {
    return false;
  }
}

export async function onInteraction(ns, d) {
  if (await onTrainInteraction(ns, d)) return;
  const hit = /^kf:(approve|edit|reject|dismiss|modal|instruct|imodal):(\d+)$/.exec(d?.data?.custom_id || "");
  if (!hit || !d.guild_id || !ns) return;
  const respond = (type, data) => discord.call("POST", `/interactions/${d.id}/${d.token}/callback`, { type, ...(data ? { data } : {}) });
  const whisper = (content) => respond(4, { content, flags: 64 }); // only the person who pressed sees it
  const f = chatDb.flag(ns, Number(hit[2])); // looked up inside this workspace only
  if (!f || f.guild_id !== d.guild_id) return whisper("This flag no longer exists.");
  const name = d.member?.nick || d.member?.user?.global_name || d.member?.user?.username || "Someone";
  if (d.channel_id !== f.mod_channel_id || !canModerate(d.member, chatSettings(ns, d.guild_id))) {
    deniedAttempt(ns, f, name);
    return whisper("Only moderators can act on flagged messages.");
  }
  if (f.status !== "open") return whisper(`This flag was already handled${f.decided_by ? " by " + f.decided_by : ""}.`);

  let action = hit[1], text = "";
  if (action === "edit") {
    return respond(9, {
      custom_id: `kf:modal:${f.id}`, title: "Write the exact response",
      components: [{ type: 1, components: [{ type: 4, custom_id: "text", style: 2, label: "Exact message to post (sent as written)", max_length: 1500, required: true, value: (f.suggestion || "").slice(0, 1500) }] }],
    });
  }
  // "Tell the AI": an instruction, never posted. The AI drafts a reply from it and the alert shows it for approval.
  if (action === "instruct") {
    return respond(9, {
      custom_id: `kf:imodal:${f.id}`, title: "Tell the AI what to say",
      components: [{ type: 1, components: [{ type: 4, custom_id: "text", style: 2, label: "Instruction for the AI (never posted)", placeholder: "Tell her to request another sample. Reply in Spanish.", max_length: 1000, required: true }] }],
    });
  }
  if (action === "imodal") {
    await respond(6);
    try {
      const { entries } = await draftFor(ns, f.id, d.data.components?.[0]?.components?.[0]?.value || "", { actor: audit.discordActor(name), via: "discord" });
      if (entries.length) await postCards(d.channel_id, entries);
    } catch (e) {
      if (!e.status) console.error("[chat assist]", e);
      await discord.call("POST", `/webhooks/${d.application_id}/${d.token}`, { content: e.status ? e.message : "That didn’t work. Try again.", flags: 64 }).catch(() => null);
    }
    return;
  }
  if (action === "modal") {
    action = "edit";
    text = d.data.components?.[0]?.components?.[0]?.value || "";
  }
  await respond(6); // "got it": the alert itself is rewritten once the decision is recorded
  try {
    await decide(ns, f.id, action, { text, actor: audit.discordActor(name), via: "discord" });
  } catch (e) {
    if (!e.status) console.error("[chat flags]", e);
    await discord.call("POST", `/webhooks/${d.application_id}/${d.token}`, { content: e.status ? e.message : "That didn’t work. Try again from the dashboard.", flags: 64 }).catch(() => null);
  }
}
