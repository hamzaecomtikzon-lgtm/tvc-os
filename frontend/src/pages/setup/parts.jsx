// Small pieces shared by the setup steps: initials, the step footer and the bot avatar.
import { Icon } from "../../components/site.jsx";

export const initials = (s) => s.replace(/[^a-z0-9 ]/gi, " ").trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase();

export function Footer({ back, children, note = "Dashboard unlocks after step 4" }) {
  return (
    <div className="k-foot2">
      <span className="k-lockmsg"><Icon name="lock" size={16} /> {note}</span>
      <div className="k-r">
        {back && <button className="k-btn" type="button" onClick={back}><Icon name="back" />Back</button>}
        {children}
      </div>
    </div>
  );
}

export function BotAvatar({ bot, botName }) {
  return bot.avatar ? <img src={bot.avatar} alt="" /> : (botName[0] || "K").toUpperCase();
}
