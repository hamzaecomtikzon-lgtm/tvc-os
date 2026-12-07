/*
 * Jobs that set up the account's Discord server: sync it, set the bot's profile,
 * create channels, and the channel allowlist.
 */
import { store } from "../../store.js";
import { discord } from "../../discord.js";
import { applyOwnProfile, hasOwnBot } from "../../brandBots.js";
import { claimedByOther, fail, now, ownGuild, refreshGuild, workspace } from "../shared.js";

export const SETUP_HANDLERS = {
  /** Look up every server the bot is in and store the ones this account may use. */
  async sync(ns) {
    const mine = workspace(ns).guildId;
    const seen = new Set();
    const guilds = [];
    for (const { id } of await discord.guilds()) {
      if (claimedByOther(ns, id)) continue;
      const g = await refreshGuild(ns, id, id === mine);
      seen.add(id);
      guilds.push({ guildId: g.guildId, guildName: g.guildName, channels: g.channels.length });
    }
    // A brand bot that was just connected may not be in the server yet: keep the server until it's added.
    for (const d of store.list(ns, "discord")) if (!seen.has(d.id) && !(hasOwnBot(ns) && d.id === mine)) store.remove(ns, "discord/" + d.id);
    return { guilds };
  },

  /** Apply the bot's name and picture in the chosen server. */
  async profile(ns, { name, avatar }) {
    const g = ownGuild(ns);
    let warning = null;
    try {
      await discord.setProfile(g.guildId, { name, avatar });
    } catch (e) {
      if (e.code === "not_configured" || e.code === "bad_token" || e.code === "no_own_bot") throw e;
      warning = "Couldn’t rename the bot in Discord: " + e.message;
    }
    // The brand's own bot also takes the name and picture as its Discord profile (what DMs show).
    const own = await applyOwnProfile(ns, { name, avatar });
    try {
      await refreshGuild(ns, g.guildId, true);
    } catch (e) {
      // A brand bot that isn't in the server yet: its DM name and picture are set; the server part waits.
      if (!(hasOwnBot(ns) && (e.status === 403 || e.status === 404 || e.code === 50001))) throw e;
      return { warning: own || "Saved. Your brand bot uses this name and picture in DMs now; add it to your server to use them there too." };
    }
    return { warning: own || warning };
  },

  /** Community builder: create the missing channels with their permissions. */
  async create_channels(ns, { channels }) {
    const g = ownGuild(ns);
    if (!Array.isArray(channels) || !channels.length || channels.length > 40) throw fail("Nothing to create.");
    const todo = channels.map((c) => ({
      name: String(c.name || "").slice(0, 90), category: String(c.category || "").slice(0, 90), perm: String(c.perm || "everyone"),
    })).filter((c) => c.name);
    let created;
    try {
      created = await discord.createChannels(g.guildId, todo);
    } catch (e) {
      if (e.status === 403) throw fail("The bot isn’t allowed to create channels. Give its role Manage Channels in Server Settings → Roles, then try again.", 403, "missing_permission");
      throw e;
    }
    return { created, guild: await refreshGuild(ns, g.guildId) };
  },

  /** The allowlist is enforced here: the bot only posts to channels of the chosen server. */
  async allowlist(ns) {
    const g = ownGuild(ns);
    store.update(ns, "allowlist/" + g.guildId, { syncedAt: now() });
  },
};
