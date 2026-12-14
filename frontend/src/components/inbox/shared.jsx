/* Inbox channels, labels and small helpers shared by the inbox pieces, the unread count and the channel badge. */
import { db } from "../../services/db.js";
import { BRAND } from "../../lib/brand.js";

export const CHANNELS = {
  discord: { name: "Discord", short: "D" },
  kreo: { name: BRAND, short: "c" },
  tiktok: { name: "TikTok Shop DM", short: "T" },
};
const ORDER = ["discord", "kreo", "tiktok"];
const PHONE_RE = /(\+?\d[\d\s().-]{7,}\d)/;
const STATUS = { done: ["Onboarded", "good"], needs: ["Needs reply", "rose"], progress: ["Onboarding", ""], closed: ["DM not delivered", "line"] };
const SAMPLE = { "Content Pending": "Waiting for content", Overdue: "Overdue", Posted: "Posted" };
const keyOk = (k) => /^[A-Za-z0-9_.-]{1,80}$/.test(k);
const clean = (h) => String(h || "").trim().replace(/^@/, "").toLowerCase();
const count = (n) => (n > 99 ? "99+" : String(n));

/** KREO and TikTok conversations with a reply nobody has opened (Discord threads carry their own `unread`). */
export const unreadOutreach = () => db.list("outreach", (o) => {
  const to = o.via === "kreo" ? "kreo" : o.via === "euka" || o.via === "tiktok" ? "tiktok" : null;
  const last = to && (o.replies || []).filter((r) => r.to === to).at(-1);
  return !!last && (!o.readAt || last.at > o.readAt);
}).length;

export function ChannelBadge({ ch, size }) {
  return <span className={"ux-ch is-" + ch + (size ? " " + size : "")} title={CHANNELS[ch].name} aria-label={CHANNELS[ch].name}>{CHANNELS[ch].short}</span>;
}

export { ORDER, PHONE_RE, STATUS, SAMPLE, keyOk, clean, count };
