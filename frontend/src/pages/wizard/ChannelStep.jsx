/*
 * Create a custom automation, page 2 of 6: the private Moderator Chat channel and the General Chat channel.
 * Both are stored in the wizard draft (view.wz.modChannel, view.wz.channel) and shared with Pages 5 and 6.
 * Uses the Discord channels the app already synced. Permission details beyond "can post" are not known to the
 * dashboard yet, so they show as "Not verified" until the backend reports them.
 */
import { useEffect, useRef, useState } from "react";
import { useApp } from "../../context/app.js";
import { Ico, PageHead } from "../../components/ui.jsx";
import { WizardSteps } from "./WizardSteps.jsx";

const PREFERRED = "chat-mod";
// Discord names often carry emoji or separators ("💬・chat-mod", "chat_mod"): compare letters and digits only.
const bare = (name) => String(name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
/** The server's #chat-mod, if the synced channel list has it. Never a substitute channel. */
export const findPreferred = (channels) => channels.find((c) => c.name === PREFERRED) || channels.find((c) => bare(c.name) === bare(PREFERRED)) || null;

const USES = [
  "Answers community questions when it’s useful (product info, program rules, next steps).",
  "Stays quiet when a moderator is already helping.",
  "Uses your brand knowledge and SOP to keep replies accurate and on-brand.",
];
const HOW = [
  ["chat", "Context-aware replies", "Reads the recent conversation so each answer fits what was already said."],
  ["users", "Stay quiet when a moderator is already helping", "Notices active moderator replies and avoids duplicate messages."],
  ["book", "Use brand knowledge and predefined SOP", "Answers from your guidelines, SOP and approved brand knowledge."],
];

/** What the synced channel data can tell us. `canPost` means the bot can both view and send there. */
function checksFor(c) {
  const known = c && typeof c.canPost === "boolean";
  const state = !known ? "unknown" : c.canPost ? "ok" : "bad";
  return [
    ["Bot can read messages", state],
    ["Bot can send replies", state],
    ["Bot can access message history", "unknown"],
  ];
}
const LABEL = { ok: "Verified", bad: "Missing", unknown: "Not verified" };
const ICON = { ok: "check", bad: "x", unknown: "help" };

export function ChannelPicker({ channels, value, onChange, id = "wz-channel" }) {
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  const current = channels.find((c) => c.id === value);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (e.type === "keydown" ? e.key === "Escape" : !box.current?.contains(e.target)) setOpen(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", close); };
  }, [open]);
  return (
    <div className="wz-pick" ref={box}>
      <button id={id} type="button" className={"wz-pick-btn" + (open ? " open" : "")} aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Ico name="hash" /><span>{current ? current.name : "Select a channel"}</span><Ico name="chev" />
      </button>
      {open && (
        <ul className="wz-pick-list" role="listbox" aria-label="Discord channels">
          {channels.length === 0 && <li className="wz-pick-empty">No channels found. Connect your Discord server in Settings first.</li>}
          {channels.map((c) => (
            <li key={c.id} role="option" aria-selected={c.id === value}>
              <button type="button" className={(c.id === value ? "on" : "") + (c.canPost === false ? " dim" : "")} onClick={() => { onChange(c.id); setOpen(false); }}>
                <Ico name="hash" /><span>{c.name}</span>
                {c.canPost === false && <small>bot can’t post here</small>}
                {c.id === value && <Ico name="check" />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The community channel to suggest for General Chat: the first common name the server has. */
const GENERAL_NAMES = ["general-chat", "general", "main-chat"];
const findGeneral = (channels) => GENERAL_NAMES.map((n) => channels.find((c) => bare(c.name) === bare(n))).find(Boolean) || null;

const MOD_CHECKS = (c) => {
  const s = !c || typeof c.canPost !== "boolean" ? "unknown" : c.canPost ? "ok" : "bad";
  return [["Bot can post flags here", s], ["Bot can read moderator guidance", s], ["Bot can send approval messages", s], ["Hidden from ordinary creators", "unknown"]];
};

function Checks({ title, chosen, list }) {
  return (
    <div className="wz-perm">
      <b className="wz-perm-t">{title}{chosen && <span className="muted"> · #{chosen.name}</span>}</b>
      <ul className="wz-checks">
        {list.map(([label, state]) => (
          <li key={label} className={state}><span className="wz-ck"><Ico name={ICON[state]} /></span><span>{label}</span><small>{chosen ? LABEL[state] : "—"}</small></li>
        ))}
      </ul>
    </div>
  );
}

export default function ChannelStep({ type }) {
  const { view, setView, channels, isAdmin, requestWait, toast } = useApp();
  const wz = view.wz || {};
  // The channel list is a stored snapshot of the server; this re-reads it from Discord with the existing sync job.
  const [syncing, setSyncing] = useState(false);
  const refresh = async () => {
    setSyncing(true);
    const r = await requestWait("sync", {});
    setSyncing(false);
    if (!r?.ok) toast(r?.error || "Couldn’t refresh channels from Discord.");
  };
  const RefreshBtn = <button className="btn sm wz-refresh" type="button" disabled={!isAdmin || syncing} title="Refresh channels from Discord" aria-label="Refresh channels from Discord" onClick={refresh}><Ico name="redo" className={syncing ? "ico wz-spin" : "ico"} /></button>;
  const valid = (id) => channels.some((c) => c.id === id);
  // Saved choices win; a new setup starts on #chat-mod for moderators and the server's general channel for creators.
  // Only real synced channels are offered, and the two can never be the same channel.
  const chatMod = findPreferred(channels);
  const modChannel = valid(wz.modChannel) ? wz.modChannel : chatMod && chatMod.id !== wz.channel ? chatMod.id : "";
  const generalOpts = channels.filter((c) => c.id !== modChannel);
  const channel = valid(wz.channel) && wz.channel !== modChannel ? wz.channel : findGeneral(generalOpts)?.id || "";
  const modOpts = channels.filter((c) => c.id !== channel);
  const mod = channels.find((c) => c.id === modChannel);
  const chosen = channels.find((c) => c.id === channel);
  const save = (patch) => setView({ wz: { ...wz, type: type.key, channel, modChannel, ...patch } });

  return (
    <div className="wz">
      <PageHead title="Create a custom automation" desc="Set up a General Chat automation step by step.">
        <span className="pill wz-count">Step 2 of 6</span>
      </PageHead>
      <WizardSteps current={2} />

      <div className="wz-main">
        <div className="wz-left wz-stack">
          <section className="tile">
            <div className="wz-mc-head"><h3 className="wz-h">Moderator Chat</h3><span className="pill good"><Ico name="lock" />Enabled · required</span></div>
            <p className="muted wz-sub">Your private moderator channel: flagged questions, moderator conversations with the AI, response approvals and AI training from moderator guidance.</p>
            <div className="wz-row">
              <label className="wz-lbl" htmlFor="wz-modch2">Moderator Chat channel</label>
              <div className="wz-pick-row"><ChannelPicker id="wz-modch2" channels={modOpts} value={modChannel} onChange={(id) => save({ modChannel: id })} />{RefreshBtn}</div>
            </div>
            {!chatMod && !mod && <p className="wz-note warn"><Ico name="help" /><span>We couldn’t find #chat-mod in your Discord server. If you just created it, refresh the channels; otherwise select an existing private moderator channel, such as #moderator or #moderator-only.</span></p>}
          </section>

          <section className="tile">
            <h3 className="wz-h">General Chat</h3>
            <p className="muted wz-sub">The community channel where the AI community manager talks with creators.</p>
            <div className="wz-row">
              <label className="wz-lbl" htmlFor="wz-channel">General Chat channel</label>
              <div className="wz-pick-row"><ChannelPicker channels={generalOpts} value={channel} onChange={(id) => save({ channel: id })} />{RefreshBtn}</div>
            </div>
            {!chosen && <p className="muted wz-note"><Ico name="help" />Pick a community channel, such as #general-chat or #general. It can’t be your Moderator Chat channel.</p>}
          </section>

          <section className="tile">
            <h3 className="wz-h">Channel permissions check</h3>
            <p className="muted wz-sub">What we know about the bot’s access. Anything we can’t confirm yet shows as Not verified.</p>
            <Checks title="General Chat" chosen={chosen} list={checksFor(chosen)} />
            <Checks title="Moderator Chat" chosen={mod} list={MOD_CHECKS(mod)} />
            {[chosen, mod].filter((c) => c?.canPost === false).map((c) => <p key={c.id} className="wz-note warn"><Ico name="shield" />The bot can’t post in #{c.name}. Give its role View Channel and Send Messages there in Discord, or pick another channel.</p>)}
            {mod && <p className="wz-note"><Ico name="lock" />Make sure #{mod.name} is private: only moderators and the bot should see it.</p>}
          </section>

          <section className="tile">
            <h3 className="wz-h">How replies will work here</h3>
            <p className="muted wz-sub">How the automation will behave in {chosen ? "#" + chosen.name : "your General Chat"}.</p>
            <div className="wz-cards">
              {HOW.map(([icon, title, text]) => (
                <div key={title} className="wz-card"><span className="wz-ic soft"><Ico name={icon} /></span><div><b>{title}</b><span>{text}</span></div></div>
              ))}
            </div>
          </section>
        </div>

        <aside className="tile wz-side">
          <h3 className="wz-h">General Chat setup summary</h3>
          <div className="wz-sum">
            <span className="wz-ic soft"><Ico name={type.icon} /></span>
            <div><span className="muted">Automation type</span><b>{type.title}</b></div>
          </div>
          <div className="wz-sum">
            <span className="wz-ic soft"><Ico name="shield" /></span>
            <div><span className="muted">Moderator Chat</span><b>{mod ? "#" + mod.name : "Not selected yet"}</b></div>
          </div>
          <div className="wz-sum">
            <span className="wz-ic soft"><Ico name="hash" /></span>
            <div><span className="muted">General Chat</span><b>{chosen ? "#" + chosen.name : "Not selected yet"}</b></div>
          </div>
          <div className="sec-t">How these channels will be used</div>
          <ul className="wz-does">
            {USES.map((u) => <li key={u}><Ico name="check" /><span>{u}</span></li>)}
            <li><Ico name="check" /><span>Sends flagged messages to Moderator Chat for review and approval.</span></li>
          </ul>
          <div className="wz-acts">
            <button className="btn primary" type="button" disabled={!chosen || !mod || !isAdmin} title={!mod ? "Select a Moderator Chat channel first" : !chosen ? "Select a General Chat channel first" : ""} onClick={() => save({ step: 3 })}>Continue<Ico name="arrow" /></button>
            <button className="btn" type="button" onClick={() => save({ step: 1 })}><Ico name="back" />Back</button>
          </div>
        </aside>
      </div>
    </div>
  );
}
