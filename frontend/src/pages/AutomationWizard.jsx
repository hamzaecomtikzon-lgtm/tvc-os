/*
 * Create a custom automation, step by step. Page 1 of 6: pick the automation type.
 * General Chat and Viral Hooks have setup journeys (Viral Hooks: pages/viral); the others come later.
 * The choice is kept in the app's view state (view.wz) so the next page can pick it up.
 */
import { useEffect, useState } from "react";
import { useApp } from "../context/app.js";
import { Ico, PageHead } from "../components/ui.jsx";
import { WizardSteps } from "./wizard/WizardSteps.jsx";
import ChannelStep from "./wizard/ChannelStep.jsx";
import PersonaStep from "./wizard/PersonaStep.jsx";
import PreviewStep from "./wizard/PreviewStep.jsx";
import FlaggingStep from "./wizard/FlaggingStep.jsx";
import ReviewStep, { loadDraft } from "./wizard/ReviewStep.jsx";
import { draftFromLive } from "./wizard/sopRules.js";
import { db } from "../services/db.js";
import ViralWizard from "./viral/ViralWizard.jsx";
import { VhSteps } from "./viral/shared.jsx";

const TYPES = [
  { key: "general_chat", icon: "chat", title: "General Chat", desc: "An AI community manager that answers creators in your general chat.", ready: true },
  { key: "viral_research", icon: "flame", title: "Viral Hooks", desc: "Discover winning content trends and generate product-specific viral hooks using Social Intelligence.", ready: true },
  { key: "onboarding", icon: "wave", title: "Creator Onboarding", desc: "Welcome new creators and walk them through their first steps." },
  { key: "content_alerts", icon: "bell", title: "Content Alerts", desc: "Post alerts when creators publish new content." },
  { key: "leaderboard", icon: "trophy", title: "Leaderboard Update", desc: "Share a regular leaderboard of your top creators." },
  { key: "sample_followup", icon: "send", title: "Sample Follow-up", desc: "Remind creators to post after they receive a sample." },
];

const DOES = [
  ["chat", "Answers creator questions when it’s useful."],
  ["eyeOff", "Stays silent when joining in isn’t needed."],
  ["book", "Follows a predefined SOP for your community."],
  ["users", "Supports different personas and your own custom rules."],
  ["play", "Lets you test it with several fake creators."],
  ["shield", "Respects your human moderators."],
  ["flame", "Flags risky or tricky questions for a moderator."],
  ["spark", "Learns from approved moderator feedback."],
];

const VIRAL_DOES = [
  ["search", "Researches thousands of TikTok Shop videos for each of your products."],
  ["blocks", "Uses your product, its ingredients, USPs, similar and competitor products."],
  ["chart", "Finds what winning videos share: angles, hooks, hashtags, length, posting times."],
  ["spark", "Writes original hooks and video structures for your product."],
  ["eyeOff", "Never shows creator handles or TikTok links."],
  ["shield", "A moderator approves each Discord report before it’s posted."],
];

const VIRAL_HOW = [
  ["blocks", "Pick products", "From your CRM catalogue, or add one by hand."],
  ["edit", "Approve keywords", "Review what each product is and what to research."],
  ["search", "Research and preview", "See the results and the report before deploying."],
];

const HOW = [
  ["hash", "Choose channels", "Where the AI listens, replies and sends flags."],
  ["users", "Pick a persona", "Its personality, tone and your own rules."],
  ["play", "Test with fake creators", "Try real conversations before deploying."],
];

export default function AutomationWizard() {
  const { view, setView, go, isAdmin, channels, gid, autos } = useApp();
  // The draft belongs to one workspace's Discord server: a draft from another one is never carried over.
  const foreign = !!view.wz && view.wz.gid !== gid;
  useEffect(() => { if (foreign) setView({ wz: null }); }, [foreign, setView]);
  // Drafts from before Flagging moved ahead of Preview (flow 2): their step 4 was Preview and 5 was Flagging.
  const old = !foreign && !!view.wz && view.wz.flow !== 2;
  useEffect(() => {
    if (!old) return;
    const { fromReview, ...rest } = view.wz;
    const swap = { 4: 5, 5: 4 }[rest.step] || rest.step;
    setView({ wz: { ...rest, flow: 2, step: swap, returnTo: fromReview ? 6 : rest.returnTo || null } });
  }, [old, view.wz, setView]);
  const wz = foreign || old ? null : view.wz;
  const [type, setType] = useState(() => (TYPES.find((t) => t.key === wz?.type && t.ready) ? wz.type : "general_chat"));
  const chosen = TYPES.find((t) => t.key === type);
  const step = wz?.step || 1;
  // A live General Chat keeps running while this draft is set up; only Save & deploy may change it.
  const liveChat = !!autos?.general_chat?.enabled;
  // Viral Hooks has its own six-step setup and dashboard.
  if (wz?.type === "viral_research" && step >= 2) return <ViralWizard />;
  const viral = type === "viral_research";

  // The one shared draft every later page extends (channel, modChannel, persona, sop, rules, flagging…).
  // It lives in this tab's memory only: nothing is saved or switched on from the wizard until Save & deploy.
  const next = () => {
    if (!chosen?.ready || !isAdmin || !gid) return;
    if (type === "viral_research") return setView({ wz: { gid, flow: 2, type, step: 2 } });
    // Editing a deployed General Chat starts from what is live (rules, channels, persona, flagging), never from blank.
    const live = type === "general_chat" && !wz?.rules ? draftFromLive(db.get("automations/" + gid)?.items?.general_chat) : null;
    setView({ wz: { ...wz, ...live, gid, flow: 2, type, step: 2, replacesLive: liveChat } });
  };
  // Page 2 onwards (only General Chat has a setup journey so far).
  const saved = TYPES.find((t) => t.key === wz?.type);
  // Opened from an Edit button on Review & Deploy, or a link on Flagging: a way straight back, keeping the whole draft.
  const to = wz?.returnTo;
  const back = to && step < to && wz?.channel && (
    <div className="wz-return"><Ico name="edit" /><span>Editing from {to === 6 ? "Review & Deploy" : "Flagging"}. Your other settings are kept.</span><button className="btn sm primary" type="button" onClick={() => setView({ wz: { ...wz, type: wz.type || type, step: to, returnTo: null } })}>{to === 6 ? "Return to review" : "Return to Flagging"}<Ico name="arrow" /></button></div>
  );
  if (step >= 3 && saved?.ready && wz?.channel) {
    const id = wz.channel;
    const channelName = id.startsWith("name:") ? id.slice(5) : channels.find((c) => c.id === id)?.name || "general-chat";
    if (step >= 6) return <ReviewStep type={saved} channelName={channelName} />;
    const Step = step >= 5 ? PreviewStep : step >= 4 ? FlaggingStep : PersonaStep;
    return <>{back}<Step type={saved} channelName={channelName} /></>;
  }
  if (step >= 2 && saved?.ready) return <>{back}<ChannelStep type={saved} /></>;
  const draft = !wz?.step && gid && loadDraft(gid);

  return (
    <>{back}<div className="wz">
      <PageHead title="Create a custom automation" desc="Set up your community automation step by step.">
        {draft?.wz?.channel && <button className="btn" type="button" title={"Saved in this browser " + new Date(draft.savedAt).toLocaleString()} onClick={() => setView({ wz: { ...draft.wz, gid } })}><Ico name="redo" />Resume saved draft</button>}
        <button className="btn ghost" type="button" disabled={!isAdmin} onClick={() => go("automation-builder", { cb: null })}><Ico name="edit" />Describe it in your own words instead</button>
      </PageHead>

      {viral ? <VhSteps current={1} /> : <WizardSteps current={1} />}

      <div className="wz-main">
        <div className="wz-left">
          <div className="sec-t">Choose automation type</div>
          <div className="wz-types" role="radiogroup" aria-label="Automation type">
            {TYPES.map((t) => (
              <button key={t.key} type="button" role="radio" aria-checked={type === t.key} className={"wz-type" + (type === t.key ? " on" : "") + (t.ready ? "" : " soon")} onClick={() => setType(t.key)}>
                <span className="wz-top">
                  <span className="wz-ic"><Ico name={t.icon} /></span>
                  {t.ready ? <span className="pill good">Available</span> : <span className="pill line">Coming soon</span>}
                  <span className="wz-radio" aria-hidden="true">{type === t.key && <Ico name="check" />}</span>
                </span>
                <b>{t.title}</b>
                <span className="wz-d">{t.desc}</span>
              </button>
            ))}
          </div>

          <div className="sec-t" style={{ marginTop: 22 }}>How this setup works</div>
          <div className="wz-how">
            {(viral ? VIRAL_HOW : HOW).map(([icon, title, text], i) => (
              <div key={title} className="wz-how-i">
                <span className="wz-n">{i + 1}</span>
                <div><b><Ico name={icon} />{title}</b><span>{text}</span></div>
              </div>
            ))}
          </div>
        </div>

        <aside className="tile wz-side">
          <div className="wz-sel">
            <span className="wz-ic on"><Ico name={chosen.icon} /></span>
            <div><span className="muted">Selected</span><b>{chosen.title}</b></div>
          </div>
          <div className="sec-t">What this automation will do</div>
          {chosen.ready ? (
            <ul className="wz-does">
              {(viral ? VIRAL_DOES : DOES).map(([icon, text]) => <li key={text}><Ico name={icon} /><span>{text}</span></li>)}
            </ul>
          ) : (
            <p className="muted wz-soon">{chosen.title} will get its own step-by-step setup soon. For now, set it up from the Automations page or describe it in your own words.</p>
          )}
          <div className="wz-acts">
            {liveChat && chosen.key === "general_chat" && <p className="muted wz-hint">Your live General Chat keeps running while you set this up, starting from its current rules and settings. It only changes when you Save &amp; deploy.</p>}
            <button className="btn primary" type="button" disabled={!chosen.ready || !isAdmin || !gid} title={!gid ? "Connect your Discord server first" : !isAdmin ? "Only owners and admins can set up automations" : ""} onClick={next}>{viral ? "Continue to Select products" : "Continue to Channel"}<Ico name="arrow" /></button>
            <button className="btn" type="button" onClick={() => go("automations", { wz: null })}>Cancel</button>
          </div>
          {!chosen.ready && <p className="muted wz-hint">Select an available automation to continue.</p>}
        </aside>
      </div>
    </div></>
  );
}
