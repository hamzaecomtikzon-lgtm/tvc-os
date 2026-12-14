/*
 * Create a custom automation, page 6 of 6: review the draft and deploy it.
 * Every value comes from the wizard draft (view.wz). The Discord preview is read-only and reuses the Page 4 test
 * conversation where it can. "Save draft" keeps a copy in this browser only. "Save & deploy" sends the draft to the
 * server (POST /api/chat/deploy), which checks it again and updates the one existing General Chat automation: only
 * its channel, Moderator Chat, persona and custom rules. Success is shown only once the server confirms.
 */
import { useState } from "react";
import { useApp } from "../../context/app.js";
import { api } from "../../services/api.js";
import { db } from "../../services/db.js";
import { BotAvatar, Dialog, Ico, PageHead } from "../../components/ui.jsx";
import { WizardSteps } from "./WizardSteps.jsx";
import { DEFAULT_PERSONA, PERSONAS, SAMPLE_QUESTION } from "./personaConfig.js";
import { FAKE_CREATORS } from "./previewSim.js";
import { ackText, draftAiConfig, draftFromLive, flagsOf, resolveDraft, useSop } from "./sopRules.js";
import { channelParts, configKey } from "./previewApi.js";
import { BRAND } from "../../lib/brand.js";

/** Browser-only draft copy, until drafts can be saved to the workspace. */
// Kept per Discord server, so one workspace never resumes another's draft.
const draftKey = (gid) => "kreo.wz.draft:" + gid;
export function loadDraft(gid) {
  try { const d = JSON.parse(localStorage.getItem(draftKey(gid)) || "null"); return d?.wz?.gid === gid ? d : null; } catch { return null; }
}
function storeDraft(gid, wz) {
  if (!gid) return false;
  try { localStorage.setItem(draftKey(gid), JSON.stringify({ wz: { ...wz, gid }, savedAt: Date.now() })); return true; } catch { return false; }
}

function clearDraft(gid) {
  try { localStorage.removeItem(draftKey(gid)); } catch { /* nothing stored */ }
}

/** Message text with Discord channel ids shown as names, as on the Preview step. */
function Text({ text, channels }) {
  return channelParts(text, channels).map((p, i) => (typeof p === "string" ? p : p.channel ? <span key={i} className="wz-dc-mention">#{p.channel}</span> : <span key={i} className="wz-dc-mention off" title="This channel isn’t in your server">#unknown-channel</span>));
}

const REPLY_TO = { mentions: "Only when mentioned", questions: "Questions", all: "Any message it can help with" };
const clock = (at) => "Today at " + new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const DEMO = {
  chat: [{ name: "Marco", color: "#3ba55c", text: "Anyone down for a collab later this week?" }, { name: "Priya", color: "#f0b232", text: "I'm in! Let's plan it tomorrow 🙌" }],
  risky: { name: "Riley", color: "#00a8fc", text: "Is it okay to use a popular song in my video, or could it get me in trouble?", reason: "Music rights question: needs a verified answer from your team." },
};

/** Pick one real exchange per behaviour from the Page 4 test, if the user produced one. */
function fromTest(msgs) {
  const creator = (id) => msgs.find((m) => m.id === id && m.kind === "creator");
  const name = (m) => FAKE_CREATORS.find((c) => c.key === m.who) || { name: "Creator", color: "#5865f2" };
  const ai = msgs.find((m) => m.kind === "ai" && creator(m.replyTo));
  const quietAt = msgs.findIndex((m, i) => m.kind === "note" && !/moderator/i.test(m.text) && msgs[i - 1]?.kind === "creator");
  const flag = msgs.find((m) => m.kind === "flag" && creator(m.replyTo));
  return {
    help: ai && { q: creator(ai.replyTo), who: name(creator(ai.replyTo)), a: ai },
    quiet: quietAt > 0 && { q: msgs[quietAt - 1], who: name(msgs[quietAt - 1]), note: msgs[quietAt].text },
    flag: flag && { q: creator(flag.replyTo), who: name(creator(flag.replyTo)), reason: flag.reason },
  };
}

function Msg({ name, color, time, reply, bot, children }) {
  return (
    <div className="wz-dc-msg">
      {bot ? <span className="wz-dc-av bot"><BotAvatar /></span> : <span className="wz-dc-av" style={{ background: color }}>{name[0]}</span>}
      <div>
        {reply && <span className="wz-dc-replying">↪ Replying to @{reply.name}: {reply.text.slice(0, 56)}{reply.text.length > 56 ? "…" : ""}</span>}
        <div className="wz-dc-who"><b>{bot ? name : "@" + name}</b>{bot && <span className="wz-dc-app">APP</span>}<small>{time}</small></div>
        <p>{children}</p>
      </div>
    </div>
  );
}
const Label = ({ icon, text, test }) => <div className="wz-ex-label"><Ico name={icon} />{text}<span className="wz-rv-src">{test ? "From your test" : "Illustrative"}</span></div>;

export default function ReviewStep({ type, channelName }) {
  const { view, setView, go: goPage, channels, toast, botName, guild, user, gid, autos, chName } = useApp();
  const wz = view.wz || {};
  const [sopOpen, setSopOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [deploying, setDeploying] = useState(false);
  const [error, setError] = useState("");
  const bot = botName || `${BRAND} AI`;
  const server = guild?.guildName || user?.brand || "Your server";

  const persona = PERSONAS.find((p) => p.key === wz.persona) || PERSONAS.find((p) => p.key === DEFAULT_PERSONA);
  const rulesOn = (wz.rules || []).filter((r) => r.on).length;
  const sop = useSop();
  const resolved = resolveDraft(wz.rules, wz.flagging);
  const over = resolved.overrides;
  const silent = over.has("ack");
  const msgs = wz.preview?.msgs || [];
  const tested = new Set(msgs.filter((m) => m.kind === "creator").map((m) => m.who)).size;
  // Real AI testing: the draft the AI last answered with, compared with the draft as it is now.
  const aiTested = !!wz.preview?.testedConfig;
  const changed = aiTested && wz.preview.testedConfig !== configKey(draftAiConfig(wz));
  const f = flagsOf(wz.flagging);
  const mod = channels.find((c) => c.id === wz.modChannel && c.id !== wz.channel);
  const modName = mod?.name;
  const pending = wz.channel?.startsWith("name:");
  const handoff = f.pauseOnMod ? (f.wait24 ? "Moderators first · AI reassesses after 24 hours if unresolved" : "Moderators first · AI doesn’t step in later") : "Off · AI may also reply after a moderator";

  const go = (step) => setView({ wz: { ...wz, step, returnTo: step < 5 ? 6 : null } });
  const rows = [
    { icon: "chat", label: "Automation type", value: type.title, step: 1 },
    { icon: "hash", label: "Channel", value: "#" + channelName + (pending ? " (not found in your server yet)" : ""), step: 2 },
    { icon: "users", label: "Persona", value: persona.name, step: 3 },
    { icon: "lock", label: "Fixed SOP", value: "Fixed SOP applied to draft" + (over.size ? ` · ${over.size} instruction${over.size > 1 ? "s" : ""} overridden by your rules` : ""), sop: true },
    { icon: "list", label: "Custom rules", value: rulesOn ? `${rulesOn} enabled rule${rulesOn > 1 ? "s" : ""}${resolved.skipped.size ? ` · ${resolved.skipped.size} not sent (repeats or refused)` : ""}` : "No custom rules", step: 3 },
    { icon: "play", label: "Fake creator preview", value: !aiTested ? "Real AI not tested yet" : `Real AI tested with ${tested} creator${tested > 1 ? "s" : ""}` + (changed ? " · settings changed since, test again" : ""), step: 5 },
    { icon: "flame", label: "Flagging", value: ["Risky questions (required)", f.negativeFeedback && "negative product feedback", silent ? "silent" : "with a public acknowledgment"].filter(Boolean).join(" · "), step: 4 },
    { icon: "shield", label: "Moderator Chat", value: modName ? "#" + modName : "Not selected", step: 2 },
    { icon: "calendar", label: "Moderator handoff", value: handoff, step: 4 },
  ];
  const checks = [
    [!!wz.channel && !pending, pending ? `#${channelName} isn’t in your Discord server yet` : "General Chat channel selected" + (wz.channel ? ` (#${channelName})` : "")],
    [!!persona, `Persona selected (${persona.name})`],
    [!!wz.sop, "Fixed SOP assigned"],
    [aiTested && !changed, !aiTested ? "Real AI preview not tested yet" : changed ? "Settings changed after the AI preview: test again" : `Real AI preview tested (${tested} creator${tested > 1 ? "s" : ""})`],
    [!!wz.flagging, wz.flagging ? "Flagging configured" : "Flagging not reviewed yet"],
    [!!modName, modName ? `Moderator channel selected (#${modName})` : "Moderator channel not selected"],
  ];

  // The live General Chat this deploy updates, and what it keeps.
  // The saved record, not the screen defaults (which guess a channel for a server that never saved one).
  const saved = db.get("automations/" + gid)?.items?.general_chat || null;
  const live = { ...autos?.general_chat, ...saved };
  const exists = !!saved;
  const cfg = draftAiConfig(wz);
  // Deployed rules are loaded into the draft (draftFromLive); only those the user removed or turned off leave.
  const removed = (draftFromLive(saved)?.rules || []).filter((r) => !(wz.rules || []).some((x) => x.on && x.text.trim() === r.text.trim())).length;
  const removedNote = removed ? ` ${removed} deployed custom rule${removed > 1 ? "s" : ""} you removed or turned off will be removed.` : "";
  const kept = cfg.trainingOverrides.length;
  const C = (text) => <Text text={text} channels={channels} />;
  const keeps = [
    ["Replies to", REPLY_TO[live.replyTo] || REPLY_TO.questions],
    ["Frequency", live.frequency || "balanced"],
    ["Reply delay", `${live.delayMin ?? 5}–${live.delayMax ?? 60} seconds`],
    ["Daily limit", `${live.dailyCap ?? 300} replies`],
    ["Brand facts", live.knowledge ? "Kept as saved" : "None saved"],
    ["Always escalate", live.escalate ? "Kept as saved" : "Default topics"],
    ["Moderator role", live.modRole ? "Kept as saved" : "Not set"],
    ["Review skipped messages", live.review === true ? "On" : "Off"],
    ["AI Training and learning", "Unchanged, nothing is switched off"],
    ["Other automations", "Unchanged"],
  ];
  const blockers = [
    (!wz.channel || pending) && "Pick a General Chat channel that exists in your server.",
    !modName && "Pick a private Moderator Chat channel.",
    resolved.pending.length > 0 && `Settle ${resolved.pending.length} rule conflict${resolved.pending.length > 1 ? "s" : ""} on the Persona step first.`,
  ].filter(Boolean);
  const deploy = async () => {
    setDeploying(true);
    setError("");
    try {
      const r = await api("POST", "/chat/deploy", { draft: cfg });
      clearDraft(gid);
      setConfirm(false);
      toast(r.unchanged ? "General Chat was already up to date. Nothing changed." : `General Chat ${r.updated ? "updated" : "is live"} in #${channelName}.`);
      goPage("automations", { wz: null });
    } catch (e) {
      setError(e.message || "The deployment failed. Nothing was changed.");
    } finally {
      setDeploying(false);
    }
  };

  const t = fromTest(msgs);
  const at = (n) => clock(new Date().setHours(14, n, 0, 0));
  const saveDraft = () => {
    if (storeDraft(gid, { ...wz, step: 6, returnTo: null })) toast("Draft saved in this browser. Nothing is live until you Save & deploy.");
    else toast("Couldn’t save the draft: this browser blocks local storage.");
  };

  return (
    <div className="wz">
      <PageHead title="Create a custom automation" desc="Set up a General Chat automation step by step.">
        <span className="pill wz-count">Step 6 of 6</span>
      </PageHead>
      <WizardSteps current={6} />

      <div className="wz-rv">
        <section className="tile wz-col">
          <h3 className="wz-h">Review your General Chat automation</h3>
          <p className="muted wz-sub">Double-check your setup and preview how it will behave.</p>
          <ul className="wz-rv-rows">
            {rows.map((r) => (
              <li key={r.label}>
                <span className="wz-ic soft"><Ico name={r.icon} /></span>
                <div><b>{r.label}</b><span className={r.value.startsWith("Not") ? "muted" : ""}>{r.value}</span></div>
                {r.sop
                  ? <button className="btn ghost sm" type="button" aria-expanded={sopOpen} onClick={() => setSopOpen(!sopOpen)}>{sopOpen ? "Hide SOP" : "View SOP"}</button>
                  : <button className="btn ghost sm" type="button" onClick={() => go(r.step)}>Edit</button>}
                {r.sop && sopOpen && (
                  <div className="wz-rv-sop"><span className="wz-req"><Ico name="lock" />Predefined · read-only</span><ol>{sop.summaries.map((g) => { const by = [...new Set(g.items.filter((id) => over.has(id)).map((id) => over.get(id).text))]; return <li key={g.id} className={by.length ? "over" : ""}><span><b>{g.title}.</b> {g.text}</span>{by.length > 0 && <span className="wz-over" title={"Your rules: " + by.join("\n")}>Adjusted by your rules</span>}</li>; })}</ol></div>
                )}
              </li>
            ))}
          </ul>
          <div className="sec-t" style={{ marginTop: 16 }}>Setup checklist</div>
          <ul className="wz-rv-checks">
            {checks.map(([ok, text]) => <li key={text} className={ok ? "ok" : ""}><Ico name={ok ? "check" : "help"} />{text}</li>)}
            <li className={exists ? "ok" : "pend"}><Ico name="server" />{exists ? `Updates your existing General Chat automation (${live.enabled ? "on" : "paused"}${live.channel ? " in #" + chName(live.channel) : ""})` : "Not deployed yet: Save & deploy switches General Chat on"}</li>
          </ul>
        </section>

        <div className="wz-rv-right">
          <section className="wz-dc wz-rv-dc" aria-label="Final behaviour preview">
            <div className="wz-rv-top">
              <div><h3>What this will look like live</h3><span>A read-only preview of how the AI behaves in #{channelName}.</span></div>
              <span className="wz-dc-tag"><Ico name="eye" />{t.help || t.quiet || t.flag ? "Your Preview test where marked, examples elsewhere" : "Illustrative examples – Not live"}</span>
            </div>
            <div className="wz-rv-discord">
              <aside className="wz-rv-srv">
                <div className="wz-rv-guild"><span>{server[0]}</span><b>{server}</b></div>
                <small>TEXT CHANNELS</small>
                <span className="on"><Ico name="hash" />{channelName}</span>
                {modName && <span><Ico name="lock" />{modName}</span>}
              </aside>
              <div className="wz-rv-chat">
                <div className="wz-dc-ch"><Ico name="hash" /><span>{channelName}</span></div>

                <Label icon="chat" text="A · Helpful response" test={t.help} />
                {t.help ? (
                  <>
                    <Msg name={t.help.who.name} color={t.help.who.color} time={clock(t.help.q.at)}>{C(t.help.q.text)}</Msg>
                    <Msg bot name={bot} time={clock(t.help.a.at)} reply={{ name: t.help.who.name, text: t.help.q.text }}>{C(t.help.a.text)}</Msg>
                  </>
                ) : (
                  <>
                    <Msg name={SAMPLE_QUESTION.author.split(" ")[0]} color="#eb459e" time={at(14)}>{SAMPLE_QUESTION.text}</Msg>
                    <Msg bot name={bot} time={at(15)} reply={{ name: SAMPLE_QUESTION.author.split(" ")[0], text: SAMPLE_QUESTION.text }}>{persona.sample}</Msg>
                  </>
                )}

                <Label icon="eyeOff" text="B · Stays quiet" test={t.quiet} />
                {t.quiet ? (
                  <Msg name={t.quiet.who.name} color={t.quiet.who.color} time={clock(t.quiet.q.at)}>{C(t.quiet.q.text)}</Msg>
                ) : DEMO.chat.map((m, i) => <Msg key={m.name} name={m.name} color={m.color} time={at(27 + i)}>{m.text}</Msg>)}
                <div className="wz-annot"><span className="wz-dc-tag">Simulator</span><b><Ico name="eyeOff" />{bot} stays quiet</b><span>{t.quiet ? C(t.quiet.note) : "Casual conversation that doesn’t need the AI, so it stays out of it."}</span></div>

                <Label icon="flame" text="C · Private flag" test={t.flag} />
                {t.flag
                  ? <Msg name={t.flag.who.name} color={t.flag.who.color} time={clock(t.flag.q.at)}>{C(t.flag.q.text)}</Msg>
                  : <Msg name={DEMO.risky.name} color={DEMO.risky.color} time={at(36)}>{DEMO.risky.text}</Msg>}
                {!silent && <Msg bot name={bot} time={at(36)} reply={{ name: t.flag ? t.flag.who.name : DEMO.risky.name, text: t.flag ? t.flag.q.text : DEMO.risky.text }}>{ackText(false)}</Msg>}
                <div className="wz-annot flag"><span className="wz-dc-tag">Simulator · not visible to creators</span><b><Ico name="flame" />Flagged privately to {modName ? "#" + modName : "your Moderator Chat"}</b><span>{t.flag ? C(t.flag.reason) : DEMO.risky.reason} {silent ? "Silent: your custom rule overrides the SOP acknowledgment." : "No answer in public, only the SOP’s short acknowledgment."}</span></div>
              </div>
            </div>
          </section>

          <section className="tile wz-rv-info">
            <span className="wz-ic soft"><Ico name="bolt" /></span>
            <div>
              <b>Automation will run in #{channelName}</b>
              <span className="muted">After a successful Save &amp; deploy, the AI works in #{channelName} using:</span>
              <div className="wz-rv-chips">
                {[persona.name, over.size ? `Fixed SOP (${over.size} overridden)` : "Fixed SOP", rulesOn ? `${rulesOn} custom rule${rulesOn > 1 ? "s" : ""}` : "No custom rules", "Mandatory flagging", modName ? "#" + modName : "Moderator channel not set", f.pauseOnMod ? "Human moderator priority" : "Moderator priority off"].map((c) => <span key={c} className="pill line">{c}</span>)}
              </div>
            </div>
            <span className="pill line wz-rv-status">{exists && live.enabled ? "Live · changes on deploy" : "Draft · not live"}</span>
          </section>

          <section className="tile wz-rv-info">
            <span className="wz-ic soft"><Ico name="lock" /></span>
            <div>
              <b>{exists ? "Stays the same in your live General Chat" : "Set up with the standard settings"}</b>
              <span className="muted">Save &amp; deploy changes only the channel, Moderator Chat, persona and custom rules.{removedNote}</span>
              <ul className="wz-rv-keeps">{keeps.map(([k, v]) => <li key={k}><b>{k}</b><span>{v}</span></li>)}</ul>
              <b style={{ marginTop: 10, display: "block" }}>Preview and live differ in two ways</b>
              <ul className="wz-rv-keeps">
                <li><b>Skipped messages</b><span>The Preview always lets the AI look at messages the quick filter would skip. Live, that review is {live.review === true ? "on" : "off"}, as in your General Chat settings.</span></li>
                <li><b>Replaced AI Training</b><span>{kept ? `The Preview left out ${kept} AI Training instruction${kept > 1 ? "s" : ""} you let a rule replace. Live, ${kept > 1 ? "they stay" : "it stays"} active and your rule takes priority where they disagree. Nothing is switched off.` : "No AI Training was left out of the Preview: live uses the same training."}</span></li>
              </ul>
            </div>
          </section>
        </div>
      </div>

      <div className="wz-foot3 wz-rv-foot">
        <button className="btn" type="button" onClick={() => go(5)}><Ico name="back" />Back</button>
        <span className="muted wz-rv-hint"><Ico name="help" />{blockers[0] || (changed ? "Settings changed after your Preview test. Test again before deploying." : !aiTested ? "You haven’t tested this draft with the real AI yet." : "You can change the persona later without rebuilding the SOP.")}</span>
        <button className="btn" type="button" onClick={saveDraft}>Save draft</button>
        <button className="btn primary" type="button" disabled={blockers.length > 0} title={blockers[0] || ""} onClick={() => { setError(""); setConfirm(true); }}><Ico name="bolt" />Save &amp; deploy</button>
      </div>
      {confirm && (
        <Dialog title={exists ? "Update your live General Chat?" : "Deploy General Chat?"} onClose={() => !deploying && setConfirm(false)}
          actions={<><button className="btn" type="button" disabled={deploying} onClick={() => setConfirm(false)}>Cancel</button><button className="btn primary" type="button" disabled={deploying} onClick={deploy}><Ico name="bolt" />{deploying ? "Deploying…" : exists ? "Update and deploy" : "Deploy"}</button></>}>
          <ul className="wz-rv-keeps">
            <li><b>Server</b><span>{server}</span></li>
            <li><b>General Chat</b><span>#{channelName}</span></li>
            <li><b>Moderator Chat</b><span>#{modName}</span></li>
            <li><b>Persona</b><span>{persona.name}</span></li>
          </ul>
          <p className="muted">{exists ? `This updates your existing General Chat automation (${live.enabled ? "on" : "paused"}${live.channel ? " in #" + chName(live.channel) : ""}); no second automation is created. It will be on after deploying.` : "This switches General Chat on for the first time."} Reply mode, delays, limits, brand facts, AI Training and your other automations stay the same.{removedNote}</p>
          {kept > 0 && <p className="muted">{kept} AI Training instruction{kept > 1 ? "s" : ""} you let a rule replace stay{kept > 1 ? "" : "s"} active; your rule takes priority where they disagree.</p>}
          {(changed || !aiTested) && <p className="wz-warn"><Ico name="help" />{changed ? "Your settings changed after the Preview test, so the test results above may not match." : "This draft hasn’t been tested with the real AI."}</p>}
          {error && <p className="wz-err" role="alert">{error} Your draft and your live automation are unchanged.</p>}
        </Dialog>
      )}
    </div>
  );
}
