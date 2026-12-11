/*
 * Workspace intelligence: the one place that assembles what an AI decision may rely on.
 *
 *   Rules     KREO's SOP (docs/kreo-rules.md), minus the customizable instructions the workspace replaced,
 *             plus its custom rules (sop.js resolves which replaces what).
 *   Tonality  the persona's tone document (docs/personas), the brand voice, the brand's voice notes and the tone
 *             preferences the workspace's team approved (AI Training "tone" entries).
 *   Learning  approved AI Training (instructions, knowledge, examples, moderator corrections) chosen for the
 *             question at hand, verified posts the brand already published, and the topics the community asks about.
 *
 * Precedence, highest first (resolveLearned):
 *   1. mandatory SOP instructions and engine-enforced ones (delivery, hand-off): never changed by training;
 *   2. the brand's custom rules (Save & deploy): a learned entry that changes the same default is left out;
 *   3. approved learned instructions and tone preferences: may replace a customizable default, or make an exception
 *      to it (the default still applies otherwise). Between two entries replacing the same default, the later
 *      approval wins and the other is left out; an entry approved over a conflict says it takes priority. An
 *      exception to a default that an entry has replaced becomes an exception to that entry, so it never points at
 *      guidance the AI no longer gets;
 *   4. the persona's tone document, then the SOP's customizable defaults.
 *   Settings  flagging, moderator priority and the Moderator Chat, as the same settings the engine enforces.
 *
 * Every AI feature asks here instead of gathering these itself: live General Chat, the Preview, the batched
 * review, moderator drafts, and future KREO agents. What differs per feature is the purpose and the settings it
 * passes (Preview passes its draft settings; live chat uses the deployed ones), never where the rules, tone or
 * knowledge come from.
 *
 * Scope is workspace first: `ns` is the workspace; `guildId` narrows to one connected community server (all
 * current sources are a server); `channelId` and `creatorId` narrow further where a source has them. Nothing here
 * calls Discord or an AI model: conversation messages are supplied by the source that has them, and the result is
 * plain data any model's prompt can be written from.
 *
 * Nothing is cached here, so an approved or edited entry, a saved custom rule or a changed persona counts from the
 * next decision. (AI Training rows are cached for 15 seconds per server and dropped at once on every change made
 * through training.js; global documents load when the server starts.)
 */
import { store } from "../store.js";
import { botNameOf, cfgOf } from "../jobs/shared.js";
import { PERSONALITIES, chatSettings } from "../chat/settings.js";
import { canLearn, overridesOf, promptLines, rulesOf, rulesSection, sopText, SOP, SOP_VERSION } from "../chat/sop.js";
import { live, pick, rank } from "../chat/training.js";
import { verifiedFor } from "../chat/facts.js";
import { chatDb } from "../chat/db.js";

const DEFAULT_ESCALATE = "refunds, missing commission, payments, complaints, legal, medical claims";
const NO_TRAINING = { essentials: [], conditional: [], knowledge: [], examples: [], tone: [] };

/**
 * Which SOP defaults the workspace's approved training changes, after the brand's custom rules (`s`) had their say.
 * `entries`: live training (only instructions and tone entries with `data.overrides` matter).
 * `{ off, holder, narrowed, notes, dropped, setAside }`: `off` the defaults replaced (left out of the prompt),
 * `holder` default → the entry replacing it, `narrowed` default → entries making an exception, `notes` entry →
 * what it changes, `dropped` entries left out because a custom rule or a later approval decides instead.
 */
export function resolveLearned(s, entries) {
  const custom = new Set(overridesOf(s).map((o) => o.id));
  const holder = new Map(), narrowed = new Map(), notes = new Map(), dropped = new Set(), setAside = [];
  const later = (a, b) => (a.updatedAt === b.updatedAt ? b.id - a.id : a.updatedAt < b.updatedAt ? 1 : -1);
  const list = entries.filter((x) => (x.type === "instruction" || x.type === "tone") && x.data?.overrides?.length).sort(later);
  const changes = (e) => e.data.overrides.filter((o) => canLearn(o.id)).map((o) => ({ id: o.id, mode: o.mode === "exception" ? "exception" : "replace" }));
  // 1. Replacements, latest approval first. An entry is left out whole when a custom rule already decides a default
  //    it changes, or a later entry already replaced one it replaces.
  for (const e of list) {
    const ov = changes(e);
    const ruled = ov.find((o) => custom.has(o.id));
    const taken = ov.find((o) => o.mode === "replace" && holder.has(o.id));
    if (ruled || taken) { dropped.add(e.id); setAside.push({ entry: e.id, sop: (ruled || taken).id, by: ruled ? "rule" : "entry " + holder.get(taken.id) }); continue; }
    for (const o of ov) if (o.mode === "replace") holder.set(o.id, e.id);
  }
  // 2. Exceptions, now that it's known what replaced each default: an exception narrows whatever is in force there.
  const byId = new Map(list.map((e) => [e.id, e]));
  for (const e of list) {
    if (dropped.has(e.id)) continue;
    const ov = changes(e);
    for (const o of ov) if (o.mode === "exception") narrowed.set(o.id, [...(narrowed.get(o.id) || []), e.id]);
    notes.set(e.id, ov.map((o) => {
      const over = o.mode === "exception" && holder.get(o.id) !== undefined && holder.get(o.id) !== e.id ? byId.get(holder.get(o.id)) : null;
      return over ? { id: o.id, mode: "exception", ref: over.id } : { id: o.id, mode: o.mode, text: sopText(o.id) };
    }));
  }
  return { off: new Set(holder.keys()), holder, narrowed, notes, dropped, setAside };
}

/**
 * Assemble from data already at hand (no storage reads). `settings` are normalized automation settings;
 * `training` is what `pick` chose. Used by `workspaceIntelligence` and by tests.
 */
export function composeIntelligence({ scope = {}, settings: s, brand = {}, training = NO_TRAINING, verified = [], topics = [] }) {
  const off = new Set(overridesOf(s).map((o) => o.id));
  // The wizard preview can leave out AI Training instructions a draft rule is set to replace.
  const skip = new Set((s.skipTraining || []).map(String));
  const given = { ...NO_TRAINING, ...training };
  const kept = skip.size ? Object.fromEntries(Object.entries(given).map(([k, v]) => [k, v.filter((e) => !skip.has(String(e.id)))])) : given;
  // Learned changes to the SOP, settled against the custom rules in force (the Preview's draft ones in the Preview).
  const learned = resolveLearned(s, [...kept.essentials, ...kept.tone]);
  const present = new Set(Object.values(kept).flat().map((e) => e.id));
  const mark = (e) => {
    const n = learned.notes.get(e.id), over = (e.data?.supersedes || []).filter((id) => present.has(id));
    return n || over.length ? { ...e, notes: n || [], priorityOver: over } : e;
  };
  const taught = Object.fromEntries(Object.entries(kept).map(([k, v]) => [k, v.filter((e) => !learned.dropped.has(e.id)).map(mark)]));
  const flagging = {
    channel: s.flagChannel || "",
    silent: off.has("ack"),
    escalate: s.escalate || DEFAULT_ESCALATE,
    detect: !!s.detect,
    minRisk: s.minRisk,
    approval: !!s.approval,
    moderatorPriority: !off.has("moderators"),
    wait24: !off.has("wait24"),
  };
  const vars = { escalate: flagging.escalate, ack: flagging.silent ? "" : " with an acknowledgement" };
  return {
    scope,
    settings: s,
    brand: { name: brand.name || "the brand", server: brand.server || "", botName: brand.botName || "the bot", voice: brand.voice || "", notes: s.voice || "", knowledge: s.knowledge || "", timezone: brand.timezone || "" },
    persona: { key: s.personality, tone: PERSONALITIES[s.personality] || PERSONALITIES.friendly },
    sop: {
      version: SOP_VERSION,
      overridden: new Set([...off, ...learned.off]),
      mandatory: SOP.filter((x) => x.kind === "mandatory"),
      /** What approved training changes: defaults replaced or narrowed, and entries left out (precedence). */
      learned: { replaced: [...learned.holder].map(([id, entry]) => ({ id, entry })), narrowed: [...learned.narrowed].map(([id, entries]) => ({ id, entries })), setAside: learned.setAside },
      /** The SOP's wording for one prompt section, without the instructions this workspace replaced. */
      lines: (section) => promptLines(s, section, vars, learned.off),
    },
    rules: rulesOf(s),
    rulesSection: rulesSection(s),
    training: taught,
    verified,
    topics,
    flagging,
  };
}

/**
 * The workspace intelligence for one decision.
 * `scope`: `{ guildId, channelId?, creatorId? }`. `settings`: the settings to decide with (the Preview passes its
 * draft; default: the deployed ones). `query`: the text being decided on, used to pick relevant knowledge and
 * examples. `parts`: leave out what a purpose doesn't use (`{ verified: false, topics: false }`).
 */
export function workspaceIntelligence(ns, scope = {}, { settings, query = "", now = Date.now(), parts = {} } = {}) {
  const gid = String(scope.guildId || "");
  const s = settings || chatSettings(ns, gid);
  const g = store.get(ns, "discord/" + gid);
  const cfg = cfgOf(ns, gid);
  return composeIntelligence({
    scope: { workspace: ns, guildId: gid, ...(scope.channelId ? { channelId: scope.channelId } : {}), ...(scope.creatorId ? { creatorId: scope.creatorId } : {}) },
    settings: s,
    brand: { name: store.owner(ns)?.brand || g?.guildName, server: g?.guildName || "", botName: botNameOf(ns, gid), voice: cfg.tone || "", timezone: s.timezone || cfg.timezone || "" },
    training: parts.training === false ? NO_TRAINING : pick(ns, gid, query, now),
    verified: parts.verified === false || !query ? [] : verifiedFor(ns, gid, query),
    topics: parts.topics === false ? [] : chatDb.topicLabels(ns, gid),
  });
}

/**
 * The workspace intelligence an internal operation checks against (AI Training's approval check, the custom-rule
 * check, Moderator Chat classification, learning suggestions), resolved exactly as for decisions, but trimmed to
 * what the operation needs: `types`/`limit`/`exclude` choose the active entries (closest to `query` first),
 * `parts` leaves out the SOP (`sop: false`) or the custom rules (`rules: false`).
 * `{ settings, persona, sop: [{ id, kind, text, locked, now, rule?, entry? }], rules: [{ id: "r1", text, overrides }],
 *   entries, essentials, tone }`. `now`: "always applies", "default", "replaced by brand rule r1",
 * "replaced by training #12" or "narrowed by training #12".
 */
export function checkContext(ns, gid, { settings, query = "", types = ["instruction", "tone", "knowledge"], limit = 20, exclude = [], parts = {} } = {}) {
  const s = settings || chatSettings(ns, gid);
  const rules = rulesOf(s).map((r, i) => ({ id: "r" + (i + 1), text: r.text, overrides: r.overrides }));
  const all = gid ? live(ns, gid) : [];
  const learned = resolveLearned(s, all);
  const usable = all.filter((e) => !learned.dropped.has(e.id));
  const byRule = new Map();
  for (const r of rules) for (const id of r.overrides) if (!byRule.has(id)) byRule.set(id, r.id);
  const state = (x) => {
    if (x.kind === "mandatory") return { now: "always applies" };
    if (byRule.has(x.id)) return { now: "replaced by brand rule " + byRule.get(x.id), rule: byRule.get(x.id) };
    if (learned.holder.has(x.id)) return { now: "replaced by training #" + learned.holder.get(x.id), entry: learned.holder.get(x.id) };
    if (learned.narrowed.has(x.id)) return { now: "narrowed by training #" + learned.narrowed.get(x.id).join(", #") };
    return { now: "default" };
  };
  return {
    settings: s,
    persona: s.personality,
    sop: parts.sop === false ? [] : SOP.map((x) => ({ id: x.id, kind: x.kind, text: x.text, locked: !!x.enforced, ...state(x) })),
    rules: parts.rules === false ? [] : rules,
    entries: limit ? rank(usable, query, { types, limit, exclude }) : [],
    essentials: usable.filter((e) => e.type === "instruction" && (e.scope === "always" || e.data.overrides?.length)),
    tone: usable.filter((e) => e.type === "tone"),
  };
}
