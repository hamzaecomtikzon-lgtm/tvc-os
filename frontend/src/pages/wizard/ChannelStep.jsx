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

/*
 * Permission checks from the synced server snapshot (discord.js guild()): the bot's effective permissions in each
 * channel after role, @everyone and channel overwrites, which roles can see it, and the bot's Message Content intent.
 * A snapshot from before these fields existed only knows canPost: the rest shows as Not verified until a refresh.
 */
const st = (v) => (v === true ? "ok" : v === false ? "bad" : "unknown");
const permsOf = (c) => (!c ? {} : c.perms || (c.canPost === true ? { view: true, send: true } : {}));
function readState(p, mc) {
  if (p.view === false || mc === false) return "bad";
  return p.view === true && mc === true ? "ok" : "unknown";
}
function privacyOf(c) {
  if (!c || typeof c.everyoneCanView !== "boolean") return { state: "unknown", why: "Refresh the channels to check who can see it." };
  if (c.everyoneCanView) return { state: "bad", why: `Everyone in the server can see #${c.name}.` };
  const others = (c.viewRoles || []).filter((r) => !r.mod).map((r) => "@" + r.name);
  return others.length ? { state: "unknown", why: `Hidden from @everyone, but also visible to ${others.join(", ")}. Check that only moderators have these roles.` } : { state: "ok" };
}
function checksFor(c, mc) {
  const p = permsOf(c);
  return [["Bot can view the channel", st(p.view)], ["Bot can receive and read messages", readState(p, mc)], ["Bot can send replies", st(p.send)], ["Bot can access message history", st(p.history)], ["Message Content Intent enabled", st(mc)]];
}
const LABEL = { ok: "Verified", bad: "Permission missing", unknown: "Not verified" };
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

const MOD_CHECKS = (c, mc) => {
  const p = permsOf(c);
  return [["Bot can view the channel", st(p.view)], ["Bot can post flagged messages", st(p.send)], ["Bot can receive moderator guidance", readState(p, mc)], ["Bot can send approval messages", st(p.send)], ["Bot can access message history", st(p.history)], ["Hidden from ordinary creators", privacyOf(c).state]];
};

/** Problems that block Continue (confirmed missing), with what to do about each. */
function problemsOf(chosen, mod, mc) {
  const out = [];
  if (!mod) out.push("Select a Moderator Chat channel.");
  if (!chosen) out.push("Select a General Chat channel.");
  if (chosen && mod && chosen.id === mod.id) out.push("General Chat and Moderator Chat must be different channels.");
  if (mc === false) out.push("The bot’s Message Content Intent is off. Turn it on in the Discord Developer Portal (your app › Bot › Privileged Gateway Intents), then refresh.");
  for (const [c, label] of [[chosen, "General Chat"], [mod, "Moderator Chat"]]) {
    if (!c) continue;
    const p = permsOf(c);
    const missing = [p.view === false && "View Channel", p.send === false && "Send Messages", p.history === false && "Read Message History"].filter(Boolean);
    if (missing.length) out.push(`${label} (#${c.name}): the bot is missing ${missing.join(", ")}. In Discord, edit the channel › Permissions and allow these for the bot’s role, then refresh.`);
  }
  if (mod && privacyOf(mod).state === "bad") out.push(`Moderator Chat (#${mod.name}) is visible to everyone. In its permissions, deny View Channel for @everyone and allow your moderator role, then refresh.`);
  return out;
}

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
  const { view, setView, channels, isAdmin, requestWait, toast, gid, guild } = useApp();
  const mc = typeof guild?.messageContent === "boolean" ? guild.messageContent : null;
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
  // Draft only: the channel ids and their server. The live General Chat and moderator settings aren't touched.
  const save = (patch) => setView({ wz: { ...wz, gid, type: type.key, channel, modChannel, ...patch } });
  const problems = problemsOf(chosen, mod, mc);
  const unverified = [...checksFor(chosen, mc), ...MOD_CHECKS(mod, mc)].some(([, x]) => x === "unknown");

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
            <Checks title="General Chat" chosen={chosen} list={checksFor(chosen, mc)} />
            <Checks title="Moderator Chat" chosen={mod} list={MOD_CHECKS(mod, mc)} />
            {problems.filter((x) => chosen && mod && !x.startsWith("Select")).map((x) => <p key={x} className="wz-note warn"><Ico name="shield" /><span>{x}</span></p>)}
            {mod && privacyOf(mod).state === "unknown" && <p className="wz-note"><Ico name="lock" /><span>{privacyOf(mod).why}</span></p>}
            {unverified && <p className="wz-note"><Ico name="help" /><span>{mc === null ? "Discord didn’t confirm the bot’s Message Content Intent. " : ""}Anything Not verified must be confirmed before live deployment. Refresh the channels after changing permissions in Discord.</span></p>}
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
            <button className="btn primary" type="button" disabled={problems.length > 0 || !isAdmin || !gid} title={problems[0] || ""} onClick={() => save({ step: 3 })}>Continue<Ico name="arrow" /></button>
            <button className="btn" type="button" onClick={() => save({ step: 1 })}><Ico name="back" />Back</button>
            {problems.length > 0 && <p className="muted wz-hint">{problems.length === 1 ? problems[0] : "Fix the issues under Channel permissions check to continue."}</p>}
          </div>
        </aside>
      </div>
    </div>
  );
}
