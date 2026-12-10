/*
 * Create a custom automation, page 5 of 6: flagging and the hand-off to moderators.
 * Settings live in the wizard draft (view.wz.flagging). Both previews and every moderator action are simulations:
 * nothing is flagged, posted or saved as training from this page.
 */
import { useState } from "react";
import { useApp } from "../../context/app.js";
import { BotAvatar, Ico, PageHead, Sw } from "../../components/ui.jsx";
import { WizardSteps } from "./WizardSteps.jsx";
import { ChannelPicker, findPreferred } from "./ChannelStep.jsx";
import { activeOverrides, ackText } from "./sopRules.js";

/** Mandatory safety controls are on and locked; the rest are preferences. */
const SETTINGS = [
  { key: "flagRisky", icon: "flame", title: "Flag risky or tricky questions", desc: "Sensitive, suspicious or unverified questions (payouts, commissions, product issues) go to a human.", locked: true },
  { key: "sendToMod", icon: "chat", title: "Send tricky questions to Moderator Chat", desc: "Flagged questions are forwarded with context to your private moderator channel.", locked: true },
  { key: "pauseOnMod", icon: "shield", title: "Pause when a moderator replies", desc: "The AI stays silent in that creator’s conversation and keeps helping everyone else." },
  { key: "wait24", icon: "calendar", title: "Wait 24 hours before the AI steps in", desc: "Moderators get 24 hours. After that the AI only reassesses if the issue is still unresolved.", needs: "pauseOnMod" },
];
export const FLAG_DEFAULTS = { flagRisky: true, sendToMod: true, pauseOnMod: true, wait24: true };

const A = { creator: "Lena", mod: "Jamie", q: "I haven't received my sample yet. Can someone help?", a: "Send me your order details privately and I'll check this for you." };
const B = { creator: "Ravi", q: "What's the current commission rate? Has it changed recently?", reason: "Commission question: needs verified, up-to-date information the AI doesn’t have." };
const DRAFT = "Good question! The team is confirming the current rate and I'll update you here shortly 🙌";
const at = (t) => "Today at " + t;

function Msg({ name, color, tag, time, children, bot }) {
  return (
    <div className="wz-dc-msg">
      {bot ? <span className="wz-dc-av bot"><BotAvatar /></span> : <span className="wz-dc-av" style={{ background: color }}>{name[0]}</span>}
      <div><div className="wz-dc-who"><b>{bot ? name : "@" + name}</b>{tag}<small>{at(time)}</small></div><p>{children}</p></div>
    </div>
  );
}

export default function FlaggingStep({ type, channelName }) {
  const { view, setView, channels, isAdmin, botName } = useApp();
  const wz = view.wz || {};
  const general = wz.channel;
  // The private moderator channel can never be the public General Chat channel.
  const options = channels.filter((c) => c.id !== general);
  // Chosen on Page 2 and shared through the draft (wz.modChannel); #chat-mod is only a fallback for older drafts.
  const pre = findPreferred(options)?.id || "";
  const f = { ...FLAG_DEFAULTS, ...wz.flagging, flagRisky: true, sendToMod: true };
  const modChannel = options.some((c) => c.id === wz.modChannel) ? wz.modChannel : pre;
  const [changing, setChanging] = useState(false);
  const silent = activeOverrides(wz.rules).has("ack");
  const mod = options.find((c) => c.id === modChannel);
  const modName = mod ? mod.name : "moderator-chat";
  const [demo, setDemo] = useState({ draft: "", editing: false, text: "", status: "waiting", rule: false });

  const save = (patch) => setView({ wz: { ...wz, type: type.key, modChannel: patch.modChannel || modChannel, flagging: { ...f, ...patch.flagging }, ...(patch.step ? { step: patch.step } : {}) } });
  const setFlag = (key, on) => save({ flagging: { [key]: on, ...(key === "pauseOnMod" && !on ? { wait24: false } : {}) } });
  const statusLabel = { waiting: "Waiting for review", approved: "Approved · would be posted as a reply in #" + channelName, rejected: "Rejected · nothing posted" }[demo.status];

  return (
    <div className="wz">
      <PageHead title="Create a custom automation" desc="Set up a General Chat automation step by step.">
        <span className="pill wz-count wz-lock-pill"><Ico name="spark" />Flagging stays enabled even after the AI learns.</span>
        <span className="pill wz-count">Step 5 of 6</span>
      </PageHead>
      <WizardSteps current={5} />

      <div className="wz-three">
        <section className="tile wz-col">
          <h3 className="wz-h">Flagging &amp; moderator handoff</h3>
          <p className="muted wz-sub">Control when the AI flags questions and how they reach your moderators.</p>
          <ul className="wz-flags">
            {SETTINGS.map((s) => {
              const off = s.needs && !f[s.needs];
              return (
                <li key={s.key} className={off ? "dim" : ""}>
                  <span className="wz-ic soft"><Ico name={s.icon} /></span>
                  <div><b>{s.title}{s.locked && <span className="wz-req"><Ico name="lock" />Required</span>}</b><span>{s.desc}</span></div>
                  <Sw checked={!!f[s.key] && !off} disabled={s.locked || off} label={s.locked ? s.title + " (required, always on)" : s.title} onChange={(on) => setFlag(s.key, on)} />
                </li>
              );
            })}
          </ul>
          <div className="wz-modch">
            <label className="wz-lbl" htmlFor="wz-modch">Moderator Chat channel</label>
            <span className="muted">Where flagged questions are sent, as chosen in the Channel step. It can’t be your General Chat channel (#{channelName}).</span>
            {mod && !changing ? (
              <div className="wz-modch-sel"><span className="pill line"><Ico name="hash" />{mod.name}</span><button className="btn ghost sm" type="button" onClick={() => setChanging(true)}>Change channel</button></div>
            ) : (
              <ChannelPicker id="wz-modch" channels={options} value={modChannel} onChange={(id) => { save({ modChannel: id }); setChanging(false); }} />
            )}
          </div>
        </section>

        <section className="wz-dc wz-col wz-gc" aria-label="General Chat preview">
          <div className="wz-dc-ch"><Ico name="hash" /><span>{channelName}</span><span className="wz-dc-tag"><Ico name="eye" />Preview only</span></div>
          <div className="wz-ex-label ok"><Ico name="check" />Example A: moderator already replied</div>
          <Msg name={A.creator} color="#eb459e" time="2:14 PM">{A.q}</Msg>
          <Msg name={A.mod} color="#ed4245" tag={<span className="wz-dc-mod">MOD</span>} time="2:16 PM">{A.a}</Msg>
          {f.pauseOnMod ? (
            <div className="wz-annot"><span className="wz-dc-tag">Simulator</span><b><Ico name="shield" />Moderator priority active · the AI stays quiet</b>{f.wait24 ? <span>If it’s still unresolved after 24 hours, the AI reassesses. It won’t reply if it’s been handled.</span> : <span>The AI won’t step in later on its own.</span>}</div>
          ) : (
            <>
              <Msg bot name={botName || "KREO AI"} tag={<span className="wz-dc-app">APP</span>} time="2:16 PM">Hey Lena! Samples usually ship within 5 business days. Jamie’s checking yours 🙌</Msg>
              <div className="wz-annot warn"><span className="wz-dc-tag">Simulator</span><b><Ico name="help" />Pause is off: the AI also answers after a moderator</b></div>
            </>
          )}
          <div className="wz-ex-label"><Ico name="flame" />Example B: question flagged</div>
          <Msg name={B.creator} color="#00a8fc" time="4:07 PM">{B.q}</Msg>
          {!silent && <Msg bot name={botName || "KREO AI"} tag={<span className="wz-dc-app">APP</span>} time="4:07 PM">{ackText(false)}</Msg>}
          <div className="wz-annot flag"><span className="wz-dc-tag">Simulator · not visible to creators</span><b><Ico name="flame" />Flagged privately to #{modName}</b><span>{silent ? "No public reply, no acknowledgment and no 👀 reaction: your custom rule overrides the SOP acknowledgment." : "The AI doesn’t answer it. Per the SOP it only posts a short acknowledgment; add a custom rule on the Persona step to flag silently."}</span></div>
        </section>

        <section className="tile wz-col wz-mc" aria-label="Moderator Chat preview">
          <div className="wz-mc-head"><h3 className="wz-h">Moderator Chat preview</h3><span className="pill line">#{modName}</span></div>
          <p className="muted wz-sub">How the flagged question reaches your moderators.</p>
          <div className="wz-mc-msg">
            <span className="wz-mc-av"><BotAvatar /></span>
            <div className="wz-dc-who"><b>{botName || "KREO AI"}</b><span className="wz-dc-app">APP</span><small>{at("4:07 PM")}</small></div>
          </div>
          <p className="wz-mc-lead">A question was flagged and needs your review.</p>
          <div className="wz-mc-card">
            <dl>
              <dt><Ico name="users" />Creator</dt><dd><span className="pill line">@{B.creator}</span></dd>
              <dt><Ico name="chat" />Message</dt><dd className="q">“{B.q}”</dd>
              <dt><Ico name="hash" />Channel</dt><dd>#{channelName}</dd>
              <dt><Ico name="flame" />Reason</dt><dd>{B.reason}</dd>
              <dt><Ico name="eye" />Status</dt><dd><span className={"pill " + (demo.status === "approved" ? "good" : demo.status === "rejected" ? "line" : "warn")}>{statusLabel}</span></dd>
              {demo.draft && !demo.editing && <><dt><Ico name="edit" />Response</dt><dd className="q">{demo.draft}</dd></>}
            </dl>
            {demo.editing && (
              <div className="wz-mc-edit">
                <textarea className="input" rows={3} autoFocus value={demo.text} onChange={(e) => setDemo({ ...demo, text: e.target.value })} />
                <div className="wz-rule-btns">
                  <button className="btn primary sm" type="button" disabled={!demo.text.trim()} onClick={() => setDemo({ ...demo, draft: demo.text.trim(), editing: false })}>Save response</button>
                  <button className="btn sm" type="button" onClick={() => setDemo({ ...demo, editing: false })}>Cancel</button>
                </div>
              </div>
            )}
            {demo.status === "waiting" ? (
              <div className="wz-mc-acts">
                <button className="btn primary" type="button" disabled={!demo.draft || demo.editing} title={demo.draft ? "" : "Prepare a response first"} onClick={() => setDemo({ ...demo, status: "approved" })}><Ico name="check" />Approve &amp; send</button>
                <button className="btn" type="button" disabled={demo.editing} onClick={() => setDemo({ ...demo, editing: true, text: demo.draft || DRAFT })}><Ico name="edit" />{demo.draft ? "Edit response" : "Write response"}</button>
                <button className="btn" type="button" disabled={demo.editing} onClick={() => setDemo({ ...demo, status: "rejected" })}><Ico name="x" />Reject</button>
                <button className="btn" type="button" disabled={!demo.draft || demo.editing} title={demo.draft ? "" : "Prepare a response first"} onClick={() => setDemo({ ...demo, rule: true })}><Ico name="book" />Save as rule</button>
              </div>
            ) : (
              <button className="btn ghost sm" type="button" onClick={() => setDemo({ draft: "", editing: false, text: "", status: "waiting", rule: false })}><Ico name="redo" />Restart demo</button>
            )}
            {demo.rule && <p className="wz-note"><Ico name="book" />Simulation: in live use this becomes a suggested training entry (“When creators ask about the commission rate…”) that an owner or admin approves. Nothing was saved.</p>}
          </div>
          <p className="wz-note wz-mc-info"><Ico name="help" /><span>Approved moderator guidance can become workspace knowledge, helping the AI handle similar questions in the future. Learning never turns off mandatory flagging.</span></p>
        </section>
      </div>

      <div className="wz-foot3">
        <button className="btn" type="button" onClick={() => save({ step: 4 })}><Ico name="back" />Back</button>
        <button className="btn primary" type="button" disabled={!modChannel || !isAdmin} title={modChannel ? "" : "Pick a Moderator Chat channel first"} onClick={() => save({ step: 6 })}>Continue<Ico name="arrow" /></button>
      </div>
    </div>
  );
}
