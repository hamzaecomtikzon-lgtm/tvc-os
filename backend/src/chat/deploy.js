/**
 * Save & deploy for the automation wizard's General Chat draft.
 *
 * The draft is checked on the server again (nothing from the browser is trusted), then written into the
 * workspace's one existing General Chat record (`automations/<guildId>` → `items.general_chat`). Only the
 * fields the wizard sets change: on/off, General Chat channel, Moderator Chat, persona and custom rules.
 * Reply mode, frequency, delays, daily limit, brand facts, moderator role, the skipped-message review and
 * every other automation stay as they are. AI Training is never switched off: a training instruction the
 * user let a rule replace stays active, and the deployed rule takes priority where they disagree.
 *
 * If any check fails nothing is written and the live automation keeps running unchanged. The settings
 * before each deploy are kept in `chatdeploy/<guildId>` for rollback, and every deploy is in the audit log.
 */
import { store } from "../store.js";
import { botGateway, botReady } from "../brandBots.js";
import * as audit from "../audit.js";
import { withDraft } from "./draft.js";
import { chatSettings, normalize } from "./settings.js";
import { SOP, checkRule } from "./sop.js";
import { modChannelProblem } from "./modChannel.js";

const MANDATORY = new Set(SOP.filter((x) => x.kind === "mandatory").map((x) => x.id));
const bad = (status, message, code, extra = {}) => Object.assign(new Error(message), { status, code, ...extra });
const running = new Set(); // workspaces with a deploy in progress

/** Is the workspace's bot connected and able to read messages? Replaceable in tests. */
export const deployDeps = {
  bot(ns) {
    if (!botReady(ns)) return "Connect your workspace’s Discord bot in Settings first. Nothing was changed.";
    const gw = botGateway(ns);
    if (gw.content === false) return "Your bot needs the Message Content Intent to read General Chat. Turn it on in the Discord Developer Portal, then try again. Nothing was changed.";
    if (!gw.connected) return "Your bot isn’t connected to Discord right now. Wait a moment and try again. Nothing was changed.";
    return "";
  },
};

/**
 * Check and deploy `draft` (the wizard's draftAiConfig) for the workspace `ns`, whose server is `gid`.
 * Returns `{ updated, unchanged, automation, notes }`; throws an error with `status` when nothing was written.
 */
export async function deployDraft(ns, gid, draft, actor) {
  if (!gid) throw bad(409, "Connect your Discord server first.", "no_server");
  if (running.has(ns)) throw bad(409, "A deployment is already in progress. Wait for it to finish.", "busy");
  running.add(ns);
  try {
    return await deploy(ns, gid, draft, actor);
  } catch (e) {
    audit.log(ns, actor, { category: "automations", action: "automation.deploy_failed", target: "general_chat", label: "General Chat", summary: `Tried to deploy the General Chat wizard settings. Nothing was changed: ${String(e.message).slice(0, 200)}` });
    throw e;
  } finally {
    running.delete(ns);
  }
}

async function deploy(ns, gid, draft, actor) {
  const g = store.get(ns, "discord/" + gid);
  if (!g) throw bad(409, "KREO hasn’t read your Discord server yet. Refresh the channels in Settings, then try again.", "no_snapshot");

  // 1. The bot.
  const botProblem = deployDeps.bot(ns);
  if (botProblem) throw bad(409, botProblem, "bot_not_ready");

  // 2. Mandatory safeguards: refused out loud, never dropped in silence.
  const own = (Array.isArray(draft?.customRules) ? draft.customRules : []).filter((r) => r && typeof r === "object" && r.source !== "flagging");
  const touching = own.find((r) => (Array.isArray(r.overrides) ? r.overrides : []).some((id) => MANDATORY.has(String(id))));
  if (touching) throw bad(400, `“${String(touching.text || "").slice(0, 80)}” tries to change a mandatory safeguard, which can’t be overridden. Edit or remove it on the Persona step.`, "mandatory");

  // 3. Persona, channels and rules, exactly as the Preview reads them.
  let s;
  try { s = withDraft(chatSettings(ns, gid), draft, g); } catch (e) { throw bad(e.status || 400, e.message, "invalid"); }

  // 4. General Chat: the bot must see, read and post there.
  const chat = g.channels.find((c) => c.id === s.channel);
  if (!chat.perms?.view || !chat.perms?.send || chat.perms.history === false) throw bad(400, `The bot can’t read and post in #${chat.name}. Give it View Channel, Send Messages and Read Message History there, refresh the channels, then try again.`, "permissions");

  // 5. Moderator Chat: confirmed private, the same check every live flag alert uses.
  const mod = await modChannelProblem(g, s, "live");
  if (mod) throw bad(400, mod, "mod_channel");

  // 6. The user's rules, checked again: against each other and against this workspace's active AI Training.
  const keep = new Set((Array.isArray(draft.trainingOverrides) ? draft.trainingOverrides : []).map((x) => "t" + String(x).replace(/^t/, "")));
  const mine = s.customRules.filter((r) => own.some((o) => String(o.text || "").trim() === r.text));
  const others = mine.map((r, i) => ({ id: "r" + i, text: r.text }));
  for (const [i, r] of mine.entries()) {
    const c = await checkRule(ns, gid, r.text, others.filter((o) => o.id !== "r" + i));
    if (c.method !== "ai") throw bad(503, "KREO couldn’t check your rules against your AI Training just now. Nothing was changed. Try again in a moment.", "check_failed");
    if (c.blocked.length && !c.overrides.length) throw bad(400, `“${r.text.slice(0, 80)}” tries to change a mandatory safeguard, which can’t be overridden. Edit or remove it on the Persona step.`, "mandatory");
    const clash = c.conflicts.find((x) => others.some((o) => o.id === x.id));
    if (clash) throw bad(409, `Two of your rules conflict: “${r.text.slice(0, 60)}” and “${others.find((o) => o.id === clash.id).text.slice(0, 60)}”. Keep one of them on the Persona step.`, "rule_conflict");
    const open = c.trainingConflicts.find((t) => !keep.has(t.id));
    if (open) throw bad(409, `“${r.text.slice(0, 60)}” conflicts with your AI Training “${open.title || open.id}”. Decide which one applies on the Persona step, then deploy again.`, "training_conflict");
  }

  // 7. Write only the wizard's fields into the one existing record.
  const path = "automations/" + gid;
  const before = store.get(ns, path);
  const prev = before?.items?.general_chat || null;
  const replaced = new Set(s.customRules.flatMap((r) => r.overrides));
  // Older-shape overrides stay in force unless a deployed rule now decides the same instruction.
  const sopOverrides = (Array.isArray(prev?.sopOverrides) ? prev.sopOverrides : []).filter((o) => o && !replaced.has(o.id));
  const next = { ...prev, enabled: true, channel: s.channel, modChat: s.flagChannel, personality: s.personality, customRules: s.customRules, sopOverrides };
  // The live settings only keep Discord channel ids; anything else would silently fall back to another channel.
  if (normalize(next).modChat !== s.flagChannel) throw bad(400, "That Moderator Chat channel can’t be saved. Pick it again on the Channel step.", "invalid");
  const unchanged = !!prev && JSON.stringify(normalize(prev)) === JSON.stringify(normalize(next));
  const notes = [];
  if (keep.size) notes.push(`${keep.size} AI Training instruction${keep.size === 1 ? "" : "s"} you let a rule replace stay${keep.size === 1 ? "s" : ""} active; where they disagree, your deployed rule takes priority.`);
  if (!unchanged) {
    store.set(ns, "chatdeploy/" + gid, { at: new Date().toISOString(), by: actor?.name || "", previous: prev, deployed: next });
    const doc = { ...(before || { guild: gid }), items: { ...before?.items, general_chat: next } };
    store.set(ns, path, doc);
    for (const e of audit.describeDoc(ns, path, before, doc)) audit.log(ns, actor, e);
  }
  const chan = (id) => "#" + (g.channels.find((c) => c.id === id)?.name || "unknown-channel");
  audit.log(ns, actor, {
    category: "automations", action: "automation.deploy", target: "general_chat", label: "General Chat",
    summary: unchanged
      ? "Deployed the General Chat wizard settings again: nothing had changed"
      : `${prev ? "Updated" : "Set up"} General Chat from the wizard: ${chan(s.channel)}, Moderator Chat ${chan(s.flagChannel)}, ${s.personality} persona, ${mine.length} custom rule${mine.length === 1 ? "" : "s"}. Previous settings kept for rollback`,
  });
  return { updated: !!prev, unchanged, automation: normalize(next), notes };
}
