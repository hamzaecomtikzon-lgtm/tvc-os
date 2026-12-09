/*
 * Create a custom automation, page 2 of 6: the channel General Chat runs in.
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

function ChannelPicker({ channels, value, onChange }) {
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
      <button id="wz-channel" type="button" className={"wz-pick-btn" + (open ? " open" : "")} aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen(!open)}>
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

export default function ChannelStep({ type }) {
  const { view, setView, channels, toast, isAdmin, requestWait } = useApp();
  const wz = view.wz || {};
  const preferred = findPreferred(channels);
  // A choice the user made is kept; a new setup starts on #chat-mod when the server has it, and on nothing otherwise.
  const [channel, setChannel] = useState(() => wz.channel || preferred?.id || "");
  const [syncing, setSyncing] = useState(false);
  const chosen = channels.find((c) => c.id === channel);
  // The channel list can arrive after this page opens: preselect #chat-mod then, unless someone already chose.
  useEffect(() => { if (!channel && !wz.channel && preferred) setChannel(preferred.id); }, [channel, wz.channel, preferred]);
  const save = (patch) => setView({ wz: { ...wz, type: type.key, channel, ...patch } });
  const pick = (id) => { setChannel(id); setView({ wz: { ...wz, type: type.key, channel: id } }); };
  // Ask the bot for the server's current channels (the same sync Settings → Bot uses).
  const refresh = async () => {
    setSyncing(true);
    try { await requestWait("sync", {}); toast("Channel list refreshed."); } catch (e) { toast(e?.message || "Couldn’t refresh the channel list."); } finally { setSyncing(false); }
  };

  return (
    <div className="wz">
      <PageHead title="Create a custom automation" desc="Set up a General Chat automation step by step.">
        <span className="pill wz-count">Step 2 of 6</span>
      </PageHead>
      <WizardSteps current={2} />

      <div className="wz-main">
        <div className="wz-left wz-stack">
          <section className="tile">
            <h3 className="wz-h">Choose where this runs</h3>
            <p className="muted wz-sub">Select the channel where this automation will run in your community.</p>
            <div className="wz-row">
              <label className="wz-lbl" htmlFor="wz-channel">General Chat channel</label>
              <ChannelPicker channels={channels} value={channel} onChange={pick} />
            </div>
            {!preferred && channels.length > 0 && (
              <div className="wz-note warn">
                <Ico name="help" />
                <span>#{PREFERRED} isn’t in the channel list KREO has for your Discord server. If you just created it, refresh the list. Otherwise pick another channel{chosen ? "" : " to continue"}.</span>
                <button className="btn sm" type="button" disabled={syncing} onClick={refresh}><Ico name="redo" />{syncing ? "Refreshing…" : "Refresh list"}</button>
              </div>
            )}
            {preferred && !chosen && <p className="muted wz-note"><Ico name="help" />Pick a channel to continue.</p>}
          </section>

          <section className="tile">
            <h3 className="wz-h">Channel permissions check</h3>
            <p className="muted wz-sub">{chosen ? <>What we know about the bot’s access to <b>#{chosen.name}</b>.</> : "Pick a channel to see the bot’s access."}</p>
            <ul className="wz-checks">
              {checksFor(chosen).map(([label, state]) => (
                <li key={label} className={state}><span className="wz-ck"><Ico name={ICON[state]} /></span><span>{label}</span><small>{chosen ? LABEL[state] : "—"}</small></li>
              ))}
            </ul>
            {chosen?.canPost === false && <p className="wz-note warn"><Ico name="shield" />The bot can’t post in #{chosen.name}. Give its role View Channel and Send Messages there in Discord, or pick another channel.</p>}
            <p className="wz-note"><Ico name="help" />Flagged messages go to your moderator channel, which you’ll set in the Flagging step.</p>
          </section>

          <section className="tile">
            <h3 className="wz-h">How replies will work here</h3>
            <p className="muted wz-sub">How the automation will behave in {chosen ? "#" + chosen.name : "this channel"}.</p>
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
            <span className="wz-ic soft"><Ico name="hash" /></span>
            <div><span className="muted">Channel</span><b>{chosen ? "#" + chosen.name : "Not selected yet"}</b></div>
          </div>
          <div className="sec-t">How this channel will be used</div>
          <ul className="wz-does">
            {USES.map((u) => <li key={u}><Ico name="check" /><span>{u}</span></li>)}
          </ul>
          <div className="wz-acts">
            <button className="btn primary" type="button" disabled={!chosen || !isAdmin} onClick={() => { save({ step: 3 }); toast("Channel saved. Persona & Rules is the next step."); }}>Continue<Ico name="arrow" /></button>
            <button className="btn" type="button" onClick={() => save({ step: 1 })}><Ico name="back" />Back</button>
          </div>
        </aside>
      </div>
    </div>
  );
}
