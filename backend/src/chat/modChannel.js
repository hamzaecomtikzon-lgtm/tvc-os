/**
 * Is the Moderator Chat safe for sensitive notifications? One check for every alert that carries a creator's
 * message or training: live flag alerts (flags.js), Preview Test requests (previewMod.js), moderator drafts and
 * training cards (assist.js, teach.js) and the training-suggestions digest (learn.js).
 *
 * Besides the stored snapshot, the channel's privacy is read fresh from Discord (discord.channelPrivacy): every
 * role and member that can see it must be a moderator, and no bot other than this workspace's own may see it.
 * Anything that can't be verified counts against it, so an incomplete check never passes.
 *
 * A confirmed-private result is reused for at most 15 seconds, and is forgotten at once when Discord reports a
 * change that can affect who sees the channel (a channel, role or member update in that server: forgetPrivacy).
 * A result belongs to one workspace, server and channel, and to the bot connection that checked it: another
 * workspace, or the same workspace after its bot is replaced, never reuses it.
 */
import { currentWorkspace, discord } from "../discord.js";
import { ownDiscord } from "../brandBots.js";

const TTL = 15_000;
const confirmed = new Map(); // "ns|guild|channel" → { at, guildId, bot }: only confirmed-private results are kept
const WHAT = { preview: "Preview Test messages", live: "flag alerts", training: "drafts or training notifications" };

/** Forget confirmed results for a server (or all), so the next alert reads the permissions again. */
export function forgetPrivacy(guildId = null) {
  for (const [id, hit] of confirmed) if (!guildId || hit.guildId === guildId) confirmed.delete(id);
}

/**
 * Why sensitive notifications may not be posted in the Moderator Chat `s.flagChannel` of server snapshot `g`, or ""
 * when they may. `purpose`: "live" (real flag alerts), "training" (drafts and training cards) or "preview" (Preview Test requests);
 * it only changes the wording.
 */
export async function modChannelProblem(g, s, purpose = "preview") {
  const what = WHAT[purpose] || WHAT.preview;
  const live = purpose !== "preview";
  const c = (g?.channels || []).find((x) => x.id === s.flagChannel);
  if (!c) return live ? "The Moderator Chat channel isn’t in your server any more. Pick it again in the General Chat settings." : "The Moderator Chat channel isn’t in your server any more. Pick it again on the Channel step.";
  if (c.everyoneCanView !== false) {
    if (c.everyoneCanView === true) return live ? `#${c.name} is visible to everyone, so ${what} can’t be posted there. Make it private first.` : `#${c.name} is visible to everyone, so preview requests can’t be sent there. Make it private first.`;
    return live ? `KREO hasn’t checked #${c.name}’s privacy yet. Refresh the channels in Settings.` : `KREO hasn’t checked #${c.name}’s privacy yet. Refresh the channels on the Channel step.`;
  }
  if (!c.perms?.view || !c.perms?.send) return `The bot can’t post in #${c.name}. Give it View Channel and Send Messages there.`;
  const key = `${currentWorkspace()}|${g.guildId}|${c.id}`, bot = ownDiscord(currentWorkspace());
  const hit = confirmed.get(key);
  if (hit && hit.bot === bot && Date.now() - hit.at <= TTL) return "";
  let result;
  try { result = await discord.channelPrivacy(g.guildId, c.id); } catch (e) { result = { private: false, reasons: [`Discord couldn’t be asked (${e.message})`] }; }
  if (result?.private === true) { confirmed.set(key, { at: Date.now(), guildId: g.guildId, bot }); return ""; }
  confirmed.delete(key);
  const why = (result?.reasons?.length ? result.reasons : ["it couldn’t be checked"]).slice(0, 3).join("; ");
  return `#${c.name} isn’t confirmed private to moderators, so no ${what} are sent there: ${why}. Fix its permissions, then try again.`;
}
