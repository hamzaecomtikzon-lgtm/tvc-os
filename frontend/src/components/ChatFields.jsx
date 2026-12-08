import { useApp } from "../context/app.js";
import { CHAT_LEVELS, CHAT_PARTICIPATION, CHAT_PERSONALITIES } from "../lib/constants.js";
import { ChanSelect, Ico, Sw } from "./ui.jsx";

const num = (v, d, lo, hi) => Math.min(hi, Math.max(lo, parseInt(v, 10) || d));

/** A low / balanced / high choice. */
function Level({ label, value, onChange, hint }) {
  return (
    <div className="field">{label}
      <div className="seg" role="group" aria-label={label}>
        {CHAT_LEVELS.map(([k, l]) => <button key={k} type="button" className={value === k ? "on" : ""} aria-pressed={value === k} onClick={() => onChange(k)}>{l}</button>)}
      </div>
      {hint && <small>{hint[value]}</small>}
    </div>
  );
}

/** The general chat manager's part of the automation editor: how it talks, when it joins in, and what goes to moderators. */
export function ChatFields({ s, set }) {
  const { conn, cfg, chName, guild } = useApp();
  const approvals = cfg.modChannel ? "#" + chName(cfg.modChannel) : "";
  const modChat = s.modChat ? "#" + chName(s.modChat) : approvals || "the dashboard only";
  const roles = Object.entries(guild?.roleNames || {});
  return (
    <>
      {!conn.ai && <div className="hint warn"><Ico name="spark" /><div>Replies are written by an AI model, which needs a key. Add <b>ANTHROPIC_API_KEY</b> to backend/.env and restart the backend. Until then the bot stays silent in this channel.</div></div>}
      {conn.ai && conn.gateway.content === false && <div className="hint warn"><Ico name="shield" /><div>Discord only shows the bot messages that @mention it. To let it read every message, turn on <b>Message Content Intent</b> for your bot in the Discord Developer Portal, then restart the backend.</div></div>}

      <div className="sec-t" style={{ marginBottom: 0 }}>Personality &amp; tone</div>
      <label className="field">Personality<select className="input" value={s.personality} onChange={(e) => set({ personality: e.target.value })}>{CHAT_PERSONALITIES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select><small>It always shows as a bot in Discord and never pretends to be a person.</small></label>
      <label className="field">Voice notes for the bot<textarea className="input" placeholder="Hype but not cringe. Short sentences. Max 2 emojis." value={s.voice || ""} onChange={(e) => set({ voice: e.target.value })} /><small>Added to your brand voice from Settings → Workspace.</small></label>
      <label className="field">Brand facts the bot can use<textarea className="input" placeholder={"Samples ship within 5 business days.\nCommission is paid by TikTok Shop, usually 15 days after delivery.\nBriefs are pinned in #briefs."} value={s.knowledge || ""} onChange={(e) => set({ knowledge: e.target.value })} /><small>The bot only states what’s written here or said in the chat. Anything else it doesn’t know goes to your moderators instead of being guessed. Links are only shared if they appear here.</small></label>

      <div className="sec-t" style={{ marginBottom: 0 }}>When it joins in</div>
      <label className="field">Conversation participation<select className="input" value={s.replyTo} onChange={(e) => set({ replyTo: e.target.value })}>{CHAT_PARTICIPATION.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select><small>It never answers emoji, “ok” or “thanks”, stays out of conversations between members, and stays quiet when someone else has already answered.</small></label>
      <Level label="Response frequency" value={s.frequency} onChange={(frequency) => set({ frequency })} hint={{ low: "Joins in rarely: at most once every 10 minutes unless someone asks it directly.", balanced: "Joins in when it’s useful: at most once every 3 minutes unless someone asks it directly.", high: "Joins in often: up to once every 45 seconds unless someone asks it directly." }} />
      <div className="field">Response delay
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <input className="input" type="number" min="0" max="300" style={{ width: 90 }} aria-label="Shortest delay in seconds" value={s.delayMin} onChange={(e) => set({ delayMin: num(e.target.value, 0, 0, 300) })} />
          <span className="muted">to</span>
          <input className="input" type="number" min="1" max="600" style={{ width: 90 }} aria-label="Longest delay in seconds" value={s.delayMax} onChange={(e) => set({ delayMax: num(e.target.value, 60, 1, 600) })} />
          <span className="muted">seconds</span>
        </div>
        <small>The bot waits a random time in this range before answering, shows “typing…”, and answers several messages in a row together. Quick answers use the short end, detailed ones the long end.</small>
      </div>
      <div className="trow" style={{ border: 0, padding: 0 }}><div><b>Second look at skipped messages</b><span>{s.review ? "Every few minutes the AI re-reads messages its quick filter skipped (in one batch) and answers the ones that really needed help. Short lines, emoji and member-to-member replies are never sent for review." : "Off: only questions, requests for help, mentions and phrases from your AI Training reach the AI. Turn on to catch needs worded in ways the quick filter doesn’t recognise. Uses extra AI calls."}</span></div><Sw checked={s.review === true} label="Second look at skipped messages" onChange={(review) => set({ review })} /></div>
      {s.review === true && <div className="field">Review pace
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <span className="muted">every</span>
          <select className="input" style={{ width: 110 }} aria-label="Minutes between reviews" value={s.reviewEvery || 5} onChange={(e) => set({ reviewEvery: Number(e.target.value) })}>{[2, 3, 5, 8].map((n) => <option key={n} value={n}>{n} minutes</option>)}</select>
          <span className="muted">at most</span>
          <input className="input" type="number" min="1" max="500" style={{ width: 90 }} aria-label="Most review calls per day" value={s.reviewBudget ?? 60} onChange={(e) => set({ reviewBudget: num(e.target.value, 60, 1, 500) })} />
          <span className="muted">AI calls a day</span>
        </div>
        <small>A review only runs when there is something worth reading, so quiet hours cost nothing. Actual use is shown under AI Training → History.</small>
      </div>}
      <label className="field">Most replies per day<input className="input" type="number" min="1" value={s.dailyCap} onChange={(e) => set({ dailyCap: Math.max(1, parseInt(e.target.value, 10) || 300) })} /></label>

      <div className="sec-t" style={{ marginBottom: 0 }}>Moderation</div>
      <div className="trow" style={{ border: 0, padding: 0 }}><div><b>Suspicious message detection</b><span>Spam, scams, suspicious links, harassment, requests for private information and sensitive complaints are sent to your moderators. The bot never deletes, warns or bans.</span></div><Sw checked={s.detect !== false} label="Suspicious message detection" onChange={(detect) => set({ detect })} /></div>
      {s.detect !== false && <Level label="Moderation sensitivity" value={s.modSensitivity} onChange={(modSensitivity) => set({ modSensitivity })} hint={{ low: "Only high and critical risks are sent to moderators.", balanced: "Medium risks and above are sent to moderators.", high: "Everything that looks off is sent to moderators, low risks included." }} />}
      <label className="field">Topics that always go to moderators<textarea className="input" value={s.escalate} onChange={(e) => set({ escalate: e.target.value })} /><small>The bot flags these in {modChat} instead of answering them itself.</small></label>
      <label className="field">Moderator Chat<ChanSelect value={s.modChat} onChange={(modChat) => set({ modChat })} none={approvals ? `Same as approvals (${approvals})` : "No channel (dashboard only)"} /><small>Flagged messages are posted here with Approve, Edit, Reject and Dismiss buttons, and in Approvals → Flagged. Use a private channel.</small></label>
      <label className="field">Moderator role<select className="input" value={s.modRole || ""} onChange={(e) => set({ modRole: e.target.value })}><option value="">Members with moderation permissions</option>{roles.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select><small>Who can use the buttons in Discord. Server admins and members who can manage messages, kick or ban always can.</small></label>
      <div className="trow" style={{ border: 0, padding: 0 }}><div><b>Human approval for flagged responses</b><span>{s.approval !== false ? "The bot says nothing to a flagged message until a moderator approves or edits its suggested reply." : "For low and medium-risk questions the bot sends its own holding reply and tells your moderators. High and critical risks always wait for a person."}</span></div><Sw checked={s.approval !== false} label="Human approval for flagged responses" onChange={(approval) => set({ approval })} /></div>
    </>
  );
}
